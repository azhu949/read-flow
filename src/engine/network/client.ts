import { fetch as expoFetch } from 'expo/fetch';

import { withoutProxyHeader } from '@/engine/legado-js/urlOptions';
import { decodeResponseText } from '@/engine/network/charset';
import { loadNetworkSettings, resolveUserAgent } from '@/services/networkSettings';
import { AppError, getErrorMessage } from '@/utils/errors';

import { requestNativeSource } from './nativeSourceNetwork';

/**
 * 书源网络请求。
 *
 * 响应先读成字节，再按显式 charset、响应头、BOM、HTML meta 与字节内容识别编码，
 * 这样 GBK / GB18030 / Big5 编码的老站点也能正确解析。
 */

export interface SourceRequestOptions {
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: string | null;
  /** 单次读取超时（毫秒）：请求头与响应体读取各自计时，沿用既有 timeoutMs 语义 */
  timeoutMs?: number;
  /** 整体调用超时（毫秒）：AbortController + 定时器覆盖请求与读取全过程 */
  callTimeoutMs?: number;
  /**
   * 非 2xx 响应是否当作错误抛出。
   *
   * 规则解析页需要明确的失败信号，默认抛出；书源脚本里的 java.ajax
   * 与 Legado 的 OkHttp 行为一致，4xx/5xx 仍把响应体交给脚本判断。
   */
  throwOnHttpError?: boolean;
  /**
   * 响应体字节上限。
   *
   * 导入规则文件这类场景不需要超大响应：先看 content-length，超限直接拒绝；
   * 没有 content-length 时在读取字节后再检查一次。
   */
  maxBytes?: number;
  /** 外部取消信号，用于停止批量下载等长任务 */
  signal?: AbortSignal;
  /** 书源规则选项或书源配置声明的字符集，不传时自动识别 */
  charset?: string;
  /**
   * 是否跟随 HTTP 重定向，对齐 Legado URL 选项 followRedirects。
   * false 时交给底层 fetch 的 manual 模式，响应保留 3xx 状态码。
   */
  followRedirects?: boolean;
  /**
   * 规则 URL 选项 dnsIp（别名 resolveIp）：自定义域名解析 IP 列表。
   *
   * iOS 原生模块会按地址建立连接并保留原始 Host 与 TLS SNI；其他平台沿用系统解析。
   */
  dnsIp?: string;
  /** 出站代理地址（URL 选项或请求头 proxy）；iOS 原生模块通过 URLSession 配置代理 */
  proxy?: string;
  /** 规则 URL 选项 serverID：只透传携带，不改变网络行为 */
  serverID?: number;
  /** 规则 URL 选项 origin：只透传携带，不改变网络行为 */
  origin?: string;
}

export interface SourceResponseHeaders {
  /** 单值读法保留同名头的最后一项，兼容字符集识别与已有调用方。 */
  headers?: Record<string, string>;
  /** 平台可取得的响应头行，按返回顺序保留重复字段。 */
  headerEntries?: [string, string][];
}

export interface SourceResponse extends SourceResponseHeaders {
  url: string;
  status: number;
  text: string;
  /** 响应下发的 Set-Cookie，用于还原 Legado 的 CookieJar 行为 */
  setCookie: string[];
}

export interface SourceBytesResponse extends SourceResponseHeaders {
  url: string;
  status: number;
  bytes: Uint8Array;
  contentType: string | null;
  /** 响应下发的 Set-Cookie */
  setCookie?: string[];
}

interface SourceRawResponse extends SourceBytesResponse {
  setCookie: string[];
  headers: Record<string, string>;
  headerEntries: [string, string][];
}

/** iOS 可能把多条 Set-Cookie 折成一行。只在引号外、后接新 cookie 名时切分，保留 Expires 中的逗号。 */
function splitSetCookieHeader(value: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quoted = false;
  const boundary = /,\s*(?=[!#$%&'*+.^_`|~\w-]+\s*=)/y;

  for (let i = 0; i < value.length; i += 1) {
    if (quoted && value[i] === '\\') {
      i += 1;
    } else if (value[i] === '"') {
      quoted = !quoted;
    } else if (!quoted && value[i] === ',') {
      boundary.lastIndex = i;
      if (boundary.test(value)) {
        parts.push(value.slice(start, i).trim());
        start = boundary.lastIndex;
      }
    }
  }

  parts.push(value.slice(start).trim());
  return parts.filter(Boolean);
}

function readResponseHeaders(
  response: Response & { _rawHeaders?: [string, string][] },
): Pick<SourceRawResponse, 'headers' | 'headerEntries' | 'setCookie'> {
  const source = response.headers as Headers & {
    raw?: () => Record<string, string[]>;
    getSetCookie?: () => string[];
  };
  const headerEntries: [string, string][] = [];
  const setCookie: string[] = [];
  const append = (key: string, value: string) => {
    const name = key.toLowerCase();
    if (name === 'set-cookie') {
      for (const cookie of splitSetCookieHeader(value)) {
        setCookie.push(cookie);
        headerEntries.push([name, cookie]);
      }
    } else {
      // 普通头的逗号可能就是字段内容，不能据此猜测原始行数。
      headerEntries.push([name, value]);
    }
  };

  const raw = response._rawHeaders;
  if (raw?.length) {
    // Expo FetchResponse.headers 会重建 Headers，优先使用原始键值对。
    raw.forEach(([key, value]) => append(key, value));
  } else if (source.raw) {
    Object.entries(source.raw()).forEach(([key, values]) => {
      values.forEach((value) => append(key, value));
    });
  } else {
    const cookies = source.getSetCookie?.() ?? [];
    source.forEach((value, key) => {
      if (key.toLowerCase() !== 'set-cookie' || !cookies.length) {
        append(key, value);
      }
    });
    cookies.forEach((value) => append('set-cookie', value));
  }

  if (!setCookie.length) {
    const combined = source.get('set-cookie');
    if (combined) {
      append('set-cookie', combined);
    }
  }

  return { headers: Object.fromEntries(headerEntries), headerEntries, setCookie };
}

/** UA 与超时由「网络设置」决定，这里只放与站点无关的默认请求头 */
const DEFAULT_HEADERS: Record<string, string> = {
  Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh-Hans;q=0.9,en;q=0.8',
};

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const target = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === target);
}

/**
 * 收敛 UA 头。
 *
 * 请求头名大小写不敏感，但 JS 对象键区分大小写：书源常直接把浏览器的
 * `user-agent` 复制进 header，整表展开后会与全局 `User-Agent` 并存，
 * fetch 在原生层把两者拼成 "全局 UA, 书源 UA" 一条头，书源 UA 反而不优先。
 * 这里按不区分大小写把 UA 收敛到 `User-Agent`，并删除其余写法。
 */
function normalizeUserAgentHeader(headers: Record<string, string>): void {
  Object.keys(headers).forEach((key) => {
    if (key === 'User-Agent' || key.toLowerCase() !== 'user-agent') {
      return;
    }

    // 后出现的写法覆盖先出现的，与对象展开的覆盖顺序一致
    headers['User-Agent'] = headers[key];
    delete headers[key];
  });
}

async function requestSource(
  url: string,
  options: SourceRequestOptions = {},
): Promise<SourceRawResponse> {
  const settings = await loadNetworkSettings();
  const method = options.method === 'POST' ? 'POST' : options.method === 'HEAD' ? 'HEAD' : 'GET';

  // 书源规则或调用方显式给出的超时优先，其余走「网络设置」里的全局值
  const timeoutMs = options.timeoutMs ?? settings.requestTimeoutSeconds * 1000;
  // 未显式提供整体调用超时时沿用读取超时，保持既有调用方行为不变
  const callTimeoutMs = options.callTimeoutMs ?? timeoutMs;

  // 全局 UA 只作默认值：书源自己写的 User-Agent 仍然生效（部分站点按 UA 区分客户端平台）
  const headers: Record<string, string> = {
    ...DEFAULT_HEADERS,
    'User-Agent': resolveUserAgent(settings),
    ...withoutProxyHeader(options.headers ?? {}),
  };

  normalizeUserAgentHeader(headers);

  if (method === 'POST' && !hasHeader(headers, 'content-type')) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }

  // 只有带 dnsIp / proxy 的 iOS 请求切到原生路径。普通请求继续沿用 fetch，
  // 这样不会改变现有的连接池、编码和跨平台行为。Expo Go 没有本地模块时保留 fetch 回退，
  // 由正式 iOS 构建提供 ReadFlowNetwork 模块来实际启用指定 IP 与代理。
  const useNativeNetwork = Boolean(options.dnsIp?.trim() || options.proxy?.trim());

  if (useNativeNetwork) {
    try {
      const nativeResponse = await requestNativeSource(url, {
        ...options,
        method,
        headers,
        timeoutMs,
        callTimeoutMs,
      });

      if (nativeResponse) {
        if (!nativeResponse.status || nativeResponse.status < 200 || nativeResponse.status >= 300) {
          if (options.throwOnHttpError !== false) {
            throw new AppError('NETWORK_ERROR', `请求失败：HTTP ${nativeResponse.status}`);
          }
        }

        if (options.maxBytes && nativeResponse.bytes.byteLength > options.maxBytes) {
          throw new AppError(
            'NETWORK_ERROR',
            `返回内容过大（超过 ${Math.round(options.maxBytes / 1024)}KB）`,
          );
        }

        return nativeResponse;
      }
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }

      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '请求已取消', error);
      }

      throw new AppError('NETWORK_ERROR', `请求失败：${getErrorMessage(error)}`, error);
    }
  }

  const controller = new AbortController();
  let timeoutReason: 'read' | 'call' | null = null;
  let readTimer: ReturnType<typeof setTimeout> | null = null;
  const clearReadTimer = () => {
    if (readTimer !== null) {
      clearTimeout(readTimer);
      readTimer = null;
    }
  };
  // 单次读取超时：发起请求与读取响应体各自重新计时（对应 OkHttp readTimeout）
  const armReadTimer = () => {
    clearReadTimer();
    readTimer = setTimeout(() => {
      timeoutReason = timeoutReason ?? 'read';
      controller.abort();
    }, timeoutMs);
  };
  // 整体调用超时：覆盖建连、等待响应与读取响应体全过程（对应 OkHttp callTimeout）
  const callTimer = setTimeout(() => {
    timeoutReason = timeoutReason ?? 'call';
    controller.abort();
  }, callTimeoutMs);
  armReadTimer();
  const externalSignal = options.signal;
  let cancelled = false;
  const abortFromExternal = () => {
    cancelled = true;
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      cancelled = true;
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', abortFromExternal);
    }
  }

  try {
    // followRedirects=false 需要底层 fetch 支持 redirect: 'manual'，RN 自带 whatwg-fetch 会忽略该选项
    const fetchImpl: typeof fetch =
      options.followRedirects === false ? (expoFetch as unknown as typeof fetch) : fetch;
    const response = await fetchImpl(url, {
      method,
      headers,
      body: method === 'POST' ? (options.body ?? '') : undefined,
      signal: controller.signal,
      redirect: options.followRedirects === false ? 'manual' : 'follow',
    });

    if (!response.ok && options.throwOnHttpError !== false) {
      throw new AppError('NETWORK_ERROR', `请求失败：HTTP ${response.status}`);
    }

    if (options.maxBytes) {
      const declared = Number(response.headers.get('content-length') ?? '');

      if (Number.isFinite(declared) && declared > options.maxBytes) {
        throw new AppError(
          'NETWORK_ERROR',
          `返回内容过大（超过 ${Math.round(options.maxBytes / 1024)}KB）`,
        );
      }
    }

    // 响应头到达后为响应体读取重新开始一次读取计时
    armReadTimer();
    const buffer = await response.arrayBuffer();

    if (options.maxBytes && buffer.byteLength > options.maxBytes) {
      throw new AppError(
        'NETWORK_ERROR',
        `返回内容过大（超过 ${Math.round(options.maxBytes / 1024)}KB）`,
      );
    }

    const bytes = new Uint8Array(buffer);
    const responseHeaders = readResponseHeaders(response);

    return {
      url: response.url || url,
      status: response.status,
      bytes,
      contentType: response.headers.get('content-type'),
      ...responseHeaders,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    if (
      timeoutReason !== null ||
      cancelled ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      if (cancelled) {
        throw new AppError('CANCELLED', '请求已取消', error);
      }

      if (timeoutReason === 'call') {
        throw new AppError(
          'NETWORK_ERROR',
          `请求超时（整体超过 ${Math.round(callTimeoutMs / 1000)} 秒）`,
        );
      }

      throw new AppError('NETWORK_ERROR', `请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
    }

    throw new AppError('NETWORK_ERROR', `请求失败：${getErrorMessage(error)}`, error);
  } finally {
    clearTimeout(callTimer);
    clearReadTimer();
    externalSignal?.removeEventListener('abort', abortFromExternal);
  }
}

export async function requestText(
  url: string,
  options: SourceRequestOptions = {},
): Promise<SourceResponse> {
  const response = await requestSource(url, options);
  // 204 和空响应没有可解码内容，不能按文件导入的空内容规则报错
  const decoded =
    response.bytes.byteLength === 0
      ? null
      : decodeResponseText(response.bytes, {
          charset: options.charset,
          contentType: response.contentType,
          headers: response.headers,
        });

  return {
    url: response.url,
    status: response.status,
    text: decoded?.text ?? '',
    setCookie: response.setCookie,
    headers: response.headers,
    headerEntries: response.headerEntries,
  };
}

/** 请求二进制资源（如正文图片），返回原始字节与 Content-Type */
export async function requestBytes(
  url: string,
  options: SourceRequestOptions = {},
): Promise<SourceBytesResponse> {
  return requestSource(url, options);
}
