import { AppError } from '@/utils/errors';

import type { LegadoScriptValues } from '@/engine/legado-js/types';
import { textOf, parseHtml } from './html';
import { jsonValueToText, queryJsonPath } from './jsonpath';
import {
  applyCleanRules,
  extractField,
  parseRuleJson,
  selectItems,
  splitCleanRule,
  type RuleItem,
} from './index';

/**
 * 异步规则求值。
 *
 * Legado 书源的字段规则可能是 <js>、@js: 或 {{表达式}}，
 * 这些规则需要交给脚本内核执行；纯选择器规则仍然走同步实现。
 */

export type RuleScriptRunner = (code: string, values: LegadoScriptValues) => Promise<unknown>;

export interface RuleEvaluationContext {
  runner: RuleScriptRunner;
  values?: LegadoScriptValues;
  baseUrl?: string;
}

export interface ParsedScriptRule {
  code: string;
  /** 脚本结果之后继续应用的规则，例如 </js>$.data */
  rest: string;
}

const JS_OPEN = '<js>';
const JS_CLOSE = '</js>';

export function scriptValueToText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  if (value === null || value === undefined) {
    return '';
  }

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function isScriptRule(rule: string): boolean {
  const trimmed = rule.trim();
  return trimmed.includes(JS_OPEN) || trimmed.startsWith('@js:') || trimmed.includes('{{');
}

export function parseScriptRule(rule: string): ParsedScriptRule | null {
  const trimmed = rule.trim();

  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith('@js:')) {
    const body = trimmed.slice(4);
    const start = body.indexOf(JS_OPEN);

    if (start >= 0) {
      return parseJsBlock(body.slice(start));
    }

    return { code: body, rest: '' };
  }

  const start = trimmed.indexOf(JS_OPEN);

  if (start >= 0) {
    return parseJsBlock(trimmed.slice(start));
  }

  return null;
}

function parseJsBlock(rule: string): ParsedScriptRule | null {
  if (!rule.startsWith(JS_OPEN)) {
    return null;
  }

  const end = rule.indexOf(JS_CLOSE);

  if (end < 0) {
    return null;
  }

  return {
    code: rule.slice(JS_OPEN.length, end),
    rest: rule.slice(end + JS_CLOSE.length).trim(),
  };
}

function itemValue(item: RuleItem): unknown {
  return item.kind === 'json' ? item.value : textOf(item.node);
}

function toRuleItem(content: string): RuleItem {
  const trimmed = content.trim();

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { kind: 'json', value: JSON.parse(trimmed) };
    } catch {
      // 落到 HTML 分支
    }
  }

  return { kind: 'html', node: parseHtml(content) };
}

const TEMPLATE_PATTERN = /\{\{([\s\S]*?)\}\}/g;

async function evaluateTemplate(
  template: string,
  item: RuleItem,
  context: RuleEvaluationContext,
): Promise<string> {
  const source = itemValue(item);
  let output = '';
  let cursor = 0;
  let match = TEMPLATE_PATTERN.exec(template);

  while (match) {
    output += template.slice(cursor, match.index);
    const expression = (match[1] ?? '').trim();
    let value = '';

    if (expression) {
      if (expression.startsWith('$.') || expression.startsWith('@json:')) {
        value = extractField(item, expression, context.baseUrl) ?? '';
      } else {
        const result = await context.runner(expression, {
          ...(context.values ?? {}),
          baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
          result: source,
        });
        value = scriptValueToText(result);
      }
    }

    output += value;
    cursor = match.index + match[0].length;
    match = TEMPLATE_PATTERN.exec(template);
  }

  output += template.slice(cursor);

  return output;
}

/** 在单个条目上执行字段规则，支持脚本与模板 */
export async function extractFieldAsync(
  item: RuleItem,
  rule: string,
  context: RuleEvaluationContext,
): Promise<string | null> {
  const trimmed = rule.trim();

  if (!trimmed) {
    return null;
  }

  const cleaned = splitCleanRule(trimmed);
  const script = parseScriptRule(cleaned.rule);

  if (script) {
    const result = await context.runner(script.code, {
      ...(context.values ?? {}),
      baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
      result: itemValue(item),
    });
    const text = scriptValueToText(result);
    let output = text;

    if (script.rest) {
      try {
        output = extractField(toRuleItem(text), script.rest, context.baseUrl) ?? '';
      } catch {
        // 脚本结果不是合法 JSON 时保留空值：单个可选字段（例如简介）
        // 不应让整本书的详情解析失败。
        output = '';
      }
    }

    const cleanedOutput =
      cleaned.cleans.length > 0 ? applyCleanRules(output, cleaned.cleans) : output;

    return cleanedOutput || null;
  }

  if (cleaned.rule.includes('{{')) {
    const text = await evaluateTemplate(cleaned.rule, item, context);
    const cleanedText = cleaned.cleans.length > 0 ? applyCleanRules(text, cleaned.cleans) : text;

    return cleanedText || null;
  }

  return extractField(item, trimmed, context.baseUrl);
}

/** 按 bookList / chapterList 规则拆分条目，支持脚本生成列表 */
export async function selectItemsAsync(
  content: string,
  rule: string,
  context: RuleEvaluationContext,
): Promise<RuleItem[]> {
  const trimmed = rule.trim();

  if (!trimmed) {
    return [];
  }

  const script = parseScriptRule(trimmed);

  if (!script) {
    if (trimmed.includes('{{')) {
      throw new AppError('RULE_UNSUPPORTED', '列表规则暂不支持模板语法');
    }

    return selectItems(content, trimmed);
  }

  const result = await context.runner(script.code, {
    ...(context.values ?? {}),
    baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
    result: content,
  });
  const text = scriptValueToText(result).trim();

  if (script.rest) {
    let data: unknown;

    try {
      data = parseRuleJson(text);
    } catch {
      // 列表脚本返回的内容不是 JSON（常见于服务端返回错误页），按空列表处理，
      // 避免整个目录解析失败。
      return [];
    }

    const path = script.rest.replace(/^@json:/, '');
    const values = queryJsonPath(data, path);
    const items = values.length === 1 && Array.isArray(values[0]) ? values[0] : values;

    return items.map((value) => ({ kind: 'json' as const, value }));
  }

  if (!text) {
    return [];
  }

  const parsed = toRuleItem(text);

  if (parsed.kind === 'json') {
    return (Array.isArray(parsed.value) ? parsed.value : [parsed.value]).map((value) => ({
      kind: 'json' as const,
      value,
    }));
  }

  return [parsed];
}

export { jsonValueToText };

/**
 * 对整段响应执行规则。
 *
 * 与 extractFieldAsync 的区别：脚本里的 result 必须是原始响应体，
 * 不能先用 HTML 解析器取文本，否则标签会被丢掉。
 */
export async function evaluateContentAsync(
  content: string,
  rule: string,
  context: RuleEvaluationContext,
): Promise<string> {
  const trimmed = rule.trim();

  if (!trimmed) {
    return content;
  }

  const script = parseScriptRule(trimmed);

  if (!script) {
    const value = await extractFieldAsync(toRuleItem(content), trimmed, context);

    return value ?? content;
  }

  const result = await context.runner(script.code, {
    ...(context.values ?? {}),
    baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
    result: content,
  });
  const text = scriptValueToText(result);

  if (!script.rest) {
    return text;
  }

  try {
    const extracted = await extractFieldAsync(toRuleItem(text), script.rest, context);

    return extracted ?? text;
  } catch {
    // 初始化脚本返回的不是可解析内容（例如服务端错误页），保留原文继续
    return text;
  }
}
