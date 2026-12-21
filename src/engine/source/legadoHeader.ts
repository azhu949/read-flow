import type { LegadoScriptValues } from '@/engine/legado-js/types';

import { compactCookieHeader, mergeCookieStrings } from '../legado-js/interpreter';
import { parseScriptRule, type RuleScriptRunner } from '../rule/script';
import { parseSourceHeaders } from './legadoConfig';

/**
 * 书源请求头解析。
 *
 * Legado 的 header 既可以是 JSON 字符串，也可以是 @js: / <js> 脚本，
 * 脚本返回对象或 JSON 字符串后作为请求头使用。
 */

/** header 是否为脚本形态 */
export function isScriptHeader(headerText: string): boolean {
  return parseScriptRule(headerText) !== null;
}

/**
 * 解析书源请求头。
 *
 * 非脚本形态直接返回已解析的静态请求头；脚本形态交给书源脚本执行器求值，
 * 没有执行器或脚本没有有效返回值时保留静态请求头（通常为空对象）。
 */
export async function resolveSourceHeaders(
  headerText: string,
  staticHeaders: Record<string, string>,
  runner: RuleScriptRunner | undefined,
  values: LegadoScriptValues = {},
): Promise<Record<string, string>> {
  const script = parseScriptRule(headerText);

  if (!script || !runner) {
    return staticHeaders;
  }

  const result = await runner(script.code, values);
  const scripted = parseSourceHeaders(result);

  return { ...staticHeaders, ...scripted };
}

/**
 * 把书源会话 Cookie 合并进请求头。
 *
 * 与 java.ajax 一致：会话 Cookie 作为基础，header 里显式写的 Cookie 优先，
 * 合并后去掉值为空的字段（避免 `deviceId=` 这类空值被服务端判成设备不匹配）。
 * 没有会话或无 Cookie 时返回浅拷贝，避免下游就地修改污染书源配置里的请求头。
 */
export function withSessionCookies(
  headers: Record<string, string>,
  cookieFor: ((url: string) => string) | undefined,
  url: string,
): Record<string, string> {
  const sessionCookie = cookieFor?.(url)?.trim() ?? '';

  if (!sessionCookie) {
    return { ...headers };
  }

  const headerKey = Object.keys(headers).find((key) => key.toLowerCase() === 'cookie');
  const merged = compactCookieHeader(
    headerKey ? mergeCookieStrings(sessionCookie, headers[headerKey] ?? '') : sessionCookie,
  );

  if (!merged) {
    const next = { ...headers };

    if (headerKey) {
      delete next[headerKey];
    }

    return next;
  }

  return { ...headers, [headerKey ?? 'Cookie']: merged };
}
