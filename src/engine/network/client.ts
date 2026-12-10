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
}

export interface SourceResponse {
  url: string;
  status: number;
  text: string;
}

const DEFAULT_TIMEOUT_MS = 15000;

const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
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

    if (!response.ok) {
      throw new AppError('NETWORK_ERROR', `请求失败：HTTP ${response.status}`);
    }

    const buffer = await response.arrayBuffer();
    const decoded = decodeTextFile(new Uint8Array(buffer));

    return {
      url: response.url || url,
      status: response.status,
      text: decoded.text,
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
