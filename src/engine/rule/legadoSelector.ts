/**
 * Legado 选择器语法解析。
 *
 * Legado 用 `class.x`、`id.x`、`tag.x` 描述节点，用 `@` 分隔选择器链，
 * 最后一段是 text / html / href / src 等提取方式，例如：
 *   class.book-list@li
 *   class.name@text
 *   tag.a@href
 *   class.cover@tag.img@src
 */

export interface SelectorInfo {
  selector: string;
  /** 选择器末尾的数字索引，例如 class.item.0 */
  index: number | null;
  /** 选择器以 - 开头表示取最后一个 */
  reverse: boolean;
}

export interface FieldRule extends SelectorInfo {
  extractor: string;
}

const HTML_TAGS = new Set([
  'a',
  'abbr',
  'article',
  'aside',
  'b',
  'blockquote',
  'body',
  'br',
  'button',
  'dd',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'i',
  'img',
  'input',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'select',
  'small',
  'span',
  'strong',
  'table',
  'tbody',
  'td',
  'textarea',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
]);

function escapeIdentifier(value: string): string {
  return value.replace(/([^a-zA-Z0-9_-])/g, '\\$1');
}

function splitSegments(rule: string): string[] {
  return rule
    .split('@')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

function parseSegment(raw: string): SelectorInfo | null {
  let value = raw.trim();

  if (!value) {
    return null;
  }

  let reverse = false;

  if (value.startsWith('-')) {
    reverse = true;
    value = value.slice(1);
  }

  let index: number | null = null;
  const indexMatch = /^(.*)\.(-?\d+)$/.exec(value);

  if (indexMatch?.[1]) {
    index = Number.parseInt(indexMatch[2] ?? '0', 10);
    value = indexMatch[1];
  }

  if (value.startsWith('class.')) {
    return { selector: `.${escapeIdentifier(value.slice(6))}`, index, reverse };
  }

  if (value.startsWith('id.')) {
    return { selector: `#${escapeIdentifier(value.slice(3))}`, index, reverse };
  }

  if (value.startsWith('tag.')) {
    return { selector: value.slice(4), index, reverse };
  }

  return { selector: value, index, reverse };
}

function isExtractor(segment: string): boolean {
  const value = segment.trim().toLowerCase();

  if (!value) {
    return false;
  }

  if (value.startsWith('tag.') || value.startsWith('class.') || value.startsWith('id.')) {
    return false;
  }

  if (HTML_TAGS.has(value)) {
    return false;
  }

  return true;
}

/** 解析只包含选择器的规则，用于 bookList 等场景 */
export function parseSelectorChain(rule: string): SelectorInfo | null {
  const parsed = splitSegments(rule)
    .map(parseSegment)
    .filter((segment): segment is SelectorInfo => segment !== null);

  if (parsed.length === 0) {
    return null;
  }

  const last = parsed[parsed.length - 1] as SelectorInfo;

  return {
    selector: parsed.map((segment) => segment.selector).join(' '),
    index: last.index,
    reverse: last.reverse,
  };
}

/** 解析字段规则，最后一段作为提取方式 */
export function parseFieldRule(rule: string): FieldRule | null {
  const segments = splitSegments(rule);

  if (segments.length === 0) {
    return null;
  }

  const last = segments[segments.length - 1] as string;
  const extractor = isExtractor(last) ? last : 'text';
  const selectorSegments = extractor === last ? segments.slice(0, -1) : segments;

  if (selectorSegments.length === 0) {
    return { selector: '', index: null, reverse: false, extractor };
  }

  const parsed = selectorSegments
    .map(parseSegment)
    .filter((segment): segment is SelectorInfo => segment !== null);

  if (parsed.length === 0) {
    return null;
  }

  const lastSelector = parsed[parsed.length - 1] as SelectorInfo;

  return {
    selector: parsed.map((segment) => segment.selector).join(' '),
    index: lastSelector.index,
    reverse: lastSelector.reverse,
    extractor,
  };
}
