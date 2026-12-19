import type { LegadoScriptValues } from '@/engine/legado-js/types';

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
