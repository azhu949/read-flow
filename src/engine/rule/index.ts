import { AppError } from '@/utils/errors';

import { resolveUrl } from '../network/url';
import { attributeOf, htmlOf, parseHtml, selectNodes, textOf, type HtmlNode } from './html';
import { jsonValueToText, queryJsonPath } from './jsonpath';
import { parseFieldRule, parseSelectorChain } from './legadoSelector';
import { extractByRegex } from './regex';

/**
 * 规则执行入口。
 *
 * 规则前缀决定使用哪种解析器：
 *   @css:      CSS 选择器
 *   @json:     JSONPath
 *   @regex:    正则
 *   @xpath:    XPath（暂不支持）
 *   @js:       JavaScript（暂不支持）
 * 没有前缀时按 Legado 选择器语法处理。
 */

const CSS_PREFIX = '@css:';
const JSON_PREFIX = '@json:';
const REGEX_PREFIX = '@regex:';
const XPATH_PREFIX = '@xpath:';
const JS_PREFIX = '@js:';

export type RuleItem = { kind: 'html'; node: HtmlNode } | { kind: 'json'; value: unknown };

function assertSupported(rule: string): void {
  if (rule.startsWith(XPATH_PREFIX)) {
    throw new AppError('RULE_UNSUPPORTED', '暂不支持 XPath 规则');
  }

  if (rule.startsWith(JS_PREFIX)) {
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

function pickNodes(nodes: HtmlNode[], index: number | null, reverse: boolean): HtmlNode[] {
  if (reverse) {
    const last = nodes[nodes.length - 1];
    return last ? [last] : [];
  }

  if (index === null) {
    return nodes;
  }

  const position = index < 0 ? nodes.length + index : index;
  const target = nodes[position];

  return target ? [target] : [];
}

function readHtmlValue(node: HtmlNode, extractor: string, baseUrl?: string): string | null {
  const key = extractor.toLowerCase();

  if (key === 'text') {
    return textOf(node) || null;
  }

  if (key === 'html') {
    return htmlOf(node) || null;
  }

  const value = attributeOf(node, extractor);

  if (!value) {
    return null;
  }

  if (key === 'href' || key === 'src' || key === 'data-src' || key === 'data-original') {
    return baseUrl ? resolveUrl(baseUrl, value) : value;
  }

  return value;
}

/** 按 bookList 规则把响应拆成条目 */
export function selectItems(content: string, rule: string): RuleItem[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  assertSupported(value);

  if (value.startsWith(JSON_PREFIX)) {
    const data = parseRuleJson(content);
    const values = queryJsonPath(data, value.slice(JSON_PREFIX.length));
    const items = values.length === 1 && Array.isArray(values[0]) ? values[0] : values;

    return items.map((item) => ({ kind: 'json', value: item }));
  }

  if (value.startsWith(REGEX_PREFIX)) {
    throw new AppError('RULE_UNSUPPORTED', 'bookList 暂不支持正则规则');
  }

  if (value.startsWith(CSS_PREFIX)) {
    return selectNodes(parseHtml(content), value.slice(CSS_PREFIX.length)).map((node) => ({
      kind: 'html',
      node,
    }));
  }

  const chain = parseSelectorChain(value);

  if (!chain) {
    return [];
  }

  return pickNodes(selectNodes(parseHtml(content), chain.selector), chain.index, chain.reverse).map(
    (node) => ({ kind: 'html', node }),
  );
}

/** 在单个条目上执行字段规则 */
function extractFieldRaw(item: RuleItem, rule: string, baseUrl?: string): string | null {
  const value = rule.trim();

  if (!value) {
    return null;
  }

  assertSupported(value);

  if (item.kind === 'json') {
    if (value.startsWith(REGEX_PREFIX)) {
      const text = jsonValueToText(item.value);
      return extractByRegex(text, value.slice(REGEX_PREFIX.length))[0] ?? null;
    }

    const path = value.startsWith(JSON_PREFIX) ? value.slice(JSON_PREFIX.length) : value;
    const results = queryJsonPath(item.value, path);
    const first = results[0];
    const text = first === undefined ? '' : jsonValueToText(first);

    return text || null;
  }

  if (value.startsWith(JSON_PREFIX)) {
    const data = parseRuleJson(textOf(item.node));
    const results = queryJsonPath(data, value.slice(JSON_PREFIX.length));
    const first = results[0];
    const text = first === undefined ? '' : jsonValueToText(first);

    return text || null;
  }

  if (value.startsWith(REGEX_PREFIX)) {
    return extractByRegex(textOf(item.node), value.slice(REGEX_PREFIX.length))[0] ?? null;
  }

  if (value.startsWith(CSS_PREFIX)) {
    const target = selectNodes(item.node, value.slice(CSS_PREFIX.length))[0];
    return target ? textOf(target) || null : null;
  }

  const parsed = parseFieldRule(value);

  if (!parsed) {
    return null;
  }

  const nodes = parsed.selector ? selectNodes(item.node, parsed.selector) : [item.node];
  const target = pickNodes(nodes, parsed.index, parsed.reverse)[0];

  return target ? readHtmlValue(target, parsed.extractor, baseUrl) : null;
}

/** 对整段文本执行规则，返回全部取值 */
function extractAllRaw(content: string, rule: string, baseUrl?: string): string[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  assertSupported(value);

  if (value.startsWith(JSON_PREFIX)) {
    const data = parseRuleJson(content);

    return queryJsonPath(data, value.slice(JSON_PREFIX.length))
      .map((item) => jsonValueToText(item))
      .filter((text) => text.length > 0);
  }

  if (value.startsWith(REGEX_PREFIX)) {
    return extractByRegex(content, value.slice(REGEX_PREFIX.length));
  }

  if (value.startsWith(CSS_PREFIX)) {
    return selectNodes(parseHtml(content), value.slice(CSS_PREFIX.length))
      .map((node) => textOf(node))
      .filter((text) => text.length > 0);
  }

  const chain = parseSelectorChain(value);

  if (!chain) {
    return [];
  }

  return pickNodes(selectNodes(parseHtml(content), chain.selector), chain.index, chain.reverse)
    .map((node) => textOf(node))
    .filter((text) => text.length > 0);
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
