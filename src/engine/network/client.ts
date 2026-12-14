import { decodeTextFile } from '@/features/local-books/txt/decoding';
import { AppError, getErrorMessage } from '@/utils/errors';

/**
 * 书源网络请求。
 *
 * 响应先读成字节，再走与本地 TXT 相同的解码流程，
 * 这样 GBK / GB18030 编码的老站点也能正确解析。
 */

export interface SourceRequestOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string | null;
  timeoutMs?: number;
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
}

export interface SourceResponse {
  url: string;
  status: number;
  text: string;
  /** 响应下发的 Set-Cookie，用于还原 Legado 的 CookieJar 行为 */
  setCookie: string[];
}

const DEFAULT_TIMEOUT_MS = 15000;

const DEFAULT_HEADERS: Record<string, string> = {
  // 与安卓 Legado 的 WebView UA 一致：部分书源站点按 UA 区分客户端平台，
  // 发 iPhone UA 会被当成 iOS 阅读器，走的校验分支与安卓不同。
  'User-Agent':
    'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh-Hans;q=0.9,en;q=0.8',
};

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const target = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === target);
}

export async function requestText(
  url: string,
  options: SourceRequestOptions = {},
): Promise<SourceResponse> {
  const method = options.method === 'POST' ? 'POST' : 'GET';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const headers: Record<string, string> = { ...DEFAULT_HEADERS, ...options.headers };

  if (method === 'POST' && !hasHeader(headers, 'content-type')) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method,
      headers,
      body: method === 'POST' ? (options.body ?? '') : undefined,
      signal: controller.signal,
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

    const buffer = await response.arrayBuffer();

    if (options.maxBytes && buffer.byteLength > options.maxBytes) {
      throw new AppError(
        'NETWORK_ERROR',
        `返回内容过大（超过 ${Math.round(options.maxBytes / 1024)}KB）`,
      );
    }

    const decoded = decodeTextFile(new Uint8Array(buffer));
    const setCookieHeader = response.headers.get('set-cookie');

    return {
      url: response.url || url,
      status: response.status,
      text: decoded.text,
      setCookie: setCookieHeader ? [setCookieHeader] : [],
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    if (error instanceof Error && error.name === 'AbortError') {
      throw new AppError('NETWORK_ERROR', `请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
    }

    throw new AppError('NETWORK_ERROR', `请求失败：${getErrorMessage(error)}`, error);
  } finally {
    clearTimeout(timer);
  }
}
