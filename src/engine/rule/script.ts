import { AppError } from '@/utils/errors';

import type { LegadoScriptValues } from '@/engine/legado-js/types';
import { textOf, parseHtml } from './html';
import { jsonValueToText, queryJsonPath } from './jsonpath';
import {
  applyCleanRules,
  extractAllFromItem,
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

export interface RuleScriptRunner {
  (code: string, values: LegadoScriptValues): Promise<unknown>;
  /** 取出并清空自上次读取以来被容错吞掉的脚本错误，供调试轨迹标注失败原因 */
  takeErrors?: () => string[];
}

export type RuleTraceStatus = 'success' | 'empty' | 'error';

/** 规则调试记录：每一步提取/列表/正文规则的结果，用于书源调试页定位问题 */
export interface RuleTraceEvent {
  field?: string;
  rule: string;
  status: RuleTraceStatus;
  output?: string | null;
  itemCount?: number;
  itemIndex?: number;
  error?: string | null;
  elapsedMs?: number;
}

export type RuleTraceRecorder = (event: RuleTraceEvent) => void;

export interface RuleEvaluationContext {
  runner: RuleScriptRunner;
  values?: LegadoScriptValues;
  baseUrl?: string;
  trace?: RuleTraceRecorder;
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

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  return '未知错误';
}

function consumeRunnerErrors(runner: RuleScriptRunner): string[] {
  return runner.takeErrors?.() ?? [];
}

/** 带调试记录的单字段提取，未传 trace 时与 extractFieldAsync 完全一致 */
export async function tracedExtractField(
  item: RuleItem,
  rule: string,
  field: string,
  context: RuleEvaluationContext,
  itemIndex?: number,
): Promise<string | null> {
  if (!rule.trim()) {
    return extractFieldAsync(item, rule, context);
  }

  const startedAt = Date.now();
  consumeRunnerErrors(context.runner);

  try {
    const value = await extractFieldAsync(item, rule, context);
    const scriptErrors = consumeRunnerErrors(context.runner);
    const failed = scriptErrors.length > 0;

    context.trace?.({
      field,
      rule,
      status: failed ? 'error' : value ? 'success' : 'empty',
      output: value,
      itemIndex,
      error: failed ? scriptErrors.join('；') : null,
      elapsedMs: Date.now() - startedAt,
    });
    return value;
  } catch (error) {
    consumeRunnerErrors(context.runner);
    context.trace?.({
      field,
      rule,
      status: 'error',
      error: errorMessageOf(error),
      itemIndex,
      elapsedMs: Date.now() - startedAt,
    });
    throw error;
  }
}

/** 带调试记录的列表规则拆分 */
export async function tracedSelectItems(
  content: string,
  rule: string,
  field: string,
  context: RuleEvaluationContext,
): Promise<RuleItem[]> {
  const startedAt = Date.now();
  consumeRunnerErrors(context.runner);

  try {
    const items = await selectItemsAsync(content, rule, context);
    const scriptErrors = consumeRunnerErrors(context.runner);
    const failed = scriptErrors.length > 0;

    context.trace?.({
      field,
      rule,
      status: failed ? 'error' : items.length > 0 ? 'success' : 'empty',
      itemCount: items.length,
      error: failed ? scriptErrors.join('；') : null,
      elapsedMs: Date.now() - startedAt,
    });
    return items;
  } catch (error) {
    consumeRunnerErrors(context.runner);
    context.trace?.({
      field,
      rule,
      status: 'error',
      error: errorMessageOf(error),
      elapsedMs: Date.now() - startedAt,
    });
    throw error;
  }
}

/** 带调试记录的整段内容/脚本规则执行 */
export async function tracedEvaluateContent(
  content: string,
  rule: string,
  field: string,
  context: RuleEvaluationContext,
): Promise<string> {
  const startedAt = Date.now();
  consumeRunnerErrors(context.runner);

  try {
    const output = await evaluateContentAsync(content, rule, context);
    const scriptErrors = consumeRunnerErrors(context.runner);
    const failed = scriptErrors.length > 0;

    context.trace?.({
      field,
      rule,
      status: failed ? 'error' : output.trim() ? 'success' : 'empty',
      output,
      error: failed ? scriptErrors.join('；') : null,
      elapsedMs: Date.now() - startedAt,
    });
    return output;
  } catch (error) {
    consumeRunnerErrors(context.runner);
    context.trace?.({
      field,
      rule,
      status: 'error',
      error: errorMessageOf(error),
      elapsedMs: Date.now() - startedAt,
    });
    throw error;
  }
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

/**
 * 对整段内容执行规则并返回全部取值，供目录/正文分页规则使用。
 *
 * 与 extractFieldAsync 的差异：脚本规则的 result 保持原始响应内容（不剥离 HTML 标签），
 * 选择器规则返回全部匹配值，避免多页地址只取首个。
 */
export async function evaluateContentValuesAsync(
  content: string,
  rule: string,
  context: RuleEvaluationContext,
): Promise<string[]> {
  const trimmed = rule.trim();

  if (!trimmed) {
    return [];
  }

  const cleaned = splitCleanRule(trimmed);
  const script = parseScriptRule(cleaned.rule);
  const baseUrl = context.baseUrl ?? context.values?.baseUrl ?? '';

  if (script) {
    const result = await context.runner(script.code, {
      ...(context.values ?? {}),
      baseUrl,
      result: content,
    });
    const text = scriptValueToText(result);
    let values: string[] = [];

    if (script.rest) {
      try {
        values = extractAllFromItem(toRuleItem(text), script.rest, context.baseUrl);
      } catch {
        // 脚本结果不是可解析内容时按无下一页处理
        values = [];
      }
    } else if (text) {
      values = [text];
    }

    return cleaned.cleans.length > 0
      ? values.map((value) => applyCleanRules(value, cleaned.cleans))
      : values;
  }

  if (cleaned.rule.includes('{{')) {
    const text = await evaluateTemplate(cleaned.rule, toRuleItem(content), context);
    const output = cleaned.cleans.length > 0 ? applyCleanRules(text, cleaned.cleans) : text;

    return output ? [output] : [];
  }

  return extractAllFromItem(toRuleItem(content), trimmed, context.baseUrl);
}

/** 带调试记录的整段多值规则执行 */
export async function tracedEvaluateContentValues(
  content: string,
  rule: string,
  field: string,
  context: RuleEvaluationContext,
): Promise<string[]> {
  const startedAt = Date.now();
  consumeRunnerErrors(context.runner);

  try {
    const values = await evaluateContentValuesAsync(content, rule, context);
    const scriptErrors = consumeRunnerErrors(context.runner);
    const failed = scriptErrors.length > 0;

    context.trace?.({
      field,
      rule,
      status: failed ? 'error' : values.length > 0 ? 'success' : 'empty',
      output: values.length > 0 ? values.join('\n') : null,
      itemCount: values.length,
      error: failed ? scriptErrors.join('；') : null,
      elapsedMs: Date.now() - startedAt,
    });
    return values;
  } catch (error) {
    consumeRunnerErrors(context.runner);
    context.trace?.({
      field,
      rule,
      status: 'error',
      error: errorMessageOf(error),
      elapsedMs: Date.now() - startedAt,
    });
    throw error;
  }
}
