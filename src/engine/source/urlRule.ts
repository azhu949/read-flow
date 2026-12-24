import type { LegadoScriptValues } from '@/engine/legado-js/types';
import {
  evaluateInlineScriptSegments,
  evaluateUrlScriptSegments,
  type InlineSegmentValueTransform,
  type RuleScriptRunner,
  type UrlScriptSegmentsResult,
} from '../rule/script';

/**
 * URL 规则片段脚本的统一入口（缺口 93）。
 *
 * 对齐 Legado `AnalyzeUrl.analyzeJs`：URL、请求头、发现页地址、RSS 地址里的
 * `<js>...</js>` 与 `@js:` 片段先求值，前后的普通片段用 `@result` 替换后覆盖当前结果。
 * 规则里没有脚本片段时原样返回，不调用脚本执行器。
 */

/** URL 规则里的 JS 片段匹配：`<js>...</js>` 与 `@js:`（大小写不敏感，`@js:` 吞掉后续整段） */
const URL_JS_SEGMENT_PATTERN = /<js>[\w\W]*?<\/js>|@js:[\w\W]*/i;

export interface ResolveUrlRuleOptions {
  /** 规则脚本执行器；规则不含脚本片段时不会被调用，没有执行器时视为无脚本 */
  runner?: RuleScriptRunner;
  /** 脚本绑定值（baseUrl / page / key 等）；每次片段求值会补上当前结果 `result` */
  values?: LegadoScriptValues;
  /**
   * 片段求值语义：url 为默认的 `@result` 覆盖（Legado AnalyzeUrl.analyzeJs），
   * inline 为按出现位置就地替换（JSON 请求头、发现页分类等非 URL 文本）。
   */
  mode?: 'url' | 'inline';
  /**
   * inline 模式下片段结果的按位置改写：用于 JSON 文本按字符串字面量边界转义脚本结果，
   * 避免结果里的引号或换行破坏 JSON 结构
   */
  transform?: InlineSegmentValueTransform;
}

/** 规则文本里是否包含 URL 片段脚本 */
export function hasUrlScriptSegments(rule: string): boolean {
  return URL_JS_SEGMENT_PATTERN.test(rule);
}

/**
 * 求值 URL 规则里的脚本片段。
 *
 * 无脚本片段或缺少执行器时原样返回 `{ text, matched: false }`。
 */
export async function resolveUrlRule(
  rule: string,
  options: ResolveUrlRuleOptions = {},
): Promise<UrlScriptSegmentsResult> {
  if (!options.runner || !hasUrlScriptSegments(rule)) {
    return { text: rule, matched: false };
  }

  const runner = options.runner;
  const values = options.values ?? {};
  const evaluate = (code: string, current: string) => runner(code, { ...values, result: current });

  if (options.mode === 'inline') {
    return evaluateInlineScriptSegments(rule, evaluate, options.transform);
  }

  return evaluateUrlScriptSegments(rule, evaluate);
}
