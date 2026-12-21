import { AppError } from '@/utils/errors';

import { resolveUrl } from '../network/url';
import {
  attributeOf,
  htmlOf,
  outerHtmlOf,
  ownTextOf,
  parseHtml,
  selectNodes,
  textNodesOf,
  textOf,
  type HtmlNode,
} from './html';
import { jsonValueToText, queryJsonPath } from './jsonpath';
import {
  parseCssFieldRule,
  parseCssStages,
  parseFieldRule,
  parseSelectorStages,
  splitCombinedRule,
  type CombineOperator,
  type SelectorStage,
} from './legadoSelector';
import { extractByRegex, extractRegexGroups, MAX_LIST_ITEMS } from './regex';
import {
  containsRuleTemplate,
  EVAL_TOKEN_PATTERN,
  extractPutRules,
  getRuleVariableKey,
  isRuleExpression,
  readRuleVariable,
  replaceGroupReferences,
  writeRuleVariable,
  type RuleEvalOptions,
} from './ruleSyntax';
import { xpathToElements, xpathToStrings } from './xpath';

export type { RuleEvalOptions, RuleVariables } from './ruleSyntax';

/**
 * 规则执行入口。
 *
 * 规则前缀决定使用哪种解析器：
 *   @css:      CSS 选择器
 *   @json:     JSONPath
 *   @regex:    正则（与 `:` 前缀正则模式语义一致，字段/整段规则额外支持 `##替换`）
 *   @xpath:    XPath（以 `/`、`//` 开头的规则自动按 XPath 处理）
 *   @js:       JavaScript（由 script.ts 处理，这里不支持）
 * 没有前缀时按 Legado 选择器语法处理。
 */

const CSS_PREFIX = '@css:';
const JSON_PREFIX = '@json:';
const REGEX_PREFIX = '@regex:';
const XPATH_PREFIX = '@xpath:';
const JS_PREFIX = '@js:';

export type RuleItem =
  | { kind: 'html'; node: HtmlNode }
  | { kind: 'json'; value: unknown }
  /** `:` 前缀正则列表产生的分组数组，索引 0 是整段匹配 */
  | { kind: 'regex'; groups: string[] };

function startsWithPrefix(value: string, prefix: string): boolean {
  return value.slice(0, prefix.length).toLowerCase() === prefix;
}

function stripPrefix(prefix: string, value: string): string {
  return startsWithPrefix(value, prefix) ? value.slice(prefix.length) : value;
}

function isXPathRule(value: string): boolean {
  return (
    startsWithPrefix(value, XPATH_PREFIX) ||
    value.startsWith('/') ||
    value.startsWith('./') ||
    value.startsWith('../')
  );
}

function xpathExpression(value: string): string {
  return stripPrefix(XPATH_PREFIX, value).trim();
}

function assertSupported(rule: string): void {
  if (startsWithPrefix(rule, JS_PREFIX)) {
    throw new AppError('RULE_UNSUPPORTED', '暂不支持 JavaScript 规则');
  }
}

export function parseRuleJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    throw new AppError('VALIDATION_FAILED', '响应内容不是合法的 JSON');
  }
}

/** 内部调用保证有变量表：调用方未提供时用本次求值的临时表，至少让同一条规则里的 @put/@get 互通 */
function normalizeEvalOptions(options?: RuleEvalOptions): RuleEvalOptions {
  return options?.variables ? options : { ...(options ?? {}), variables: {} };
}

/** 把整段响应按内容判断为 JSON 或 HTML，供 @put 与规则模板求值 */
function createContentItem(content: string): RuleItem {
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

/** 求值并写入一条规则上的 `@put` 变量（同步版） */
function applyPutRulesSync(
  item: RuleItem,
  putMap: Record<string, string>,
  baseUrl: string | undefined,
  options: RuleEvalOptions,
): void {
  const entries = Object.entries(putMap);

  if (entries.length === 0 || !options.variables) {
    return;
  }

  for (const [key, valueRule] of entries) {
    const value = extractField(item, valueRule, baseUrl, options) ?? '';
    writeRuleVariable(options.variables, key, value);
  }
}

/**
 * 同步替换规则里的 `@get:{key}` 与规则型 `{{...}}`。
 *
 * 命中后整条规则按文本模板输出（对应 Legado 的隐式 Regex 模式）；
 * JS 型 `{{表达式}}` 同步层无法求值，保留原文并交由异步层处理。
 */
function resolveRuleTemplates(
  item: RuleItem,
  rule: string,
  baseUrl: string | undefined,
  options: RuleEvalOptions,
): { matched: boolean; text: string } {
  let output = '';
  let cursor = 0;
  let matched = false;
  const appendText = (text: string) => {
    output += item.kind === 'regex' ? replaceGroupReferences(text, item.groups) : text;
  };

  for (const token of rule.matchAll(EVAL_TOKEN_PATTERN)) {
    const index = token.index ?? 0;
    const text = token[0];
    appendText(rule.slice(cursor, index));
    const variableKey = getRuleVariableKey(text);

    if (variableKey !== null) {
      matched = true;
      output += readRuleVariable(options.variables, variableKey);
    } else {
      const inner = text.slice(2, -2).trim();

      if (inner && isRuleExpression(inner) && !inner.includes('{{')) {
        matched = true;
        output += extractField(item, inner, baseUrl, options) ?? '';
      } else {
        output += text;
      }
    }

    cursor = index + text.length;
  }

  appendText(rule.slice(cursor));
  return { matched, text: output };
}

function combineItemLists(lists: RuleItem[][], operator: CombineOperator): RuleItem[] {
  if (operator === '||') {
    return lists.find((list) => list.length > 0) ?? [];
  }

  if (operator === '&&') {
    return lists.flat();
  }

  const result: RuleItem[] = [];
  const longest = lists.reduce((max, list) => Math.max(max, list.length), 0);

  for (let index = 0; index < longest; index += 1) {
    for (const list of lists) {
      const item = list[index];

      if (item) {
        result.push(item);
      }
    }
  }

  return result;
}

function combineStringLists(lists: string[][], operator: CombineOperator): string[] {
  if (operator === '||') {
    return lists.find((list) => list.length > 0) ?? [];
  }

  if (operator === '&&') {
    return lists.flat();
  }

  const result: string[] = [];
  const longest = lists.reduce((max, list) => Math.max(max, list.length), 0);

  for (let index = 0; index < longest; index += 1) {
    for (const list of lists) {
      const value = list[index];

      if (value !== undefined) {
        result.push(value);
      }
    }
  }

  return result;
}

function combineFieldValues(values: (string | null)[], operator: CombineOperator): string | null {
  if (operator === '||') {
    return values.find((value) => value !== null && value !== '') ?? null;
  }

  if (operator === '&&') {
    const present = values.filter((value): value is string => value !== null && value !== '');

    return present.length > 0 ? present.join('\n') : null;
  }

  const lines = values.map((value) => (value ? value.split('\n') : []));
  const longest = lines.reduce((max, list) => Math.max(max, list.length), 0);
  const merged: string[] = [];

  for (let index = 0; index < longest; index += 1) {
    for (const list of lines) {
      const line = list[index];

      if (line !== undefined && line !== '') {
        merged.push(line);
      }
    }
  }

  return merged.length > 0 ? merged.join('\n') : null;
}

function selectStageCandidates(parent: HtmlNode, stage: SelectorStage): HtmlNode[] {
  switch (stage.kind) {
    case 'children':
      return parent.children;

    case 'text': {
      const needle = stage.raw.toLowerCase();

      if (!needle) {
        return [];
      }

      return parent
        .querySelectorAll('*')
        .filter((node) => ownTextOf(node).toLowerCase().includes(needle));
    }

    default:
      return stage.css ? selectNodes(parent, stage.css) : [];
  }
}

function applyStageIndex(nodes: HtmlNode[], stage: SelectorStage): HtmlNode[] {
  if (nodes.length === 0) {
    return nodes;
  }

  if (stage.reverse) {
    const last = nodes[nodes.length - 1];
    return last ? [last] : [];
  }

  const index = stage.index;

  if (!index) {
    return nodes;
  }

  const length = nodes.length;
  const selected: number[] = [];
  const seen = new Set<number>();

  const addIndex = (raw: number) => {
    const value = raw < 0 ? length + raw : raw;

    if (value >= 0 && value < length && !seen.has(value)) {
      seen.add(value);
      selected.push(value);
    }
  };

  for (const item of index.items) {
    if (item.kind === 'index') {
      addIndex(item.value);
      continue;
    }

    let start = item.start ?? 0;
    let end = item.end ?? length - 1;

    if (start < 0) {
      start += length;
    }

    if (end < 0) {
      end += length;
    }

    if ((start < 0 && end < 0) || (start >= length && end >= length)) {
      continue;
    }

    start = Math.min(Math.max(start, 0), length - 1);
    end = Math.min(Math.max(end, 0), length - 1);

    const direction = end >= start ? 1 : -1;
    let step = item.step;

    if (step === 0) {
      continue;
    }

    if ((step > 0 ? 1 : -1) !== direction) {
      step = -step;
    }

    let cursor = start;
    let guard = length * 2 + 4;

    while ((step > 0 ? cursor <= end : cursor >= end) && guard > 0) {
      addIndex(cursor);
      cursor += step;
      guard -= 1;
    }
  }

  if (index.exclude) {
    return nodes.filter((_, position) => !seen.has(position));
  }

  return selected
    .map((position) => nodes[position])
    .filter((node): node is HtmlNode => node !== undefined);
}

/** 逐段执行选择器链，每段选择后应用该段索引，再交给下一段 */
function runSelectorChain(parents: HtmlNode[], stages: SelectorStage[]): HtmlNode[] {
  let current = parents;

  for (const stage of stages) {
    const next: HtmlNode[] = [];
    const seen = new Set<HtmlNode>();

    for (const parent of current) {
      const candidates = applyStageIndex(selectStageCandidates(parent, stage), stage);

      for (const node of candidates) {
        if (!seen.has(node)) {
          seen.add(node);
          next.push(node);
        }
      }
    }

    current = next;

    if (current.length === 0) {
      break;
    }
  }

  return current;
}

function readHtmlValue(node: HtmlNode, extractor: string, baseUrl?: string): string | null {
  const key = extractor.toLowerCase();

  if (key === 'text') {
    return textOf(node) || null;
  }

  if (key === 'html') {
    return htmlOf(node) || null;
  }

  if (key === 'all') {
    return outerHtmlOf(node) || null;
  }

  if (key === 'owntext') {
    return ownTextOf(node) || null;
  }

  if (key === 'textnodes') {
    return textNodesOf(node) || null;
  }

  const value = attributeOf(node, extractor);

  if (!value) {
    return null;
  }

  if (
    key === 'href' ||
    key === 'src' ||
    key === 'xlink:href' ||
    key === 'data-src' ||
    key === 'data-original'
  ) {
    return baseUrl ? resolveUrl(baseUrl, value) : value;
  }

  return value;
}

function evaluateJsonField(data: unknown, rule: string): string | null {
  const value = rule.trim();

  if (!value) {
    return null;
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineFieldValues(
      combined.parts.map((part) => evaluateJsonField(data, stripPrefix(JSON_PREFIX, part))),
      combined.operator,
    );
  }

  const results = queryJsonPath(data, stripPrefix(JSON_PREFIX, value));
  const first = results[0];
  const text = first === undefined ? '' : jsonValueToText(first);

  return text || null;
}

function evaluateJsonAll(data: unknown, rule: string): string[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineStringLists(
      combined.parts.map((part) => evaluateJsonAll(data, stripPrefix(JSON_PREFIX, part))),
      combined.operator,
    );
  }

  return queryJsonPath(data, stripPrefix(JSON_PREFIX, value))
    .map((item) => jsonValueToText(item))
    .filter((text) => text.length > 0);
}

function jsonItemsFromPath(data: unknown, rule: string): RuleItem[] {
  const values = queryJsonPath(data, stripPrefix(JSON_PREFIX, rule.trim()));
  const items = values.length === 1 && Array.isArray(values[0]) ? values[0] : values;

  return items.map((item) => ({ kind: 'json', value: item }));
}

/** `:` 前缀与 `@regex:` 列表规则产出的正则条目 */
function regexItems(content: string, rule: string): RuleItem[] {
  return extractRegexGroups(content, rule, MAX_LIST_ITEMS).map((groups) => ({
    kind: 'regex' as const,
    groups,
  }));
}

/** 伪类与伪元素形态的规则（`:eq(0)`、`:not(.a)`、`::before` 等）仍按选择器解析 */
const COLON_PSEUDO = /^:{1,2}[A-Za-z][-A-Za-z]*(?:\(|$)/;

/**
 * 读取正则规则的模式：`@regex:模式` 与 Legado 的 `:模式` 前缀等价，
 * 后者需排除 `:eq(0)` 这类伪类选择器（与号冲突时 Legado 也只在列表规则识别）。
 *
 * Legado 的 AnalyzeRule 只在 allInOne（搜索列表、发现列表、详情预加载、目录列表）
 * 时把 `:` 开头的规则当作正则；字段规则里的 `:xxx` 走的是默认选择器解析。
 * 因此 `allowColon` 只在列表规则（selectItems）传 true，字段与整段规则默认关闭。
 */
function regexPatternOf(rule: string, allowColon = false): string | null {
  const pattern = startsWithPrefix(rule, REGEX_PREFIX)
    ? rule.slice(REGEX_PREFIX.length)
    : allowColon && rule.startsWith(':') && !COLON_PSEUDO.test(rule)
      ? rule.slice(1)
      : null;

  // 空模式会匹配任意位置，按非正则规则处理，避免把只有前缀的规则当成有效正则
  return pattern && pattern.trim().length > 0 ? pattern : null;
}

/** 规则里是否含 `$1`~`$99` 分组引用（`$0` 与 `$.` 路径不算） */
function hasRegexGroupReference(rule: string): boolean {
  return /\$[1-9]\d?/.test(rule);
}

function selectJsonItems(data: unknown, rule: string): RuleItem[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineItemLists(
      combined.parts.map((part) => selectJsonItems(data, stripPrefix(JSON_PREFIX, part))),
      combined.operator,
    );
  }

  return jsonItemsFromPath(data, value);
}

/** 按 bookList 规则把响应拆成条目 */
export function selectItems(content: string, rule: string, options?: RuleEvalOptions): RuleItem[] {
  const trimmed = rule.trim();

  if (!trimmed) {
    return [];
  }

  const effective = normalizeEvalOptions(options);
  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    applyPutRulesSync(createContentItem(content), put.putMap, undefined, effective);
  }

  const value = put.rule.trim();

  if (!value) {
    return [];
  }

  assertSupported(value);

  // `:` 前缀与 `@regex:` 是同一套 Legado 正则列表模式：整段规则按正则切分，不支持组合运算符
  const listPattern = regexPatternOf(value, true);

  if (listPattern !== null) {
    return regexItems(content, listPattern);
  }

  if (startsWithPrefix(value, JSON_PREFIX)) {
    const data = parseRuleJson(content);

    return selectJsonItems(data, value.slice(JSON_PREFIX.length));
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineItemLists(
      combined.parts.map((part) => selectItems(content, part, effective)),
      combined.operator,
    );
  }

  const root = parseHtml(content);

  if (isXPathRule(value)) {
    const expression = xpathExpression(value);

    return expression
      ? xpathToElements(root, expression).map((node) => ({ kind: 'html' as const, node }))
      : [];
  }

  if (value.startsWith('@@')) {
    const stages = parseCssStages(value.slice(2));

    return runSelectorChain([root], stages).map((node) => ({ kind: 'html' as const, node }));
  }

  if (startsWithPrefix(value, CSS_PREFIX)) {
    const stages = parseCssStages(value.slice(CSS_PREFIX.length));

    return runSelectorChain([root], stages).map((node) => ({ kind: 'html' as const, node }));
  }

  const stages = parseSelectorStages(value);

  if (stages.length === 0) {
    return [];
  }

  return runSelectorChain([root], stages).map((node) => ({ kind: 'html' as const, node }));
}

/** 在单个条目上执行字段规则 */
function extractFieldRaw(
  item: RuleItem,
  rule: string,
  baseUrl: string | undefined,
  options: RuleEvalOptions,
): string | null {
  const value = rule.trim();

  if (!value) {
    return null;
  }

  assertSupported(value);

  // 正则条目是列表规则产生的分组数组：含 $n 时按文本模板返回；
  // 不含 $n 时把首个捕获组（无捕获组时取整段匹配）当作新内容再走正常解析，
  // 否则 `.author@text`、`@json:$.author` 这类字段规则会把规则原文当成取值
  if (item.kind === 'regex') {
    if (hasRegexGroupReference(value)) {
      const text = replaceGroupReferences(value, item.groups);
      return text || null;
    }

    const groupText = item.groups[1] ?? item.groups[0] ?? '';

    return groupText
      ? extractFieldRaw(createContentItem(groupText), value, baseUrl, options)
      : null;
  }

  const regexPattern = regexPatternOf(value);

  if (regexPattern !== null) {
    const source = item.kind === 'json' ? jsonValueToText(item.value) : textOf(item.node);

    return extractByRegex(source, regexPattern)[0] ?? null;
  }

  if (startsWithPrefix(value, JSON_PREFIX)) {
    const body = value.slice(JSON_PREFIX.length);

    if (item.kind === 'json') {
      return evaluateJsonField(item.value, body);
    }

    return evaluateJsonField(parseRuleJson(textOf(item.node)), body);
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineFieldValues(
      combined.parts.map((part) => extractFieldRaw(item, part, baseUrl, options)),
      combined.operator,
    );
  }

  // `@@` 强制按 CSS 选择器解析，忽略 `/`、`$` 等默认前缀推断
  if (value.startsWith('@@')) {
    if (item.kind !== 'html') {
      return null;
    }

    const parsed = parseCssFieldRule(value.slice(2));
    const target = runSelectorChain([item.node], parsed.stages)[0];

    return target ? readHtmlValue(target, parsed.extractor, baseUrl) : null;
  }

  if (item.kind === 'json') {
    return evaluateJsonField(item.value, value);
  }

  if (isXPathRule(value)) {
    const expression = xpathExpression(value);

    if (!expression) {
      return null;
    }

    const values = xpathToStrings(item.node, expression);

    return values.length > 0 ? values.join('\n') : null;
  }

  if (startsWithPrefix(value, CSS_PREFIX)) {
    const parsed = parseCssFieldRule(value.slice(CSS_PREFIX.length));
    const target = runSelectorChain([item.node], parsed.stages)[0];

    return target ? readHtmlValue(target, parsed.extractor, baseUrl) : null;
  }

  const parsed = parseFieldRule(value);

  if (!parsed) {
    return null;
  }

  const nodes =
    parsed.stages.length > 0 ? runSelectorChain([item.node], parsed.stages) : [item.node];
  const target = nodes[0];

  return target ? readHtmlValue(target, parsed.extractor, baseUrl) : null;
}

/** 在单个条目上执行字段规则并返回全部取值，对应 Legado 的 getStringList */
function extractAllRawFromItem(
  item: RuleItem,
  rule: string,
  baseUrl: string | undefined,
  options: RuleEvalOptions,
): string[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  assertSupported(value);

  if (item.kind === 'regex') {
    if (!hasRegexGroupReference(value)) {
      const groupText = item.groups[1] ?? item.groups[0] ?? '';

      return groupText
        ? extractAllRawFromItem(createContentItem(groupText), value, baseUrl, options)
        : [];
    }

    return replaceGroupReferences(value, item.groups)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  const regexPattern = regexPatternOf(value);

  if (regexPattern !== null) {
    const source = item.kind === 'json' ? jsonValueToText(item.value) : textOf(item.node);

    return extractByRegex(source, regexPattern);
  }

  if (startsWithPrefix(value, JSON_PREFIX)) {
    const body = value.slice(JSON_PREFIX.length);

    if (item.kind === 'json') {
      return evaluateJsonAll(item.value, body);
    }

    return evaluateJsonAll(parseRuleJson(textOf(item.node)), body);
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineStringLists(
      combined.parts.map((part) => extractAllRawFromItem(item, part, baseUrl, options)),
      combined.operator,
    );
  }

  if (value.startsWith('@@')) {
    if (item.kind !== 'html') {
      return [];
    }

    const parsed = parseCssFieldRule(value.slice(2));
    const nodes = runSelectorChain([item.node], parsed.stages);

    return nodes
      .map((node) => readHtmlValue(node, parsed.extractor, baseUrl))
      .filter((text): text is string => text !== null && text.length > 0);
  }

  if (item.kind === 'json') {
    return evaluateJsonAll(item.value, value);
  }

  if (isXPathRule(value)) {
    const expression = xpathExpression(value);

    return expression ? xpathToStrings(item.node, expression) : [];
  }

  if (startsWithPrefix(value, CSS_PREFIX)) {
    const parsed = parseCssFieldRule(value.slice(CSS_PREFIX.length));
    const nodes = runSelectorChain([item.node], parsed.stages);

    return nodes
      .map((node) => readHtmlValue(node, parsed.extractor, baseUrl))
      .filter((text): text is string => text !== null && text.length > 0);
  }

  const parsed = parseFieldRule(value);

  if (!parsed) {
    return [];
  }

  const nodes =
    parsed.stages.length > 0 ? runSelectorChain([item.node], parsed.stages) : [item.node];

  return nodes
    .map((node) => readHtmlValue(node, parsed.extractor, baseUrl))
    .filter((text): text is string => text !== null && text.length > 0);
}

export function extractAllFromItem(
  item: RuleItem,
  rule: string,
  baseUrl?: string,
  options?: RuleEvalOptions,
): string[] {
  const trimmed = rule.trim();

  if (!trimmed) {
    return [];
  }

  const effective = normalizeEvalOptions(options);
  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    applyPutRulesSync(item, put.putMap, baseUrl, effective);
  }

  const working = put.rule.trim();

  if (!working) {
    return [];
  }

  const cleaned = splitCleanRule(working, item.kind === 'regex');

  if (containsRuleTemplate(cleaned.rule)) {
    const template = resolveRuleTemplates(item, cleaned.rule, baseUrl, effective);

    if (template.matched) {
      const output =
        cleaned.cleans.length > 0 ? applyCleanRules(template.text, cleaned.cleans) : template.text;
      return output ? [output] : [];
    }
  }

  const values = extractAllRawFromItem(item, cleaned.rule, baseUrl, effective);

  if (cleaned.cleans.length === 0) {
    return values;
  }

  return values.map((value) => applyCleanRules(value, cleaned.cleans));
}

/** 对整段文本执行规则，返回全部取值 */
function extractAllRaw(
  content: string,
  rule: string,
  baseUrl: string | undefined,
  options: RuleEvalOptions,
): string[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  assertSupported(value);

  const regexPattern = regexPatternOf(value);

  if (regexPattern !== null) {
    return extractByRegex(content, regexPattern);
  }

  if (startsWithPrefix(value, JSON_PREFIX)) {
    return evaluateJsonAll(parseRuleJson(content), value.slice(JSON_PREFIX.length));
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineStringLists(
      combined.parts.map((part) => extractAllRaw(content, part, baseUrl, options)),
      combined.operator,
    );
  }

  const root = parseHtml(content);

  if (isXPathRule(value)) {
    const expression = xpathExpression(value);

    return expression ? xpathToStrings(root, expression) : [];
  }

  if (value.startsWith('@@')) {
    const parsed = parseCssFieldRule(value.slice(2));
    const nodes = runSelectorChain([root], parsed.stages);

    return nodes
      .map((node) => readHtmlValue(node, parsed.extractor, baseUrl))
      .filter((text): text is string => text !== null && text.length > 0);
  }

  if (startsWithPrefix(value, CSS_PREFIX)) {
    const parsed = parseCssFieldRule(value.slice(CSS_PREFIX.length));
    const nodes = runSelectorChain([root], parsed.stages);

    return nodes
      .map((node) => readHtmlValue(node, parsed.extractor, baseUrl))
      .filter((text): text is string => text !== null && text.length > 0);
  }

  const parsed = parseFieldRule(value);

  if (!parsed) {
    return [];
  }

  const nodes = parsed.stages.length > 0 ? runSelectorChain([root], parsed.stages) : [root];

  return nodes
    .map((node) => readHtmlValue(node, parsed.extractor, baseUrl))
    .filter((text): text is string => text !== null && text.length > 0);
}

export interface CleanRule {
  pattern: string;
  replacement: string;
}

/** 统计规则里 `##` 分隔符的出现次数，用于区分正则替换写法与净化段写法 */
function countCleanSeparators(rule: string): number {
  return rule.split('##').length - 1;
}

/**
 * 拆分规则末尾的净化段：`规则##正则##替换`。
 *
 * Legado 用这种写法清理书名里的别名、站点后缀等噪音，
 * 替换内容为空表示删除匹配内容。
 *
 * `regexItem` 表示这条规则作用在正则列表条目（`:` / `@regex:` 列表产出）上：
 * 列表阶段已经完成正则匹配，此处的 `##` 只可能是字段规则的净化段，
 * 不能按正则规则自身的 `##替换` 语义整段保留，否则待删除的词会留在结果里。
 */
export function splitCleanRule(
  rule: string,
  regexItem = false,
): { rule: string; cleans: CleanRule[] } {
  // `@regex:pattern##replace` 只有一段 `##` 时是正则自身的替换语法，不拆成净化段；
  // `规则##模式##替换`（两段及以上）仍是 Legado 的净化写法，必须继续按净化拆分，
  // 否则字段值会变成整段响应替换后的全文
  if (!regexItem && regexPatternOf(rule.trim()) !== null && countCleanSeparators(rule) < 2) {
    return { rule, cleans: [] };
  }

  const index = rule.indexOf('##');

  if (index < 0) {
    return { rule, cleans: [] };
  }

  const base = rule.slice(0, index).trim();
  const segments = rule.slice(index + 2).split('##');
  const cleans: CleanRule[] = [];

  for (let position = 0; position + 1 < segments.length; position += 2) {
    const pattern = segments[position] ?? '';
    const replacement = segments[position + 1] ?? '';

    if (pattern.trim()) {
      cleans.push({ pattern, replacement });
    }
  }

  return { rule: base || rule, cleans };
}

/** 解析 Java 风格的内联标志前缀 `(?m) (?s) (?i)` 并映射到 JS 正则标志 */
function compileRegex(pattern: string, flags: string): RegExp | null {
  let source = pattern;
  let finalFlags = flags;
  const leading = /^(?:\(\?[ims]+\))+/.exec(source);

  if (leading) {
    const inline = leading[0];

    for (const match of inline.matchAll(/\(\?([ims]+)\)/g)) {
      for (const flag of match[1] ?? '') {
        if (!finalFlags.includes(flag)) {
          finalFlags += flag;
        }
      }
    }

    source = source.slice(inline.length);
  }

  try {
    return new RegExp(source, finalFlags);
  } catch {
    return null;
  }
}

export function applyCleanRules(text: string, cleans: readonly CleanRule[]): string {
  let result = text;

  cleans.forEach(({ pattern, replacement }) => {
    const regex = compileRegex(pattern, 'g');

    if (regex) {
      result = result.replace(regex, replacement);
    }
  });

  return result;
}

export interface ReplaceRegexRule {
  pattern: string;
  replacement: string;
  /** 只替换首个匹配（`##正则##替换###`） */
  replaceFirst: boolean;
}

/**
 * 解析 Legado 的 `##正则##替换` 替换规则。
 *
 * 替换内容可省略，表示删除匹配内容；末尾多带一组 `##`
 * （`##正则##替换###`）表示只替换首个匹配。
 */
export function parseReplaceRegexRule(rule: string): ReplaceRegexRule | null {
  const trimmed = rule.trim();

  if (!trimmed.startsWith('##')) {
    return null;
  }

  const segments = trimmed.slice(2).split('##');
  const pattern = segments[0] ?? '';

  if (!pattern) {
    return null;
  }

  return {
    pattern,
    replacement: segments[1] ?? '',
    replaceFirst: segments.length > 2,
  };
}

/** 执行一条 `##正则##替换` 规则；非法正则按原文返回 */
export function applyReplaceRegex(text: string, rule: ReplaceRegexRule): string {
  const regex = compileRegex(rule.pattern, rule.replaceFirst ? '' : 'g');

  return regex ? text.replace(regex, rule.replacement) : text;
}

/** 在单个条目上执行字段规则，支持 ##正则## 净化、@put/@get 与含规则模板 */
export function extractField(
  item: RuleItem,
  rule: string,
  baseUrl?: string,
  options?: RuleEvalOptions,
): string | null {
  const trimmed = rule.trim();

  if (!trimmed) {
    return null;
  }

  const effective = normalizeEvalOptions(options);
  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    applyPutRulesSync(item, put.putMap, baseUrl, effective);
  }

  const working = put.rule.trim();

  if (!working) {
    return null;
  }

  const cleaned = splitCleanRule(working, item.kind === 'regex');

  if (containsRuleTemplate(cleaned.rule)) {
    const template = resolveRuleTemplates(item, cleaned.rule, baseUrl, effective);

    if (template.matched) {
      const output =
        cleaned.cleans.length > 0 ? applyCleanRules(template.text, cleaned.cleans) : template.text;
      return output || null;
    }
  }

  const value = extractFieldRaw(item, cleaned.rule, baseUrl, effective);

  if (value === null) {
    return null;
  }

  return cleaned.cleans.length > 0 ? applyCleanRules(value, cleaned.cleans) : value;
}

/** 对整段文本执行规则，返回全部取值，支持 ##正则## 净化、@put/@get 与含规则模板 */
export function extractAll(
  content: string,
  rule: string,
  baseUrl?: string,
  options?: RuleEvalOptions,
): string[] {
  const trimmed = rule.trim();

  if (!trimmed) {
    return [];
  }

  const effective = normalizeEvalOptions(options);
  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    applyPutRulesSync(createContentItem(content), put.putMap, baseUrl, effective);
  }

  const working = put.rule.trim();

  if (!working) {
    return [];
  }

  const cleaned = splitCleanRule(working);

  if (containsRuleTemplate(cleaned.rule)) {
    const template = resolveRuleTemplates(
      createContentItem(content),
      cleaned.rule,
      baseUrl,
      effective,
    );

    if (template.matched) {
      const output =
        cleaned.cleans.length > 0 ? applyCleanRules(template.text, cleaned.cleans) : template.text;
      return output ? [output] : [];
    }
  }

  const values = extractAllRaw(content, cleaned.rule, baseUrl, effective);

  if (cleaned.cleans.length === 0) {
    return values;
  }

  return values.map((value) => applyCleanRules(value, cleaned.cleans));
}

export function extractFirst(
  content: string,
  rule: string,
  baseUrl?: string,
  options?: RuleEvalOptions,
): string | null {
  return extractAll(content, rule, baseUrl, options)[0] ?? null;
}

export { parseHtml, selectNodes, textOf, type HtmlNode };
