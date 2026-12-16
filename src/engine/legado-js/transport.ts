import { requestText } from '../network/client';

import { decodeDataUrlPayload } from './interpreter';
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

/**
 * 把书源脚本里的网络请求交给应用统一网络层。
 *
 * 这里不受浏览器同源策略限制，可以按书源要求设置 Cookie、
 * Content-Type 等任意请求头，与 Legado 的 java.ajax 行为一致：
 * 4xx/5xx 也把响应体交给脚本判断，不当作网络异常。
 */
export const fetchHttpSender: LegadoHttpSender = async (request) => {
  const response = await requestText(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    throwOnHttpError: false,
  });

  return {
    url: response.url,
    status: response.status,
    text: response.text,
    setCookie: response.setCookie,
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
 */
export async function requestSourceContent(
  url: string,
  options: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string | null;
    signal?: AbortSignal;
  } = {},
): Promise<SourceContentResponse> {
  const dataPayload = decodeDataUrlPayload(url);

  if (dataPayload !== null) {
    return { url, status: 200, text: dataPayload, setCookie: [] };
  }

  const response = await requestText(url, options);

  return {
    url: response.url,
    status: response.status,
    text: response.text,
    setCookie: response.setCookie,
  };
}
