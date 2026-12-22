/**
 * Legado 选择器语法解析。
 *
 * Legado 用 `class.x`、`id.x`、`tag.x` 描述节点，用 `@` 分隔选择器链，
 * 最后一段是 text / html / href / src 等提取方式，例如：
 *   class.book-list@li
 *   class.name@text
 *   tag.a@href
 *   class.cover@tag.img@src
 *
 * 与 Legado（Jsoup）对齐的扩展写法：
 *   - 每一段都可以带索引：`li.0`、`li.-1`、`li.0:2`、`li!0`、`li[0, 2:-1]`
 *   - `class.a b` 表示同时包含 a、b 两个类名（Jsoup getElementsByClass）
 *   - `text.关键词`、`children`
 *   - `&&` / `||` / `%%` 组合规则
 *   - `@` 分隔不会切到引号、方括号与圆括号里的内容
 */

import { AppError } from '@/utils/errors';

export type CombineOperator = '&&' | '||' | '%%';

export type IndexItem =
  | { kind: 'index'; value: number }
  | { kind: 'range'; start: number | null; end: number | null; step: number };

export interface StageIndex {
  items: IndexItem[];
  /** 以 `!` 开头表示排除选中的项 */
  exclude: boolean;
}

export type SelectorStageKind = 'css' | 'children' | 'class' | 'tag' | 'id' | 'text';

export interface SelectorStage {
  kind: SelectorStageKind;
  /** class. / tag. / id. / text. 之后的原始参数；css 与 children 为空串 */
  raw: string;
  /** kind 为 css / class / tag / id 时展示用的 CSS 选择器 */
  css: string;
  index: StageIndex | null;
  /** 选择器以 `-` 开头表示取最后一个 */
  reverse: boolean;
}

export interface SelectorInfo {
  selector: string;
  /** 选择器末尾的数字索引，例如 class.item.0 */
  index: number | null;
  /** 选择器以 - 开头表示取最后一个 */
  reverse: boolean;
}

export interface FieldRule extends SelectorInfo {
  extractor: string;
  stages: SelectorStage[];
}

export interface CombinedRule {
  parts: string[];
  operator: CombineOperator | null;
}

const HTML_TAGS = new Set([
  'a',
  'abbr',
  'article',
  'aside',
  'audio',
  'b',
  'blockquote',
  'body',
  'br',
  'button',
  'caption',
  'center',
  'cite',
  'code',
  'col',
  'colgroup',
  'dd',
  'del',
  'div',
  'dl',
  'dt',
  'em',
  'fieldset',
  'figcaption',
  'figure',
  'font',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'head',
  'header',
  'hr',
  'i',
  'iframe',
  'img',
  'input',
  'ins',
  'label',
  'legend',
  'li',
  'link',
  'main',
  'mark',
  'meta',
  'nav',
  'ol',
  'option',
  'p',
  'pre',
  'q',
  's',
  'script',
  'section',
  'select',
  'small',
  'source',
  'span',
  'strong',
  'style',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'textarea',
  'tfoot',
  'th',
  'thead',
  'time',
  'title',
  'tr',
  'u',
  'ul',
  'video',
]);

const EXTRACTORS = new Set(['text', 'html', 'textnodes', 'owntext', 'all']);

const COMBINE_OPERATORS: CombineOperator[] = ['&&', '||', '%%'];

function escapeIdentifier(value: string): string {
  return value.replace(/([^a-zA-Z0-9_-])/g, '\\$1');
}

/** 按顶层 `@` 切分规则，引号、方括号、圆括号内的 `@` 不切分 */
export function splitAtSegments(rule: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  let escaped = false;
  let square = 0;
  let round = 0;

  for (const ch of rule) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }

    if (quote) {
      current += ch;
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === '[') {
      square += 1;
    } else if (ch === ']') {
      square = Math.max(0, square - 1);
    } else if (ch === '(') {
      round += 1;
    } else if (ch === ')') {
      round = Math.max(0, round - 1);
    }

    if (ch === '@' && square === 0 && round === 0) {
      parts.push(current);
      current = '';
      continue;
    }

    current += ch;
  }

  parts.push(current);

  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

/**
 * 按 Legado 的 `&&`、`||`、`%%` 拆分组合规则。
 *
 * 与 Legado `RuleAnalyzer.splitRule` 一致：按最先出现的顶层运算符切分，段内的其它
 * 运算符由调用方递归解析，因此三种运算符可以混用。方括号、圆括号、花括号（含
 * `{{...}}` 模板与 `{$.xxx}` 内嵌规则）、括号内的引号、`<js>...</js>` 脚本段与 `@js:` 之后
 * 的整段脚本内的运算符属于选择器、JSONPath、模板或脚本本身，不做切分。
 * 括号内引号未闭合或括号未闭合（含多余的闭合括号）时抛 `VALIDATION_FAILED`，与 Legado
 * `RuleAnalyzer` 的「后未平衡」报错一致。
 */
export function splitCombinedRule(rule: string): CombinedRule {
  let operator: CombineOperator | null = null;
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  let escaped = false;
  let square = 0;
  let round = 0;
  let brace = 0;
  let inJs = false;

  for (let index = 0; index < rule.length; index += 1) {
    if (inJs) {
      const closing = rule.slice(index, index + 5);

      if (closing.toLowerCase() === '</js>') {
        current += closing;
        index += 4;
        inJs = false;
      } else {
        current += rule[index] ?? '';
      }

      continue;
    }

    const ch = rule[index] ?? '';

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }

    if (quote) {
      current += ch;
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if ((square > 0 || round > 0 || brace > 0) && (ch === '"' || ch === "'")) {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === '[') {
      square += 1;
      current += ch;
      continue;
    }

    if (ch === ']') {
      if (square === 0) {
        throw new AppError('VALIDATION_FAILED', `规则括号未平衡：${rule}`);
      }

      square -= 1;
      current += ch;
      continue;
    }

    if (ch === '(') {
      round += 1;
      current += ch;
      continue;
    }

    if (ch === ')') {
      if (round === 0) {
        throw new AppError('VALIDATION_FAILED', `规则括号未平衡：${rule}`);
      }

      round -= 1;
      current += ch;
      continue;
    }

    if (ch === '{') {
      brace += 1;
      current += ch;
      continue;
    }

    if (ch === '}') {
      if (brace === 0) {
        throw new AppError('VALIDATION_FAILED', `规则括号未平衡：${rule}`);
      }

      brace -= 1;
      current += ch;
      continue;
    }

    if (square === 0 && round === 0 && brace === 0) {
      if (rule.slice(index, index + 4).toLowerCase() === '<js>') {
        current += rule.slice(index, index + 4);
        index += 3;
        inJs = true;
        continue;
      }

      // `@js:` 吞掉后续整段（含其中的组合运算符），与 Legado 的 JS_PATTERN 一致
      if (rule.slice(index, index + 4).toLowerCase() === '@js:') {
        current += rule.slice(index);
        break;
      }
    }

    if (square === 0 && round === 0 && brace === 0 && (ch === '&' || ch === '|' || ch === '%')) {
      const pair = rule.slice(index, index + 2);
      const candidate = COMBINE_OPERATORS.find((item) => item === pair) ?? null;

      if (candidate && (operator === null || operator === candidate)) {
        operator = candidate;
        parts.push(current);
        current = '';
        index += 1;
        continue;
      }
    }

    current += ch;
  }

  if (quote !== null) {
    throw new AppError('VALIDATION_FAILED', `规则引号未平衡：${rule}`);
  }

  if (square > 0 || round > 0 || brace > 0) {
    throw new AppError('VALIDATION_FAILED', `规则括号未平衡：${rule}`);
  }

  parts.push(current);

  if (!operator) {
    return { parts: [rule], operator: null };
  }

  return {
    parts: parts.map((part) => part.trim()).filter((part) => part.length > 0),
    operator,
  };
}

function parseIndexPart(source: string | undefined): number | null | undefined {
  const value = (source ?? '').trim();

  if (value === '') {
    return null;
  }

  if (!/^-?\d+$/.test(value)) {
    return undefined;
  }

  return Number.parseInt(value, 10);
}

function parseIndexItem(source: string): IndexItem | null {
  const value = source.trim();

  if (!value) {
    return null;
  }

  const pieces = value.split(':');

  if (pieces.length > 3) {
    return null;
  }

  if (pieces.length === 1) {
    const index = parseIndexPart(pieces[0]);
    return typeof index === 'number' ? { kind: 'index', value: index } : null;
  }

  const start = parseIndexPart(pieces[0]);
  const end = parseIndexPart(pieces[1]);
  const step = pieces.length === 3 ? parseIndexPart(pieces[2]) : 1;

  if (start === undefined || end === undefined || step === undefined) {
    return null;
  }

  if (typeof step !== 'number' || step === 0) {
    return null;
  }

  return { kind: 'range', start, end, step };
}

function parseBracketIndex(content: string): StageIndex | null {
  let value = content.trim();

  if (!value) {
    return null;
  }

  let exclude = false;

  if (value.startsWith('!')) {
    exclude = true;
    value = value.slice(1).trim();
  }

  if (!/^[\d\s,:\-]+$/.test(value)) {
    return null;
  }

  const items: IndexItem[] = [];

  for (const token of value.split(',')) {
    if (!token.trim()) {
      return null;
    }

    const item = parseIndexItem(token);

    if (!item) {
      return null;
    }

    items.push(item);
  }

  return items.length > 0 ? { items, exclude } : null;
}

/** 解析末端的 Legado 索引：`.0`、`.-1:10:2`、`!0:3` */
function parseLegacyIndexSuffix(value: string): { base: string; index: StageIndex | null } {
  let cursor = value.length;
  let digits = '';
  let negative = false;
  const collected: number[] = [];
  let split: '.' | '!' | null = null;
  let baseEnd = value.length;

  while (cursor > 0) {
    cursor -= 1;
    const ch = value[cursor] ?? '';

    if (ch === ' ') {
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      digits = ch + digits;
      continue;
    }

    if (ch === '-') {
      negative = true;
      continue;
    }

    if (ch === '!' || ch === '.' || ch === ':') {
      if (!digits) {
        return { base: value, index: null };
      }

      collected.push(negative ? -Number.parseInt(digits, 10) : Number.parseInt(digits, 10));
      digits = '';
      negative = false;

      if (ch === ':') {
        continue;
      }

      split = ch;
      baseEnd = cursor;
      break;
    }

    return { base: value, index: null };
  }

  if (!split) {
    return { base: value, index: null };
  }

  const ordered = [...collected].reverse();
  const first = ordered[0];
  const second = ordered[1];
  const third = ordered[2];

  if (ordered.length > 3 || first === undefined) {
    return { base: value, index: null };
  }

  let items: IndexItem[] = [{ kind: 'index', value: first }];

  if (ordered.length === 2) {
    items = [{ kind: 'range', start: first, end: second ?? first, step: 1 }];
  } else if (ordered.length === 3) {
    if (third === undefined || third === 0) {
      return { base: value, index: null };
    }

    items = [{ kind: 'range', start: first, end: second ?? first, step: third }];
  }

  return {
    base: value.slice(0, baseEnd).trim(),
    index: { items, exclude: split === '!' },
  };
}

function buildClassSelector(raw: string): string {
  const names = raw
    .split(/[\s.]+/)
    .map((name) => name.trim())
    .filter((name) => name.length > 0);

  return names.map((name) => `.${escapeIdentifier(name)}`).join('');
}

/** 解析单个选择器段（不含 `@` 链） */
export function parseStage(source: string): SelectorStage | null {
  let value = source.trim();

  if (!value) {
    return null;
  }

  let reverse = false;

  if (value.startsWith('-')) {
    reverse = true;
    value = value.slice(1).trim();
  }

  let index: StageIndex | null = null;

  if (value.endsWith(']')) {
    const open = value.lastIndexOf('[');

    if (open >= 0) {
      const bracket = parseBracketIndex(value.slice(open + 1, -1));

      if (bracket) {
        index = bracket;
        value = value.slice(0, open).trim();
      } else {
        // 属性选择器等以 `]` 结尾的普通 CSS，不再尝试末尾数字索引
        return { kind: 'css', raw: '', css: value, index: null, reverse };
      }
    }
  } else {
    const suffix = parseLegacyIndexSuffix(value);
    value = suffix.base;
    index = suffix.index;
  }

  if (!value) {
    return index ? { kind: 'children', raw: '', css: '', index, reverse } : null;
  }

  if (value === 'children') {
    return { kind: 'children', raw: '', css: '', index, reverse };
  }

  if (value.startsWith('class.')) {
    const raw = value.slice(6).trim();
    return { kind: 'class', raw, css: buildClassSelector(raw), index, reverse };
  }

  if (value.startsWith('id.')) {
    const raw = value.slice(3).trim();
    const css = raw ? `#${escapeIdentifier(raw)}` : '';
    return { kind: 'id', raw, css, index, reverse };
  }

  if (value.startsWith('tag.')) {
    const raw = value.slice(4).trim();
    return { kind: 'tag', raw, css: raw, index, reverse };
  }

  if (value.startsWith('text.')) {
    const raw = value.slice(5).trim();
    return { kind: 'text', raw, css: '', index, reverse };
  }

  return { kind: 'css', raw: '', css: value, index, reverse };
}

function isExtractor(segment: string): boolean {
  const value = segment.trim();

  if (!value) {
    return false;
  }

  const lower = value.toLowerCase();

  if (lower === 'children' || value === 'children') {
    return false;
  }

  if (
    value.startsWith('tag.') ||
    value.startsWith('class.') ||
    value.startsWith('id.') ||
    value.startsWith('text.')
  ) {
    return false;
  }

  if (HTML_TAGS.has(lower)) {
    return false;
  }

  if (EXTRACTORS.has(lower)) {
    return true;
  }

  // 带索引、反向标记或 CSS 特征的最后一段仍是选择器
  if (value.startsWith('-') || value.endsWith(']') || /\.-?\d/.test(value) || /!\d/.test(value)) {
    return false;
  }

  if (/[\s>+~#.[\]()*]/.test(value)) {
    return false;
  }

  // 冒号出现在标签伪类里是选择器，其余情况（如 SVG 的 xlink:href）仍按属性名处理
  if (value.includes(':') && HTML_TAGS.has(lower.split(':')[0] ?? '')) {
    return false;
  }

  return true;
}

/** 解析只包含选择器的规则，用于 bookList 等场景 */
export function parseSelectorStages(rule: string): SelectorStage[] {
  return splitAtSegments(rule)
    .map(parseStage)
    .filter((stage): stage is SelectorStage => stage !== null);
}

/** 解析只包含选择器的规则，保留旧调用方式 */
export function parseSelectorChain(rule: string): SelectorInfo | null {
  const stages = parseSelectorStages(rule);

  if (stages.length === 0) {
    return null;
  }

  const last = stages[stages.length - 1] as SelectorStage;
  const item = last.index?.items.length === 1 ? last.index.items[0] : undefined;

  return {
    selector: stages
      .map((stage) => stage.css)
      .filter(Boolean)
      .join(' '),
    index: item?.kind === 'index' ? item.value : null,
    reverse: last.reverse,
  };
}

/** 解析字段规则：最后一段作为提取方式，其余段是选择器链 */
export function parseFieldRule(rule: string): FieldRule | null {
  const segments = splitAtSegments(rule);

  if (segments.length === 0) {
    return null;
  }

  const last = segments[segments.length - 1] ?? '';
  const lastIsExtractor = isExtractor(last);
  const extractor = lastIsExtractor ? last : 'text';
  const selectorSegments = lastIsExtractor ? segments.slice(0, -1) : segments;
  const stages = selectorSegments
    .map(parseStage)
    .filter((stage): stage is SelectorStage => stage !== null);

  if (stages.length === 0) {
    return lastIsExtractor
      ? { selector: '', index: null, reverse: false, extractor, stages: [] }
      : null;
  }

  const lastStage = stages[stages.length - 1] as SelectorStage;
  const item = lastStage.index?.items.length === 1 ? lastStage.index.items[0] : undefined;

  return {
    selector: stages
      .map((stage) => stage.css)
      .filter(Boolean)
      .join(' '),
    index: item?.kind === 'index' ? item.value : null,
    reverse: lastStage.reverse,
    extractor,
    stages,
  };
}

function createCssStage(selector: string): SelectorStage {
  return { kind: 'css', raw: '', css: selector.trim(), index: null, reverse: false };
}

/** `@css:` 列表规则：每段都是一个 CSS 选择器 */
export function parseCssStages(rule: string): SelectorStage[] {
  return splitAtSegments(rule)
    .map(createCssStage)
    .filter((stage) => stage.css.length > 0);
}

function lastTopLevelAt(rule: string): number {
  let last = -1;
  let quote: string | null = null;
  let escaped = false;
  let square = 0;
  let round = 0;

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
    } else if (ch === ']') {
      square = Math.max(0, square - 1);
    } else if (ch === '(') {
      round += 1;
    } else if (ch === ')') {
      round = Math.max(0, round - 1);
    }

    if (ch === '@' && square === 0 && round === 0) {
      last = index;
    }
  }

  return last;
}

/**
 * `@css:` 字段规则：按最后一个 `@` 切出「选择器@末段」。
 *
 * 对应 Legado AnalyzeByJSoup.getStringList 的 isCss 分支：`lastIndexOf('@')`
 * 之前整段是一个 CSS 选择器（可含组合符与属性选择器），之后是 text / html /
 * 属性名等末段提取方式；没有 `@` 时整段作为选择器，默认提取 text。
 */
export function parseCssFieldRule(rule: string): { stages: SelectorStage[]; extractor: string } {
  const value = rule.trim();

  if (!value) {
    return { stages: [], extractor: 'text' };
  }

  const at = lastTopLevelAt(value);

  if (at < 0) {
    return { stages: [createCssStage(value)], extractor: 'text' };
  }

  const selector = value.slice(0, at).trim();
  const output = value.slice(at + 1).trim();

  return {
    stages: selector ? [createCssStage(selector)] : [],
    extractor: output || 'text',
  };
}
