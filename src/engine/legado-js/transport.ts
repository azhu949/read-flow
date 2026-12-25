import { AppError } from '@/utils/errors';

import { requestBytes, requestText } from '../network/client';
import { waitForSourceRateLimit } from '../network/sourceRateLimit';
import { resolveUrl } from '../network/url';
import {
  hasSourceWebViewExecutor,
  isWebViewEnabled,
  parseWebViewDelay,
  runSourceWebView,
} from '../network/webView';
import { mergeSourceHeader } from '../source/legadoConfig';

import { bytesToHex } from './encoding';
import { decodeDataUrlPayload } from './interpreter';
import type {
  LegadoHttpRequest,
  LegadoHttpResponse,
  LegadoHttpSender,
  LegadoScriptValues,
} from './types';
import { hasUrlTemplate, renderUrlTemplate } from '../source/urlTemplate';
import {
  MAX_OPTION_RETRY,
  derivedCallTimeoutMillis,
  encodeEscapeQuery,
  isEscapeCharset,
  looksLikeUrl,
  readOptionBody,
  readOptionBodyJs,
  readOptionCharset,
  readOptionFollowRedirects,
  readOptionHeaders,
  readOptionJs,
  readOptionMethod,
  readOptionRetry,
  readOptionTimeout,
  readOptionType,
  parseDnsIpAddresses,
  readOptionDnsIp,
  readOptionOrigin,
  readOptionProxy,
  readOptionServerId,
  readProxyHeader,
  validateDnsIpProxyCompatibility,
  splitUrlOptions,
} from './urlOptions';

import { normalizePostBody } from '../network/charset';

/**
 * Cookie 脱敏。
 *
 * 书源脚本自己拼的 Cookie 里带着登录令牌，日志只保留键名、值的长度
 * 与首尾各四位，既能判断令牌是否发出，又不会把完整凭证写进数据库。
 */
export function maskCookieHeader(headers: Record<string, string>): string {
  const key = Object.keys(headers).find((name) => name.toLowerCase() === 'cookie');
  const raw = key ? headers[key].trim() : '';

  if (!raw) {
    return '无';
  }

  return raw
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const index = part.indexOf('=');

      if (index < 0) {
        return part;
      }

      const name = part.slice(0, index);
      const value = part.slice(index + 1);

      if (!value) {
        return `${name}=空`;
      }

      const head = value.slice(0, 4);
      const tail = value.length > 8 ? value.slice(-4) : '';

      return `${name}=${head}…${tail}(共${value.length}位)`;
    })
    .join(' ');
}

const SENSITIVE_HEADER_PATTERN =
  /authoriz|authenticat|api[-_]?key|access[-_]?key|accesskey|session|token|secret|signature|cookie|(?:^|[-_])(?:auth|sid|sign)(?:$|[-_])/i;
const SENSITIVE_BODY_KEY_PATTERN =
  /pass|pwd|token|secret|mail|session|authoriz|authenticat|api[-_]?key|access[-_]?key|accesskey|cookie|signature|credential|ticket|(?:^|[-_])(?:auth|sign|sid|key)(?:$|[-_])/i;

function maskSecretValue(value: string): string {
  const trimmed = value.trim();

  if (!trimmed) {
    return '空';
  }

  const head = trimmed.slice(0, 4);
  const tail = trimmed.length > 8 ? trimmed.slice(-4) : '';

  return `${head}…${tail}(共${trimmed.length}位)`;
}

/**
 * 给调试界面展示用的请求头副本：Cookie 与鉴权类头只保留长度与首尾，
 * 其余请求头（User-Agent、Referer 等）原样保留。
 */
export function sanitizeRequestHeaders(
  headers: Record<string, string> = {},
): Record<string, string> {
  const sanitized: Record<string, string> = {};

  Object.entries(headers).forEach(([name, value]) => {
    const lower = name.toLowerCase();

    if (lower === 'cookie') {
      sanitized[name] = maskCookieHeader({ cookie: value });
      return;
    }

    if (SENSITIVE_HEADER_PATTERN.test(name)) {
      sanitized[name] = maskSecretValue(value);
      return;
    }

    sanitized[name] = value;
  });

  return sanitized;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function maskJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => maskJsonValue(item));
  }

  if (!isPlainRecord(value)) {
    return value;
  }

  const masked: Record<string, unknown> = {};

  Object.entries(value).forEach(([key, item]) => {
    if (SENSITIVE_BODY_KEY_PATTERN.test(key)) {
      masked[key] = '***';
      return;
    }

    masked[key] = maskJsonValue(item);
  });

  return masked;
}

function safeDecodeURIComponent(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function maskFormBody(body: string): string {
  return body
    .split(/(\r?\n)/)
    .map((line) => {
      if (!line.includes('=')) {
        return line;
      }

      return line
        .split('&')
        .map((part) => {
          const index = part.indexOf('=');

          if (index <= 0) {
            return part;
          }

          const key = part.slice(0, index);

          if (SENSITIVE_BODY_KEY_PATTERN.test(safeDecodeURIComponent(key.trim()))) {
            return `${key}=***`;
          }

          return part;
        })
        .join('&');
    })
    .join('');
}

/**
 * 请求体脱敏：JSON 或表单字段里名字像密码、令牌的键值替换成 ***。
 * 表单支持单行与多行（每行一个 key=value）；找不到敏感字段时原样返回，方便调试时看到真实参数格式。
 */
export function maskSensitiveBody(body: string | null | undefined): string {
  if (!body) {
    return '';
  }

  const trimmed = body.trim();

  if (!trimmed) {
    return '';
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    return JSON.stringify(maskJsonValue(parsed));
  } catch {
    // 非 JSON 请求体按表单或原文处理
  }

  if (trimmed.includes('=')) {
    return maskFormBody(body);
  }

  return body;
}

const NON_JSON_HEADER_PATTERN =
  /\b(authorization|proxy-authorization|cookie|set-cookie)\s*:\s*([^\r\n<>]+)/gi;
const NON_JSON_QUOTED_FIELD_PATTERN = /(["'])([A-Za-z0-9_-]+)\1(\s*:\s*)(["'])([^"']*)\4/g;
const NON_JSON_ASSIGNMENT_PATTERN = /([A-Za-z0-9_%.-]+)=([^&\s"'<>]*)/g;

/**
 * 非 JSON 文本里的敏感字段脱敏：覆盖 JSONP、HTML 表单回显与纯文本中的
 * Authorization/Cookie 头、key=value 以及引号包裹的键值。
 */
function maskNonJsonText(text: string): string {
  const withHeadersMasked = text.replace(
    NON_JSON_HEADER_PATTERN,
    (_match, name: string, value: string) => {
      const lower = name.toLowerCase();

      if (lower === 'authorization' || lower === 'proxy-authorization') {
        return `${name}: ${maskSecretValue(value)}`;
      }

      return `${name}: ${maskCookieHeader({ cookie: value })}`;
    },
  );

  const withQuotedFieldsMasked = withHeadersMasked.replace(
    NON_JSON_QUOTED_FIELD_PATTERN,
    (match, keyQuote: string, key: string, separator: string, valueQuote: string) => {
      if (!SENSITIVE_BODY_KEY_PATTERN.test(key)) {
        return match;
      }

      return `${keyQuote}${key}${separator}${valueQuote}***${valueQuote}`;
    },
  );

  return withQuotedFieldsMasked.replace(
    NON_JSON_ASSIGNMENT_PATTERN,
    (match, key: string, value: string) => {
      if (!value || !SENSITIVE_BODY_KEY_PATTERN.test(safeDecodeURIComponent(key))) {
        return match;
      }

      return `${key}=***`;
    },
  );
}

/**
 * URL 查询参数脱敏：只替换名字像令牌、签名、密码等敏感参数的值，
 * 保留协议、路径、非敏感参数与锚点，不改变实际请求地址。
 */
export function maskSensitiveUrl(url: string): string {
  if (!url || /^data:/i.test(url)) {
    return url;
  }

  const hashIndex = url.indexOf('#');
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
  const withoutHash = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const queryIndex = withoutHash.indexOf('?');

  if (queryIndex < 0) {
    return url;
  }

  const base = withoutHash.slice(0, queryIndex);
  const query = withoutHash.slice(queryIndex + 1);

  if (!query) {
    return url;
  }

  const maskedQuery = query
    .split('&')
    .map((part) => {
      const index = part.indexOf('=');

      if (index <= 0) {
        return part;
      }

      const key = part.slice(0, index);

      if (!SENSITIVE_BODY_KEY_PATTERN.test(safeDecodeURIComponent(key.trim()))) {
        return part;
      }

      return `${key}=***`;
    })
    .join('&');

  return `${base}?${maskedQuery}${hash}`;
}

/**
 * 响应体脱敏：合法 JSON 里的敏感字段替换成 ***，HTML、纯文本等非 JSON 内容
 * 按常见头与键值模式脱敏。只用于调试日志与调试页展示，不影响业务解析。
 */
export function maskSensitiveResponse(text: string | null | undefined): string {
  if (!text) {
    return '';
  }

  const trimmed = text.trim();

  if (!trimmed) {
    return text;
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    return JSON.stringify(maskJsonValue(parsed));
  } catch {
    return maskNonJsonText(text);
  }
}

function toSetCookieList(cookie: string | undefined): string[] {
  if (!cookie) {
    return [];
  }

  return cookie
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.includes('='));
}

function readSetCookieName(setCookie: string): string {
  const pair = setCookie.split(';')[0]?.trim() ?? '';
  const index = pair.indexOf('=');

  return index > 0 ? pair.slice(0, index).trim() : '';
}

/** 合并服务端响应与 WebView 页面 Cookie，同名项以服务端 Set-Cookie 为准 */
function mergeSetCookies(
  responseCookies: string[] | undefined,
  pageCookie: string | undefined,
): string[] {
  const serverCookies = responseCookies ?? [];
  const serverNames = new Set(serverCookies.map(readSetCookieName).filter(Boolean));
  const pageCookies = toSetCookieList(pageCookie).filter((item) => {
    const name = readSetCookieName(item);
    return !name || !serverNames.has(name);
  });

  return [...pageCookies, ...serverCookies];
}

/** 对齐 Legado AnalyzeUrlNetworkOptions.shouldReturnRedirectBeforeWebView */
function shouldReturnRedirectBeforeWebView(
  followRedirects: boolean | undefined,
  responseCode: number,
): boolean {
  return followRedirects === false && responseCode >= 300 && responseCode < 400;
}

/**
 * 把书源脚本里的网络请求交给应用统一网络层。
 *
 * 这里不受浏览器同源策略限制，可以按书源要求设置 Cookie、
 * Content-Type 等任意请求头，与 Legado 的 java.ajax 行为一致：
 * 4xx/5xx 也把响应体交给脚本判断，不当作网络异常。
 * 规则声明 webView 时先走后台 WebView 渲染，取不到执行器再退回普通请求；
 * POST 对齐 Legado executeStrRequest：先发普通请求，再把响应 URL 与 HTML 交给 WebView。
 */
async function sendHttpRequest(
  request: LegadoHttpRequest,
  options?: { signal?: AbortSignal },
): Promise<LegadoHttpResponse> {
  // 整体调用超时：请求显式携带的 callTimeoutMs（java.ajax / ajaxTestAll / connect 的超时参数）优先；
  // 没有时由读取超时派生，两者都未配置时由网络层沿用默认值
  const callTimeoutMs =
    request.callTimeoutMs ??
    (request.timeoutMs === undefined ? undefined : derivedCallTimeoutMillis(request.timeoutMs));

  // type 选项对齐 Legado 的 getByteArray 分支：跳过 WebView，直接按原始字节转十六进制
  if (request.responseType) {
    const response = await requestBytes(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      timeoutMs: request.timeoutMs,
      callTimeoutMs,
      charset: isEscapeCharset(request.charset) ? undefined : request.charset,
      throwOnHttpError: false,
      followRedirects: request.followRedirects,
      dnsIp: request.dnsIp,
      proxy: request.proxy,
      serverID: request.serverID,
      origin: request.origin,
      maxBytes: request.maxBytes,
      signal: options?.signal,
    });

    return {
      url: response.url,
      status: response.status,
      text: bytesToHex(response.bytes),
      headers: response.headers,
      setCookie: response.setCookie,
    };
  }

  const signal = options?.signal;

  if (request.webView && hasSourceWebViewExecutor()) {
    if (request.method === 'POST') {
      const response = await requestText(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        timeoutMs: request.timeoutMs,
        callTimeoutMs,
        charset: isEscapeCharset(request.charset) ? undefined : request.charset,
        throwOnHttpError: false,
        followRedirects: request.followRedirects,
        dnsIp: request.dnsIp,
        proxy: request.proxy,
        serverID: request.serverID,
        origin: request.origin,
        signal,
      });

      if (!shouldReturnRedirectBeforeWebView(request.followRedirects, response.status)) {
        try {
          const result = await runSourceWebView({
            url: response.url,
            html: response.text,
            headers: request.headers,
            js: request.webViewJs,
            sourceRegex: request.sourceRegex,
            delayMs: request.webViewDelayMs,
            signal,
          });

          if (signal?.aborted) {
            throw new AppError('CANCELLED', '已停止测试');
          }

          return {
            url: result.url || response.url,
            status: 200,
            text: result.body,
            headers: {},
            setCookie: mergeSetCookies(response.setCookie, result.cookie),
          };
        } catch (error) {
          if (error instanceof AppError && error.code === 'CANCELLED') {
            throw error;
          }

          if (signal?.aborted) {
            throw new AppError('CANCELLED', '已停止测试');
          }

          // WebView 不可用时回退已经拿到的普通 POST 响应
        }
      }

      return {
        url: response.url,
        status: response.status,
        text: response.text,
        setCookie: response.setCookie,
        headers: response.headers,
      };
    }

    try {
      const result = await runSourceWebView({
        url: request.url,
        headers: request.headers,
        js: request.webViewJs,
        sourceRegex: request.sourceRegex,
        delayMs: request.webViewDelayMs,
        signal,
      });

      if (signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      return {
        url: result.url || request.url,
        status: 200,
        text: result.body,
        headers: {},
        setCookie: toSetCookieList(result.cookie),
      };
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') {
        throw error;
      }

      if (signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      // 后台 WebView 不可用时退回普通请求，避免整本书源直接失败
    }
  }

  const response = await requestText(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    timeoutMs: request.timeoutMs,
    callTimeoutMs,
    charset: isEscapeCharset(request.charset) ? undefined : request.charset,
    throwOnHttpError: false,
    followRedirects: request.followRedirects,
    dnsIp: request.dnsIp,
    proxy: request.proxy,
    serverID: request.serverID,
    origin: request.origin,
    signal: options?.signal,
  });

  return {
    url: response.url,
    status: response.status,
    text: response.text,
    setCookie: response.setCookie,
    headers: response.headers,
  };
}

/**
 * 计时只覆盖发送层本身，不含调用方的书源限速等待与调试日志落盘，
 * 让 StrResponse.callTime 反映真实网络请求耗时。
 */
export const fetchHttpSender: LegadoHttpSender = async (request, options) => {
  const startedAt = Date.now();
  const response = await sendHttpRequest(request, options);

  return { ...response, callTimeMs: Date.now() - startedAt };
};

export interface SourceContentResponse {
  url: string;
  status: number;
  text: string;
  setCookie: string[];
}

export type LegadoOptionScriptRunner = (
  code: string,
  values: LegadoScriptValues,
) => Promise<unknown>;

export interface SourceContentRequestOptions {
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: string | null;
  /** 显式解码字符集（URL 选项或书源配置）；escape 仅用于请求参数编码，不作为解码字符集 */
  charset?: string;
  /** 请求参数编码方式（如 escape）；仅影响查询串/表单编码，不影响响应解码 */
  encodeCharset?: string;
  webView?: boolean;
  webViewDelayMs?: number;
  webViewJs?: string;
  /** 书源 ruleContent.sourceRegex：后台 WebView 嗅探资源地址的正则 */
  sourceRegex?: string;
  /** URL 选项 retry：失败重试次数，总尝试次数 max(0, retry)+1 */
  retry?: number;
  /** URL 选项 type：非空时响应体按原始字节转十六进制 */
  responseType?: string;
  /** 响应体字节上限（仅二进制请求生效），超限在网络层直接失败 */
  maxBytes?: number;
  /** URL 选项 bodyJs：响应二次处理脚本 */
  bodyJs?: string;
  /** URL 选项 followRedirects：false 时不跟随重定向，保留 3xx 响应 */
  followRedirects?: boolean;
  /** URL 选项 dnsIp（别名 resolveIp）：只解析校验与携带，RN fetch 无法指定 DNS */
  dnsIp?: string;
  /** URL 选项/请求头 proxy：只携带，RN fetch 无法指定出站代理 */
  proxy?: string;
  /** URL 选项 serverID：只解析携带，不改变网络行为 */
  serverID?: number;
  /** URL 选项 origin：只解析携带，不改变网络行为 */
  origin?: string;
  /** 显式请求超时（毫秒）；未传时读取 URL 选项 timeout，都没有则跟随网络设置 */
  timeoutMs?: number;
  /** 执行 URL 选项 js / bodyJs 的脚本执行器 */
  runScript?: LegadoOptionScriptRunner;
  /** 传给 js / bodyJs 的脚本上下文（book/chapter/nextChapterUrl 等） */
  scriptValues?: LegadoScriptValues;
  /** 调用方已经求值过地址模板（{{...}}）：请求入口跳过模板求值，避免重复渲染 */
  urlTemplateEvaluated?: boolean;
  /** 书源级并发限速的共享键（书源地址） */
  sourceUrl?: string;
  /** 书源级并发限速（concurrentRate 原文）；为空时不限速 */
  concurrentRate?: string;
  /** 合并 CookieJar 到最终请求头（参数为解析 URL 选项后的最终请求地址） */
  applyCookies?: (headers: Record<string, string>, url: string) => Record<string, string>;
  /** 响应下发的 Set-Cookie 持久化回调（是否保存由调用方按 enabledCookieJar 决定） */
  onSetCookie?: (url: string, setCookie: string[]) => void;
  /** 非 2xx 响应不抛错而是按真实状态与正文返回（loginCheckJs 需要看到真实响应） */
  allowNon2xxResponse?: boolean;
  signal?: AbortSignal;
}

const RETRY_DELAY_MS = 200;

function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new AppError('CANCELLED', '已停止测试'));
  }

  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;

    const onAbort = () => {
      clearTimeout(timer);
      reject(new AppError('CANCELLED', '已停止测试'));
    };

    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function readHeaderValue(headers: Record<string, string> | undefined, name: string): string {
  if (!headers) {
    return '';
  }

  const target = name.toLowerCase();
  const key = Object.keys(headers).find((item) => item.toLowerCase() === target);

  return key === undefined ? '' : (headers[key] ?? '');
}

/**
 * 请求规则地址。
 *
 * data: 伪地址不发起网络请求，直接把内容按 Legado 的约定
 * 转成十六进制字符串交给后续脚本（脚本里用 hexDecodeToString 还原）。
 *
 * 地址可以带选项 JSON（,{...}），这里统一解析其中的 method / headers / body /
 * charset / webView / webViewDelayTime / webJs / js / bodyJs / retry / type / timeout /
 * followRedirects / dnsIp / proxy / serverID / origin；
 * 除 headers 与 timeoutMs 外显式传入的 options 优先；headers 对齐 Legado，URL 选项覆盖传入的 headers。
 * dnsIp（含别名 resolveIp）与 proxy 互斥，同时出现时抛 VALIDATION_FAILED；两者只解析携带，
 * RN 的 fetch 无法指定 DNS 与出站代理，不改变实际网络行为。
 */
export async function requestSourceContent(
  url: string,
  options: SourceContentRequestOptions = {},
): Promise<SourceContentResponse> {
  const dataPayload = decodeDataUrlPayload(url);

  if (dataPayload !== null) {
    return { url, status: 200, text: dataPayload, setCookie: [] };
  }

  const { url: parsedUrl, options: inline } = splitUrlOptions(url);
  const inlineCharset = readOptionCharset(inline);
  const waitSourceAccess = () =>
    waitForSourceRateLimit(options.sourceUrl, options.concurrentRate, options.signal);
  const scriptValues = options.scriptValues ?? {};
  const optionBaseUrl = scriptValues.baseUrl ?? parsedUrl;
  const optionScriptValues = (resultValue: unknown): LegadoScriptValues => ({
    ...scriptValues,
    baseUrl: optionBaseUrl,
    result: resultValue,
  });
  let targetUrl = parsedUrl;

  if (!options.urlTemplateEvaluated && hasUrlTemplate(parsedUrl)) {
    const rendered = await renderUrlTemplate(parsedUrl, {
      runner: options.runScript,
      key: scriptValues.key,
      page: scriptValues.page,
      url: parsedUrl,
      baseUrl: scriptValues.baseUrl ?? parsedUrl,
      book: scriptValues.book,
      chapter: scriptValues.chapter,
      infoMap: scriptValues.infoMap,
      charset: inlineCharset ?? options.encodeCharset ?? options.charset ?? null,
      missingRunner: 'keep',
    });

    // 模板整体求值为空时保留原地址（Legado replaceKeyPageJs 的 if (url) 语义）
    targetUrl = rendered.text !== '' ? rendered.text : parsedUrl;
  }

  const inlineJs = readOptionJs(inline);

  if (inlineJs && options.runScript) {
    try {
      const result = await options.runScript(inlineJs, optionScriptValues(targetUrl));
      const text = result === null || result === undefined ? '' : String(result).trim();

      if (looksLikeUrl(text)) {
        targetUrl = resolveUrl(parsedUrl, text) || targetUrl;
      }
    } catch {
      // js 选项执行失败时保留原地址
    }
  }

  const inlineMethod = readOptionMethod(inline);
  const method: 'GET' | 'POST' | 'HEAD' = options.method ?? inlineMethod ?? 'GET';
  // escape 只用于查询串/表单编码，响应解码沿用显式声明的真实字符集
  const encodeCharset = inlineCharset ?? options.encodeCharset ?? options.charset;
  const decodeCharset = isEscapeCharset(inlineCharset)
    ? options.charset
    : (inlineCharset ?? options.charset);
  const charset = isEscapeCharset(decodeCharset) ? undefined : decodeCharset;
  const optionHeaders = readOptionHeaders(inline);
  // proxy 是连接代理地址，不是普通 HTTP 请求头：先从原始头中提取用于互斥校验，
  // 再按与解释器一致的规则合并（清洗头名、丢弃 proxy，URL 选项 headers 覆盖传入 headers）
  const headerProxy = readProxyHeader(optionHeaders) ?? readProxyHeader(options.headers);
  let headers: Record<string, string> = {};

  [options.headers, optionHeaders].forEach((map) => {
    if (!map) {
      return;
    }

    Object.entries(map).forEach(([name, value]) => {
      mergeSourceHeader(headers, name, value);
    });
  });
  let body = options.body !== undefined ? options.body : readOptionBody(inline);
  const escapeCharset = isEscapeCharset(encodeCharset);

  if (escapeCharset && method !== 'POST') {
    targetUrl = encodeEscapeQuery(targetUrl);
  }

  // 统一 POST 正文编码与默认 Content-Type，与脚本请求（interpreter）保持完全一致
  body = normalizePostBody({
    method,
    body,
    headers,
    charset: encodeCharset,
  });

  if (options.applyCookies) {
    headers = options.applyCookies(headers, targetUrl);
  }

  const requestedRetry = options.retry ?? readOptionRetry(inline, method);
  const retry = Number.isFinite(requestedRetry)
    ? Math.min(MAX_OPTION_RETRY, Math.max(0, Math.floor(requestedRetry)))
    : 0;
  const responseType = options.responseType ?? readOptionType(inline) ?? undefined;
  const bodyJs = options.bodyJs ?? readOptionBodyJs(inline) ?? undefined;
  const webView = (options.webView ?? isWebViewEnabled(inline.webView)) && !responseType;
  const webViewDelayMs = options.webViewDelayMs ?? parseWebViewDelay(inline.webViewDelayTime);
  const inlineWebJs = typeof inline.webJs === 'string' ? inline.webJs.trim() : '';
  const optionWebViewJs = options.webViewJs?.trim() ?? '';
  // 对齐 Android AnalyzeUrl：URL 选项 webJs 优先于调用方传入的规则脚本（ruleContent.webJs）
  const webViewJs = inlineWebJs || optionWebViewJs || undefined;
  const sourceRegex = options.sourceRegex?.trim() || undefined;
  const followRedirects = options.followRedirects ?? readOptionFollowRedirects(inline) ?? undefined;
  const timeoutMs = options.timeoutMs ?? readOptionTimeout(inline) ?? undefined;
  // URL 选项 timeout 同时派生出整体调用超时（max(60000, 2 × readTimeout)）
  const callTimeoutMs = timeoutMs === undefined ? undefined : derivedCallTimeoutMillis(timeoutMs);
  // 剩余 URL 选项：dnsIp（别名 resolveIp）/proxy/serverID/origin 只解析校验与携带。
  // RN 的 fetch 无法指定 DNS 与出站代理，这些字段不改变实际网络行为；显式传入优先于 URL 选项。
  const dnsIp = options.dnsIp ?? readOptionDnsIp(inline) ?? undefined;
  const proxy = options.proxy ?? readOptionProxy(inline) ?? headerProxy;
  validateDnsIpProxyCompatibility(proxy, dnsIp);

  if (dnsIp) {
    parseDnsIpAddresses(dnsIp);
  }

  const serverID = options.serverID ?? readOptionServerId(inline) ?? undefined;
  const origin = options.origin ?? readOptionOrigin(inline) ?? undefined;

  // 对齐 Legado AnalyzeUrl.getStrResponse：限速在重试循环之外只占一次额度，
  // 之后的 WebView 尝试与网络重试都不再重复扣减，避免一次逻辑请求消耗多个额度。
  await waitSourceAccess();

  const persistSetCookies = (url: string, setCookie?: string[]) => {
    if (options.onSetCookie && setCookie && setCookie.length > 0) {
      options.onSetCookie(url, setCookie);
    }
  };

  if (webView && hasSourceWebViewExecutor() && method === 'POST') {
    // 对齐 Legado executeStrRequest：POST 先发普通请求，followRedirects=false 且 3xx 时直接返回；
    // 否则把响应 URL 与 HTML 交给 WebView 渲染。
    const response = await requestText(targetUrl, {
      method,
      headers,
      body,
      timeoutMs,
      callTimeoutMs,
      charset,
      throwOnHttpError: false,
      followRedirects,
      dnsIp,
      proxy,
      serverID,
      origin,
      signal: options.signal,
    });

    if (shouldReturnRedirectBeforeWebView(followRedirects, response.status)) {
      persistSetCookies(response.url, response.setCookie);
      return {
        url: response.url,
        status: response.status,
        text: response.text,
        setCookie: response.setCookie,
      };
    }

    try {
      const result = await runSourceWebView({
        url: response.url,
        html: response.text,
        headers,
        js: webViewJs,
        sourceRegex,
        delayMs: webViewDelayMs,
        timeoutMs,
        signal: options.signal,
      });

      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      const setCookie = mergeSetCookies(response.setCookie, result.cookie);
      const finalUrl = result.url || response.url;
      persistSetCookies(finalUrl, setCookie);

      return {
        url: finalUrl,
        status: 200,
        text: result.body,
        setCookie,
      };
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') {
        throw error;
      }

      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      // WebView 不可用时回退已经拿到的普通 POST 响应
    }

    let text = response.text;
    const contentType = readHeaderValue(response.headers, 'content-type');
    const isXmlResponse = /^(?:application|text)\/\w*\+?xml/i.test(contentType);

    if (isXmlResponse && !/^\s*<\?xml/i.test(text)) {
      text = `<?xml version="1.0"?>${text}`;
    } else if (bodyJs && options.runScript) {
      const result = await options.runScript(bodyJs, optionScriptValues(text));
      text = result === null || result === undefined ? '' : String(result);
    }

    persistSetCookies(response.url, response.setCookie);

    if (response.status < 200 || response.status >= 300) {
      if (options.allowNon2xxResponse) {
        return {
          url: response.url,
          status: response.status,
          text,
          setCookie: response.setCookie,
        };
      }

      throw new AppError('NETWORK_ERROR', `请求失败：HTTP ${response.status}`);
    }

    return {
      url: response.url,
      status: response.status,
      text,
      setCookie: response.setCookie,
    };
  }

  if (webView && hasSourceWebViewExecutor()) {
    try {
      const result = await runSourceWebView({
        url: targetUrl,
        headers,
        js: webViewJs,
        sourceRegex,
        delayMs: webViewDelayMs,
        timeoutMs,
        signal: options.signal,
      });

      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      const setCookie = toSetCookieList(result.cookie);
      const finalUrl = result.url || targetUrl;
      persistSetCookies(finalUrl, setCookie);

      return {
        url: finalUrl,
        status: 200,
        text: result.body,
        setCookie,
      };
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') {
        throw error;
      }

      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      // 后台 WebView 不可用时退回普通请求
    }
  }

  // 对齐 Rust 默认 retry=2：总尝试次数 retry+1；HTTP 非 2xx 属于确定性失败，不重试。
  const attempts = retry + 1;
  let lastError: unknown = null;
  let settled: {
    url: string;
    status: number;
    text: string;
    setCookie: string[];
    contentType: string;
  } | null = null;

  // 重试只覆盖网络请求本身；XML 补声明与 bodyJs 响应后处理放在循环外，脚本异常不重试。
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      if (responseType) {
        const bytesResponse = await requestBytes(targetUrl, {
          method,
          headers,
          body,
          timeoutMs,
          callTimeoutMs,
          charset,
          throwOnHttpError: false,
          followRedirects,
          dnsIp,
          proxy,
          serverID,
          origin,
          maxBytes: options.maxBytes,
          signal: options.signal,
        });

        const setCookie = bytesResponse.setCookie ?? [];
        persistSetCookies(bytesResponse.url, setCookie);

        if (bytesResponse.status < 200 || bytesResponse.status >= 300) {
          if (options.allowNon2xxResponse) {
            return {
              url: bytesResponse.url,
              status: bytesResponse.status,
              text: bytesToHex(bytesResponse.bytes),
              setCookie,
            };
          }

          lastError = new AppError('NETWORK_ERROR', `请求失败：HTTP ${bytesResponse.status}`);
          break;
        }

        return {
          url: bytesResponse.url,
          status: bytesResponse.status,
          text: bytesToHex(bytesResponse.bytes),
          setCookie,
        };
      }

      const response = await requestText(targetUrl, {
        method,
        headers,
        body,
        timeoutMs,
        callTimeoutMs,
        charset,
        throwOnHttpError: false,
        followRedirects,
        dnsIp,
        proxy,
        serverID,
        origin,
        signal: options.signal,
      });

      persistSetCookies(response.url, response.setCookie);

      if ((response.status < 200 || response.status >= 300) && !options.allowNon2xxResponse) {
        lastError = new AppError('NETWORK_ERROR', `请求失败：HTTP ${response.status}`);
        break;
      }

      settled = {
        url: response.url,
        status: response.status,
        text: response.text,
        setCookie: response.setCookie,
        contentType: readHeaderValue(response.headers, 'content-type'),
      };
      break;
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') {
        throw error;
      }

      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      lastError = error;

      if (attempt < attempts - 1) {
        await waitForRetry(RETRY_DELAY_MS * (attempt + 1), options.signal);
      }
    }
  }

  if (!settled) {
    throw lastError instanceof Error ? lastError : new AppError('NETWORK_ERROR', '请求失败');
  }

  let text = settled.text;
  const isXmlResponse = /^(?:application|text)\/\w*\+?xml/i.test(settled.contentType);

  // 与 Legado AnalyzeUrl 一致：XML 补声明与 bodyJs 二选一
  if (isXmlResponse && !/^\s*<\?xml/i.test(text)) {
    text = `<?xml version="1.0"?>${text}`;
  } else if (bodyJs && options.runScript) {
    const result = await options.runScript(bodyJs, optionScriptValues(text));
    text = result === null || result === undefined ? '' : String(result);
  }

  return {
    url: settled.url,
    status: settled.status,
    text,
    setCookie: settled.setCookie,
  };
}
