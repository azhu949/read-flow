import type { HTMLElement } from 'node-html-parser';

/**
 * EPUB 原书 CSS 白名单映射。
 *
 * 参考 Legado Android 的 LocalBookSemanticHtml：只解析文档内的 <style> 与
 * <link rel="stylesheet">，支持简单选择器与后代选择器，按特异性与出现顺序级联，
 * 只保留能映射到阅读器现有排版模型的属性：
 * - 块级：text-align、color、font-size、text-indent、margin-left
 * - 行内：font-weight、font-style、text-decoration、color、font-size
 * - 图片：width、height
 *
 * 定位、浮动、背景、字体族与 @ 规则一律忽略，避免破坏阅读器自己的分页与主题。
 */

export type EpubTextAlign = 'left' | 'center' | 'right' | 'justify';
export type EpubImageAlign = 'left' | 'center' | 'right';

export interface EpubInlineStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  /** 相对字号倍率，1 表示与所在块字号相同 */
  fontSize?: number;
}

export interface EpubInlineRange {
  start: number;
  end: number;
  style: EpubInlineStyle;
}

export interface EpubBlockStyle {
  align?: EpubTextAlign;
  color?: string;
  fontSizeScale?: number;
  /** 首行缩进，单位 em */
  textIndent?: number;
  /** 左缩进，单位 em */
  indentLeft?: number;
}

export interface EpubImageStyle {
  width?: string;
  height?: string;
}

/** 单条 CSS 规则内部结构：选择器链按后代关系拆分，最后一项是目标元素 */
interface EpubCssCompound {
  tag: string | null;
  id: string | null;
  classes: string[];
}

export interface EpubCssRule {
  compounds: EpubCssCompound[];
  declarations: Record<string, string>;
  specificity: [number, number, number];
  order: number;
}

export interface EpubStyleResolver {
  /** 元素合并后的白名单声明（CSS 规则级联 + inline style + 传统表现属性） */
  declarationsOf(element: HTMLElement): Record<string, string> | null;
  /** 是否应跳过（hidden 或 inline display:none） */
  isHidden(element: HTMLElement): boolean;
  /** 元素自身声明的行内样式（不含继承） */
  ownInlineStyle(element: HTMLElement): EpubInlineStyle | null;
  /** 元素自身声明的块级样式（不含继承） */
  ownBlockStyle(element: HTMLElement): EpubBlockStyle | null;
  /** 图片尺寸（width / height） */
  imageStyleOf(element: HTMLElement): EpubImageStyle | null;
}

export const MAX_EPUB_CSS_RULES = 2000;
export const MAX_EPUB_INLINE_RANGES = 300;

const ALLOWED_PROPS = new Set([
  'text-align',
  'font-weight',
  'font-style',
  'text-decoration',
  'text-decoration-line',
  'color',
  'font-size',
  'text-indent',
  'margin-left',
  'width',
  'height',
  // 仅用于识别隐藏元素，不参与排版输出
  'display',
  'visibility',
]);

const BOLD_TAGS = new Set(['B', 'STRONG']);
const ITALIC_TAGS = new Set(['I', 'EM', 'CITE']);
const UNDERLINE_TAGS = new Set(['U']);
const STRIKE_TAGS = new Set(['S', 'STRIKE', 'DEL']);

const BLOCK_ALIGN_TAGS = new Set([
  'P',
  'DIV',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'UL',
  'OL',
  'BLOCKQUOTE',
  'PRE',
  'DD',
  'DT',
  'TD',
  'TH',
  'CAPTION',
  'FIGCAPTION',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'ASIDE',
  'FIGURE',
  'ADDRESS',
]);

const ALIGN_MAP: Record<string, EpubTextAlign> = {
  left: 'left',
  start: 'left',
  right: 'right',
  end: 'right',
  center: 'center',
  middle: 'center',
  justify: 'justify',
};

const FONT_SIZE_ATTR: Record<string, number> = {
  '1': 0.6,
  '2': 0.75,
  '3': 0.9,
  '4': 1,
  '5': 1.2,
  '6': 1.5,
  '7': 2,
};

const FONT_SIZE_KEYWORDS: Record<string, number> = {
  'xx-small': 0.6,
  'x-small': 0.75,
  small: 0.9,
  medium: 1,
  large: 1.2,
  'x-large': 1.5,
  'xx-large': 2,
};

/** 安全颜色：十六进制、rgb/rgba 或简单颜色名，拒绝分号等 CSS 注入 */
export function sanitizeEpubColor(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();

  if (trimmed.length === 0 || trimmed.length > 40) {
    return undefined;
  }

  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) {
    return trimmed;
  }

  const rgb =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0|1|0?\.\d+)\s*)?\)$/i.exec(
      trimmed,
    );

  if (rgb) {
    const channels = [rgb[1], rgb[2], rgb[3]].map((item) => Number(item));

    if (channels.every((item) => Number.isFinite(item) && item <= 255)) {
      return trimmed;
    }

    return undefined;
  }

  return /^[a-zA-Z]{3,20}$/.test(trimmed) ? trimmed : undefined;
}

/** 安全长度：1-2000px、1-100% 或 0-40em */
export function sanitizeEpubLength(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const match = /^(\d{1,5}(?:\.\d{1,2})?)(%|px|em)$/i.exec(value.trim());

  if (!match) {
    return undefined;
  }

  const amount = Number(match[1]);
  const unit = (match[2] ?? '').toLowerCase();

  if (!Number.isFinite(amount) || amount <= 0) {
    return undefined;
  }

  if (unit === '%' && amount <= 100) {
    return `${roundNumber(amount)}%`;
  }

  if (unit === 'px' && amount <= 2000) {
    return `${roundNumber(amount)}px`;
  }

  if (unit === 'em' && amount <= 40) {
    return `${roundNumber(amount)}em`;
  }

  return undefined;
}

export function sanitizeEpubTextAlign(value: unknown): EpubTextAlign | undefined {
  return value === 'left' || value === 'center' || value === 'right' || value === 'justify'
    ? value
    : undefined;
}

export function sanitizeEpubImageAlign(value: unknown): EpubImageAlign | undefined {
  return value === 'left' || value === 'center' || value === 'right' ? value : undefined;
}

export function sanitizeEpubScale(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }

  return roundNumber(Math.min(3, Math.max(0.5, value)));
}

export function sanitizeEpubTextIndent(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }

  return roundNumber(Math.min(8, Math.max(-2, value)));
}

export function sanitizeEpubIndentLeft(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }

  return roundNumber(Math.min(6, value));
}

export function sanitizeEpubInlineStyle(value: unknown): EpubInlineStyle | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  const style: EpubInlineStyle = {};

  if (record.bold === true) {
    style.bold = true;
  }

  if (record.italic === true) {
    style.italic = true;
  }

  if (record.underline === true) {
    style.underline = true;
  }

  if (record.strike === true) {
    style.strike = true;
  }

  const color = sanitizeEpubColor(record.color);
  if (color) {
    style.color = color;
  }

  const fontSize = sanitizeEpubScale(record.fontSize);
  if (fontSize !== undefined && Math.abs(fontSize - 1) > 0.01) {
    style.fontSize = fontSize;
  }

  return Object.keys(style).length > 0 ? style : null;
}

export function sanitizeEpubInlineRanges(value: unknown): EpubInlineRange[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const ranges: EpubInlineRange[] = [];

  for (const item of value) {
    if (ranges.length >= MAX_EPUB_INLINE_RANGES) {
      break;
    }

    if (!item || typeof item !== 'object') {
      continue;
    }

    const record = item as Record<string, unknown>;
    const start = record.start;
    const end = record.end;

    if (
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start
    ) {
      continue;
    }

    const style = sanitizeEpubInlineStyle(record.style);

    if (!style) {
      continue;
    }

    ranges.push({ start, end, style });
  }

  return ranges.length > 0 ? ranges : undefined;
}

function roundNumber(value: number): number {
  return Math.round(value * 100) / 100;
}

function parseEpubFontWeight(value: string): boolean | undefined {
  const normalized = value.trim().toLowerCase();

  if (normalized === 'bold' || normalized === 'bolder') {
    return true;
  }

  if (normalized === 'normal' || normalized === 'lighter') {
    return false;
  }

  const numeric = Number(normalized);

  if (Number.isFinite(numeric) && numeric > 0) {
    return numeric >= 600;
  }

  return undefined;
}

function parseEpubFontSizeScale(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }

  const normalized = value.trim().toLowerCase();

  if (normalized in FONT_SIZE_KEYWORDS) {
    return FONT_SIZE_KEYWORDS[normalized];
  }

  const match = /^(-?\d+(?:\.\d+)?)(%|em|rem|px|pt)$/.exec(normalized);

  if (!match) {
    return undefined;
  }

  const amount = Number(match[1]);

  if (!Number.isFinite(amount) || amount <= 0) {
    return undefined;
  }

  switch (match[2]) {
    case '%':
      return sanitizeEpubScale(amount / 100);
    case 'px':
      return sanitizeEpubScale(amount / 16);
    case 'pt':
      return sanitizeEpubScale(amount / 12);
    default:
      return sanitizeEpubScale(amount);
  }
}

function parseEpubIndentEm(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }

  const normalized = value.trim().toLowerCase();

  if (normalized === '0') {
    return 0;
  }

  const match = /^(-?\d+(?:\.\d+)?)(em|rem|px|pt)$/.exec(normalized);

  if (!match) {
    return undefined;
  }

  const amount = Number(match[1]);

  if (!Number.isFinite(amount)) {
    return undefined;
  }

  switch (match[2]) {
    case 'px':
      return sanitizeEpubTextIndent(amount / 16);
    case 'pt':
      return sanitizeEpubTextIndent(amount / 12);
    default:
      return sanitizeEpubTextIndent(amount);
  }
}

function parseEpubMarginLeftEm(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }

  const normalized = value.trim().toLowerCase();

  if (normalized === '0') {
    return 0;
  }

  const match = /^(\d+(?:\.\d+)?)(em|rem|px|pt)$/.exec(normalized);

  if (!match) {
    return undefined;
  }

  const amount = Number(match[1]);

  if (!Number.isFinite(amount)) {
    return undefined;
  }

  switch (match[2]) {
    case 'px':
      return sanitizeEpubIndentLeft(amount / 16);
    case 'pt':
      return sanitizeEpubIndentLeft(amount / 12);
    default:
      return sanitizeEpubIndentLeft(amount);
  }
}

function parseDeclarations(body: string): Record<string, string> {
  const declarations: Record<string, string> = {};

  for (const item of body.split(';')) {
    const separator = item.indexOf(':');

    if (separator < 0) {
      continue;
    }

    const prop = item.slice(0, separator).trim().toLowerCase();

    if (!ALLOWED_PROPS.has(prop)) {
      continue;
    }

    const value = item
      .slice(separator + 1)
      .replace(/!important\s*$/i, '')
      .trim();

    if (value.length > 0 && value.length <= 80) {
      declarations[prop] = value;
    }
  }

  return declarations;
}

/** 移除 @media / @font-face / @page 等 @ 规则（含嵌套花括号） */
function stripAtRules(css: string): string {
  let result = '';
  let index = 0;

  while (index < css.length) {
    if (css[index] !== '@') {
      result += css[index];
      index += 1;
      continue;
    }

    let cursor = index + 1;

    while (cursor < css.length && css[cursor] !== ';' && css[cursor] !== '{') {
      cursor += 1;
    }

    if (cursor >= css.length) {
      break;
    }

    if (css[cursor] === ';') {
      index = cursor + 1;
      continue;
    }

    let depth = 0;

    while (cursor < css.length) {
      if (css[cursor] === '{') {
        depth += 1;
      } else if (css[cursor] === '}') {
        depth -= 1;

        if (depth === 0) {
          cursor += 1;
          break;
        }
      }

      cursor += 1;
    }

    index = cursor;
  }

  return result;
}

function parseCssCompound(raw: string): EpubCssCompound | null {
  if (raw.length === 0 || raw.includes('*')) {
    return null;
  }

  const pieces = raw.split(/(?=[.#])/).filter((piece) => piece.length > 0);

  if (pieces.length === 0) {
    return null;
  }

  let tag: string | null = null;
  let id: string | null = null;
  const classes: string[] = [];

  for (const piece of pieces) {
    if (piece.startsWith('#')) {
      const value = piece.slice(1).toLowerCase();

      if (id !== null || !/^[a-z0-9_-]+$/.test(value)) {
        return null;
      }

      id = value;
      continue;
    }

    if (piece.startsWith('.')) {
      const value = piece.slice(1).toLowerCase();

      if (!/^[a-z0-9_-]+$/.test(value)) {
        return null;
      }

      classes.push(value);
      continue;
    }

    if (tag !== null || !/^[a-z][a-z0-9-]*$/i.test(piece)) {
      return null;
    }

    tag = piece.toLowerCase();
  }

  if (tag === null && id === null && classes.length === 0) {
    return null;
  }

  return { tag, id, classes };
}

function parseCssSelector(selector: string): EpubCssCompound[] | null {
  // 只支持标签 / id / class 与后代选择器；子选择器、兄弟、属性、伪类与 :root 一律跳过
  if (/[>+~[\]():@]/.test(selector)) {
    return null;
  }

  const parts = selector.split(/\s+/).filter((part) => part.length > 0);

  if (parts.length === 0 || parts.length > 4) {
    return null;
  }

  const compounds: EpubCssCompound[] = [];

  for (const part of parts) {
    const compound = parseCssCompound(part);

    if (!compound) {
      return null;
    }

    compounds.push(compound);
  }

  return compounds;
}

export function parseEpubCssRules(
  cssText: string,
  startOrder = 0,
  maxRules = MAX_EPUB_CSS_RULES,
): EpubCssRule[] {
  if (cssText.length === 0 || maxRules <= 0) {
    return [];
  }

  const cleaned = stripAtRules(
    cssText.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!\[CDATA\[|\]\]>/g, ''),
  );
  const rules: EpubCssRule[] = [];
  const blockPattern = /([^{}]+)\{([^{}]*)\}/g;
  let order = startOrder;
  let match: RegExpExecArray | null = blockPattern.exec(cleaned);

  while (match && rules.length < maxRules) {
    const selectorGroup = (match[1] ?? '').trim();
    const declarations = parseDeclarations(match[2] ?? '');

    if (
      selectorGroup.length > 0 &&
      !selectorGroup.startsWith('@') &&
      Object.keys(declarations).length > 0
    ) {
      for (const rawSelector of selectorGroup.split(',')) {
        if (rules.length >= maxRules) {
          break;
        }

        const selector = rawSelector.trim();
        const compounds = selector.length > 0 ? parseCssSelector(selector) : null;

        if (!compounds) {
          continue;
        }

        const specificity: [number, number, number] = [0, 0, 0];

        for (const compound of compounds) {
          if (compound.id !== null) {
            specificity[0] += 1;
          }

          specificity[1] += compound.classes.length;

          if (compound.tag !== null) {
            specificity[2] += 1;
          }
        }

        rules.push({ compounds, declarations, specificity, order });
        order += 1;
      }
    }

    match = blockPattern.exec(cleaned);
  }

  return rules;
}

function classNamesOf(element: HTMLElement): string[] {
  const raw = element.getAttribute('class');

  if (!raw) {
    return [];
  }

  return raw
    .split(/\s+/)
    .filter((name) => name.length > 0)
    .map((name) => name.toLowerCase());
}

function compoundMatches(element: HTMLElement, compound: EpubCssCompound): boolean {
  if (compound.tag !== null && element.tagName.toLowerCase() !== compound.tag) {
    return false;
  }

  if (compound.id !== null && (element.getAttribute('id') ?? '').toLowerCase() !== compound.id) {
    return false;
  }

  if (compound.classes.length > 0) {
    const classes = classNamesOf(element);

    for (const name of compound.classes) {
      if (!classes.includes(name)) {
        return false;
      }
    }
  }

  return true;
}

function ancestorsMatch(element: HTMLElement, compounds: readonly EpubCssCompound[]): boolean {
  let index = compounds.length - 2;
  let parent = element.parentNode as HTMLElement | null;

  while (index >= 0) {
    const expected = compounds[index];
    let found = false;

    while (parent && parent.nodeType === 1) {
      if (compoundMatches(parent, expected)) {
        found = true;
        parent = parent.parentNode as HTMLElement | null;
        break;
      }

      parent = parent.parentNode as HTMLElement | null;
    }

    if (!found) {
      return false;
    }

    index -= 1;
  }

  return true;
}

function applyPresentationalAttributes(
  element: HTMLElement,
  declarations: Record<string, string>,
): void {
  const tag = element.tagName;

  if (tag === 'CENTER' && declarations['text-align'] === undefined) {
    declarations['text-align'] = 'center';
  }

  if (BLOCK_ALIGN_TAGS.has(tag)) {
    const align = (element.getAttribute('align') ?? '').trim().toLowerCase();
    const mapped = ALIGN_MAP[align];

    if (mapped && declarations['text-align'] === undefined) {
      declarations['text-align'] = mapped;
    }
  }

  if (tag === 'FONT') {
    const color = element.getAttribute('color');

    if (color && declarations['color'] === undefined && sanitizeEpubColor(color)) {
      declarations['color'] = color.trim();
    }

    const size = (element.getAttribute('size') ?? '').trim();
    const scale = FONT_SIZE_ATTR[size];

    if (scale !== undefined && declarations['font-size'] === undefined) {
      declarations['font-size'] = `${scale}em`;
    }
  }

  if ((tag === 'BIG' || tag === 'SMALL') && declarations['font-size'] === undefined) {
    declarations['font-size'] = tag === 'BIG' ? '1.2em' : '0.8em';
  }

  if (tag === 'IMG') {
    for (const dimension of ['width', 'height'] as const) {
      if (declarations[dimension] !== undefined) {
        continue;
      }

      const raw = (element.getAttribute(dimension) ?? '').trim();
      const match = /^(\d{1,4})(%|px)?$/i.exec(raw);

      if (!match) {
        continue;
      }

      const amount = Number(match[1]);
      const unit = (match[2] ?? 'px').toLowerCase();

      if (Number.isFinite(amount) && amount > 0) {
        const length = sanitizeEpubLength(`${amount}${unit}`);

        if (length) {
          declarations[dimension] = length;
        }
      }
    }
  }
}

export function createEpubStyleResolver(rules: readonly EpubCssRule[]): EpubStyleResolver {
  const byTag = new Map<string, EpubCssRule[]>();
  const byId = new Map<string, EpubCssRule[]>();
  const byClass = new Map<string, EpubCssRule[]>();

  const pushRule = (index: Map<string, EpubCssRule[]>, key: string, rule: EpubCssRule): void => {
    const bucket = index.get(key);

    if (bucket) {
      bucket.push(rule);
    } else {
      index.set(key, [rule]);
    }
  };

  for (const rule of rules) {
    const subject = rule.compounds[rule.compounds.length - 1];

    if (!subject) {
      continue;
    }

    if (subject.id !== null) {
      pushRule(byId, subject.id, rule);
    } else if (subject.tag !== null) {
      pushRule(byTag, subject.tag, rule);
    } else if (subject.classes.length > 0) {
      pushRule(byClass, subject.classes[0] ?? '', rule);
    }
  }

  const declarationCache = new Map<HTMLElement, Record<string, string> | null>();
  const inlineCache = new Map<HTMLElement, EpubInlineStyle | null>();
  const blockCache = new Map<HTMLElement, EpubBlockStyle | null>();

  const declarationsOf = (element: HTMLElement): Record<string, string> | null => {
    if (declarationCache.has(element)) {
      return declarationCache.get(element) ?? null;
    }

    const declarations: Record<string, string> = {};
    const tag = element.tagName.toLowerCase();
    const id = (element.getAttribute('id') ?? '').toLowerCase() || null;
    const classes = classNamesOf(element);
    const candidates: EpubCssRule[] = [];

    byTag.get(tag)?.forEach((rule) => candidates.push(rule));

    if (id) {
      byId.get(id)?.forEach((rule) => candidates.push(rule));
    }

    for (const name of classes) {
      byClass.get(name)?.forEach((rule) => candidates.push(rule));
    }

    if (candidates.length > 0) {
      const matched = candidates
        .filter((rule) => {
          const subject = rule.compounds[rule.compounds.length - 1];

          return (
            Boolean(subject) &&
            compoundMatches(element, subject as EpubCssCompound) &&
            ancestorsMatch(element, rule.compounds)
          );
        })
        .sort(
          (a, b) =>
            a.specificity[0] - b.specificity[0] ||
            a.specificity[1] - b.specificity[1] ||
            a.specificity[2] - b.specificity[2] ||
            a.order - b.order,
        );

      for (const rule of matched) {
        Object.assign(declarations, rule.declarations);
      }
    }

    const inline = parseDeclarations(element.getAttribute('style') ?? '');

    Object.assign(declarations, inline);
    applyPresentationalAttributes(element, declarations);

    const result = Object.keys(declarations).length > 0 ? declarations : null;

    declarationCache.set(element, result);

    return result;
  };

  const isHidden = (element: HTMLElement): boolean => {
    if (element.getAttribute('hidden') !== undefined) {
      return true;
    }

    const style = element.getAttribute('style') ?? '';

    if (/display\s*:\s*none/i.test(style)) {
      return true;
    }

    const declarations = declarationsOf(element);

    if (!declarations) {
      return false;
    }

    if ((declarations['display'] ?? '').trim().toLowerCase() === 'none') {
      return true;
    }

    return (declarations['visibility'] ?? '').trim().toLowerCase() === 'hidden';
  };

  const ownInlineStyle = (element: HTMLElement): EpubInlineStyle | null => {
    if (inlineCache.has(element)) {
      return inlineCache.get(element) ?? null;
    }

    const tag = element.tagName;
    const declarations = declarationsOf(element);
    const style: EpubInlineStyle = {};

    if (BOLD_TAGS.has(tag)) {
      style.bold = true;
    }

    if (ITALIC_TAGS.has(tag)) {
      style.italic = true;
    }

    if (UNDERLINE_TAGS.has(tag)) {
      style.underline = true;
    }

    if (STRIKE_TAGS.has(tag)) {
      style.strike = true;
    }

    if (declarations) {
      if (declarations['font-weight'] !== undefined) {
        const bold = parseEpubFontWeight(declarations['font-weight']);

        if (bold !== undefined) {
          style.bold = bold;
        }
      }

      if (declarations['font-style'] !== undefined) {
        const value = declarations['font-style'].trim().toLowerCase();

        if (value === 'italic' || value === 'oblique') {
          style.italic = true;
        } else if (value === 'normal') {
          style.italic = false;
        }
      }

      const decoration = declarations['text-decoration'] ?? declarations['text-decoration-line'];

      if (decoration !== undefined) {
        const value = decoration.trim().toLowerCase();

        if (value === 'none') {
          style.underline = false;
          style.strike = false;
        } else {
          if (value.includes('underline')) {
            style.underline = true;
          }

          if (value.includes('line-through')) {
            style.strike = true;
          }
        }
      }

      const color = sanitizeEpubColor(declarations['color']);

      if (color) {
        style.color = color;
      }

      const fontSize = parseEpubFontSizeScale(declarations['font-size']);

      if (fontSize !== undefined) {
        style.fontSize = fontSize;
      }
    }

    const result = Object.keys(style).length > 0 ? style : null;

    inlineCache.set(element, result);

    return result;
  };

  const ownBlockStyle = (element: HTMLElement): EpubBlockStyle | null => {
    if (blockCache.has(element)) {
      return blockCache.get(element) ?? null;
    }

    const declarations = declarationsOf(element);
    const block: EpubBlockStyle = {};

    if (declarations) {
      if (declarations['text-align'] !== undefined) {
        const align = ALIGN_MAP[declarations['text-align'].trim().toLowerCase()];

        if (align) {
          block.align = align;
        }
      }

      const color = sanitizeEpubColor(declarations['color']);

      if (color) {
        block.color = color;
      }

      if (declarations['font-size'] !== undefined) {
        const scale = parseEpubFontSizeScale(declarations['font-size']);

        if (scale !== undefined) {
          block.fontSizeScale = scale;
        }
      }

      if (declarations['text-indent'] !== undefined) {
        const indent = parseEpubIndentEm(declarations['text-indent']);

        if (indent !== undefined) {
          block.textIndent = indent;
        }
      }

      if (declarations['margin-left'] !== undefined) {
        const indentLeft = parseEpubMarginLeftEm(declarations['margin-left']);

        if (indentLeft !== undefined && indentLeft > 0) {
          block.indentLeft = indentLeft;
        }
      }
    }

    const result = Object.keys(block).length > 0 ? block : null;

    blockCache.set(element, result);

    return result;
  };

  const imageStyleOf = (element: HTMLElement): EpubImageStyle | null => {
    if (element.tagName !== 'IMG') {
      return null;
    }

    const declarations = declarationsOf(element);

    if (!declarations) {
      return null;
    }

    const style: EpubImageStyle = {};
    const width = sanitizeEpubLength(declarations['width']);
    const height = sanitizeEpubLength(declarations['height']);

    if (width) {
      style.width = width;
    }

    if (height) {
      style.height = height;
    }

    return Object.keys(style).length > 0 ? style : null;
  };

  return { declarationsOf, isHidden, ownInlineStyle, ownBlockStyle, imageStyleOf };
}
