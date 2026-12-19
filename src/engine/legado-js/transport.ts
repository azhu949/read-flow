import { AppError } from '@/utils/errors';

import { requestText } from '../network/client';
import {
  hasSourceWebViewExecutor,
  isWebViewEnabled,
  parseWebViewDelay,
  runSourceWebView,
} from '../network/webView';

import { decodeDataUrlPayload, splitUrlOptions } from './interpreter';
import type { LegadoHttpSender } from './types';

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

function readOptionHeaders(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const headers: Record<string, string> = {};

  Object.entries(value as Record<string, unknown>).forEach(([name, item]) => {
    if (item !== undefined && item !== null) {
      headers[name] = String(item);
    }
  });

  return headers;
}

/**
 * 把书源脚本里的网络请求交给应用统一网络层。
 *
 * 这里不受浏览器同源策略限制，可以按书源要求设置 Cookie、
 * Content-Type 等任意请求头，与 Legado 的 java.ajax 行为一致：
 * 4xx/5xx 也把响应体交给脚本判断，不当作网络异常。
 * 规则声明 webView 时先走后台 WebView 渲染，取不到执行器再退回普通请求。
 */
export const fetchHttpSender: LegadoHttpSender = async (request, options) => {
  if (request.webView && hasSourceWebViewExecutor()) {
    const signal = options?.signal;

    try {
      const result = await runSourceWebView({
        url: request.url,
        headers: request.headers,
        js: request.webViewJs,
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
    charset: request.charset,
    throwOnHttpError: false,
    signal: options?.signal,
  });

  return {
    url: response.url,
    status: response.status,
    text: response.text,
    setCookie: response.setCookie,
    headers: response.headers,
  };
};

export interface SourceContentResponse {
  url: string;
  status: number;
  text: string;
  setCookie: string[];
}

/**
 * 请求规则地址。
 *
 * data: 伪地址不发起网络请求，直接把内容按 Legado 的约定
 * 转成十六进制字符串交给后续脚本（脚本里用 hexDecodeToString 还原）。
 *
 * 地址可以带选项 JSON（,{...}），这里统一解析其中的 method / headers / body /
 * charset / webView / webViewDelayTime / webJs；显式传入的 options 优先。
 */
export async function requestSourceContent(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'HEAD';
    headers?: Record<string, string>;
    body?: string | null;
    charset?: string;
    webView?: boolean;
    webViewDelayMs?: number;
    webViewJs?: string;
    signal?: AbortSignal;
  } = {},
): Promise<SourceContentResponse> {
  const dataPayload = decodeDataUrlPayload(url);

  if (dataPayload !== null) {
    return { url, status: 200, text: dataPayload, setCookie: [] };
  }

  const { url: targetUrl, options: inline } = splitUrlOptions(url);
  const inlineMethod = typeof inline.method === 'string' ? inline.method.toUpperCase() : '';
  const method: 'GET' | 'POST' | 'HEAD' =
    options.method ?? (inlineMethod === 'POST' ? 'POST' : inlineMethod === 'HEAD' ? 'HEAD' : 'GET');
  const inlineCharset =
    typeof inline.charset === 'string' &&
    inline.charset.trim() &&
    inline.charset.trim().toLowerCase() !== 'escape'
      ? inline.charset.trim()
      : undefined;
  const headers = { ...readOptionHeaders(inline.headers), ...(options.headers ?? {}) };
  const body =
    options.body !== undefined
      ? options.body
      : inline.body === undefined || inline.body === null
        ? null
        : typeof inline.body === 'string'
          ? inline.body
          : JSON.stringify(inline.body);
  const charset = inlineCharset ?? options.charset;
  const webView = (options.webView ?? isWebViewEnabled(inline.webView)) && method === 'GET';
  const webViewDelayMs = options.webViewDelayMs ?? parseWebViewDelay(inline.webViewDelayTime);
  const inlineWebJs = typeof inline.webJs === 'string' ? inline.webJs.trim() : '';
  const webViewJs = options.webViewJs ?? (inlineWebJs || undefined);

  if (webView && hasSourceWebViewExecutor()) {
    try {
      const result = await runSourceWebView({
        url: targetUrl,
        headers,
        js: webViewJs,
        delayMs: webViewDelayMs,
        signal: options.signal,
      });

      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      return {
        url: result.url || targetUrl,
        status: 200,
        text: result.body,
        setCookie: toSetCookieList(result.cookie),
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

  const response = await requestText(targetUrl, {
    method,
    headers,
    body,
    charset,
    signal: options.signal,
  });

  return {
    url: response.url,
    status: response.status,
    text: response.text,
    setCookie: response.setCookie,
  };
}
