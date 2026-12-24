import { AppError, isScriptAbortError } from '@/utils/errors';

import type { LegadoScriptValues } from '@/engine/legado-js/types';
import { outerHtmlOf, parseHtml, textOf } from './html';
import {
  applyCleanRules,
  decodeFieldValue,
  extractAllFromItem,
  extractField,
  selectItems,
  selectItemsResolved,
  splitCleanRule,
  type RuleItem,
} from './index';
import {
  formatJsonPathError,
  jsonValueToText,
  type JsonPathErrorDetail,
  type JsonPathScriptRunner,
} from './jsonpath';
import {
  containsEvalDirective,
  containsRuleTemplate,
  EVAL_TOKEN_PATTERN,
  extractPutRules,
  getRuleVariableKey,
  isRuleExpression,
  normalizeTemplateRuleExpression,
  readRuleVariable,
  replaceGroupReferences,
  templateTriggersRegexMode,
  writeRuleVariable,
  type RuleEvalOptions,
  type RuleFieldOptions,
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
   * 规则变量共享存储（@put 写入 / @get 读取），例如书源会话 state.locals。
   * 用函数动态读取，跟随运行时会话状态被替换；传入本次规则上下文 values，
   * 供视图按 chapter → book → ruleData → source 的层级解析（缺口 65）。
   */
  ruleVariables?: (values?: LegadoScriptValues) => Record<string, unknown>;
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
  /** 正文规则：`@text`/默认 text 按块级标签保留段落换行 */
  paragraphText?: boolean;
  /** 本次规则执行期间收集的 JSONPath 错误（供调试轨迹区分路径不存在与表达式错误，不参与结果计算） */
  jsonPathErrors?: JsonPathErrorDetail[];
  /** JSONPath 脚本索引同步执行器（宿主注入；未提供时 `[(@.length-1)]` 按空结果处理） */
  jsonPathScriptRunner?: JsonPathScriptRunner;
}

export interface ParsedScriptRule {
  /** 脚本段之前的前缀规则（`<js>` 或 `@js:` 前还有文本时） */
  prefix: string;
  code: string;
  /** 脚本结果之后继续应用的规则，例如 `</js>$.data` */
  rest: string;
}

const JS_OPEN = '<js>';
const JS_CLOSE = '</js>';
const JS_AT = '@js:';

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

export type RuleScriptSegment =
  { kind: 'block'; index: number; end: number } | { kind: 'at'; index: number };

/**
 * 找到规则里最先出现的顶层脚本段：`<js>...</js>` 需要配对闭合，`@js:` 一直吃到结尾。
 *
 * 只在引号外、括号深度为 0 且位于顶层 `##` 净化段之前时识别，避免把属性选择器
 * 里的字面 `@js:` 或净化正则里的 `<js>` 误判为脚本。
 */
export function findTopLevelScriptSegment(rule: string): RuleScriptSegment | null {
  const lower = rule.toLowerCase();
  let quote: string | null = null;
  let escaped = false;
  let square = 0;
  let round = 0;
  let brace = 0;

  for (let index = 0; index < rule.length; index += 1) {
    const ch = rule[index] ?? '';

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      }

      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === '[') {
      square += 1;
      continue;
    }

    if (ch === ']') {
      square = Math.max(0, square - 1);
      continue;
    }

    if (ch === '(') {
      round += 1;
      continue;
    }

    if (ch === ')') {
      round = Math.max(0, round - 1);
      continue;
    }

    if (ch === '{') {
      brace += 1;
      continue;
    }

    if (ch === '}') {
      brace = Math.max(0, brace - 1);
      continue;
    }

    if (square !== 0 || round !== 0 || brace !== 0) {
      continue;
    }

    if (lower.startsWith(JS_OPEN, index)) {
      const close = lower.indexOf(JS_CLOSE, index + JS_OPEN.length);

      if (close >= 0) {
        return { kind: 'block', index, end: close };
      }

      index += JS_OPEN.length - 1;
      continue;
    }

    if (lower.startsWith(JS_AT, index)) {
      return { kind: 'at', index };
    }

    if (rule.startsWith('##', index)) {
      return null;
    }
  }

  return null;
}

export function isScriptRule(rule: string): boolean {
  const trimmed = rule.trim();
  return (
    findTopLevelScriptSegment(trimmed) !== null ||
    trimmed.includes('{{') ||
    WEB_JS_PATTERN.test(trimmed)
  );
}

export function parseScriptRule(rule: string): ParsedScriptRule | null {
  const trimmed = rule.trim();

  if (!trimmed) {
    return null;
  }

  const segment = findTopLevelScriptSegment(trimmed);

  if (!segment) {
    return null;
  }

  if (segment.kind === 'at') {
    return {
      prefix: trimmed.slice(0, segment.index).trim(),
      code: trimmed.slice(segment.index + JS_AT.length),
      rest: '',
    };
  }

  return {
    prefix: trimmed.slice(0, segment.index).trim(),
    code: trimmed.slice(segment.index + JS_OPEN.length, segment.end),
    rest: trimmed.slice(segment.end + JS_CLOSE.length).trim(),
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

/** 脚本、@webjs 与模板输出统一按 unescape 选项反转义；文字输出不是 HTML 解析器产物 */
function finalizeScriptFieldValue(output: string, fieldOptions?: RuleFieldOptions): string {
  return decodeFieldValue(output, fieldOptions, false) ?? '';
}

function itemValue(item: RuleItem): unknown {
  if (item.kind === 'regex') {
    return item.groups;
  }

  return item.kind === 'json' ? item.value : textOf(item.node);
}

export function toRuleItem(content: string): RuleItem {
  const trimmed = content.trim();

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { kind: 'json', value: JSON.parse(trimmed) };
    } catch {
      // 落到 HTML 分支
    }
  }

  // 通用条目按普通 HTML 解析；XPath 求值时再按原文做表格片段包裹
  return { kind: 'html', node: parseHtml(content), raw: content };
}

/** 取规则变量表：上下文优先，其次执行器共享存储（如会话 locals），最后是本上下文临时表 */
export function ensureRuleVariables(context: RuleEvaluationContext): Record<string, unknown> {
  if (context.ruleVariables) {
    return context.ruleVariables;
  }

  const shared = context.runner.ruleVariables?.(context.values);

  if (shared) {
    return shared;
  }

  const store: Record<string, unknown> = {};
  context.ruleVariables = store;
  return store;
}

/** 把规则求值上下文中的选项转成同步引擎的 RuleEvalOptions */
function ruleEvalOptions(
  context: RuleEvaluationContext,
  fieldOptions?: RuleFieldOptions,
): RuleEvalOptions {
  return {
    variables: ensureRuleVariables(context),
    paragraphText: context.paragraphText,
    mergeHtmlValues: fieldOptions?.mergeHtmlValues,
    unescape: fieldOptions?.unescape,
    jsonPathRunner: context.jsonPathScriptRunner,
    // 只有开启调试轨迹时才收集 JSONPath 错误，未开启时保持原有求值路径零开销
    jsonPathError: context.trace
      ? (detail) => {
          const list = context.jsonPathErrors ?? (context.jsonPathErrors = []);
          list.push(detail);
        }
      : undefined,
  };
}

/** 每次带轨迹的规则求值前清空 JSONPath 错误收集器 */
function resetJsonPathErrors(context: RuleEvaluationContext): void {
  context.jsonPathErrors = [];
}

/** 取出本次求值期间收集的 JSONPath 错误并清空 */
function consumeJsonPathErrors(context: RuleEvaluationContext): JsonPathErrorDetail[] {
  const errors = context.jsonPathErrors ?? [];
  context.jsonPathErrors = [];
  return errors;
}

/** 把 JSONPath 错误归类为调试轨迹的 error 与 note 字段 */
function summarizeJsonPathErrors(
  errors: JsonPathErrorDetail[],
  hasOutput: boolean,
): { error: string | null; note: string | null } {
  const expressionErrors = Array.from(
    new Set(
      errors
        .filter((item) => item.kind === 'expressionError')
        .map((item) => formatJsonPathError(item)),
    ),
  );
  const notFound = Array.from(
    new Set(
      errors
        .filter((item) => item.kind === 'pathNotFound')
        .map((item) => formatJsonPathError(item)),
    ),
  );

  return {
    error: expressionErrors.length > 0 ? expressionErrors.join('；') : null,
    note: !hasOutput && notFound.length > 0 ? notFound.join('；') : null,
  };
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
  fieldOptions?: RuleFieldOptions,
): Promise<void> {
  const entries = Object.entries(putMap);

  if (entries.length === 0) {
    return;
  }

  for (const [key, valueRule] of entries) {
    const value = await extractFieldAsync(item, valueRule, context, fieldOptions);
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
  fieldOptions?: RuleFieldOptions,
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
          const normalized = normalizeTemplateRuleExpression(expression);
          value = normalized
            ? ((await extractFieldAsync(item, normalized, context, fieldOptions)) ?? '')
            : '';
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
  fieldOptions?: RuleFieldOptions,
): Promise<string | null> {
  const trimmed = rule.trim();

  if (!trimmed) {
    return null;
  }

  // 模板与 @put 的内部取值不解码，由最外层出口统一按 unescape 策略处理一次
  const innerFieldOptions: RuleFieldOptions = { ...(fieldOptions ?? {}), unescape: false };
  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    await applyPutRulesAsync(put.putMap, item, context, innerFieldOptions);
  }

  const withoutPut = put.rule.trim();

  if (!withoutPut) {
    return null;
  }

  const webJsCleaned = splitCleanRule(withoutPut, item.kind === 'regex');
  const webJs = parseWebJsRule(webJsCleaned.rule);

  if (webJs) {
    const html = htmlOfItem(item);
    const prefixResult = webJs.prefix
      ? (extractField(
          item,
          webJs.prefix,
          context.baseUrl,
          ruleEvalOptions(context, innerFieldOptions),
        ) ?? '')
      : html;
    const body = await runWebJsRule(webJs, html, prefixResult, context);
    const output =
      webJsCleaned.cleans.length > 0 ? applyCleanRules(body, webJsCleaned.cleans) : body;

    return finalizeScriptFieldValue(output, fieldOptions) || null;
  }

  // 脚本在净化拆分之前识别：`@js:` 吞掉后续整段（包括其中的 `##`），
  // `<js>...</js>` 前面的文本作为前缀规则、后面的文本作为后续规则串联。
  const script = parseScriptRule(withoutPut);

  if (script) {
    const input = script.prefix
      ? ((await extractFieldAsync(item, script.prefix, context, innerFieldOptions)) ?? '')
      : itemValue(item);
    const result = await context.runner(script.code, {
      ...(context.values ?? {}),
      baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
      result: input,
      src: sourceOfItem(item),
      nextChapterUrl: context.values?.nextChapterUrl ?? '',
    });
    let output = scriptValueToText(result);
    const rest = script.rest.trim();

    if (rest) {
      const restClean = rest.startsWith('##') ? splitCleanRule(rest, item.kind === 'regex') : null;

      if (restClean) {
        output = restClean.cleans.length > 0 ? applyCleanRules(output, restClean.cleans) : output;
        output = finalizeScriptFieldValue(output, fieldOptions);
      } else {
        try {
          output = (await extractFieldAsync(toRuleItem(output), rest, context, fieldOptions)) ?? '';
        } catch (error) {
          if (isScriptAbortError(error)) {
            throw error;
          }

          // 脚本结果不是合法 JSON 时保留空值：单个可选字段（例如简介）
          // 不应让整本书的详情解析失败。
          output = '';
        }
      }
    } else {
      output = finalizeScriptFieldValue(output, fieldOptions);
    }

    return output || null;
  }

  if (containsEvalDirective(withoutPut)) {
    const composed = await evaluateTemplate(withoutPut, item, context, innerFieldOptions);

    if (templateTriggersRegexMode(withoutPut)) {
      const templateCleaned = splitCleanRule(composed, item.kind === 'regex');
      const output =
        templateCleaned.cleans.length > 0
          ? applyCleanRules(templateCleaned.rule, templateCleaned.cleans)
          : templateCleaned.rule;

      return finalizeScriptFieldValue(output, fieldOptions) || null;
    }

    const composedCleaned = splitCleanRule(composed, item.kind === 'regex');
    const value = extractField(
      item,
      composedCleaned.rule,
      context.baseUrl,
      ruleEvalOptions(context, fieldOptions),
    );

    if (value === null) {
      return null;
    }

    const output =
      composedCleaned.cleans.length > 0 ? applyCleanRules(value, composedCleaned.cleans) : value;

    return output || null;
  }

  return extractField(item, withoutPut, context.baseUrl, ruleEvalOptions(context, fieldOptions));
}

/**
 * 在单个条目上执行多值字段规则，对齐 Legado AnalyzeRule.getStringList。
 *
 * 选择器规则取全部匹配；脚本结果数组逐项展开、字符串按换行拆分；
 * 模板规则求值后走普通多值提取。
 */
export async function extractFieldValuesAsync(
  item: RuleItem,
  rule: string,
  context: RuleEvaluationContext,
): Promise<string[]> {
  const trimmed = rule.trim();

  if (!trimmed) {
    return [];
  }

  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    await applyPutRulesAsync(put.putMap, item, context, { unescape: false });
  }

  const withoutPut = put.rule.trim();

  if (!withoutPut) {
    return [];
  }

  const webJsCleaned = splitCleanRule(withoutPut, item.kind === 'regex');
  const webJs = parseWebJsRule(webJsCleaned.rule);

  if (webJs) {
    const html = htmlOfItem(item);
    const prefixResult = webJs.prefix
      ? (extractField(
          item,
          webJs.prefix,
          context.baseUrl,
          ruleEvalOptions(context, { unescape: false }),
        ) ?? '')
      : html;
    const body = await runWebJsRule(webJs, html, prefixResult, context);
    const values = parseWebJsStringList(body);
    const cleanedValues =
      webJsCleaned.cleans.length > 0
        ? values.map((value) => applyCleanRules(value, webJsCleaned.cleans))
        : values;

    return cleanedValues.map((value) => finalizeScriptFieldValue(value));
  }

  const script = parseScriptRule(withoutPut);

  if (script) {
    const input = script.prefix
      ? ((await extractFieldAsync(item, script.prefix, context, { unescape: false })) ?? '')
      : itemValue(item);
    const result = await context.runner(script.code, {
      ...(context.values ?? {}),
      baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
      result: input,
      src: sourceOfItem(item),
      nextChapterUrl: context.values?.nextChapterUrl ?? '',
    });
    let values: string[];

    if (Array.isArray(result)) {
      values = result.map((value) =>
        value === null || value === undefined
          ? ''
          : typeof value === 'string'
            ? value
            : scriptValueToText(value),
      );
    } else {
      const text = scriptValueToText(result);
      values = text ? text.split('\n') : [];
    }

    const rest = script.rest.trim();

    if (rest) {
      const restClean = rest.startsWith('##') ? splitCleanRule(rest, item.kind === 'regex') : null;

      if (restClean) {
        const joined = values.join('\n');
        const cleaned =
          restClean.cleans.length > 0 ? applyCleanRules(joined, restClean.cleans) : joined;

        values = cleaned ? [cleaned] : [];
        values = values.map((value) => finalizeScriptFieldValue(value));
      } else {
        try {
          values = extractAllFromItem(
            toRuleItem(values.join('\n')),
            rest,
            context.baseUrl,
            ruleEvalOptions(context),
          );
        } catch (error) {
          if (isScriptAbortError(error)) {
            throw error;
          }

          values = [];
        }
      }
    } else {
      values = values.map((value) => finalizeScriptFieldValue(value));
    }

    return values;
  }

  if (containsEvalDirective(withoutPut)) {
    const composed = await evaluateTemplate(withoutPut, item, context, { unescape: false });

    if (templateTriggersRegexMode(withoutPut)) {
      const templateCleaned = splitCleanRule(composed, item.kind === 'regex');
      const output =
        templateCleaned.cleans.length > 0
          ? applyCleanRules(templateCleaned.rule, templateCleaned.cleans)
          : templateCleaned.rule;

      const decoded = finalizeScriptFieldValue(output);
      return decoded ? [decoded] : [];
    }

    const composedCleaned = splitCleanRule(composed, item.kind === 'regex');
    const values = extractAllFromItem(
      item,
      composedCleaned.rule,
      context.baseUrl,
      ruleEvalOptions(context),
    );

    return composedCleaned.cleans.length > 0
      ? values.map((value) => applyCleanRules(value, composedCleaned.cleans))
      : values;
  }

  return extractAllFromItem(item, withoutPut, context.baseUrl, ruleEvalOptions(context));
}

/** 带调试记录的多值字段提取，未传 trace 时与 extractFieldValuesAsync 一致 */
export async function tracedExtractFieldValues(
  item: RuleItem,
  rule: string,
  field: string,
  context: RuleEvaluationContext,
  itemIndex?: number,
): Promise<string[]> {
  if (!rule.trim()) {
    return extractFieldValuesAsync(item, rule, context);
  }

  const startedAt = Date.now();
  consumeRunnerErrors(context.runner);
  resetJsonPathErrors(context);

  try {
    const values = await extractFieldValuesAsync(item, rule, context);
    const scriptErrors = consumeRunnerErrors(context.runner);
    const jsonPath = summarizeJsonPathErrors(consumeJsonPathErrors(context), values.length > 0);
    const errors = jsonPath.error ? [...scriptErrors, jsonPath.error] : scriptErrors;
    const failed = errors.length > 0;

    context.trace?.({
      field,
      rule,
      status: failed ? 'error' : values.length > 0 ? 'success' : 'empty',
      output: values.length > 0 ? values.join('\n') : null,
      itemCount: values.length,
      itemIndex,
      error: failed ? errors.join('；') : null,
      note: jsonPath.note,
      elapsedMs: Date.now() - startedAt,
    });
    return values;
  } catch (error) {
    consumeRunnerErrors(context.runner);
    consumeJsonPathErrors(context);
    context.trace?.({
      field,
      rule,
      status: 'error',
      error: errorMessageOf(error),
      itemIndex,
      elapsedMs: Date.now() - startedAt,
    });
    // 单个字段的规则语法错误（如括号不平衡）按空值降级，错误已写入 trace
    if (error instanceof AppError && error.code === 'VALIDATION_FAILED') {
      return [];
    }
    throw error;
  }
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
      const prefixItems = selectItems(content, webJs.prefix, ruleEvalOptions(context));
      prefixResult = prefixItems.map((item) => itemValue(item));
    }

    const body = await runWebJsRule(webJs, content, prefixResult, context);

    return parseWebJsItems(body);
  }

  const script = parseScriptRule(withoutPut);

  if (!script) {
    // 列表规则模板：`@get` 与 `{{...}}` 在 `@put` 之后求值，结果整体为 JSON 或选择器时再走既有分支
    if (containsEvalDirective(withoutPut)) {
      const composed = (await evaluateTemplate(withoutPut, toRuleItem(content), context)).trim();

      if (!composed) {
        return [];
      }

      return selectItemsResolved(content, composed, ruleEvalOptions(context));
    }

    return selectItems(content, withoutPut, ruleEvalOptions(context));
  }

  let input: unknown = content;

  if (script.prefix) {
    const prefixItems = await selectItemsAsync(content, script.prefix, context);
    input = prefixItems.map((item) =>
      item.kind === 'html' ? outerHtmlOf(item.node) : itemValue(item),
    );
  }

  const result = await context.runner(script.code, {
    ...(context.values ?? {}),
    baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
    result: input,
    src: content,
    nextChapterUrl: context.values?.nextChapterUrl ?? '',
  });
  const text = scriptValueToText(result).trim();

  if (script.rest) {
    try {
      return await selectItemsAsync(text, script.rest, context);
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }

      // 列表脚本返回的内容不是可解析内容（常见于服务端返回错误页），按空列表处理，
      // 避免整个目录解析失败。
      return [];
    }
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

/**
 * 同步脚本桥的规则求值（缺口 66）。
 *
 * java.getString / getStringList / getElement / getElements 运行在解释器的同步
 * 执行轮次里，不能 await 规则层的异步 runner。这里提供与异步管线
 * （extractFieldAsync / extractFieldValuesAsync / selectItemsAsync）同构的同步版本：
 * @put/@get、{{}} 模板、<js>/@js: 脚本段与 ## 净化走同一套拆分逻辑，脚本片段交给
 * 宿主提供的同步 runner 在当前轮次内联执行；@webjs: 需要异步 WebView，同步桥直接
 * 报错并记录。
 */
export interface SyncRuleEvaluationContext {
  /** 同步执行一段规则脚本：由解释器在宿主全局作用域内联求值（已绑定 result/src/baseUrl） */
  runner: (code: string, values: LegadoScriptValues) => unknown;
  values?: LegadoScriptValues;
  baseUrl?: string;
  /** 规则变量表（chapter → book → ruleData → source 层级视图） */
  ruleVariables?: Record<string, unknown>;
  /** JSONPath 脚本索引同步执行器（宿主注入；未提供时脚本索引按空结果处理） */
  jsonPathRunner?: JsonPathScriptRunner;
  /** 同步桥无法支持的能力（目前仅 @webjs:）在抛错前记录，供调用方写告警/日志 */
  onUnsupported?: (message: string) => void;
}

/** 同步规则求值复用的变量表：调用方未提供时用本次求值的临时表 */
function ensureSyncRuleVariables(context: SyncRuleEvaluationContext): Record<string, unknown> {
  if (!context.ruleVariables) {
    context.ruleVariables = {};
  }

  return context.ruleVariables;
}

function syncRuleEvalOptions(
  context: SyncRuleEvaluationContext,
  fieldOptions?: RuleFieldOptions,
): RuleEvalOptions {
  return {
    variables: ensureSyncRuleVariables(context),
    mergeHtmlValues: fieldOptions?.mergeHtmlValues,
    unescape: fieldOptions?.unescape,
    jsonPathRunner: context.jsonPathRunner,
  };
}

/** 读取 @get 变量：与异步版一致，先处理 bookName / title，再查规则变量表 */
function readVariableFromSyncContext(context: SyncRuleEvaluationContext, key: string): string {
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

  return readRuleVariable(ensureSyncRuleVariables(context), key);
}

function buildSyncScriptValues(context: SyncRuleEvaluationContext): LegadoScriptValues {
  return {
    ...(context.values ?? {}),
    baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
    nextChapterUrl: context.values?.nextChapterUrl ?? '',
  };
}

function unsupportedWebJsError(context: SyncRuleEvaluationContext): AppError {
  const message = '同步脚本桥不支持 @webjs: 规则：需要异步 WebView 执行页面脚本';

  context.onUnsupported?.(message);
  return new AppError('RULE_UNSUPPORTED', message);
}

/** 重放挂起、取消与超时属于控制流，不能被字段级容错吞掉 */
function isSyncScriptControlFlowError(error: unknown): boolean {
  if (isScriptAbortError(error)) {
    return true;
  }

  if (
    error instanceof AppError &&
    (error.code === 'CANCELLED' || error.code === 'SCRIPT_TIMEOUT')
  ) {
    return true;
  }

  return error instanceof Error && /^LEGADO_\w+_PENDING$/.test(error.message);
}

/**
 * 规则是否需要同步脚本管线：含顶层 `<js>`/`@js:`、`@webjs:`、JS 型 `{{}}`
 * （含模板规范化后仍是脚本的 `{{@js:...}}`），或 `@put` 的值规则需要脚本。
 */
export function ruleRequiresSyncScripts(rule: string): boolean {
  const trimmed = rule.trim();

  if (!trimmed) {
    return false;
  }

  const put = extractPutRules(trimmed);

  if (Object.values(put.putMap).some((value) => ruleRequiresSyncScripts(value))) {
    return true;
  }

  const working = put.rule.trim();

  if (!working) {
    return false;
  }

  if (parseScriptRule(working) !== null || parseWebJsRule(working) !== null) {
    return true;
  }

  if (!working.includes('{{')) {
    return false;
  }

  const tokens = working.match(EVAL_TOKEN_PATTERN) ?? [];

  return tokens.some((token) => {
    if (!token.startsWith('{{')) {
      return false;
    }

    const inner = token.slice(2, -2).trim();

    if (!inner || inner.includes('{{')) {
      return false;
    }

    if (!isRuleExpression(inner)) {
      return true;
    }

    const normalized = normalizeTemplateRuleExpression(inner);

    return parseScriptRule(normalized) !== null || parseWebJsRule(normalized) !== null;
  });
}

/** 去掉 @put 后规则是否为脚本规则（@js:/<js>），供只返回 HTML 节点的 getElement/getElements 分流 */
export function parsePutStrippedScriptRule(rule: string): ParsedScriptRule | null {
  const put = extractPutRules(rule);

  return parseScriptRule(put.rule.trim());
}

/** 同步版 evaluateTemplate：规则型 {{}} 走同步规则提取，JS 型 {{}} 交给同步 runner */
function evaluateTemplateSync(
  template: string,
  item: RuleItem,
  context: SyncRuleEvaluationContext,
  fieldOptions?: RuleFieldOptions,
): string {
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
      value = readVariableFromSyncContext(context, variableKey);
    } else {
      const expression = text.slice(2, -2).trim();

      if (expression) {
        if (isRuleExpression(expression) && !expression.includes('{{')) {
          const normalized = normalizeTemplateRuleExpression(expression);
          value = normalized
            ? (extractFieldSyncScripts(item, normalized, context, fieldOptions) ?? '')
            : '';
        } else {
          const result = context.runner(expression, {
            ...buildSyncScriptValues(context),
            result: source,
            src: sourceOfItem(item),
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

/** 求值并写入一条规则上的 `@put` 变量（同步版，值规则可含脚本/模板） */
function applyPutRulesSyncScripts(
  putMap: Record<string, string>,
  item: RuleItem,
  context: SyncRuleEvaluationContext,
  fieldOptions?: RuleFieldOptions,
): void {
  const entries = Object.entries(putMap);

  if (entries.length === 0) {
    return;
  }

  for (const [key, valueRule] of entries) {
    const value = extractFieldSyncScripts(item, valueRule, context, fieldOptions) ?? '';
    writeRuleVariable(ensureSyncRuleVariables(context), key, value);
  }
}

/** 同步版 extractFieldAsync：支持 @put/@get、{{}} 模板、<js>/@js: 脚本与 ## 净化 */
export function extractFieldSyncScripts(
  item: RuleItem,
  rule: string,
  context: SyncRuleEvaluationContext,
  fieldOptions?: RuleFieldOptions,
): string | null {
  const trimmed = rule.trim();

  if (!trimmed) {
    return null;
  }

  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    applyPutRulesSyncScripts(put.putMap, item, context, {
      ...(fieldOptions ?? {}),
      unescape: false,
    });
  }

  const withoutPut = put.rule.trim();

  if (!withoutPut) {
    return null;
  }

  const webJsCleaned = splitCleanRule(withoutPut, item.kind === 'regex');

  if (parseWebJsRule(webJsCleaned.rule)) {
    throw unsupportedWebJsError(context);
  }

  const script = parseScriptRule(withoutPut);

  if (script) {
    const input = script.prefix
      ? (extractFieldSyncScripts(item, script.prefix, context, {
          ...(fieldOptions ?? {}),
          unescape: false,
        }) ?? '')
      : itemValue(item);
    const result = context.runner(script.code, {
      ...buildSyncScriptValues(context),
      result: input,
      src: sourceOfItem(item),
    });
    let output = scriptValueToText(result);
    const rest = script.rest.trim();

    if (rest) {
      const restClean = rest.startsWith('##') ? splitCleanRule(rest, item.kind === 'regex') : null;

      if (restClean) {
        output = restClean.cleans.length > 0 ? applyCleanRules(output, restClean.cleans) : output;
        output = finalizeScriptFieldValue(output, fieldOptions);
      } else {
        try {
          output = extractFieldSyncScripts(toRuleItem(output), rest, context, fieldOptions) ?? '';
        } catch (error) {
          if (isSyncScriptControlFlowError(error)) {
            throw error;
          }

          output = '';
        }
      }
    } else {
      output = finalizeScriptFieldValue(output, fieldOptions);
    }

    return output || null;
  }

  if (containsEvalDirective(withoutPut)) {
    const composed = evaluateTemplateSync(withoutPut, item, context, {
      ...(fieldOptions ?? {}),
      unescape: false,
    });

    if (templateTriggersRegexMode(withoutPut)) {
      const templateCleaned = splitCleanRule(composed, item.kind === 'regex');
      const output =
        templateCleaned.cleans.length > 0
          ? applyCleanRules(templateCleaned.rule, templateCleaned.cleans)
          : templateCleaned.rule;

      return finalizeScriptFieldValue(output, fieldOptions) || null;
    }

    const composedCleaned = splitCleanRule(composed, item.kind === 'regex');
    const value = extractField(
      item,
      composedCleaned.rule,
      context.baseUrl,
      syncRuleEvalOptions(context, fieldOptions),
    );

    if (value === null) {
      return null;
    }

    const output =
      composedCleaned.cleans.length > 0 ? applyCleanRules(value, composedCleaned.cleans) : value;

    return output || null;
  }

  return extractField(
    item,
    withoutPut,
    context.baseUrl,
    syncRuleEvalOptions(context, fieldOptions),
  );
}

/** 同步版 extractFieldValuesAsync：支持 @put/@get、模板与脚本多值展开 */
export function extractValuesSyncScripts(
  item: RuleItem,
  rule: string,
  context: SyncRuleEvaluationContext,
  fieldOptions?: RuleFieldOptions,
): string[] {
  const trimmed = rule.trim();

  if (!trimmed) {
    return [];
  }

  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    applyPutRulesSyncScripts(put.putMap, item, context, {
      ...(fieldOptions ?? {}),
      unescape: false,
    });
  }

  const withoutPut = put.rule.trim();

  if (!withoutPut) {
    return [];
  }

  const webJsCleaned = splitCleanRule(withoutPut, item.kind === 'regex');

  if (parseWebJsRule(webJsCleaned.rule)) {
    throw unsupportedWebJsError(context);
  }

  const script = parseScriptRule(withoutPut);

  if (script) {
    const input = script.prefix
      ? (extractFieldSyncScripts(item, script.prefix, context, {
          ...(fieldOptions ?? {}),
          unescape: false,
        }) ?? '')
      : itemValue(item);
    const result = context.runner(script.code, {
      ...buildSyncScriptValues(context),
      result: input,
      src: sourceOfItem(item),
    });
    let values: string[];

    if (Array.isArray(result)) {
      values = result.map((value) =>
        value === null || value === undefined
          ? ''
          : typeof value === 'string'
            ? value
            : scriptValueToText(value),
      );
    } else {
      const text = scriptValueToText(result);
      values = text ? text.split('\n') : [];
    }

    const rest = script.rest.trim();

    if (rest) {
      const restClean = rest.startsWith('##') ? splitCleanRule(rest, item.kind === 'regex') : null;

      if (restClean) {
        const joined = values.join('\n');
        const cleaned =
          restClean.cleans.length > 0 ? applyCleanRules(joined, restClean.cleans) : joined;

        values = cleaned ? [cleaned] : [];
        values = values.map((value) => finalizeScriptFieldValue(value, fieldOptions));
      } else {
        try {
          values = extractAllFromItem(
            toRuleItem(values.join('\n')),
            rest,
            context.baseUrl,
            syncRuleEvalOptions(context, fieldOptions),
          );
        } catch (error) {
          if (isSyncScriptControlFlowError(error)) {
            throw error;
          }

          values = [];
        }
      }
    } else {
      values = values.map((value) => finalizeScriptFieldValue(value, fieldOptions));
    }

    return values;
  }

  if (containsEvalDirective(withoutPut)) {
    const composed = evaluateTemplateSync(withoutPut, item, context, {
      ...(fieldOptions ?? {}),
      unescape: false,
    });

    if (templateTriggersRegexMode(withoutPut)) {
      const templateCleaned = splitCleanRule(composed, item.kind === 'regex');
      const output =
        templateCleaned.cleans.length > 0
          ? applyCleanRules(templateCleaned.rule, templateCleaned.cleans)
          : templateCleaned.rule;

      const decoded = finalizeScriptFieldValue(output, fieldOptions);
      return decoded ? [decoded] : [];
    }

    const composedCleaned = splitCleanRule(composed, item.kind === 'regex');
    const values = extractAllFromItem(
      item,
      composedCleaned.rule,
      context.baseUrl,
      syncRuleEvalOptions(context, fieldOptions),
    );

    return composedCleaned.cleans.length > 0
      ? values.map((value) => applyCleanRules(value, composedCleaned.cleans))
      : values;
  }

  return extractAllFromItem(
    item,
    withoutPut,
    context.baseUrl,
    syncRuleEvalOptions(context, fieldOptions),
  );
}

/** 脚本结果文本转条目：JSON 展开为多个条目，HTML 取顶层元素节点（无元素时保留文档根） */
function scriptTextItems(text: string): RuleItem[] {
  const parsed = toRuleItem(text);

  if (parsed.kind === 'json') {
    return (Array.isArray(parsed.value) ? parsed.value : [parsed.value]).map((value) => ({
      kind: 'json' as const,
      value,
    }));
  }

  if (parsed.kind !== 'html') {
    return [parsed];
  }

  const children = parsed.node.children;

  if (children.length > 0) {
    return children.map((node) => ({ kind: 'html' as const, node }));
  }

  return [parsed];
}

/** 同步版 selectItemsAsync：列表规则里的脚本段在当前轮次内联求值 */
export function selectItemsSyncScripts(
  content: string,
  rule: string,
  context: SyncRuleEvaluationContext,
): RuleItem[] {
  const trimmed = rule.trim();

  if (!trimmed) {
    return [];
  }

  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    applyPutRulesSyncScripts(put.putMap, toRuleItem(content), context);
  }

  const withoutPut = put.rule.trim();

  if (!withoutPut) {
    return [];
  }

  const webJs = parseWebJsRule(withoutPut);

  if (webJs) {
    throw unsupportedWebJsError(context);
  }

  const script = parseScriptRule(withoutPut);

  if (!script) {
    if (ruleRequiresSyncScripts(withoutPut)) {
      const composed = evaluateTemplateSync(withoutPut, toRuleItem(content), context).trim();

      if (!composed) {
        return [];
      }

      return selectItemsResolved(content, composed, syncRuleEvalOptions(context));
    }

    if (withoutPut.includes('{{')) {
      // 同步层只求值规则型模板；JS 型 `{{expr}}` 已由 ruleRequiresSyncScripts 拦截走同步脚本管线
      if (containsRuleTemplate(withoutPut)) {
        const composed = evaluateTemplateSync(withoutPut, toRuleItem(content), context).trim();

        if (!composed) {
          return [];
        }

        return selectItemsResolved(content, composed, syncRuleEvalOptions(context));
      }

      throw new AppError('RULE_UNSUPPORTED', '列表规则暂不支持模板语法');
    }

    return selectItems(content, withoutPut, syncRuleEvalOptions(context));
  }

  let input: unknown = content;

  if (script.prefix) {
    const prefixItems = selectItemsSyncScripts(content, script.prefix, context);
    input = prefixItems.map((item) =>
      item.kind === 'html' ? outerHtmlOf(item.node) : itemValue(item),
    );
  }

  const result = context.runner(script.code, {
    ...buildSyncScriptValues(context),
    result: input,
    src: content,
  });
  const text = scriptValueToText(result).trim();

  if (script.rest) {
    try {
      return selectItemsSyncScripts(text, script.rest, context);
    } catch (error) {
      if (isSyncScriptControlFlowError(error)) {
        throw error;
      }

      return [];
    }
  }

  if (!text) {
    return [];
  }

  return scriptTextItems(text);
}

/** 同步版 applyRuleTemplatesToRuleText：解析 @put 与模板（含 JS 型 {{}}） */
export function applyRuleTemplatesSyncScripts(
  content: string,
  rule: string,
  context: SyncRuleEvaluationContext,
): string {
  const effectiveItem = toRuleItem(content);
  const put = extractPutRules(rule);

  if (Object.keys(put.putMap).length > 0) {
    applyPutRulesSyncScripts(put.putMap, effectiveItem, context);
  }

  const working = put.rule.trim();

  if (!working) {
    return '';
  }

  const webJsCleaned = splitCleanRule(working, false);

  if (parseWebJsRule(webJsCleaned.rule)) {
    throw unsupportedWebJsError(context);
  }

  if (parseScriptRule(working)) {
    return working;
  }

  if (containsEvalDirective(working)) {
    return evaluateTemplateSync(working, effectiveItem, context);
  }

  return working;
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
  fieldOptions?: RuleFieldOptions,
): Promise<string | null> {
  if (!rule.trim()) {
    return extractFieldAsync(item, rule, context, fieldOptions);
  }

  const startedAt = Date.now();
  consumeRunnerErrors(context.runner);
  resetJsonPathErrors(context);

  try {
    const value = await extractFieldAsync(item, rule, context, fieldOptions);
    const scriptErrors = consumeRunnerErrors(context.runner);
    const jsonPath = summarizeJsonPathErrors(consumeJsonPathErrors(context), Boolean(value));
    const errors = jsonPath.error ? [...scriptErrors, jsonPath.error] : scriptErrors;
    const failed = errors.length > 0;

    context.trace?.({
      field,
      rule,
      status: failed ? 'error' : value ? 'success' : 'empty',
      output: value,
      itemIndex,
      error: failed ? errors.join('；') : null,
      note: jsonPath.note,
      elapsedMs: Date.now() - startedAt,
    });
    return value;
  } catch (error) {
    consumeRunnerErrors(context.runner);
    consumeJsonPathErrors(context);
    context.trace?.({
      field,
      rule,
      status: 'error',
      error: errorMessageOf(error),
      itemIndex,
      elapsedMs: Date.now() - startedAt,
    });
    // 单个字段的规则语法错误（如括号不平衡）按空值降级，错误已写入 trace
    if (error instanceof AppError && error.code === 'VALIDATION_FAILED') {
      return null;
    }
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
  resetJsonPathErrors(context);

  try {
    const items = await selectItemsAsync(content, rule, context);
    const scriptErrors = consumeRunnerErrors(context.runner);
    const jsonPath = summarizeJsonPathErrors(consumeJsonPathErrors(context), items.length > 0);
    const errors = jsonPath.error ? [...scriptErrors, jsonPath.error] : scriptErrors;
    const failed = errors.length > 0;

    context.trace?.({
      field,
      rule,
      status: failed ? 'error' : items.length > 0 ? 'success' : 'empty',
      itemCount: items.length,
      error: failed ? errors.join('；') : null,
      note:
        [
          items.length >= MAX_LIST_ITEMS
            ? `条目数已达上限 ${MAX_LIST_ITEMS}，后续内容被截断，请收紧列表规则`
            : null,
          jsonPath.note,
        ]
          .filter(Boolean)
          .join('；') || null,
      elapsedMs: Date.now() - startedAt,
    });
    return items;
  } catch (error) {
    consumeRunnerErrors(context.runner);
    consumeJsonPathErrors(context);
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
  resetJsonPathErrors(context);

  try {
    const output = await evaluateContentAsync(content, rule, context);
    const scriptErrors = consumeRunnerErrors(context.runner);
    const jsonPath = summarizeJsonPathErrors(
      consumeJsonPathErrors(context),
      Boolean(output.trim()),
    );
    const errors = jsonPath.error ? [...scriptErrors, jsonPath.error] : scriptErrors;
    const failed = errors.length > 0;

    context.trace?.({
      field,
      rule,
      status: failed ? 'error' : output.trim() ? 'success' : 'empty',
      output,
      error: failed ? errors.join('；') : null,
      note: jsonPath.note,
      elapsedMs: Date.now() - startedAt,
    });
    return output;
  } catch (error) {
    consumeRunnerErrors(context.runner);
    consumeJsonPathErrors(context);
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

/** URL 规则里的 JS 片段匹配：`<js>...</js>` 与 `@js:`（大小写不敏感，`@js:` 吞掉后续整段） */
const URL_JS_SEGMENT_PATTERN = /<js>([\w\W]*?)<\/js>|@js:([\w\W]*)/gi;

export interface UrlScriptSegmentsResult {
  text: string;
  /** 规则里是否包含脚本片段 */
  matched: boolean;
}

/**
 * 执行 Legado URL 规则（searchUrl / reviewUrl 等）里的脚本片段。
 *
 * 普通片段不是与脚本结果拼接，而是用片段替换其中的 `@result` 后覆盖当前结果；
 * `@js:` 吞掉后续整段，`<js>...</js>` 可和前后普通片段组合。
 */
export async function evaluateUrlScriptSegments(
  rule: string,
  evaluate: (code: string, current: string) => Promise<unknown>,
): Promise<UrlScriptSegmentsResult> {
  const pattern = new RegExp(URL_JS_SEGMENT_PATTERN.source, 'gi');
  let match = pattern.exec(rule);

  if (!match) {
    return { text: rule, matched: false };
  }

  let result = rule;
  let start = 0;

  while (match) {
    if (match.index > start) {
      const segment = rule.slice(start, match.index).trim();

      if (segment) {
        result = segment.split('@result').join(result);
      }
    }

    const code = match[2] ?? match[1] ?? '';
    result = scriptValueToText(await evaluate(code, result));
    start = match.index + match[0].length;
    match = pattern.exec(rule);
  }

  if (rule.length > start) {
    const segment = rule.slice(start).trim();

    if (segment) {
      result = segment.split('@result').join(result);
    }
  }

  return { text: result, matched: true };
}

/** 内嵌片段匹配：`<js>...</js>` 与 `@js:`，用于非 URL 文本的就地替换 */
const INLINE_JS_SEGMENT_PATTERN = /<js>([\w\W]*?)<\/js>|@js:([\w\W]*)/gi;

/** 内嵌片段结果的按位置改写：position 为片段在规则原文中的起始下标（如按 JSON 字符串边界转义） */
export type InlineSegmentValueTransform = (position: number, value: string) => string;

/**
 * 执行文本里内嵌的脚本片段（用于 JSON 请求头、发现页分类等非 URL 文本）。
 *
 * 与 evaluateUrlScriptSegments 的 `@result` 覆盖语义不同：普通文本原样保留，
 * 每个脚本段只替换自身，`@js:` 仍吞掉后续文本；`evaluate` 的 current 是已求值前缀。
 * 传入 transform 时按片段位置改写求值结果（JSON 文本里位于字符串字面量内的结果需要转义）。
 */
export async function evaluateInlineScriptSegments(
  rule: string,
  evaluate: (code: string, current: string) => Promise<unknown>,
  transform?: InlineSegmentValueTransform,
): Promise<UrlScriptSegmentsResult> {
  const pattern = new RegExp(INLINE_JS_SEGMENT_PATTERN.source, 'gi');
  let match = pattern.exec(rule);

  if (!match) {
    return { text: rule, matched: false };
  }

  let result = '';
  let start = 0;

  while (match) {
    if (match.index > start) {
      result += rule.slice(start, match.index);
    }

    const code = match[2] ?? match[1] ?? '';
    const evaluated = scriptValueToText(await evaluate(code, result));

    result += transform ? transform(match.index, evaluated) : evaluated;
    start = match.index + match[0].length;
    match = pattern.exec(rule);
  }

  if (rule.length > start) {
    result += rule.slice(start);
  }

  return { text: result, matched: true };
}

/**
 * 正文规则入口的字段选项：与 Legado getString 一致，HTML 多节点结果按 '\n' 合并；
 * 正文按 GAP #33 边界不做额外 HTML 实体反转义，保持既有正文内容行为。
 */
const CONTENT_FIELD_OPTIONS: RuleFieldOptions = { mergeHtmlValues: true, unescape: false };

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
    await applyPutRulesAsync(put.putMap, toRuleItem(content), context, CONTENT_FIELD_OPTIONS);
  }

  const withoutPut = put.rule.trim();

  if (!withoutPut) {
    return content;
  }

  const webJs = parseWebJsRule(withoutPut);

  if (webJs) {
    const prefixResult = webJs.prefix
      ? (extractField(
          toRuleItem(content),
          webJs.prefix,
          context.baseUrl,
          ruleEvalOptions(context, CONTENT_FIELD_OPTIONS),
        ) ?? '')
      : content;

    return runWebJsRule(webJs, content, prefixResult, context);
  }

  const script = parseScriptRule(withoutPut);

  if (!script) {
    const value = await extractFieldAsync(
      toRuleItem(content),
      withoutPut,
      context,
      CONTENT_FIELD_OPTIONS,
    );

    // 整段规则无匹配时返回空串（不回落原始内容），由调用方判断解析失败或保留原页面
    return value ?? '';
  }

  const result = await context.runner(script.code, {
    ...(context.values ?? {}),
    baseUrl: context.baseUrl ?? context.values?.baseUrl ?? '',
    result: script.prefix
      ? ((await extractFieldAsync(
          toRuleItem(content),
          script.prefix,
          context,
          CONTENT_FIELD_OPTIONS,
        )) ?? '')
      : content,
    src: content,
    nextChapterUrl: context.values?.nextChapterUrl ?? '',
  });
  const text = scriptValueToText(result);

  if (!script.rest) {
    return text;
  }

  try {
    const extracted = await extractFieldAsync(
      toRuleItem(text),
      script.rest,
      context,
      CONTENT_FIELD_OPTIONS,
    );

    return extracted ?? text;
  } catch (error) {
    if (isScriptAbortError(error)) {
      throw error;
    }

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
    await applyPutRulesAsync(put.putMap, toRuleItem(content), context, CONTENT_FIELD_OPTIONS);
  }

  const withoutPut = put.rule.trim();

  if (!withoutPut) {
    return [];
  }

  const webJsCleaned = splitCleanRule(withoutPut);
  const baseUrl = context.baseUrl ?? context.values?.baseUrl ?? '';
  const webJs = parseWebJsRule(webJsCleaned.rule);

  if (webJs) {
    const prefixResult = webJs.prefix
      ? extractAllFromItem(
          toRuleItem(content),
          webJs.prefix,
          context.baseUrl,
          ruleEvalOptions(context, CONTENT_FIELD_OPTIONS),
        )
      : content;
    const body = await runWebJsRule(webJs, content, prefixResult, context);
    const values = parseWebJsStringList(body);

    return webJsCleaned.cleans.length > 0
      ? values.map((value) => applyCleanRules(value, webJsCleaned.cleans))
      : values;
  }

  const script = parseScriptRule(withoutPut);

  if (script) {
    let input: unknown = content;

    if (script.prefix) {
      const prefixValues = extractAllFromItem(
        toRuleItem(content),
        script.prefix,
        context.baseUrl,
        ruleEvalOptions(context, CONTENT_FIELD_OPTIONS),
      );

      if (prefixValues.length > 0) {
        input = prefixValues.join('\n');
      }
    }

    const result = await context.runner(script.code, {
      ...(context.values ?? {}),
      baseUrl,
      result: input,
      src: content,
      nextChapterUrl: context.values?.nextChapterUrl ?? '',
    });
    const text = scriptValueToText(result);
    let values: string[] = [];
    const rest = script.rest.trim();

    if (rest) {
      const restClean = rest.startsWith('##') ? splitCleanRule(rest) : null;

      if (restClean) {
        const cleanedText =
          restClean.cleans.length > 0 ? applyCleanRules(text, restClean.cleans) : text;

        values = cleanedText ? [cleanedText] : [];
      } else {
        try {
          values = extractAllFromItem(
            toRuleItem(text),
            rest,
            context.baseUrl,
            ruleEvalOptions(context, CONTENT_FIELD_OPTIONS),
          );
        } catch (error) {
          if (isScriptAbortError(error)) {
            throw error;
          }

          // 脚本结果不是可解析内容时按无下一页处理
          values = [];
        }
      }
    } else if (text) {
      values = [text];
    }

    return values;
  }

  if (containsEvalDirective(withoutPut)) {
    const composed = await evaluateTemplate(
      withoutPut,
      toRuleItem(content),
      context,
      CONTENT_FIELD_OPTIONS,
    );

    if (templateTriggersRegexMode(withoutPut)) {
      const templateCleaned = splitCleanRule(composed);
      const output =
        templateCleaned.cleans.length > 0
          ? applyCleanRules(templateCleaned.rule, templateCleaned.cleans)
          : templateCleaned.rule;

      return output ? [output] : [];
    }

    const composedCleaned = splitCleanRule(composed);
    const values = extractAllFromItem(
      toRuleItem(content),
      composedCleaned.rule,
      context.baseUrl,
      ruleEvalOptions(context, CONTENT_FIELD_OPTIONS),
    );

    return composedCleaned.cleans.length > 0
      ? values.map((value) => applyCleanRules(value, composedCleaned.cleans))
      : values;
  }

  return extractAllFromItem(
    toRuleItem(content),
    withoutPut,
    context.baseUrl,
    ruleEvalOptions(context, CONTENT_FIELD_OPTIONS),
  );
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
  resetJsonPathErrors(context);

  try {
    const values = await evaluateContentValuesAsync(content, rule, context);
    const scriptErrors = consumeRunnerErrors(context.runner);
    const jsonPath = summarizeJsonPathErrors(consumeJsonPathErrors(context), values.length > 0);
    const errors = jsonPath.error ? [...scriptErrors, jsonPath.error] : scriptErrors;
    const failed = errors.length > 0;

    context.trace?.({
      field,
      rule,
      status: failed ? 'error' : values.length > 0 ? 'success' : 'empty',
      output: values.length > 0 ? values.join('\n') : null,
      itemCount: values.length,
      error: failed ? errors.join('；') : null,
      note: jsonPath.note,
      elapsedMs: Date.now() - startedAt,
    });
    return values;
  } catch (error) {
    consumeRunnerErrors(context.runner);
    consumeJsonPathErrors(context);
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
