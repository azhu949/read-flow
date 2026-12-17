import { parse, type HTMLElement, type Node } from 'node-html-parser';

import { decodeHtmlEntities } from './html';
import { dirname, resolveZipPath } from './opf';

/**
 * EPUB 章节结构化解析。
 *
 * 把 XHTML 转成阅读器可渲染的块：标题、段落、引用、列表、表格、图片与分隔线。
 * 行内样式（粗体、斜体、颜色）不单独建模，文字照常保留，
 * 以免破坏阅读器基于单一文本节点的划线、搜索与朗读定位。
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
}

export interface EpubChapterContent {
  blocks: EpubContentBlock[];
  /** 用于字数统计与全文搜索的纯文本 */
  plainText: string;
}

export interface EpubContentOptions {
  /** 当前章节 XHTML 在 ZIP 内的路径，用于解析图片相对地址 */
  chapterPath: string;
  /** 章节标题；正文里重复的首个标题会被丢弃 */
  title?: string;
  /** 读取图片并转成 data URL，返回 null 表示不可用 */
  resolveImage?: (zipPath: string) => string | null;
  /** 全书图片 data URL 总预算（跨章节共享），用于控制导入时的内存峰值 */
  imageBudget?: { remaining: number };
  /** 是否保留远程图片地址（仅 usehtml 片段启用，EPUB 离线导入仍只处理书内资源） */
  allowRemoteImages?: boolean;
}

/** 单张图片 data URL 长度上限，约 675KB 原图 */
const MAX_IMAGE_DATA_URL_CHARS = 900_000;
/** 单章图片总长度上限，约 1.35MB 原图 */
const MAX_CHAPTER_IMAGE_CHARS = 1_800_000;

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

interface ParseState {
  blocks: EpubContentBlock[];
  imageChars: number;
  options: EpubContentOptions;
}

function nodeText(node: Node): string {
  const record = node as unknown as { rawText?: string; text?: string };
  return decodeHtmlEntities(record.rawText ?? record.text ?? '');
}

/** 提取行内文本：保留 <br> 换行，跳过脚本、样式与图片 */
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

function pushText(state: ParseState, text: string): void {
  const value = normalizeText(text);

  if (value.length === 0) {
    return;
  }

  const last = state.blocks[state.blocks.length - 1];

  // 连续重复段落（常见于嵌套容器）只保留一份
  if (last && last.kind === 'text' && last.text === value) {
    return;
  }

  state.blocks.push({ kind: 'text', text: value });
}

function pushImage(element: HTMLElement, state: ParseState): void {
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
  state.blocks.push({ kind: 'image', text: '', imageSrc: dataUrl, imageAlt: alt });
}

function parseTable(element: HTMLElement, state: ParseState): void {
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

  state.blocks.push({
    kind: 'table',
    text: [...header, ...rows.flat()].join(' '),
    tableHeader: header,
    tableRows: rows,
  });
}

function parseList(element: HTMLElement, state: ParseState): void {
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

  state.blocks.push({
    kind: 'list',
    text: items.join('\n'),
    listItems: items,
    listOrdered: element.tagName === 'OL',
  });
}

function walk(node: Node, state: ParseState): void {
  if (node.nodeType === 3) {
    pushText(state, nodeText(node));
    return;
  }

  // 注释、doctype 等非元素节点直接跳过
  if (node.nodeType !== 1) {
    return;
  }

  const element = node as HTMLElement;
  const tag = element.tagName;

  if (SKIP_TAGS.has(tag)) {
    return;
  }

  const headingMatch = HEADING_PATTERN.exec(tag);

  if (headingMatch) {
    const text = normalizeText(inlineText(element));

    if (text.length > 0) {
      state.blocks.push({ kind: 'heading', text, level: Number(headingMatch[1]) });
    }

    return;
  }

  if (tag === 'P') {
    const images = element.querySelectorAll('img');
    const text = normalizeText(inlineText(element));

    if (text.length > 0) {
      pushText(state, text);
    }

    // 段落内的图片排在文字之后，贴合大多数图文混排书
    images.forEach((image) => pushImage(image, state));
    return;
  }

  if (tag === 'BLOCKQUOTE') {
    const text = normalizeText(inlineText(element));

    if (text.length > 0) {
      state.blocks.push({ kind: 'quote', text });
    }

    return;
  }

  if (tag === 'UL' || tag === 'OL') {
    parseList(element, state);
    return;
  }

  if (tag === 'TABLE') {
    parseTable(element, state);
    return;
  }

  if (tag === 'IMG') {
    pushImage(element, state);
    return;
  }

  if (tag === 'HR') {
    state.blocks.push({ kind: 'divider', text: '' });
    return;
  }

  if (INLINE_TAGS.has(tag)) {
    pushText(state, inlineText(element));
    return;
  }

  // 容器只含行内内容时整体作为一段，避免把一句话拆成多个段落
  if (CONTAINER_TAGS.has(tag) && !element.querySelector(BLOCK_SELECTOR)) {
    const images = element.querySelectorAll('img');
    pushText(state, inlineText(element));
    images.forEach((image) => pushImage(image, state));
    return;
  }

  element.childNodes.forEach((child) => walk(child, state));
}

export function parseEpubChapterContent(
  html: string,
  options: EpubContentOptions,
): EpubChapterContent {
  const root = parse(html);
  const state: ParseState = { blocks: [], imageChars: 0, options };

  walk(root, state);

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
