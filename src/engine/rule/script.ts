import { AppError } from '@/utils/errors';

import type { LegadoScriptValues } from '@/engine/legado-js/types';
import { outerHtmlOf, parseHtml, textOf } from './html';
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
import {
  containsEvalDirective,
  EVAL_TOKEN_PATTERN,
  extractPutRules,
  getRuleVariableKey,
  isRuleExpression,
  readRuleVariable,
  replaceGroupReferences,
  writeRuleVariable,
} from './ruleSyntax';
import { MAX_LIST_ITEMS } from './regex';

/**
 * 异步规则求值。
 *
 * Legado 书源的字段规则可能是 <js>、@js: 或 {{表达式}}，
 * 这些规则需要交给脚本内核执行；纯选择器规则仍然走同步实现。
 */

/** @webjs: 规则的一次页面脚本执行请求 */
export interface RuleWebJsRequest {
  /** 页面内执行的 JS 代码（@webjs: 之后的内容） */
  code: string;
  /** 作为页面加载的原始内容 */
  html: string;
  /** 当前页面地址，作为 WebView 的 baseUrl */
  baseUrl?: string;
  /** 前缀规则的结果，对齐 Legado getWebJsResult 的 result */
  result: unknown;
  /** 规则上下文（book / chapter / key 等），供书源 header 脚本使用 */
  values?: LegadoScriptValues;
}

export type RuleWebJsRunner = (request: RuleWebJsRequest) => Promise<unknown>;

export interface RuleScriptRunner {
  (code: string, values: LegadoScriptValues): Promise<unknown>;
  /** 执行 @webjs: 规则，由承载体提供后台 WebView 能力 */
  webJs?: RuleWebJsRunner;
  /** 取出并清空自上次读取以来被容错吞掉的脚本错误，供调试轨迹标注失败原因 */
  takeErrors?: () => string[];
  /**
   * 规则变量共享存储（@put 写入 / @get 读取），例如书源会话的 state.locals。
   * 用函数动态读取，跟随运行时会话状态被替换。
   */
  ruleVariables?: () => Record<string, unknown>;
  /** 最近一次脚本执行结束时全局 gInt 的终值（formatJs 循环内跨章节传递） */
  lastGInt?: () => number | undefined;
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
  /** 无错误但需要提示的附加说明，例如列表条目被上限截断 */
  note?: string | null;
  elapsedMs?: number;
}

export type RuleTraceRecorder = (event: RuleTraceEvent) => void;

export interface RuleEvaluationContext {
  runner: RuleScriptRunner;
  values?: LegadoScriptValues;
  baseUrl?: string;
  trace?: RuleTraceRecorder;
  /** 规则变量表（@put / @get）；未提供时回退执行器的共享存储，再回退到本上下文的临时表 */
  ruleVariables?: Record<string, unknown>;
  /**
   * 按地址读取书源会话 Cookie（CookieJar）。
   *
   * 封面与正文图片走的是独立下载通道，不经过书源脚本的 java.ajax，
   * 需要由持有会话状态的调用方注入，才能给需要登录的图床带上凭证。
   */
  cookieFor?: (url: string) => string;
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
  return (
    trimmed.includes(JS_OPEN) ||
    trimmed.startsWith('@js:') ||
    trimmed.includes('{{') ||
    WEB_JS_PATTERN.test(trimmed)
  );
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

/** 对齐 Legado AppPattern.WebJS_PATTERN：大小写不敏感，脚本至少 5 个字符 */
const WEB_JS_PATTERN = /@webjs:([\w\W]{5,})/i;

export interface ParsedWebJsRule {
  /** @webjs: 之前的部分，先按普通规则求值 */
  prefix: string;
  /** @webjs: 之后的页面脚本 */
  code: string;
}

/** 拆分 @webjs: 规则：匹配前为普通规则，匹配后整段为页面脚本 */
export function parseWebJsRule(rule: string): ParsedWebJsRule | null {
  const match = WEB_JS_PATTERN.exec(rule);

  if (!match || match.index === undefined) {
    return null;
  }

  return {
    prefix: rule.slice(0, match.index).trim(),
    code: match[1] ?? '',
  };
}

/** 把前缀规则结果序列化成 JSON 文本，对齐 Legado 的 GSON.toJson(result) */
export function serializeWebJsResult(value: unknown): string {
  if (value === undefined) {
    return 'null';
  }

  try {
    const json = JSON.stringify(value);
    return json === undefined ? 'null' : json;
  } catch {
    return JSON.stringify(String(value));
  }
}

/** 生成调用解释器内部 java.webViewRule 的脚本，供书源与 RSS 的 @webjs 规则共用 */
export function buildWebJsRuleScript(request: RuleWebJsRequest): string {
  return (
    'java.webViewRule(' +
    JSON.stringify(request.html ?? '') +
    ', ' +
    JSON.stringify(request.baseUrl ?? '') +
    ', ' +
    JSON.stringify(request.code ?? '') +
    ', ' +
    JSON.stringify(serializeWebJsResult(request.result)) +
    ')'
  );
}

function htmlOfItem(item: RuleItem): string {
  if (item.kind === 'html') {
    return outerHtmlOf(item.node);
  }

  return scriptValueToText(itemValue(item));
}

/** 当前条目原始内容文本，对应脚本里的 src：HTML 保留 outerHTML，JSON/正则条目转文本 */
function sourceOfItem(item: RuleItem): string {
  return htmlOfItem(item);
}

async function runWebJsRule(
  webJs: ParsedWebJsRule,
  html: string,
  prefixResult: unknown,
  context: RuleEvaluationContext,
): Promise<string> {
  const runner = context.runner.webJs;

  if (!runner) {
    throw new AppError('RULE_UNSUPPORTED', '当前环境不支持 @webjs 规则');
  }

  const value = await runner({
    code: webJs.code,
    html,
    baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
    result: prefixResult,
    values: context.values,
  });

  return typeof value === 'string' ? value : scriptValueToText(value);
}

/** @webjs 列表规则结果按 Legado getElements 语义解析为 JSON 对象数组 */
function parseWebJsItems(body: string): RuleItem[] {
  const trimmed = body.trim();

  if (!trimmed) {
    return [];
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  return parsed.map((value) => ({ kind: 'json' as const, value }));
}

/** @webjs 多值规则结果按 Legado getStringList 语义解析：字符串数组优先，否则按换行拆分 */
function parseWebJsStringList(body: string): string[] {
  if (!body.trim()) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(body);

    if (Array.isArray(parsed)) {
      return parsed.map((value) =>
        value === null || value === undefined
          ? ''
          : typeof value === 'string'
            ? value
            : String(value),
      );
    }
  } catch {
    // 不是 JSON 数组时按 Legado 的字符串分支拆分成多行
  }

  return body.split('\n');
}

function itemValue(item: RuleItem): unknown {
  if (item.kind === 'regex') {
    return item.groups;
  }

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

/** 取规则变量表：上下文优先，其次执行器共享存储（如会话 locals），最后是本上下文临时表 */
export function ensureRuleVariables(context: RuleEvaluationContext): Record<string, unknown> {
  if (context.ruleVariables) {
    return context.ruleVariables;
  }

  const shared = context.runner.ruleVariables?.();

  if (shared) {
    return shared;
  }

  const store: Record<string, unknown> = {};
  context.ruleVariables = store;
  return store;
}

/** 读取 @get 变量：先按 Legado 顺序处理 bookName / title，再查规则变量表 */
function readVariableFromContext(context: RuleEvaluationContext, key: string): string {
  if (key === 'bookName') {
    const name = context.values?.book?.name;

    if (typeof name === 'string') {
      return name;
    }
  }

  if (key === 'title') {
    const chapterTitle = context.values?.chapter?.title;

    if (typeof chapterTitle === 'string') {
      return chapterTitle;
    }

    if (typeof context.values?.title === 'string') {
      return context.values.title;
    }
  }

  return readRuleVariable(ensureRuleVariables(context), key);
}

/** 求值并写入一条规则上的 `@put` 变量（异步版，值规则可以含脚本/模板） */
async function applyPutRulesAsync(
  putMap: Record<string, string>,
  item: RuleItem,
  context: RuleEvaluationContext,
): Promise<void> {
  const entries = Object.entries(putMap);

  if (entries.length === 0) {
    return;
  }

  for (const [key, valueRule] of entries) {
    const value = await extractFieldAsync(item, valueRule, context);
    writeRuleVariable(ensureRuleVariables(context), key, value ?? '');
  }
}

/**
 * 求值规则里的 `@get:{key}` 与 `{{...}}` 模板。
 *
 * `{{}}` 内按 Legado 的 isRule 判断：以 `@`、`$.`、`$[`、`//` 开头时当作单条规则求值，
 * 其余作为 JS 执行（`result` 为当前条目内容）；正则分组条目先对文本段做 `$n` 替换。
 */
async function evaluateTemplate(
  template: string,
  item: RuleItem,
  context: RuleEvaluationContext,
): Promise<string> {
  const source = itemValue(item);
  let output = '';
  let cursor = 0;
  const appendText = (text: string) => {
    output += item.kind === 'regex' ? replaceGroupReferences(text, item.groups) : text;
  };

  for (const token of template.matchAll(EVAL_TOKEN_PATTERN)) {
    const index = token.index ?? 0;
    const text = token[0];
    appendText(template.slice(cursor, index));
    let value = '';
    const variableKey = getRuleVariableKey(text);

    if (variableKey !== null) {
      value = readVariableFromContext(context, variableKey);
    } else {
      const expression = text.slice(2, -2).trim();

      if (expression) {
        if (isRuleExpression(expression) && !expression.includes('{{')) {
          value = (await extractFieldAsync(item, expression, context)) ?? '';
        } else {
          const result = await context.runner(expression, {
            ...(context.values ?? {}),
            baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
            result: source,
            src: sourceOfItem(item),
            nextChapterUrl: context.values?.nextChapterUrl ?? '',
          });
          value = scriptValueToText(result);
        }
      }
    }

    output += value;
    cursor = index + text.length;
  }

  appendText(template.slice(cursor));
  return output;
}

/** 在单个条目上执行字段规则，支持脚本、模板与 @put/@get */
export async function extractFieldAsync(
  item: RuleItem,
  rule: string,
  context: RuleEvaluationContext,
): Promise<string | null> {
  const trimmed = rule.trim();

  if (!trimmed) {
    return null;
  }

  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    await applyPutRulesAsync(put.putMap, item, context);
  }

  const withoutPut = put.rule.trim();

  if (!withoutPut) {
    return null;
  }

  const cleaned = splitCleanRule(withoutPut, item.kind === 'regex');
  const webJs = parseWebJsRule(cleaned.rule);

  if (webJs) {
    const html = htmlOfItem(item);
    const prefixResult = webJs.prefix
      ? (extractField(item, webJs.prefix, context.baseUrl, {
          variables: ensureRuleVariables(context),
        }) ?? '')
      : html;
    const body = await runWebJsRule(webJs, html, prefixResult, context);
    const output = cleaned.cleans.length > 0 ? applyCleanRules(body, cleaned.cleans) : body;

    return output || null;
  }

  const script = parseScriptRule(cleaned.rule);

  if (script) {
    const result = await context.runner(script.code, {
      ...(context.values ?? {}),
      baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
      result: itemValue(item),
      src: sourceOfItem(item),
      nextChapterUrl: context.values?.nextChapterUrl ?? '',
    });
    const text = scriptValueToText(result);
    let output = text;

    if (script.rest) {
      try {
        output =
          extractField(toRuleItem(text), script.rest, context.baseUrl, {
            variables: ensureRuleVariables(context),
          }) ?? '';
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

  if (containsEvalDirective(cleaned.rule)) {
    const text = await evaluateTemplate(cleaned.rule, item, context);
    const cleanedText = cleaned.cleans.length > 0 ? applyCleanRules(text, cleaned.cleans) : text;

    return cleanedText || null;
  }

  return extractField(item, withoutPut, context.baseUrl, {
    variables: ensureRuleVariables(context),
  });
}

/** 按 bookList / chapterList 规则拆分条目，支持脚本生成列表与 @put */
export async function selectItemsAsync(
  content: string,
  rule: string,
  context: RuleEvaluationContext,
): Promise<RuleItem[]> {
  const trimmed = rule.trim();

  if (!trimmed) {
    return [];
  }

  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    await applyPutRulesAsync(put.putMap, toRuleItem(content), context);
  }

  const withoutPut = put.rule.trim();

  if (!withoutPut) {
    return [];
  }

  const webJs = parseWebJsRule(withoutPut);

  if (webJs) {
    let prefixResult: unknown = content;

    if (webJs.prefix) {
      const prefixItems = selectItems(content, webJs.prefix, {
        variables: ensureRuleVariables(context),
      });
      prefixResult = prefixItems.map((item) => itemValue(item));
    }

    const body = await runWebJsRule(webJs, content, prefixResult, context);

    return parseWebJsItems(body);
  }

  const script = parseScriptRule(withoutPut);

  if (!script) {
    if (withoutPut.includes('{{')) {
      throw new AppError('RULE_UNSUPPORTED', '列表规则暂不支持模板语法');
    }

    return selectItems(content, withoutPut, { variables: ensureRuleVariables(context) });
  }

  const result = await context.runner(script.code, {
    ...(context.values ?? {}),
    baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
    result: content,
    src: content,
    nextChapterUrl: context.values?.nextChapterUrl ?? '',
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
      note:
        items.length >= MAX_LIST_ITEMS
          ? `条目数已达上限 ${MAX_LIST_ITEMS}，后续内容被截断，请收紧列表规则`
          : null,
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

  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    await applyPutRulesAsync(put.putMap, toRuleItem(content), context);
  }

  const withoutPut = put.rule.trim();

  if (!withoutPut) {
    return content;
  }

  const webJs = parseWebJsRule(withoutPut);

  if (webJs) {
    const prefixResult = webJs.prefix
      ? (extractField(toRuleItem(content), webJs.prefix, context.baseUrl, {
          variables: ensureRuleVariables(context),
        }) ?? '')
      : content;

    return runWebJsRule(webJs, content, prefixResult, context);
  }

  const script = parseScriptRule(withoutPut);

  if (!script) {
    const value = await extractFieldAsync(toRuleItem(content), withoutPut, context);

    return value ?? content;
  }

  const result = await context.runner(script.code, {
    ...(context.values ?? {}),
    baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
    result: content,
    src: content,
    nextChapterUrl: context.values?.nextChapterUrl ?? '',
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

  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    await applyPutRulesAsync(put.putMap, toRuleItem(content), context);
  }

  const withoutPut = put.rule.trim();

  if (!withoutPut) {
    return [];
  }

  const cleaned = splitCleanRule(withoutPut);
  const baseUrl = context.baseUrl ?? context.values?.baseUrl ?? '';
  const webJs = parseWebJsRule(cleaned.rule);

  if (webJs) {
    const prefixResult = webJs.prefix
      ? extractAllFromItem(toRuleItem(content), webJs.prefix, context.baseUrl, {
          variables: ensureRuleVariables(context),
        })
      : content;
    const body = await runWebJsRule(webJs, content, prefixResult, context);
    const values = parseWebJsStringList(body);

    return cleaned.cleans.length > 0
      ? values.map((value) => applyCleanRules(value, cleaned.cleans))
      : values;
  }

  const script = parseScriptRule(cleaned.rule);

  if (script) {
    const result = await context.runner(script.code, {
      ...(context.values ?? {}),
      baseUrl,
      result: content,
      src: content,
      nextChapterUrl: context.values?.nextChapterUrl ?? '',
    });
    const text = scriptValueToText(result);
    let values: string[] = [];

    if (script.rest) {
      try {
        values = extractAllFromItem(toRuleItem(text), script.rest, context.baseUrl, {
          variables: ensureRuleVariables(context),
        });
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

  if (containsEvalDirective(cleaned.rule)) {
    const text = await evaluateTemplate(cleaned.rule, toRuleItem(content), context);
    const output = cleaned.cleans.length > 0 ? applyCleanRules(text, cleaned.cleans) : text;

    return output ? [output] : [];
  }

  return extractAllFromItem(toRuleItem(content), withoutPut, context.baseUrl, {
    variables: ensureRuleVariables(context),
  });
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
