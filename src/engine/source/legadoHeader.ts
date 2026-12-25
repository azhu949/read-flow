import type { LegadoScriptValues } from '@/engine/legado-js/types';
import { getNetworkSettings, resolveUserAgent } from '@/services/networkSettings';
import { logger } from '@/utils/logger';

import { compactCookieHeader, mergeCookieStrings } from '../legado-js/interpreter';
import { parseLooseJson } from '../legado-js/urlOptions';
import {
  parseScriptRule,
  scriptValueToText,
  type InlineSegmentValueTransform,
  type RuleScriptRunner,
} from '../rule/script';
import { mergeSourceHeader, parseSourceHeaders } from './legadoConfig';
import { hasUrlScriptSegments } from './urlRule';

/**
 * 书源请求头解析。
 *
 * Legado 的 header 既可以是 JSON 字符串，也可以是 @js: / <js> 脚本（含混在 JSON 文本里的
 * `<js>...</js>` 片段，按 JSON 字符串边界就地替换后再解析），脚本返回对象或 JSON 字符串后作为
 * 请求头使用。
 */

/** header 是否为脚本形态（整段脚本或混在 JSON 文本里的 `<js>` / `@result` 片段） */
export function isScriptHeader(headerText: string): boolean {
  return parseScriptRule(headerText) !== null || hasUrlScriptSegments(headerText);
}

/** 请求头 JSON 文本里的脚本片段：语义与 URL 片段脚本一致，`@js:` 吞掉后续整段 */
const HEADER_JS_SEGMENT_PATTERN = /<js>([\w\W]*?)<\/js>|@js:([\w\W]*)/gi;

interface JsonStringRange {
  start: number;
  end: number;
}

/** 收集 JSON 文本里字符串字面量的内容区间（不含两侧引号），用于按 JSON 字符串边界识别片段 */
function collectJsonStringRanges(text: string): JsonStringRange[] {
  const ranges: JsonStringRange[] = [];
  let index = 0;
  let stringStart = -1;

  while (index < text.length) {
    const char = text[index];

    if (stringStart < 0) {
      if (char === '"') {
        stringStart = index + 1;
      }

      index += 1;
      continue;
    }

    if (char === '\\') {
      index += 2;
      continue;
    }

    if (char === '"') {
      ranges.push({ start: stringStart, end: index });
      stringStart = -1;
    }

    index += 1;
  }

  return ranges;
}

function isInsideJsonString(ranges: readonly JsonStringRange[], position: number): boolean {
  return ranges.some((range) => position >= range.start && position < range.end);
}

/** 脚本结果写入 JSON 字符串前转义引号、反斜杠与控制字符 */
function escapeJsonStringContent(text: string): string {
  return JSON.stringify(text).slice(1, -1);
}

/**
 * JSON 文本内嵌脚本结果的位置转义器：位于字符串字面量内的结果按字符串内容转义，其它位置原样。
 * 请求头与发现页分类数组共用同一套字符串区间扫描规则。
 */
export function createJsonStringEscaper(text: string): InlineSegmentValueTransform {
  const ranges = collectJsonStringRanges(text);

  return (position, value) =>
    isInsideJsonString(ranges, position) ? escapeJsonStringContent(value) : value;
}

/**
 * 对 JSON 请求头文本里的 `<js>...</js>` / `@js:` 片段就地求值。
 *
 * 位于 JSON 字符串内的结果按字符串内容转义，位于字符串外的结果保持原样（可返回数字或对象）。
 * 不复用普通文本的内联拼接：请求头是 JSON，裸拼含引号或反斜杠的结果会破坏结构并静默回退静态头。
 */
async function evaluateHeaderInlineScripts(
  headerText: string,
  runner: RuleScriptRunner,
  values: LegadoScriptValues,
): Promise<{ text: string; matched: boolean }> {
  const pattern = new RegExp(HEADER_JS_SEGMENT_PATTERN.source, 'gi');
  const stringRanges = collectJsonStringRanges(headerText);
  let match = pattern.exec(headerText);

  if (!match) {
    return { text: headerText, matched: false };
  }

  let result = '';
  let start = 0;

  while (match) {
    if (match.index > start) {
      result += headerText.slice(start, match.index);
    }

    const code = match[2] ?? match[1] ?? '';
    const evaluated = scriptValueToText(await runner(code, { ...values, result }));
    result += isInsideJsonString(stringRanges, match.index)
      ? escapeJsonStringContent(evaluated)
      : evaluated;
    start = match.index + match[0].length;
    match = pattern.exec(headerText);
  }

  if (headerText.length > start) {
    result += headerText.slice(start);
  }

  return { text: result, matched: true };
}

function isHeaderObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 解析书源请求头。
 *
 * 非脚本形态直接返回已解析的静态请求头；整段脚本形态交给书源脚本执行器求值（保留脚本返回
 * 对象/JSON 字符串的语义）；`<js>...</js>` 片段形态按 JSON 字符串边界转义求值后再解析 JSON。
 * 没有执行器或脚本没有有效返回值时保留静态请求头（通常为空对象）。
 */
export async function resolveSourceHeaders(
  headerText: string,
  staticHeaders: Record<string, string>,
  runner: RuleScriptRunner | undefined,
  values: LegadoScriptValues = {},
): Promise<Record<string, string>> {
  const script = parseScriptRule(headerText);
  // 请求头脚本可以读取字段上下文，但它的 java.setContent 只影响请求头求值。
  const headerValues = values.ruleContent
    ? { ...values, ruleContent: { ...values.ruleContent } }
    : values;

  if (script) {
    if (!runner) {
      return withDefaultUserAgent(staticHeaders);
    }

    const result = await runner(script.code, headerValues);
    const parsed = typeof result === 'string' ? parseLooseJson(result) : result;

    if (!isHeaderObject(parsed)) {
      if (typeof result === 'string' && result.trim()) {
        logger.warn('[legadoHeader] 请求头脚本结果不是合法 JSON 对象，已回退静态请求头');
      }

      return withDefaultUserAgent(staticHeaders);
    }

    return withDefaultUserAgent(mergeScriptedHeaders(staticHeaders, parseSourceHeaders(parsed)));
  }

  if (runner && hasUrlScriptSegments(headerText)) {
    const resolved = await evaluateHeaderInlineScripts(headerText, runner, headerValues);

    if (resolved.matched) {
      const parsed = parseLooseJson(resolved.text);

      if (!isHeaderObject(parsed)) {
        logger.warn('[legadoHeader] 请求头内嵌脚本结果不是合法 JSON 对象，已回退静态请求头');
        return withDefaultUserAgent(staticHeaders);
      }

      return withDefaultUserAgent(mergeScriptedHeaders(staticHeaders, parseSourceHeaders(parsed)));
    }
  }

  return withDefaultUserAgent(staticHeaders);
}

/** 脚本返回的头覆盖静态头：同名不区分大小写，非法头名与 proxy 在合并时丢弃 */
function mergeScriptedHeaders(
  staticHeaders: Record<string, string>,
  scripted: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = { ...staticHeaders };

  Object.entries(scripted).forEach(([name, value]) => {
    mergeSourceHeader(merged, name, value);
  });

  return merged;
}

/** 无 User-Agent 时补网络设置中的默认 UA（与请求层 client 的兜底一致） */
export function withDefaultUserAgent(headers: Record<string, string>): Record<string, string> {
  const result = { ...headers };
  const hasUserAgent = Object.keys(result).some((key) => key.toLowerCase() === 'user-agent');

  if (!hasUserAgent) {
    result['User-Agent'] = resolveUserAgent(getNetworkSettings());
  }

  return result;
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
