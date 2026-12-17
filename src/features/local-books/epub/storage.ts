import type { EpubContentBlock, EpubChapterContent, EpubContentKind } from './content';
import {
  sanitizeEpubColor,
  sanitizeEpubImageAlign,
  sanitizeEpubIndentLeft,
  sanitizeEpubInlineRanges,
  sanitizeEpubLength,
  sanitizeEpubScale,
  sanitizeEpubTextAlign,
  sanitizeEpubTextIndent,
} from './styles';

/**
 * EPUB 结构化章节的存储格式。
 *
 * 章节正文仍然写入 chapter_contents.content（TEXT），
 * 用固定前缀区分结构化 JSON 与普通纯文本，不改数据库结构。
 */

export const EPUB_CONTENT_PREFIX = 'RFEPUB1\n';

const BLOCK_KINDS = new Set<EpubContentKind>([
  'text',
  'heading',
  'quote',
  'list',
  'table',
  'image',
  'divider',
]);

/** 防御脏数据：单章块数与字符上限 */
const MAX_BLOCKS = 5000;
const MAX_TEXT_CHARS = 2_000_000;

export function serializeEpubContent(content: EpubChapterContent): string {
  return `${EPUB_CONTENT_PREFIX}${JSON.stringify(content)}`;
}

function normalizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const items = value.filter((item): item is string => typeof item === 'string' && item.length > 0);

  return items.length > 0 ? items : undefined;
}

function normalizeRows(value: unknown): string[][] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const rows = value
    .map((row) => normalizeStringArray(row))
    .filter((row): row is string[] => Boolean(row));

  return rows.length > 0 ? rows : undefined;
}

function applyVisualFields(block: EpubContentBlock, record: Record<string, unknown>): void {
  const align = sanitizeEpubTextAlign(record.align);
  if (align) {
    block.align = align;
  }

  const color = sanitizeEpubColor(record.color);
  if (color) {
    block.color = color;
  }

  const fontSizeScale = sanitizeEpubScale(record.fontSizeScale);
  if (fontSizeScale !== undefined && Math.abs(fontSizeScale - 1) > 0.01) {
    block.fontSizeScale = fontSizeScale;
  }

  const textIndent = sanitizeEpubTextIndent(record.textIndent);
  if (textIndent !== undefined) {
    block.textIndent = textIndent;
  }

  const indentLeft = sanitizeEpubIndentLeft(record.indentLeft);
  if (indentLeft !== undefined) {
    block.indentLeft = indentLeft;
  }

  const inlineStyles = sanitizeEpubInlineRanges(record.inlineStyles);
  if (inlineStyles) {
    block.inlineStyles = inlineStyles;
  }

  const imageWidth = sanitizeEpubLength(record.imageWidth);
  if (imageWidth) {
    block.imageWidth = imageWidth;
  }

  const imageHeight = sanitizeEpubLength(record.imageHeight);
  if (imageHeight) {
    block.imageHeight = imageHeight;
  }

  const imageAlign = sanitizeEpubImageAlign(record.imageAlign);
  if (imageAlign) {
    block.imageAlign = imageAlign;
  }
}

function normalizeBlock(value: unknown): EpubContentBlock | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  const kind = record.kind;

  if (typeof kind !== 'string' || !BLOCK_KINDS.has(kind as EpubContentKind)) {
    return null;
  }

  const text = typeof record.text === 'string' ? record.text : '';
  const block: EpubContentBlock = { kind: kind as EpubContentKind, text };

  if (kind === 'image') {
    if (typeof record.imageSrc !== 'string' || record.imageSrc.length === 0) {
      return null;
    }

    block.imageSrc = record.imageSrc;

    if (typeof record.imageAlt === 'string') {
      block.imageAlt = record.imageAlt;
    }

    applyVisualFields(block, record);
    return block;
  }

  if (kind === 'table') {
    const header = normalizeStringArray(record.tableHeader);
    const rows = normalizeRows(record.tableRows);

    if (!header && !rows) {
      return null;
    }

    if (header) {
      block.tableHeader = header;
    }

    if (rows) {
      block.tableRows = rows;
    }

    applyVisualFields(block, record);
    return block;
  }

  if (kind === 'list') {
    const items = normalizeStringArray(record.listItems);

    if (!items) {
      return null;
    }

    block.listItems = items;
    block.listOrdered = record.listOrdered === true;
    applyVisualFields(block, record);
    return block;
  }

  if (kind === 'divider') {
    applyVisualFields(block, record);
    return block;
  }

  // NOTE: 到达这里时 kind 一定是 text / heading / quote
  if (typeof record.level === 'number') {
    block.level = record.level;
  }

  applyVisualFields(block, record);
  return block;
}

/** 读取结构化章节；不是本格式或数据损坏时返回 null，由调用方回退纯文本 */
export function parseStoredEpubContent(raw: string): EpubChapterContent | null {
  if (!raw.startsWith(EPUB_CONTENT_PREFIX)) {
    return null;
  }

  try {
    const value: unknown = JSON.parse(raw.slice(EPUB_CONTENT_PREFIX.length));

    if (!value || typeof value !== 'object') {
      return null;
    }

    const record = value as Record<string, unknown>;

    if (!Array.isArray(record.blocks)) {
      return null;
    }

    const blocks = record.blocks
      .slice(0, MAX_BLOCKS)
      .map(normalizeBlock)
      .filter((block): block is EpubContentBlock => block !== null);

    if (blocks.length === 0) {
      return null;
    }

    const plainText =
      typeof record.plainText === 'string' && record.plainText.length <= MAX_TEXT_CHARS
        ? record.plainText
        : blocks
            .map((block) => block.text)
            .filter((text) => text.length > 0)
            .join('\n');

    return { blocks, plainText };
  } catch {
    return null;
  }
}
