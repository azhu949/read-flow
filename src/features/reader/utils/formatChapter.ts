/**
 * 章节正文展示格式化。
 *
 * 解析阶段把章节标题行保留在正文首行，这里去掉重复标题，
 * 并把每一段统一缩进两个全角空格。正文按单段字符串拼接，
 * 渲染时只用一个文本节点，避免长章节产生大量视图；
 * 只有存在段评或本章说时才按段落拆分。
 */

import { base64Decode } from '@/engine/legado-js/encoding';
import type { EpubContentKind } from '@/features/local-books/epub/content';
import { parseStoredEpubContent } from '@/features/local-books/epub/storage';
import { splitTagMarks, type TagMark } from './tagMarks';

export interface ChapterBubble {
  /** 段评气泡，或章节末尾的本章说入口 */
  kind: 'para' | 'chapter';
  /** 点击后打开的评论地址 */
  url: string;
  /** 段评：书源按「段评设置」生成的 SVG（已解码） */
  svg: string | null;
  /** 本章说：服务端生成的 SVG 图片地址 */
  image: string | null;
  /** 拿不到 SVG 时的回退文字 */
  label: string;
}

/** 正文块类型；纯文本章节只有 text */
export type ChapterBlockKind = EpubContentKind;

export interface ChapterBlock {
  text: string;
  bubbles: ChapterBubble[];
  /** 正文内联标签的字符区间，按高亮标签规则着色 */
  tagMarks?: TagMark[];
  kind?: ChapterBlockKind;
  /** 标题级别 1-6 */
  headingLevel?: number;
  /** 图片 data URL */
  imageSrc?: string;
  imageAlt?: string;
  /** 表格表头与数据行 */
  tableHeader?: string[];
  tableRows?: string[][];
  /** 列表项与是否有序 */
  listItems?: string[];
  listOrdered?: boolean;
}

export interface FormattedChapterText {
  title: string;
  body: string;
  blocks: ChapterBlock[];
}

export const PARAGRAPH_INDENT = '　　';

/** 拆出段首缩进：朗读与高亮只处理正文，缩进空白不参与 */
export function splitParagraphIndent(text: string): { indent: string; body: string } {
  return text.startsWith(PARAGRAPH_INDENT)
    ? { indent: PARAGRAPH_INDENT, body: text.slice(PARAGRAPH_INDENT.length) }
    : { indent: '', body: text };
}

/** 与 legadoBook.parseContent 里的占位符保持一致 */
const BUBBLE_MARKER = /\{\{(DP|MS)\|([^|}]*)\|([^}]*)\}\}/g;

/**
 * 书源给出的 SVG 常常带 XML 声明、注释或零散文本，
 * react-native-svg 的解析器遇到这类内容会直接抛错。
 * 这里只保留 <svg>...</svg> 本体，并兜底转义裸 &，避免整页阅读崩溃。
 */
function normalizeSvg(raw: string): string | null {
  const text = raw.replace(/^\uFEFF/, '').trim();
  const start = text.indexOf('<svg');
  const end = text.lastIndexOf('</svg>');

  if (start < 0 || end <= start) {
    return null;
  }

  return text
    .slice(start, end + 6)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/&(?!(#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);)/g, '&amp;');
}

function decodeSvg(payload: string): string | null {
  if (!payload) {
    return null;
  }

  try {
    return normalizeSvg(base64Decode(payload));
  } catch {
    return null;
  }
}

function splitBubbles(line: string): ChapterBlock {
  const bubbles: ChapterBubble[] = [];
  const text = line
    .replace(BUBBLE_MARKER, (_match, kind: string, url: string, extra: string) => {
      if (kind === 'MS') {
        bubbles.push({
          kind: 'chapter',
          url,
          svg: null,
          image: extra || null,
          label: '本章说',
        });
      } else {
        bubbles.push({
          kind: 'para',
          url,
          svg: decodeSvg(extra),
          image: null,
          label: '段评',
        });
      }

      return '';
    })
    .trim();

  return {
    text: text.length > 0 ? `${PARAGRAPH_INDENT}${text}` : '',
    bubbles,
  };
}

/** 该行 offset 之前已被段评/本章说占位符占掉多少个字符 */
function removedLengthBefore(line: string, offset: number): number {
  // 与 splitBubbles 使用同一个匹配规则，避免把正文里的普通 {{...}} 当成占位符
  BUBBLE_MARKER.lastIndex = 0;

  let removed = 0;
  let match: RegExpExecArray | null;

  while ((match = BUBBLE_MARKER.exec(line))) {
    if (match.index + match[0].length <= offset) {
      removed += match[0].length;
    } else {
      break;
    }
  }

  return removed;
}

/** 把整章的标签区间裁剪到一行，并换算成 block.text 的坐标 */
function collectBlockMarks(
  marks: readonly TagMark[],
  lineStart: number,
  line: string,
  blockText: string,
): TagMark[] {
  const lineEnd = lineStart + line.length;
  const result: TagMark[] = [];

  for (const mark of marks) {
    const start = Math.max(mark.start, lineStart);
    const end = Math.min(mark.end, lineEnd);

    if (end <= start) {
      continue;
    }

    const startOffset = start - lineStart - removedLengthBefore(line, start - lineStart);
    const endOffset = end - lineStart - removedLengthBefore(line, end - lineStart);
    const cleanStart = Math.max(0, Math.min(blockText.length, startOffset));
    const cleanEnd = Math.max(0, Math.min(blockText.length, endOffset));

    if (cleanEnd > cleanStart) {
      result.push({ start: cleanStart, end: cleanEnd, tag: mark.tag });
    }
  }

  return result;
}

export function formatChapterContent(title: string, rawContent: string): FormattedChapterText {
  // EPUB 章节以结构化块存储，直接还原为渲染块
  const stored = parseStoredEpubContent(rawContent);

  if (stored) {
    return {
      title,
      body: stored.plainText,
      blocks: stored.blocks.map((block) => ({
        text: block.text,
        bubbles: [],
        kind: block.kind,
        headingLevel: block.level,
        imageSrc: block.imageSrc,
        imageAlt: block.imageAlt,
        tableHeader: block.tableHeader,
        tableRows: block.tableRows,
        listItems: block.listItems,
        listOrdered: block.listOrdered,
      })),
    };
  }

  const normalized = rawContent.replace(/\r\n?/g, '\n').trim();
  const parsed = splitTagMarks(normalized);
  const lines = parsed.text.split('\n');
  const firstLine = lines[0]?.trim() ?? '';
  const dropFirstLine = firstLine === title.trim();
  const content = dropFirstLine ? lines.slice(1).join('\n') : parsed.text;
  // 去掉与标题重复的首行后，标签区间整体前移
  const shift = dropFirstLine ? (lines[0]?.length ?? 0) + 1 : 0;
  const contentMarks = parsed.marks
    .map((mark) => ({ start: mark.start - shift, end: mark.end - shift, tag: mark.tag }))
    .filter((mark) => mark.end > 0 && mark.start < content.length);

  const plain = content.replace(BUBBLE_MARKER, '');
  const body = plain
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => `${PARAGRAPH_INDENT}${line}`)
    .join('\n');

  const blocks: ChapterBlock[] = [];
  let lineStart = 0;

  for (const line of content.split('\n')) {
    const lineOffset = lineStart;
    lineStart += line.length + 1;

    const trimmed = line.trim();

    if (trimmed.length === 0) {
      continue;
    }

    const leading = line.length - line.trimStart().length;
    const block = splitBubbles(trimmed);

    if (block.text.length === 0 && block.bubbles.length === 0) {
      continue;
    }

    const tagMarks = collectBlockMarks(contentMarks, lineOffset + leading, trimmed, block.text);

    blocks.push(tagMarks.length > 0 ? { ...block, tagMarks } : block);
  }

  return { title, body, blocks };
}
