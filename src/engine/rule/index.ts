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
import { extractByRegex } from './regex';
import { xpathToElements, xpathToStrings } from './xpath';

/**
 * 规则执行入口。
 *
 * 规则前缀决定使用哪种解析器：
 *   @css:      CSS 选择器
 *   @json:     JSONPath
 *   @regex:    正则
 *   @xpath:    XPath（以 `/`、`//` 开头的规则自动按 XPath 处理）
 *   @js:       JavaScript（由 script.ts 处理，这里不支持）
 * 没有前缀时按 Legado 选择器语法处理。
 */

const CSS_PREFIX = '@css:';
const JSON_PREFIX = '@json:';
const REGEX_PREFIX = '@regex:';
const XPATH_PREFIX = '@xpath:';
const JS_PREFIX = '@js:';

export type RuleItem = { kind: 'html'; node: HtmlNode } | { kind: 'json'; value: unknown };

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
export function selectItems(content: string, rule: string): RuleItem[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  assertSupported(value);

  if (startsWithPrefix(value, JSON_PREFIX)) {
    const data = parseRuleJson(content);

    return selectJsonItems(data, value.slice(JSON_PREFIX.length));
  }

  if (startsWithPrefix(value, REGEX_PREFIX)) {
    throw new AppError('RULE_UNSUPPORTED', 'bookList 暂不支持正则规则');
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineItemLists(
      combined.parts.map((part) => selectItems(content, part)),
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
function extractFieldRaw(item: RuleItem, rule: string, baseUrl?: string): string | null {
  const value = rule.trim();

  if (!value) {
    return null;
  }

  assertSupported(value);

  if (startsWithPrefix(value, REGEX_PREFIX)) {
    const source = item.kind === 'json' ? jsonValueToText(item.value) : textOf(item.node);

    return extractByRegex(source, value.slice(REGEX_PREFIX.length))[0] ?? null;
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
      combined.parts.map((part) => extractFieldRaw(item, part, baseUrl)),
      combined.operator,
    );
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
function extractAllRawFromItem(item: RuleItem, rule: string, baseUrl?: string): string[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  assertSupported(value);

  if (startsWithPrefix(value, REGEX_PREFIX)) {
    const source = item.kind === 'json' ? jsonValueToText(item.value) : textOf(item.node);

    return extractByRegex(source, value.slice(REGEX_PREFIX.length));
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
      combined.parts.map((part) => extractAllRawFromItem(item, part, baseUrl)),
      combined.operator,
    );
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

export function extractAllFromItem(item: RuleItem, rule: string, baseUrl?: string): string[] {
  const cleaned = splitCleanRule(rule);
  const values = extractAllRawFromItem(item, cleaned.rule, baseUrl);

  if (cleaned.cleans.length === 0) {
    return values;
  }

  return values.map((value) => applyCleanRules(value, cleaned.cleans));
}

/** 对整段文本执行规则，返回全部取值 */
function extractAllRaw(content: string, rule: string, baseUrl?: string): string[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  assertSupported(value);

  if (startsWithPrefix(value, REGEX_PREFIX)) {
    return extractByRegex(content, value.slice(REGEX_PREFIX.length));
  }

  if (startsWithPrefix(value, JSON_PREFIX)) {
    return evaluateJsonAll(parseRuleJson(content), value.slice(JSON_PREFIX.length));
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineStringLists(
      combined.parts.map((part) => extractAllRaw(content, part, baseUrl)),
      combined.operator,
    );
  }

  const root = parseHtml(content);

  if (isXPathRule(value)) {
    const expression = xpathExpression(value);

    return expression ? xpathToStrings(root, expression) : [];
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

/**
 * 拆分规则末尾的净化段：`规则##正则##替换`。
 *
 * Legado 用这种写法清理书名里的别名、站点后缀等噪音，
 * 替换内容为空表示删除匹配内容。
 */
export function splitCleanRule(rule: string): { rule: string; cleans: CleanRule[] } {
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

/** 在单个条目上执行字段规则，支持 ##正则## 净化 */
export function extractField(item: RuleItem, rule: string, baseUrl?: string): string | null {
  const cleaned = splitCleanRule(rule);
  const value = extractFieldRaw(item, cleaned.rule, baseUrl);

  if (value === null) {
    return null;
  }

  return cleaned.cleans.length > 0 ? applyCleanRules(value, cleaned.cleans) : value;
}

/** 对整段文本执行规则，返回全部取值，支持 ##正则## 净化 */
export function extractAll(content: string, rule: string, baseUrl?: string): string[] {
  const cleaned = splitCleanRule(rule);
  const values = extractAllRaw(content, cleaned.rule, baseUrl);

  if (cleaned.cleans.length === 0) {
    return values;
  }

  return values.map((value) => applyCleanRules(value, cleaned.cleans));
}

export function extractFirst(content: string, rule: string, baseUrl?: string): string | null {
  return extractAll(content, rule, baseUrl)[0] ?? null;
}

export { parseHtml, selectNodes, textOf, type HtmlNode };
