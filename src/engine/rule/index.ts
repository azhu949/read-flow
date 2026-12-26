import { AppError } from '@/utils/errors';
import { decodeHtmlEntities } from '@/features/local-books/epub/html';

import {
  attributeOf,
  blockTextOf,
  dataOf,
  firstTextCharOf,
  htmlOf,
  outerHtmlOf,
  ownTextOf,
  parseHtml,
  parseXPathHtml,
  selectNodes,
  selectNodesLenient,
  textNodesOf,
  textOf,
  type HtmlNode,
} from './html';
import { tryCompileJavaRegex } from './javaRegex';
import { hasJsonPathTemplate, jsonValueToText, queryJsonPath } from './jsonpath';
import {
  parseCssFieldRule,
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
  findCleanSeparator,
  getRuleVariableKey,
  hasGroupReference,
  isRuleExpression,
  normalizeTemplateRuleExpression,
  readRuleVariable,
  replaceGroupReferences,
  templateTriggersRegexMode,
  writeRuleVariable,
  type RuleEvalOptions,
} from './ruleSyntax';
import { xpathToElements, xpathToStrings } from './xpath';

export type { RuleEvalOptions, RuleFieldOptions, RuleVariables } from './ruleSyntax';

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
  | {
      kind: 'html';
      node: HtmlNode;
      /** 整段字符串原文，供纯净化及 XPath 表格片段求值使用 */ raw?: string;
    }
  | { kind: 'json'; value: unknown; raw?: string }
  /** `:` 前缀正则列表产生的分组数组，索引 0 是整段匹配 */
  | { kind: 'regex'; groups: string[] };

function startsWithPrefix(value: string, prefix: string): boolean {
  return value.slice(0, prefix.length).toLowerCase() === prefix;
}

function stripPrefix(prefix: string, value: string): string {
  return startsWithPrefix(value, prefix) ? value.slice(prefix.length) : value;
}

function isXPathRule(value: string, input: RuleItem | string): boolean {
  if (startsWithPrefix(value, XPATH_PREFIX)) {
    return true;
  }

  if (!value.startsWith('/') && !value.startsWith('./') && !value.startsWith('../')) {
    return false;
  }

  // JSON 上下文中的 /book/{$.id} 交给 JSONPath 模板渲染，显式 XPath 始终优先。
  if (!hasJsonPathTemplate(value)) {
    return true;
  }

  if (typeof input === 'string') {
    return !isJsonContent(input);
  }

  if (input.kind === 'html') {
    return !looksLikeJsonText(input.node) || !isJsonContent(textOf(input.node));
  }

  return input.kind !== 'json';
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
export function createContentItem(content: string): RuleItem {
  const trimmed = content.trim();

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { kind: 'json', value: JSON.parse(trimmed), raw: content };
    } catch {
      // 落到 HTML 分支
    }
  }

  // 通用条目按普通 HTML 解析；XPath 求值时再按原文做表格片段包裹
  return { kind: 'html', node: parseHtml(content), raw: content };
}

/** 规则以 `$.` / `$[` 开头时强制走 JSONPath，对应 Legado 的 JSON 模式推断 */
function isJsonPrefixedRule(rule: string): boolean {
  return rule.startsWith('$.') || rule.startsWith('$[');
}

/** 条目首个有效文本字符是否为 JSON 起始符，避免对每个 HTML 条目做完整 textOf */
function looksLikeJsonText(node: HtmlNode): boolean {
  const ch = firstTextCharOf(node);

  return ch === '{' || ch === '[';
}

/** 内容是否为 JSON 对象或数组（对齐 Legado AnalyzeRule.isJSON：仅 `{` / `[` 开头的可解析文本） */
function isJsonContent(content: string): boolean {
  const trimmed = content.trim();

  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
    return false;
  }

  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

/** 自动推断 JSON 模式时的安全解析：非 JSON 内容返回 undefined，交给其它模式处理 */
function tryParseRuleJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return undefined;
  }
}

/**
 * 显式 HTML 模式（`@CSS:` / `@@`）作用在 JSON 条目上时，
 * 把 JSON 文本重新按 HTML 解析，对应 Legado 中改走 Jsoup 解析的路径。
 * 这里不套用 XPath 表格片段包裹，避免通用 CSS 选择器多出一层 table/tr。
 */
function htmlRootOf(item: RuleItem): HtmlNode | null {
  if (item.kind === 'html') {
    return item.node;
  }

  return item.kind === 'json' ? parseHtml(jsonValueToText(item.value)) : null;
}

/**
 * XPath 求值根节点：整段字符串条目按原文重新包裹表格片段再解析；
 * 由父节点选出的条目直接使用已有节点，避免重复包裹。
 */
function xpathRootOf(item: RuleItem): HtmlNode | null {
  if (item.kind === 'html') {
    return item.raw !== undefined ? parseXPathHtml(item.raw) : item.node;
  }

  return item.kind === 'json' ? parseXPathHtml(jsonValueToText(item.value)) : null;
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
        const expression = normalizeTemplateRuleExpression(inner);

        if (expression) {
          matched = true;
          output += extractField(item, expression, baseUrl, options) ?? '';
        } else {
          output += text;
        }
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
  // Legado 只把有结果的分支加入交错列表，并以第一个有效分支的长度结束。
  // 不能按最长分支补齐，否则 `a%%b` 会把 b 的尾项错误地追加出来。
  const activeLists = lists.filter((list) => list.length > 0);
  const limit = activeLists[0]?.length ?? 0;

  for (let index = 0; index < limit; index += 1) {
    for (const list of activeLists) {
      const item = list[index];

      if (item) {
        result.push(item);
      }
    }
  }

  return result;
}

function combineLists<T>(lists: T[][], operator: CombineOperator): T[] {
  if (operator === '||') {
    return lists.find((list) => list.length > 0) ?? [];
  }

  if (operator === '&&') {
    return lists.flat();
  }

  const result: T[] = [];
  const activeLists = lists.filter((list) => list.length > 0);
  const limit = activeLists[0]?.length ?? 0;

  for (let index = 0; index < limit; index += 1) {
    for (const list of activeLists) {
      const item = list[index];

      if (item !== undefined) {
        result.push(item);
      }
    }
  }

  return result;
}

function combineFieldValues(
  values: { value: string | null; htmlDerived: boolean }[],
  operator: CombineOperator,
): { value: string | null; htmlDerived: boolean } {
  if (operator === '||') {
    return (
      values.find((entry) => entry.value !== null && entry.value !== '') ?? {
        value: null,
        htmlDerived: true,
      }
    );
  }

  if (operator === '&&') {
    const present = values.filter(
      (entry): entry is { value: string; htmlDerived: boolean } =>
        entry.value !== null && entry.value !== '',
    );

    return {
      value: present.length > 0 ? present.map((entry) => entry.value).join('\n') : null,
      htmlDerived: present.length === 0 || present.every((entry) => entry.htmlDerived),
    };
  }

  const activeValues = values.filter(
    (entry): entry is { value: string; htmlDerived: boolean } =>
      entry.value !== null && entry.value !== '',
  );
  const lines = activeValues.map((entry) => entry.value.split('\n'));
  const limit = lines[0]?.length ?? 0;
  const merged: string[] = [];
  let htmlDerived = true;
  let hasValue = false;

  for (let index = 0; index < limit; index += 1) {
    for (let partIndex = 0; partIndex < lines.length; partIndex += 1) {
      const line = lines[partIndex]?.[index];

      if (line !== undefined && line !== '') {
        merged.push(line);
        hasValue = true;
        htmlDerived = htmlDerived && (activeValues[partIndex]?.htmlDerived ?? false);
      }
    }
  }

  return {
    value: merged.length > 0 ? merged.join('\n') : null,
    htmlDerived: !hasValue || htmlDerived,
  };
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

      const matched: HtmlNode[] = [];

      if (parent.rawTagName && ownTextOf(parent).toLowerCase().includes(needle)) {
        matched.push(parent);
      }

      matched.push(
        ...parent
          .querySelectorAll('*')
          .filter((node) => ownTextOf(node).toLowerCase().includes(needle)),
      );

      return matched;
    }

    default:
      return stage.css ? selectNodesLenient(parent, stage.css) : [];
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

    const stepX = item.step;

    if (stepX === 0) {
      continue;
    }

    // 对齐 LT AnalyzeByJSoup：负步长按 stepX + len 折算，
    // 例如长度 5 时 [4:0:-1] 的步长为 4，只取索引 4、0。
    if (start === end || stepX >= length) {
      addIndex(start);
      continue;
    }

    const step = stepX > 0 ? stepX : -stepX < length ? stepX + length : 1;

    if (end > start) {
      for (let cursor = start; cursor <= end; cursor += step) {
        addIndex(cursor);
      }
    } else {
      for (let cursor = start; cursor >= end; cursor -= step) {
        addIndex(cursor);
      }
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

/** 属性提取中保留原文的 URL 属性：由消费方解析地址，其余属性清理首尾空白 */
const URL_ATTRIBUTE_EXTRACTORS = new Set([
  'href',
  'src',
  'xlink:href',
  'data-src',
  'data-original',
]);

function isAttributeExtractor(extractor: string): boolean {
  const key = extractor.toLowerCase();

  return (
    key !== 'text' && key !== 'html' && key !== 'all' && key !== 'owntext' && key !== 'textnodes'
  );
}

function readNodeValue(node: HtmlNode, extractor: string, paragraphText = false): string | null {
  const key = extractor.toLowerCase();

  if (key === 'text') {
    return (paragraphText ? blockTextOf(node) : textOf(node)) || null;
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

  // 对齐 Legado AnalyzeByJSoup：URL 属性按原文返回（相对地址、不补绝对化），
  // 需要绝对地址的 URL 字段由消费方显式 resolveUrl；非 URL 属性清理首尾空白，
  // 避免跨行缩进站点的换行与空格进入字段；空白属性仍按无值跳过。
  const value = attributeOf(node, extractor);

  if (!value || !value.trim()) {
    return null;
  }

  return URL_ATTRIBUTE_EXTRACTORS.has(key) ? value : value.trim();
}

/**
 * 对应 Legado AnalyzeByJSoup.getResultLast 的多节点取值：
 * html/all 合并全部匹配节点的 outerHtml；属性跳过空值并按出现顺序去重。
 */
function readHtmlValues(nodes: HtmlNode[], extractor: string, paragraphText = false): string[] {
  const key = extractor.toLowerCase();

  if (key === 'html' || key === 'all') {
    // 正文按节点保留行界，避免匹配广告整行的净化规则一并删掉相邻段落。
    const html = nodes
      .map(key === 'html' ? htmlOf : outerHtmlOf)
      .join(paragraphText ? '\n' : '')
      .trim();

    return html ? [html] : [];
  }

  const attribute = isAttributeExtractor(extractor);
  const seen = new Set<string>();
  const values: string[] = [];

  for (const node of nodes) {
    const value = readNodeValue(node, extractor, paragraphText);

    if (!value) {
      continue;
    }

    if (attribute) {
      if (seen.has(value)) {
        continue;
      }

      seen.add(value);
    }

    values.push(value);
  }

  return values;
}

/**
 * HTML 默认模式的字段取值：默认把多节点结果按 '\n' 合并（对应 Legado getString
 * 对 getStringList 的 joinToString("\n")）；mergeHtmlValues 为 false 时只取首个值。
 */
function readHtmlFieldValue(
  nodes: HtmlNode[],
  extractor: string,
  options: RuleEvalOptions,
): string | null {
  const values = readHtmlValues(nodes, extractor, options.paragraphText);

  if (values.length === 0) {
    return null;
  }

  return options.mergeHtmlValues === false ? (values[0] ?? null) : values.join('\n');
}

/** JSON 字段取值的多值展开：数组逐项转文本，对应 Legado 的 List join('\n') 与逐项列表 */
function jsonValueTexts(value: unknown): string[] {
  if (Array.isArray(value)) {
    const texts: string[] = [];

    value.forEach((entry) => {
      if (entry === undefined) {
        return;
      }

      const text = jsonValueToText(entry);

      if (text.length > 0) {
        texts.push(text);
      }
    });

    return texts;
  }

  const text = jsonValueToText(value);

  return text.length > 0 ? [text] : [];
}

function evaluateJsonField(data: unknown, rule: string, options?: RuleEvalOptions): string | null {
  const value = rule.trim();

  if (!value) {
    return null;
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineFieldValues(
      combined.parts.map((part) => ({
        value: evaluateJsonField(data, stripPrefix(JSON_PREFIX, part), options),
        htmlDerived: false,
      })),
      combined.operator,
    ).value;
  }

  const results = queryJsonPath(
    data,
    stripPrefix(JSON_PREFIX, value),
    options?.jsonPathError,
    options?.jsonPathRunner,
  );
  const first = results[0];

  if (first === undefined) {
    return null;
  }

  // 多结果按 LT AnalyzeByJSonPath / JS AnalyzeByJSonPath 语义逐项展开后换行合并；
  // mergeHtmlValues 为 false（bookUrl、coverUrl 等 URL / 标识字段）时与 HTML、XPath 分支一致只取首个非空值
  if (results.length > 1) {
    const texts = results.flatMap((entry) => jsonValueTexts(entry));

    if (options?.mergeHtmlValues === false) {
      return texts[0] ?? null;
    }

    return texts.join('\n') || null;
  }

  if (Array.isArray(first)) {
    const text = jsonValueTexts(first).join('\n');
    return text || null;
  }

  const text = jsonValueToText(first);

  return text || null;
}

function evaluateJsonAll(data: unknown, rule: string, options?: RuleEvalOptions): string[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineLists(
      combined.parts.map((part) => evaluateJsonAll(data, stripPrefix(JSON_PREFIX, part), options)),
      combined.operator,
    );
  }

  return queryJsonPath(
    data,
    stripPrefix(JSON_PREFIX, value),
    options?.jsonPathError,
    options?.jsonPathRunner,
  ).flatMap((item) => jsonValueTexts(item));
}

function jsonItemsFromPath(data: unknown, rule: string, options?: RuleEvalOptions): RuleItem[] {
  const values = queryJsonPath(
    data,
    stripPrefix(JSON_PREFIX, rule.trim()),
    options?.jsonPathError,
    options?.jsonPathRunner,
  );
  const items =
    !options?.preserveJsonArray && values.length === 1 && Array.isArray(values[0])
      ? values[0]
      : values;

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

function selectJsonItems(data: unknown, rule: string, options?: RuleEvalOptions): RuleItem[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineItemLists(
      combined.parts.map((part) => selectJsonItems(data, stripPrefix(JSON_PREFIX, part), options)),
      combined.operator,
    );
  }

  return jsonItemsFromPath(data, value, options);
}

/** 模板结果整体为 JSON 或多行 JSON 条目时拆成 `kind: 'json'` 条目（对应 Legado 的 getList 分派） */
function templatedJsonItems(text: string): RuleItem[] | null {
  const trimmed = text.trim();

  if (!trimmed) {
    return null;
  }

  const startsJson = (value: string) => value.startsWith('{') || value.startsWith('[');

  if (startsJson(trimmed)) {
    const whole = tryParseRuleJson(trimmed);

    if (whole !== undefined) {
      return (Array.isArray(whole) ? whole : [whole]).map((value) => ({
        kind: 'json' as const,
        value,
      }));
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return null;
  }

  const parsedLines: unknown[] = [];

  for (const line of lines) {
    const parsed = startsJson(line) ? tryParseRuleJson(line) : undefined;

    if (parsed === undefined) {
      return null;
    }

    parsedLines.push(parsed);
  }

  return parsedLines.map((value) => ({ kind: 'json' as const, value }));
}

/**
 * 列表规则模板结果的求值入口（供异步列表规则复用）：
 * 结果整体为 JSON / 多行 JSON 条目时直接拆条目，否则走既有列表规则分支；
 * `@put` 与模板已在调用方处理，这里不再重复求值模板。
 */
export function selectItemsResolved(
  content: string,
  rule: string,
  options?: RuleEvalOptions,
): RuleItem[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  const jsonItems = templatedJsonItems(value);

  if (jsonItems) {
    return jsonItems;
  }

  return selectItemsCore(content, value, normalizeEvalOptions(options));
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

  // 列表规则模板：同步层只支持规则型 `{{...}}` 与 `@get`；JS 型 `{{expr}}` 仍交给异步入口
  if (containsRuleTemplate(value)) {
    const template = resolveRuleTemplates(createContentItem(content), value, undefined, effective);

    if (template.matched) {
      return selectItemsResolved(content, template.text, effective);
    }
  }

  return selectItemsCore(content, value, effective);
}

/** 列表规则已去掉 `@put` 与模板后的分支求值 */
function selectItemsCore(content: string, value: string, effective: RuleEvalOptions): RuleItem[] {
  assertSupported(value);

  // `:` 前缀与 `@regex:` 是同一套 Legado 正则列表模式：整段规则按正则切分，不支持组合运算符
  const listPattern = regexPatternOf(value, true);

  if (listPattern !== null) {
    return regexItems(content, listPattern);
  }

  if (startsWithPrefix(value, JSON_PREFIX)) {
    const data = parseRuleJson(content);

    return selectJsonItems(data, value.slice(JSON_PREFIX.length), effective);
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineItemLists(
      combined.parts.map((part) => selectItems(content, part, effective)),
      combined.operator,
    );
  }

  if (isXPathRule(value, content)) {
    const expression = xpathExpression(value);

    return expression
      ? xpathToElements(parseXPathHtml(content), expression, effective.variables).map((node) => ({
          kind: 'html' as const,
          node,
        }))
      : [];
  }

  // `@@` 对应 Legado 的 Default（Jsoup）模式：去掉 `@@` 后按 `@` 分段，每段走 parseStage
  if (value.startsWith('@@')) {
    const root = parseHtml(content);
    const stages = parseSelectorStages(value.slice(2));

    return runSelectorChain([root], stages).map((node) => ({ kind: 'html' as const, node }));
  }

  // `@CSS:` 列表规则整段就是一个 CSS 选择器，不再按 `@` 分链（选择器内可含 `@` 属性值）
  if (startsWithPrefix(value, CSS_PREFIX)) {
    const root = parseHtml(content);
    const selector = value.slice(CSS_PREFIX.length).trim();

    return selector
      ? selectNodesLenient(root, selector).map((node) => ({ kind: 'html' as const, node }))
      : [];
  }

  // 响应为 JSON 或规则以 $. / $[ 开头时自动按 JSONPath 拆分条目（对齐 Legado 的 JSON 模式推断）
  if (isJsonPrefixedRule(value) || isJsonContent(content)) {
    const data = tryParseRuleJson(content);

    return data === undefined ? [] : selectJsonItems(data, value, effective);
  }

  const stages = parseSelectorStages(value);

  if (stages.length === 0) {
    return [];
  }

  return runSelectorChain([parseHtml(content)], stages).map((node) => ({
    kind: 'html' as const,
    node,
  }));
}

/** 字段规则结果：htmlDerived 表示值已经过 HTML 解析器解码一次，不再重复反转义 */
interface FieldRuleValue {
  value: string | null;
  htmlDerived: boolean;
}

/** 在单个条目上执行字段规则 */
function extractFieldRaw(
  item: RuleItem,
  rule: string,
  baseUrl: string | undefined,
  options: RuleEvalOptions,
): FieldRuleValue {
  const value = rule.trim();

  if (!value) {
    return { value: null, htmlDerived: true };
  }

  assertSupported(value);

  // 正则条目是列表规则产生的分组数组：含 $n 时按文本模板返回；
  // 不含 $n 时把首个捕获组（无捕获组时取整段匹配）当作新内容再走正常解析，
  // 否则 `.author@text`、`@json:$.author` 这类字段规则会把规则原文当成取值
  if (item.kind === 'regex') {
    if (hasGroupReference(value)) {
      const text = replaceGroupReferences(value, item.groups);
      return { value: text || null, htmlDerived: false };
    }

    const groupText = item.groups[1] ?? item.groups[0] ?? '';

    return groupText
      ? extractFieldRaw(createContentItem(groupText), value, baseUrl, options)
      : { value: null, htmlDerived: true };
  }

  const regexPattern = regexPatternOf(value);

  if (regexPattern !== null) {
    const source = item.kind === 'json' ? jsonValueToText(item.value) : textOf(item.node);

    return {
      value: extractByRegex(source, regexPattern)[0] ?? null,
      htmlDerived: item.kind !== 'json',
    };
  }

  // `$0`/`$1`~`$99` 分组引用在非正则列表条目上保留为字面文本（隐式 Regex 模式）
  if (hasGroupReference(value)) {
    return { value: value || null, htmlDerived: false };
  }

  if (startsWithPrefix(value, JSON_PREFIX)) {
    const body = value.slice(JSON_PREFIX.length);

    if (item.kind === 'json') {
      return { value: evaluateJsonField(item.value, body, options), htmlDerived: false };
    }

    return {
      value: evaluateJsonField(parseRuleJson(textOf(item.node)), body, options),
      htmlDerived: true,
    };
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineFieldValues(
      combined.parts.map((part) => extractFieldRaw(item, part, baseUrl, options)),
      combined.operator,
    );
  }

  // `@@` 走 Legado 默认 Jsoup 模式（`@` 分段 + 末段取值），与 `@CSS:` 区分
  if (value.startsWith('@@')) {
    const root = htmlRootOf(item);

    if (!root) {
      return { value: null, htmlDerived: true };
    }

    const body = value.slice(2);

    if (!body.trim()) {
      return { value: dataOf(root) || null, htmlDerived: true };
    }

    const parsed = parseFieldRule(body);

    if (!parsed) {
      return { value: null, htmlDerived: true };
    }

    const nodes = parsed.stages.length > 0 ? runSelectorChain([root], parsed.stages) : [root];

    return { value: readHtmlFieldValue(nodes, parsed.extractor, options), htmlDerived: true };
  }

  if (isXPathRule(value, item)) {
    const root = xpathRootOf(item);
    const expression = xpathExpression(value);

    if (!root || !expression) {
      return { value: null, htmlDerived: true };
    }

    const values = xpathToStrings(root, expression, options.variables);

    if (values.length === 0) {
      return { value: null, htmlDerived: true };
    }

    return {
      value: options.mergeHtmlValues === false ? (values[0] ?? null) : values.join('\n'),
      htmlDerived: true,
    };
  }

  if (startsWithPrefix(value, CSS_PREFIX)) {
    const root = htmlRootOf(item);
    const body = value.slice(CSS_PREFIX.length);

    if (!root) {
      return { value: null, htmlDerived: true };
    }

    if (!body.trim()) {
      return { value: dataOf(root) || null, htmlDerived: true };
    }

    const parsed = parseCssFieldRule(body);
    const nodes = runSelectorChain([root], parsed.stages);

    return { value: readHtmlFieldValue(nodes, parsed.extractor, options), htmlDerived: true };
  }

  // 条目为 JSON 时字段规则默认按 JSONPath 求值（Legado 的 JSON 模式推断）
  if (item.kind === 'json') {
    return { value: evaluateJsonField(item.value, value, options), htmlDerived: false };
  }

  if (isJsonPrefixedRule(value)) {
    const data = tryParseRuleJson(textOf(item.node));

    return {
      value: data === undefined ? null : evaluateJsonField(data, value, options),
      htmlDerived: true,
    };
  }

  if (looksLikeJsonText(item.node)) {
    const itemText = textOf(item.node);

    if (isJsonContent(itemText)) {
      const data = tryParseRuleJson(itemText);

      return {
        value: data === undefined ? null : evaluateJsonField(data, value, options),
        htmlDerived: true,
      };
    }
  }

  const parsed = parseFieldRule(value);

  if (!parsed) {
    return { value: null, htmlDerived: true };
  }

  const nodes =
    parsed.stages.length > 0 ? runSelectorChain([item.node], parsed.stages) : [item.node];

  return { value: readHtmlFieldValue(nodes, parsed.extractor, options), htmlDerived: true };
}

/** 在单个条目上执行字段规则并返回全部取值，对应 Legado 的 getStringList */
function extractAllRawFromItem(
  item: RuleItem,
  rule: string,
  baseUrl: string | undefined,
  options: RuleEvalOptions,
): ContentRuleValue[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  assertSupported(value);

  if (item.kind === 'regex') {
    if (!hasGroupReference(value)) {
      const groupText = item.groups[1] ?? item.groups[0] ?? '';

      return groupText
        ? extractAllRawFromItem(createContentItem(groupText), value, baseUrl, options)
        : [];
    }

    return contentRuleValues(
      replaceGroupReferences(value, item.groups)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
      false,
    );
  }

  const regexPattern = regexPatternOf(value);

  if (regexPattern !== null) {
    const source = item.kind === 'json' ? jsonValueToText(item.value) : textOf(item.node);

    return contentRuleValues(extractByRegex(source, regexPattern), item.kind !== 'json');
  }

  // `$0`/`$1`~`$99` 分组引用在非正则列表条目上保留为字面文本（隐式 Regex 模式）
  if (hasGroupReference(value)) {
    return contentRuleValues(
      value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
      false,
    );
  }

  if (startsWithPrefix(value, JSON_PREFIX)) {
    const body = value.slice(JSON_PREFIX.length);

    if (item.kind === 'json') {
      return contentRuleValues(evaluateJsonAll(item.value, body, options), false);
    }

    return contentRuleValues(
      evaluateJsonAll(parseRuleJson(textOf(item.node)), body, options),
      true,
    );
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineLists(
      combined.parts.map((part) => extractAllRawFromItem(item, part, baseUrl, options)),
      combined.operator,
    );
  }

  if (value.startsWith('@@')) {
    const root = htmlRootOf(item);

    if (!root) {
      return [];
    }

    const body = value.slice(2);

    if (!body.trim()) {
      const data = dataOf(root);
      return contentRuleValues(data ? [data] : [], true);
    }

    const parsed = parseFieldRule(body);

    if (!parsed) {
      return [];
    }

    const nodes = parsed.stages.length > 0 ? runSelectorChain([root], parsed.stages) : [root];

    return contentRuleValues(readHtmlValues(nodes, parsed.extractor, options.paragraphText), true);
  }

  if (isXPathRule(value, item)) {
    const root = xpathRootOf(item);
    const expression = xpathExpression(value);

    return contentRuleValues(
      root && expression ? xpathToStrings(root, expression, options.variables) : [],
      true,
    );
  }

  if (startsWithPrefix(value, CSS_PREFIX)) {
    const root = htmlRootOf(item);
    const body = value.slice(CSS_PREFIX.length);

    if (!root) {
      return [];
    }

    if (!body.trim()) {
      const data = dataOf(root);
      return contentRuleValues(data ? [data] : [], true);
    }

    const parsed = parseCssFieldRule(body);

    return contentRuleValues(
      readHtmlValues(
        runSelectorChain([root], parsed.stages),
        parsed.extractor,
        options.paragraphText,
      ),
      true,
    );
  }

  // 条目为 JSON 时字段规则默认按 JSONPath 求值（Legado 的 JSON 模式推断）
  if (item.kind === 'json') {
    return contentRuleValues(evaluateJsonAll(item.value, value, options), false);
  }

  if (isJsonPrefixedRule(value)) {
    const data = tryParseRuleJson(textOf(item.node));

    return contentRuleValues(data === undefined ? [] : evaluateJsonAll(data, value, options), true);
  }

  if (looksLikeJsonText(item.node)) {
    const itemText = textOf(item.node);

    if (isJsonContent(itemText)) {
      const data = tryParseRuleJson(itemText);

      return contentRuleValues(
        data === undefined ? [] : evaluateJsonAll(data, value, options),
        true,
      );
    }
  }

  const parsed = parseFieldRule(value);

  if (!parsed) {
    return [];
  }

  const nodes =
    parsed.stages.length > 0 ? runSelectorChain([item.node], parsed.stages) : [item.node];

  return contentRuleValues(readHtmlValues(nodes, parsed.extractor, options.paragraphText), true);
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
  const innerOptions: RuleEvalOptions = { ...effective, unescape: false };
  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    applyPutRulesSync(item, put.putMap, baseUrl, innerOptions);
  }

  const working = put.rule.trim();

  if (!working) {
    return [];
  }

  let activeRule = working;

  if (containsRuleTemplate(working)) {
    const template = resolveRuleTemplates(item, working, baseUrl, innerOptions);

    if (template.matched) {
      if (templateTriggersRegexMode(working)) {
        const templateCleaned = splitCleanRule(template.text, item.kind === 'regex');
        const output =
          templateCleaned.cleans.length > 0
            ? applyCleanRules(templateCleaned.rule, templateCleaned.cleans)
            : templateCleaned.rule;

        const decoded = decodeFieldValue(output, effective, false);

        return decoded ? [decoded] : [];
      }

      activeRule = template.text;
    }
  }

  const cleaned = splitCleanRule(activeRule, item.kind === 'regex');
  const values =
    !cleaned.rule && cleaned.cleans.length > 0
      ? contentRuleValues([cleanInputOf(item)], false)
      : extractAllRawFromItem(item, cleaned.rule, baseUrl, effective);
  const output = values.map((entry) => ({
    value: cleaned.cleans.length > 0 ? applyCleanRules(entry.value, cleaned.cleans) : entry.value,
    htmlDerived: entry.htmlDerived,
  }));

  return output.map((entry) =>
    shouldDecodeFieldText(effective, entry.htmlDerived)
      ? (decodeFieldText(entry.value) ?? '')
      : entry.value,
  );
}

/** 整段内容规则的原始取值，htmlDerived 表示来自 HTML 解析器（已解码一次），跳过统一反转义 */
interface ContentRuleValue {
  value: string;
  htmlDerived: boolean;
}

function contentRuleValues(values: string[], htmlDerived: boolean): ContentRuleValue[] {
  return values.map((value) => ({ value, htmlDerived }));
}

/** 对整段文本执行规则，返回全部取值并逐值携带来源标记（组合规则各段按自身来源决定是否反转义） */
function extractAllRaw(
  content: string,
  rule: string,
  baseUrl: string | undefined,
  options: RuleEvalOptions,
): ContentRuleValue[] {
  const value = rule.trim();

  if (!value) {
    return [];
  }

  assertSupported(value);

  const regexPattern = regexPatternOf(value);

  if (regexPattern !== null) {
    return contentRuleValues(extractByRegex(content, regexPattern), false);
  }

  if (hasGroupReference(value)) {
    return contentRuleValues(
      value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
      false,
    );
  }

  if (startsWithPrefix(value, JSON_PREFIX)) {
    return contentRuleValues(
      evaluateJsonAll(parseRuleJson(content), value.slice(JSON_PREFIX.length), options),
      false,
    );
  }

  const combined = splitCombinedRule(value);

  if (combined.operator) {
    return combineLists(
      combined.parts.map((part) => extractAllRaw(content, part, baseUrl, options)),
      combined.operator,
    );
  }

  if (isXPathRule(value, content)) {
    const expression = xpathExpression(value);

    return contentRuleValues(
      expression ? xpathToStrings(parseXPathHtml(content), expression, options.variables) : [],
      true,
    );
  }

  if (value.startsWith('@@')) {
    const root = parseHtml(content);
    const body = value.slice(2);

    if (!body.trim()) {
      const data = dataOf(root);
      return contentRuleValues(data ? [data] : [], true);
    }

    const parsed = parseFieldRule(body);

    if (!parsed) {
      return [];
    }

    const nodes = parsed.stages.length > 0 ? runSelectorChain([root], parsed.stages) : [root];

    return contentRuleValues(readHtmlValues(nodes, parsed.extractor, options.paragraphText), true);
  }

  if (startsWithPrefix(value, CSS_PREFIX)) {
    const root = parseHtml(content);
    const body = value.slice(CSS_PREFIX.length);

    if (!body.trim()) {
      const data = dataOf(root);
      return contentRuleValues(data ? [data] : [], true);
    }

    const parsed = parseCssFieldRule(body);

    return contentRuleValues(
      readHtmlValues(
        runSelectorChain([root], parsed.stages),
        parsed.extractor,
        options.paragraphText,
      ),
      true,
    );
  }

  // 整段响应为 JSON 或规则以 $. / $[ 开头时自动走 JSONPath（对齐 Legado 的 JSON 模式推断）
  if (isJsonPrefixedRule(value) || isJsonContent(content)) {
    const data = tryParseRuleJson(content);

    return contentRuleValues(
      data === undefined ? [] : evaluateJsonAll(data, value, options),
      false,
    );
  }

  const root = parseHtml(content);
  const parsed = parseFieldRule(value);

  if (!parsed) {
    return [];
  }

  const nodes = parsed.stages.length > 0 ? runSelectorChain([root], parsed.stages) : [root];

  return contentRuleValues(readHtmlValues(nodes, parsed.extractor, options.paragraphText), true);
}

export interface CleanRule {
  pattern: string;
  replacement: string;
  /** 出现第三段（如 `##正则##替换###`）时仅返回首个匹配的替换结果 */
  replaceFirst: boolean;
}

/** 省略选择器时直接净化当前输入。HTML 条目的属性也可能是待提取的内容。 */
function cleanInputOf(item: RuleItem): string {
  if (item.kind === 'html') {
    return item.raw ?? outerHtmlOf(item.node);
  }

  return item.kind === 'regex' ? (item.groups[0] ?? '') : (item.raw ?? jsonValueToText(item.value));
}

/** 统计规则里 `##` 分隔符的出现次数，用于区分正则替换写法与净化段写法 */
function countCleanSeparators(rule: string): number {
  return rule.split('##').length - 1;
}

/**
 * 拆分规则末尾的净化段：`规则##正则##替换`。
 *
 * Legado 用这种写法清理书名里的别名、站点后缀等噪音，
 * 替换内容为空表示删除匹配内容；`##` 之后只取前两段（模式、替换），
 * 出现第三段（例如末尾 `###`）时仅返回首个匹配的替换结果。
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

  const index = findCleanSeparator(rule);

  if (index < 0) {
    return { rule, cleans: [] };
  }

  const base = rule.slice(0, index).trim();
  const clean = parseReplaceRegexRule(rule.slice(index));

  return { rule: base, cleans: clean ? [clean] : [] };
}

export function applyCleanRules(text: string, cleans: readonly CleanRule[]): string {
  return cleans.reduce(applyReplaceRegex, text);
}

export type ReplaceRegexRule = CleanRule;

/**
 * 解析 Legado 的 `##正则##替换` 替换规则。
 *
 * 替换内容可省略，表示删除匹配内容；末尾多带一组 `##`
 * （`##正则##替换###`）表示只提取首个匹配并替换。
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
  const regex = tryCompileJavaRegex(rule.pattern, rule.replaceFirst ? '' : 'g');

  if (!regex) {
    return text;
  }

  if (!rule.replaceFirst) {
    return text.replace(regex, rule.replacement);
  }

  const match = regex.exec(text);

  if (!match) {
    return '';
  }

  // 在原文上展开捕获组，保留前后查找的上下文，再截掉首个匹配之外的文本。
  regex.lastIndex = 0;
  const replaced = text.replace(regex, rule.replacement);
  const suffixLength = text.length - match.index - match[0].length;
  return replaced.slice(match.index, replaced.length - suffixLength);
}

/** 字段结果统一 HTML 实体反转义（对应 Legado AnalyzeRule.getString 的 unescape=true） */
export function decodeFieldText(value: string | null): string | null {
  if (value === null) {
    return null;
  }

  return value.includes('&') ? decodeHtmlEntities(value) : value;
}

/**
 * 按来源与 unescape 选项统一处理字段出口：
 * HTML 解析器已解码的来源跳过，unescape=false 关闭。
 */
export function decodeFieldValue(
  value: string | null,
  options: Pick<RuleEvalOptions, 'unescape'> | undefined,
  htmlDerived: boolean,
): string | null {
  return options?.unescape !== false && !htmlDerived ? decodeFieldText(value) : value;
}

/**
 * HTML 解析器（node-html-parser）已对文本与属性做过一次实体解码，
 * 再反转义会把 `&amp;lt;` 变成 `<`（二次解码），因此 HTML 来源跳过统一反转义；
 * JSON、正则与纯文本来源按 Legado unescape 语义反转义。
 */
export function shouldDecodeFieldText(
  options: Pick<RuleEvalOptions, 'unescape'>,
  htmlDerived: boolean,
): boolean {
  return options.unescape !== false && !htmlDerived;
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
  const innerOptions: RuleEvalOptions = { ...effective, unescape: false };
  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    applyPutRulesSync(item, put.putMap, baseUrl, innerOptions);
  }

  const working = put.rule.trim();

  if (!working) {
    return null;
  }

  let activeRule = working;

  if (containsRuleTemplate(working)) {
    const template = resolveRuleTemplates(item, working, baseUrl, innerOptions);

    if (template.matched) {
      if (templateTriggersRegexMode(working)) {
        const templateCleaned = splitCleanRule(template.text, item.kind === 'regex');
        const output =
          templateCleaned.cleans.length > 0
            ? applyCleanRules(templateCleaned.rule, templateCleaned.cleans)
            : templateCleaned.rule;
        const decoded = shouldDecodeFieldText(effective, false) ? decodeFieldText(output) : output;

        return decoded || null;
      }

      activeRule = template.text;
    }
  }

  const cleaned = splitCleanRule(activeRule, item.kind === 'regex');
  const raw =
    !cleaned.rule && cleaned.cleans.length > 0
      ? { value: cleanInputOf(item), htmlDerived: false }
      : extractFieldRaw(item, cleaned.rule, baseUrl, effective);

  if (raw.value === null) {
    return null;
  }

  const output = cleaned.cleans.length > 0 ? applyCleanRules(raw.value, cleaned.cleans) : raw.value;

  return shouldDecodeFieldText(effective, raw.htmlDerived) ? decodeFieldText(output) : output;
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
  const innerOptions: RuleEvalOptions = { ...effective, unescape: false };
  const put = extractPutRules(trimmed);

  if (Object.keys(put.putMap).length > 0) {
    applyPutRulesSync(createContentItem(content), put.putMap, baseUrl, innerOptions);
  }

  const working = put.rule.trim();

  if (!working) {
    return [];
  }

  let activeRule = working;

  if (containsRuleTemplate(working)) {
    const template = resolveRuleTemplates(
      createContentItem(content),
      working,
      baseUrl,
      innerOptions,
    );

    if (template.matched) {
      if (templateTriggersRegexMode(working)) {
        const templateCleaned = splitCleanRule(template.text);
        const output =
          templateCleaned.cleans.length > 0
            ? applyCleanRules(templateCleaned.rule, templateCleaned.cleans)
            : templateCleaned.rule;
        const decoded = shouldDecodeFieldText(effective, false) ? decodeFieldText(output) : output;

        return decoded ? [decoded] : [];
      }

      activeRule = template.text;
    }
  }

  const cleaned = splitCleanRule(activeRule);
  const values =
    !cleaned.rule && cleaned.cleans.length > 0
      ? contentRuleValues([content], false)
      : extractAllRaw(content, cleaned.rule, baseUrl, effective);
  const output = values.map((entry) => ({
    value: cleaned.cleans.length > 0 ? applyCleanRules(entry.value, cleaned.cleans) : entry.value,
    htmlDerived: entry.htmlDerived,
  }));

  return output.map((entry) =>
    shouldDecodeFieldText(effective, entry.htmlDerived)
      ? (decodeFieldText(entry.value) ?? '')
      : entry.value,
  );
}

export function extractFirst(
  content: string,
  rule: string,
  baseUrl?: string,
  options?: RuleEvalOptions,
): string | null {
  return extractAll(content, rule, baseUrl, options)[0] ?? null;
}

/**
 * 规则文本的 `makeUpRule`：执行 `@put` 并把 `@get` 与规则型 `{{...}}` 模板
 * 替换为当前内容上的求值结果，返回改写后的规则文本。
 *
 * `java.getElement` 与 `java.getElements` 都先执行这一步再选元素：集合结果无法应用净化，
 * 只剥离 `##` 净化段后取选择器主体。
 */
export function applyRuleTemplatesToRuleText(
  content: string,
  rule: string,
  baseUrl?: string,
  options?: RuleEvalOptions,
): string {
  const effective = normalizeEvalOptions(options);
  const put = extractPutRules(rule);

  if (Object.keys(put.putMap).length > 0) {
    applyPutRulesSync(createContentItem(content), put.putMap, baseUrl, effective);
  }

  const working = put.rule.trim();

  if (!working) {
    return '';
  }

  if (containsRuleTemplate(working)) {
    const template = resolveRuleTemplates(createContentItem(content), working, baseUrl, effective);

    if (template.matched) {
      return template.text;
    }
  }

  return working;
}

export { parseHtml, selectNodes, textOf, type HtmlNode };
