import { parse, type HTMLElement, type Node } from 'node-html-parser';

import { decodeHtmlEntities } from './html';
import { dirname, resolveZipPath } from './opf';
import {
  MAX_EPUB_CSS_RULES,
  MAX_EPUB_INLINE_RANGES,
  createEpubStyleResolver,
  parseEpubCssRules,
  type EpubBlockStyle,
  type EpubCssRule,
  type EpubImageAlign,
  type EpubImageStyle,
  type EpubInlineRange,
  type EpubInlineStyle,
  type EpubStyleResolver,
  type EpubTextAlign,
} from './styles';

export type { EpubImageAlign, EpubInlineRange, EpubInlineStyle, EpubTextAlign } from './styles';

/**
 * EPUB 章节结构化解析。
 *
 * 把 XHTML 转成阅读器可渲染的块：标题、段落、引用、列表、表格、图片与分隔线。
 *
 * 原书排版按白名单映射（见 styles.ts）：
 * - 块级元素保留对齐、颜色、字号、首行缩进与左缩进；
 * - 段落 / 标题 / 引用的行内样式（粗体、斜体、下划线、删除线、颜色、字号）
 *   按字符区间存入 inlineStyles，正文仍是一个连续文本，划线、搜索与朗读定位不受影响；
 * - 图片保留原书宽高，并按所在块的对齐方式决定左 / 右 / 居中。
 *
 * 图片在解析阶段就转成 data URL 内联，WebView 不需要访问 ZIP；
 * 单张与单章都有体积预算，超出部分直接跳过，避免数据库被图册类书籍撑爆。
 */

export type EpubContentKind = 'text' | 'heading' | 'quote' | 'list' | 'table' | 'image' | 'divider';

export interface EpubContentBlock {
  kind: EpubContentKind;
  /** 文字内容；图片与分隔线为空串，表格为单元格拼接文本 */
  text: string;
  /** 标题级别 1-6 */
  level?: number;
  /** 图片 data URL，或 usehtml 片段的远程图片地址 */
  imageSrc?: string;
  imageAlt?: string;
  /** 表格表头 */
  tableHeader?: string[];
  /** 表格数据行 */
  tableRows?: string[][];
  /** 列表项 */
  listItems?: string[];
  /** 是否为有序列表 */
  listOrdered?: boolean;
  /** 块级对齐 */
  align?: EpubTextAlign;
  /** 块级文字颜色 */
  color?: string;
  /** 块级字号相对倍率 */
  fontSizeScale?: number;
  /** 首行缩进，单位 em */
  textIndent?: number;
  /** 左缩进，单位 em */
  indentLeft?: number;
  /** 行内样式字符区间，坐标基于 text */
  inlineStyles?: EpubInlineRange[];
  /** 图片宽度（原书 CSS / 属性） */
  imageWidth?: string;
  /** 图片高度（原书 CSS / 属性） */
  imageHeight?: string;
  /** 图片对齐（缺省居中） */
  imageAlign?: EpubImageAlign;
}

export interface EpubChapterContent {
  blocks: EpubContentBlock[];
  /** 用于字数统计与全文搜索的纯文本 */
  plainText: string;
}

export interface EpubContentOptions {
  /** 当前章节 XHTML 在 ZIP 内的路径，用于解析图片与样式表相对地址 */
  chapterPath: string;
  /** 章节标题；正文里重复的首个标题会被丢弃 */
  title?: string;
  /** 读取图片并转成 data URL，返回 null 表示不可用 */
  resolveImage?: (zipPath: string) => string | null;
  /** 读取书内样式表文本 */
  loadStylesheet?: (zipPath: string) => string | null;
  /** 全书图片 data URL 总预算（跨章节共享），用于控制导入时的内存峰值 */
  imageBudget?: { remaining: number };
  /** 是否保留远程图片地址（仅 usehtml 片段启用，EPUB 离线导入仍只处理书内资源） */
  allowRemoteImages?: boolean;
}

/** 单张图片 data URL 长度上限，约 675KB 原图 */
const MAX_IMAGE_DATA_URL_CHARS = 900_000;
/** 单章图片总长度上限，约 1.35MB 原图 */
const MAX_CHAPTER_IMAGE_CHARS = 1_800_000;
/** 单个样式表文本上限，避免异常 EPUB 拖慢导入 */
const MAX_CSS_CHARS = 512_000;

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'HEAD', 'SVG', 'IFRAME', 'OBJECT', 'VIDEO', 'AUDIO']);

const HEADING_PATTERN = /^H([1-6])$/;

const INLINE_TAGS = new Set([
  'SPAN',
  'A',
  'STRONG',
  'B',
  'EM',
  'I',
  'U',
  'S',
  'SMALL',
  'BIG',
  'SUP',
  'SUB',
  'CODE',
  'FONT',
  'MARK',
  'CITE',
  'ABBR',
  'Q',
]);

const CONTAINER_TAGS = new Set([
  'DIV',
  'SECTION',
  'ARTICLE',
  'MAIN',
  'BODY',
  'ASIDE',
  'HEADER',
  'FOOTER',
  'FIGURE',
  'FIGCAPTION',
  'LI',
  'DL',
  'DT',
  'DD',
  'ADDRESS',
  'CENTER',
  'PRE',
]);

const BLOCK_SELECTOR =
  'p, div, section, article, main, aside, header, footer, figure, figcaption, ul, ol, table, blockquote, h1, h2, h3, h4, h5, h6, img, hr, pre';

interface BlockContext {
  align?: EpubTextAlign;
  color?: string;
  fontSizeScale?: number;
  textIndent?: number;
}

interface WalkContext {
  inline: EpubInlineStyle | null;
  block: BlockContext;
}

interface StyledChar {
  ch: string;
  style: EpubInlineStyle | null;
}

interface NormalizedBlockText {
  text: string;
  inlineStyles?: EpubInlineRange[];
}

interface ParseState {
  blocks: EpubContentBlock[];
  imageChars: number;
  options: EpubContentOptions;
  resolver: EpubStyleResolver;
}

function nodeText(node: Node): string {
  const record = node as unknown as { rawText?: string; text?: string };
  return decodeHtmlEntities(record.rawText ?? record.text ?? '');
}

/** 提取行内文本：保留 <br> 换行，跳过脚本、样式与图片（表格与列表单元格使用） */
function inlineText(node: Node): string {
  if (node.nodeType === 3) {
    return nodeText(node);
  }

  if (node.nodeType !== 1) {
    return '';
  }

  const element = node as HTMLElement;
  const tag = element.tagName;

  if (SKIP_TAGS.has(tag)) {
    return '';
  }

  if (tag === 'BR') {
    return '\n';
  }

  if (tag === 'IMG') {
    return '';
  }

  let text = '';

  element.childNodes.forEach((child) => {
    text += inlineText(child);
  });

  return text;
}

function normalizeText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function mergeInlineState(
  parent: EpubInlineStyle | null,
  own: EpubInlineStyle | null,
): EpubInlineStyle | null {
  if (!parent && !own) {
    return null;
  }

  if (!parent) {
    return own;
  }

  if (!own) {
    return parent;
  }

  return { ...parent, ...own };
}

function mergeBlockContext(parent: BlockContext, own: EpubBlockStyle | null): BlockContext {
  if (!own) {
    return parent;
  }

  return {
    align: own.align ?? parent.align,
    color: own.color ?? parent.color,
    fontSizeScale: own.fontSizeScale ?? parent.fontSizeScale,
    textIndent: own.textIndent ?? parent.textIndent,
  };
}

function textChars(text: string, style: EpubInlineStyle | null): StyledChar[] {
  const chars: StyledChar[] = [];

  for (let index = 0; index < text.length; index += 1) {
    chars.push({ ch: text[index] ?? '', style });
  }

  return chars;
}

function appendStyledChars(
  node: Node,
  inherited: EpubInlineStyle | null,
  state: ParseState,
  out: StyledChar[],
): void {
  if (node.nodeType === 3) {
    const text = nodeText(node);

    for (let index = 0; index < text.length; index += 1) {
      out.push({ ch: text[index] ?? '', style: inherited });
    }

    return;
  }

  if (node.nodeType !== 1) {
    return;
  }

  const element = node as HTMLElement;
  const tag = element.tagName;

  if (SKIP_TAGS.has(tag) || tag === 'IMG') {
    return;
  }

  if (state.resolver.isHidden(element)) {
    return;
  }

  if (tag === 'BR') {
    out.push({ ch: '\n', style: null });
    return;
  }

  const own = state.resolver.ownInlineStyle(element);
  const effective = mergeInlineState(inherited, own);

  element.childNodes.forEach((child) => appendStyledChars(child, effective, state, out));
}

function collectChildrenChars(
  element: HTMLElement,
  inherited: EpubInlineStyle | null,
  state: ParseState,
): StyledChar[] {
  const chars: StyledChar[] = [];

  element.childNodes.forEach((child) => appendStyledChars(child, inherited, state, chars));

  return chars;
}

/** 与 normalizeText 等价，但逐字符保留样式信息 */
function normalizeStyledChars(chars: readonly StyledChar[]): StyledChar[] {
  const withoutCarriageReturn: StyledChar[] = [];

  for (let index = 0; index < chars.length; index += 1) {
    const current = chars[index];
    const ch = current?.ch ?? '';

    if (ch === '\r') {
      if (chars[index + 1]?.ch === '\n') {
        index += 1;
      }

      withoutCarriageReturn.push({ ch: '\n', style: current?.style ?? null });
      continue;
    }

    withoutCarriageReturn.push(current);
  }

  const collapsed: StyledChar[] = [];
  let previousSpace = false;

  for (const entry of withoutCarriageReturn) {
    if (entry.ch === ' ' || entry.ch === '\t' || entry.ch === '\u00a0') {
      if (previousSpace) {
        continue;
      }

      collapsed.push({ ch: ' ', style: entry.style });
      previousSpace = true;
      continue;
    }

    collapsed.push(entry);
    previousSpace = false;
  }

  const output: StyledChar[] = [];
  let line: StyledChar[] = [];

  const flushLine = (): void => {
    let start = 0;
    let end = line.length;

    while (start < end && /\s/.test(line[start]?.ch ?? '')) {
      start += 1;
    }

    while (end > start && /\s/.test(line[end - 1]?.ch ?? '')) {
      end -= 1;
    }

    if (end > start) {
      if (output.length > 0) {
        output.push({ ch: '\n', style: null });
      }

      for (let index = start; index < end; index += 1) {
        const entry = line[index];

        if (entry) {
          output.push(entry);
        }
      }
    }

    line = [];
  };

  for (const entry of collapsed) {
    if (entry.ch === '\n') {
      flushLine();
    } else {
      line.push(entry);
    }
  }

  flushLine();

  return output;
}

function diffInlineStyle(
  style: EpubInlineStyle | null,
  block: BlockContext,
): EpubInlineStyle | null {
  if (!style) {
    return null;
  }

  const diff: EpubInlineStyle = {};

  if (style.bold === true) {
    diff.bold = true;
  }

  if (style.italic === true) {
    diff.italic = true;
  }

  if (style.underline === true) {
    diff.underline = true;
  }

  if (style.strike === true) {
    diff.strike = true;
  }

  if (style.color && style.color.toLowerCase() !== (block.color ?? '').toLowerCase()) {
    diff.color = style.color;
  }

  if (style.fontSize !== undefined) {
    const base = block.fontSizeScale ?? 1;
    const ratio = Math.min(3, Math.max(0.5, style.fontSize / base));

    if (Math.abs(ratio - 1) > 0.02) {
      diff.fontSize = Math.round(ratio * 100) / 100;
    }
  }

  return Object.keys(diff).length > 0 ? diff : null;
}

function normalizeStyledBlock(
  chars: readonly StyledChar[],
  block: BlockContext,
): NormalizedBlockText {
  const normalized = normalizeStyledChars(chars);
  const pieces: string[] = [];
  const ranges: EpubInlineRange[] = [];
  let runStart = -1;
  let runKey = '';
  let runStyle: EpubInlineStyle | null = null;

  const flush = (end: number): void => {
    if (runStyle && end > runStart && ranges.length < MAX_EPUB_INLINE_RANGES) {
      ranges.push({ start: runStart, end, style: runStyle });
    }
  };

  for (let index = 0; index < normalized.length; index += 1) {
    const entry = normalized[index];

    if (!entry) {
      continue;
    }

    pieces.push(entry.ch);

    const diff = diffInlineStyle(entry.style, block);
    const key = diff ? JSON.stringify(diff) : '';

    if (key !== runKey) {
      flush(index);
      runStart = index;
      runKey = key;
      runStyle = diff;
    }
  }

  flush(normalized.length);

  const text = pieces.join('');

  return ranges.length > 0 ? { text, inlineStyles: ranges } : { text };
}

function applyBlockStyle(
  block: EpubContentBlock,
  blockContext: BlockContext,
  indentLeft?: number,
): void {
  if (blockContext.align) {
    block.align = blockContext.align;
  }

  if (blockContext.color) {
    block.color = blockContext.color;
  }

  if (blockContext.fontSizeScale !== undefined && Math.abs(blockContext.fontSizeScale - 1) > 0.02) {
    block.fontSizeScale = blockContext.fontSizeScale;
  }

  if (blockContext.textIndent !== undefined) {
    block.textIndent = blockContext.textIndent;
  }

  if (indentLeft !== undefined && indentLeft > 0) {
    block.indentLeft = indentLeft;
  }
}

function pushTextBlock(
  state: ParseState,
  kind: 'text' | 'heading' | 'quote',
  normalized: NormalizedBlockText,
  blockContext: BlockContext,
  indentLeft?: number,
  level?: number,
): void {
  const value = normalized.text;

  if (value.length === 0) {
    return;
  }

  if (kind === 'text') {
    const last = state.blocks[state.blocks.length - 1];

    // 连续重复段落（常见于嵌套容器）只保留一份
    if (last && last.kind === 'text' && last.text === value) {
      return;
    }
  }

  const block: EpubContentBlock = { kind, text: value };

  if (kind === 'heading' && level !== undefined) {
    block.level = level;
  }

  if (normalized.inlineStyles && normalized.inlineStyles.length > 0) {
    block.inlineStyles = normalized.inlineStyles;
  }

  applyBlockStyle(block, blockContext, indentLeft);
  state.blocks.push(block);
}

function pushImage(element: HTMLElement, state: ParseState, blockContext: BlockContext): void {
  if (state.resolver.isHidden(element)) {
    return;
  }

  const rawSrc = (element.getAttribute('src') ?? '').trim();
  const alt = normalizeText(element.getAttribute('alt') ?? '');

  if (rawSrc.length === 0) {
    return;
  }

  let dataUrl: string | null = null;

  if (/^data:/i.test(rawSrc)) {
    dataUrl = rawSrc;
  } else if (/^(?:https?:)?\/\//i.test(rawSrc)) {
    if (state.options.allowRemoteImages) {
      // 协议相对地址补全为 https:，避免查看器与保存链路拒绝非 http(s) 地址
      dataUrl = rawSrc.startsWith('//') ? `https:${rawSrc}` : rawSrc;
    }
  } else {
    // 只处理书内相对路径，远程图片在离线阅读时不可靠
    const path = resolveZipPath(dirname(state.options.chapterPath), rawSrc);
    dataUrl = state.options.resolveImage?.(path) ?? null;
  }

  if (!dataUrl || dataUrl.length > MAX_IMAGE_DATA_URL_CHARS) {
    return;
  }

  if (state.imageChars + dataUrl.length > MAX_CHAPTER_IMAGE_CHARS) {
    return;
  }

  // 全书预算逐张扣减：图册类书籍只保留前一部分插图，避免导入时内存暴涨
  if (state.options.imageBudget) {
    if (state.options.imageBudget.remaining < dataUrl.length) {
      return;
    }

    state.options.imageBudget.remaining -= dataUrl.length;
  }

  state.imageChars += dataUrl.length;
  state.blocks.push(buildImageBlock(dataUrl, alt, element, state.resolver, blockContext));
}

function buildImageBlock(
  dataUrl: string,
  alt: string,
  element: HTMLElement,
  resolver: EpubStyleResolver,
  blockContext: BlockContext,
): EpubContentBlock {
  const block: EpubContentBlock = { kind: 'image', text: '', imageSrc: dataUrl, imageAlt: alt };
  const style: EpubImageStyle | null = resolver.imageStyleOf(element);

  if (style?.width) {
    block.imageWidth = style.width;
  }

  if (style?.height) {
    block.imageHeight = style.height;
  }

  // 默认居中（与阅读器现有样式一致）；原书明确左 / 右对齐时才覆盖
  if (blockContext.align === 'left' || blockContext.align === 'right') {
    block.imageAlign = blockContext.align;
  }

  return block;
}

function parseTable(
  element: HTMLElement,
  state: ParseState,
  blockContext: BlockContext,
  indentLeft?: number,
): void {
  const header: string[] = [];
  const rows: string[][] = [];

  element.querySelectorAll('tr').forEach((row) => {
    const cells = row.querySelectorAll('th, td');

    if (cells.length === 0) {
      return;
    }

    const values = cells.map((cell) => normalizeText(inlineText(cell)));

    if (values.every((value) => value.length === 0)) {
      return;
    }

    // 第一行且存在 th 时作为表头
    if (header.length === 0 && rows.length === 0 && row.querySelector('th')) {
      header.push(...values);
      return;
    }

    rows.push(values);
  });

  if (header.length === 0 && rows.length === 0) {
    return;
  }

  const block: EpubContentBlock = {
    kind: 'table',
    text: [...header, ...rows.flat()].join(' '),
    tableHeader: header,
    tableRows: rows,
  };

  applyBlockStyle(block, blockContext, indentLeft);
  state.blocks.push(block);
}

function parseList(
  element: HTMLElement,
  state: ParseState,
  blockContext: BlockContext,
  indentLeft?: number,
): void {
  const items: string[] = [];

  element.querySelectorAll('li').forEach((item) => {
    const text = normalizeText(inlineText(item));

    if (text.length > 0) {
      items.push(text);
    }
  });

  if (items.length === 0) {
    return;
  }

  const block: EpubContentBlock = {
    kind: 'list',
    text: items.join('\n'),
    listItems: items,
    listOrdered: element.tagName === 'OL',
  };

  applyBlockStyle(block, blockContext, indentLeft);
  state.blocks.push(block);
}

function walk(node: Node, state: ParseState, context: WalkContext): void {
  if (node.nodeType === 3) {
    const text = nodeText(node);

    // node-html-parser 会把 XML 声明与 <!doctype ...> 当成根节点下的文本节点，直接跳过
    if (/^\s*<(?:\?xml|!doctype)/i.test(text)) {
      return;
    }

    const normalized = normalizeStyledBlock(textChars(text, context.inline), context.block);

    pushTextBlock(state, 'text', normalized, context.block);
    return;
  }

  // 注释、doctype 等非元素节点直接跳过
  if (node.nodeType !== 1) {
    return;
  }

  const element = node as HTMLElement;
  const tag = element.tagName;

  if (SKIP_TAGS.has(tag) || state.resolver.isHidden(element)) {
    return;
  }

  const ownInline = state.resolver.ownInlineStyle(element);
  const effectiveInline = mergeInlineState(context.inline, ownInline);
  const ownBlock = state.resolver.ownBlockStyle(element);
  const blockContext = mergeBlockContext(context.block, ownBlock);
  const indentLeft = ownBlock?.indentLeft;
  const childContext: WalkContext = { inline: effectiveInline, block: blockContext };

  const headingMatch = HEADING_PATTERN.exec(tag);

  if (headingMatch) {
    const chars = collectChildrenChars(element, effectiveInline, state);
    const normalized = normalizeStyledBlock(chars, blockContext);

    pushTextBlock(state, 'heading', normalized, blockContext, indentLeft, Number(headingMatch[1]));
    return;
  }

  if (tag === 'P') {
    const chars = collectChildrenChars(element, effectiveInline, state);
    const normalized = normalizeStyledBlock(chars, blockContext);

    pushTextBlock(state, 'text', normalized, blockContext, indentLeft);

    // 段落内的图片排在文字之后，贴合大多数图文混排书
    element
      .querySelectorAll('img')
      .forEach((image) => pushImage(image as HTMLElement, state, blockContext));
    return;
  }

  if (tag === 'BLOCKQUOTE') {
    const chars = collectChildrenChars(element, effectiveInline, state);
    const normalized = normalizeStyledBlock(chars, blockContext);

    pushTextBlock(state, 'quote', normalized, blockContext, indentLeft);
    return;
  }

  if (tag === 'UL' || tag === 'OL') {
    parseList(element, state, blockContext, indentLeft);
    return;
  }

  if (tag === 'TABLE') {
    parseTable(element, state, blockContext, indentLeft);
    return;
  }

  if (tag === 'IMG') {
    pushImage(element, state, blockContext);
    return;
  }

  if (tag === 'HR') {
    state.blocks.push({ kind: 'divider', text: '' });
    return;
  }

  if (INLINE_TAGS.has(tag)) {
    const chars = collectChildrenChars(element, effectiveInline, state);
    const normalized = normalizeStyledBlock(chars, blockContext);

    pushTextBlock(state, 'text', normalized, blockContext, indentLeft);
    return;
  }

  // 容器只含行内内容时整体作为一段，避免把一句话拆成多个段落
  if (CONTAINER_TAGS.has(tag) && !element.querySelector(BLOCK_SELECTOR)) {
    const chars = collectChildrenChars(element, effectiveInline, state);
    const normalized = normalizeStyledBlock(chars, blockContext);

    pushTextBlock(state, 'text', normalized, blockContext, indentLeft);
    element
      .querySelectorAll('img')
      .forEach((image) => pushImage(image as HTMLElement, state, blockContext));
    return;
  }

  element.childNodes.forEach((child) => walk(child, state, childContext));
}

function collectDocumentCssRules(root: HTMLElement, options: EpubContentOptions): EpubCssRule[] {
  const rules: EpubCssRule[] = [];

  root.querySelectorAll('style, link').forEach((node) => {
    if (rules.length >= MAX_EPUB_CSS_RULES) {
      return;
    }

    const element = node as HTMLElement;
    const tag = element.tagName;
    let css: string | null = null;

    if (tag === 'STYLE') {
      css = element.textContent ?? element.rawText ?? '';
    } else if (tag === 'LINK') {
      const rel = (element.getAttribute('rel') ?? '').toLowerCase();
      const href = (element.getAttribute('href') ?? '').trim();

      if (rel.split(/\s+/).includes('stylesheet') && href.length > 0 && options.loadStylesheet) {
        const path = resolveZipPath(dirname(options.chapterPath), href);

        css = options.loadStylesheet(path);
      }
    }

    if (!css) {
      return;
    }

    const clipped = css.length > MAX_CSS_CHARS ? css.slice(0, MAX_CSS_CHARS) : css;

    rules.push(...parseEpubCssRules(clipped, rules.length, MAX_EPUB_CSS_RULES - rules.length));
  });

  return rules;
}

export function parseEpubChapterContent(
  html: string,
  options: EpubContentOptions,
): EpubChapterContent {
  const root = parse(html);
  const resolver = createEpubStyleResolver(collectDocumentCssRules(root, options));
  const state: ParseState = { blocks: [], imageChars: 0, options, resolver };
  const initialContext: WalkContext = { inline: null, block: {} };

  root.childNodes.forEach((child) => walk(child, state, initialContext));

  const title = options.title?.trim() ?? '';
  const first = state.blocks[0];

  // 章节标题由阅读器单独渲染，正文里重复的首个标题丢弃
  if (title.length > 0 && first?.kind === 'heading' && first.text === title) {
    state.blocks.shift();
  }

  const blocks = state.blocks;
  const plainText = blocks
    .map((block) => block.text)
    .filter((text) => text.length > 0)
    .join('\n');

  return { blocks, plainText };
}
