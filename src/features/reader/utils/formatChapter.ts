/**
 * 章节正文展示格式化。
 *
 * 解析阶段把章节标题行保留在正文首行，这里去掉重复标题，
 * 并把每一段统一缩进两个全角空格。正文按单段字符串拼接，
 * 渲染时只用一个文本节点，避免长章节产生大量视图；
 * 只有存在段评或本章说时才按段落拆分。
 */

import { base64Decode } from '@/engine/legado-js/encoding';
import { parseLegadoImageParams } from '@/engine/source/legadoImageParams';
import {
  parseEpubChapterContent,
  type EpubContentBlock,
  type EpubContentKind,
  type EpubImageAlign,
  type EpubInlineRange,
  type EpubInlineStyle,
  type EpubTextAlign,
} from '@/features/local-books/epub/content';
import { parseStoredEpubContent } from '@/features/local-books/epub/storage';
import { normalizeChinesePunctuation } from './chineseTypography';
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
  /** 段评所在正文段落序号（从 1 开始，对应新版段评协议的 paraIndex） */
  paraIndex?: number;
  /** 段评所在段落文本（对应新版段评协议的 paraData） */
  paraData?: string | null;
}

/** 正文块类型；纯文本章节只有 text，[newpage] 解析为 pagebreak */
export type ChapterBlockKind = EpubContentKind | 'pagebreak';

/** 在线正文图片样式：来自书源 ruleContent.imageStyle */
export type ChapterImageStyle = 'FULL' | 'SINGLE' | 'TEXT';

export interface ChapterBlock {
  text: string;
  bubbles: ChapterBubble[];
  /** 在线正文段落序号（从 1 开始，对应新版段评协议 paraIndex）；非正文段落块缺省 */
  paraIndex?: number;
  /** 正文内联标签的字符区间，按高亮标签规则着色 */
  tagMarks?: TagMark[];
  kind?: ChapterBlockKind;
  /** 标题级别 1-6 */
  headingLevel?: number;
  /** 图片地址：EPUB 为 data URL，在线正文为远程地址 */
  imageSrc?: string;
  /** 内联图片点击时交给书源的原始 HTTP 地址。 */
  imageActionSrc?: string;
  imageAlt?: string;
  /** 在线正文图片样式（书源 ruleContent.imageStyle 或图片参数 style） */
  imageStyle?: ChapterImageStyle;
  /** 图片点击脚本：来自图片参数 click（source 级 JS） */
  imageClick?: string;
  /** 图片点击脚本：来自图片参数 js（规则级 JS） */
  imageJs?: string;
  /** 图片参数原文（已去掉前导逗号，用于需要时重建完整 src 执行脚本） */
  imageParams?: string;
  /** 表格表头与数据行 */
  tableHeader?: string[];
  tableRows?: string[][];
  /** 列表项与是否有序 */
  listItems?: string[];
  listOrdered?: boolean;
  /** EPUB 原书块级样式 */
  align?: EpubTextAlign;
  color?: string;
  fontSizeScale?: number;
  textIndent?: number;
  indentLeft?: number;
  /** EPUB 原书行内样式字符区间 */
  inlineStyles?: EpubInlineRange[];
  /** EPUB 图片尺寸与对齐 */
  imageWidth?: string;
  imageHeight?: string;
  imageAlign?: EpubImageAlign;
}

export interface FormattedChapterText {
  title: string;
  body: string;
  blocks: ChapterBlock[];
}

/** 阅读菜单可指定的图片样式：铺满或单图（书源的 TEXT 文本标签样式不在选择范围内） */
export type ChapterImageStyleOverride = Exclude<ChapterImageStyle, 'TEXT'>;

export interface FormatChapterOptions {
  /** 中文排版优化：标点规范化、[newpage] 分页与 <usehtml> HTML 片段 */
  chineseTypography?: boolean;
  /** 书名，用于识别正文首行里重复出现的「书名 + 章节名」 */
  bookName?: string;
  /**
   * 阅读菜单的图片样式覆盖（铺满 / 单图），不传表示跟随书源。
   * 只覆盖书源 ruleContent.imageStyle 写在占位符上的默认样式：图片参数里单张图片显式写的 style 仍然优先；
   * 仅作用于在线正文，EPUB 的结构化块不受影响。
   */
  imageStyle?: ChapterImageStyleOverride;
}

export const PARAGRAPH_INDENT = '　　';

/** 去重比较用：忽略空白与标点并转小写 */
function normalizeTitleForCompare(value: string): string {
  return value.replace(/[\s\p{P}]/gu, '').toLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 首行带着标题前缀（例如「第一章 标题 正文……」）时返回需要删掉的前缀长度。
 * 书源常在标题与正文之间拼空格、标点或书名，这里与参考实现保持一致地放宽匹配。
 */
function matchDuplicateTitlePrefix(content: string, title: string, bookName: string): number {
  const trimmedTitle = title.trim();

  if (!trimmedTitle) {
    return 0;
  }

  const titlePattern = trimmedTitle
    .split(/\s+/)
    .filter((part) => part.length > 0)
    .map(escapeRegExp)
    .join('\\s*');
  const bookPattern = bookName.trim() ? `|${escapeRegExp(bookName.trim())}` : '';

  try {
    // 标题后必须是行尾、空白或标点，避免「标题是正文词前缀」时误删正文开头
    const regex = new RegExp(
      `^(?:\\s|\\p{P}${bookPattern})*${titlePattern}(?=$|[\\s\\p{P}])\\s*`,
      'u',
    );
    const match = regex.exec(content);

    return match && match[0].length > 0 ? match[0].length : 0;
  } catch {
    return 0;
  }
}

/** 拆出段首缩进：朗读与高亮只处理正文，缩进空白不参与 */
export function splitParagraphIndent(text: string): { indent: string; body: string } {
  return text.startsWith(PARAGRAPH_INDENT)
    ? { indent: PARAGRAPH_INDENT, body: text.slice(PARAGRAPH_INDENT.length) }
    : { indent: '', body: text };
}

/** 与 legadoBook.parseContent 里的占位符保持一致 */
const BUBBLE_MARKER = /\{\{(DP|MS)\|([^|}]*)\|([^}]*)\}\}/g;
/**
 * 正文图片占位符：地址、替代文字与第 5 段图片参数已经过 encodeURIComponent，避免分隔符冲突；
 * 第 3 段可带图片样式，第 4 段（可空）带原始图片参数文本，旧 3/4 段标记仍按原规则解析。
 */
const IMAGE_MARKER = /\{\{IMG\|([^|]*)\|([^|]*)(?:\|([^|}]*))?(?:\|([^|}]*))?(?:\|([^}]*))?\}\}/g;

/** 图片参数 width 只接受简单 CSS 长度，未知值忽略，避免任意文本进入样式属性 */
function normalizeImageOptionWidth(value: string | null | undefined): string | undefined {
  const text = value?.trim() ?? '';

  return /^(?:\d+(?:\.\d+)?|\.\d+)(?:%|px|em|rem|vw|vh)?$/i.test(text) ? text : undefined;
}

function decodeMarkerPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 把缓存正文里的图片占位符换成可读文本（书源正文预览等纯文本场景使用） */
export function stripReaderImageMarkers(input: string): string {
  return input.replace(IMAGE_MARKER, (_match, _src: string, alt: string) => {
    const text = decodeMarkerPart(alt).trim();
    return text.length > 0 ? `[${text}]` : '';
  });
}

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

function splitBubbles(line: string, paraIndex?: number): ChapterBlock {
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
  const paraData = text.length > 0 ? text : null;

  if (paraIndex !== undefined || paraData) {
    bubbles.forEach((bubble) => {
      if (bubble.kind !== 'para') {
        return;
      }

      if (paraIndex !== undefined) {
        bubble.paraIndex = paraIndex;
      }

      if (paraData) {
        bubble.paraData = paraData;
      }
    });
  }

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

const USE_HTML_SEGMENT = /<usehtml>([\s\S]*?)<\/usehtml>/gi;
const USE_HTML_SEGMENT_SPLIT = /(<usehtml>[\s\S]*?<\/usehtml>)/gi;

function normalizeChineseLines(raw: string): string {
  return raw
    .split(USE_HTML_SEGMENT_SPLIT)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            .split('\n')
            .map((line) => (line.trim() === '[newpage]' ? line : normalizeChinesePunctuation(line)))
            .join('\n'),
    )
    .join('');
}

/** 解析 <usehtml> 片段：按标题、段落、引用、列表、表格与图片结构生成阅读块 */
function parseUseHtmlBlocks(html: string): ChapterBlock[] {
  const parsed = parseEpubChapterContent(html, { chapterPath: '', allowRemoteImages: true });

  return parsed.blocks.map((block) => ({
    text:
      block.kind === 'text'
        ? `${PARAGRAPH_INDENT}${normalizeChinesePunctuation(block.text)}`
        : normalizeChinesePunctuation(block.text),
    bubbles: [],
    kind: block.kind,
    headingLevel: block.level,
    imageSrc: block.imageSrc,
    imageAlt: block.imageAlt,
    tableHeader: block.tableHeader,
    tableRows: block.tableRows,
    listItems: block.listItems,
    listOrdered: block.listOrdered,
  }));
}

/**
 * 中文排版优化会改写标点形态（可能改变长度），把行内样式区间按字符对齐迁移到新文本。
 * 只用于 EPUB 章节：未开启排版优化或文本未变化时区间保持原样。
 */
function remapInlineRanges(
  sourceText: string,
  targetText: string,
  ranges: readonly EpubInlineRange[],
): EpubInlineRange[] | undefined {
  if (ranges.length === 0) {
    return undefined;
  }

  if (sourceText === targetText) {
    return [...ranges];
  }

  const sourceStyles: (EpubInlineStyle | null)[] = new Array(sourceText.length).fill(null);

  for (const range of ranges) {
    const start = Math.max(0, Math.min(sourceText.length, range.start));
    const end = Math.max(start, Math.min(sourceText.length, range.end));

    for (let index = start; index < end; index += 1) {
      sourceStyles[index] = range.style;
    }
  }

  const targetStyles: (EpubInlineStyle | null)[] = new Array(targetText.length).fill(null);
  let sourceIndex = 0;
  let targetIndex = 0;

  while (targetIndex < targetText.length) {
    if (sourceIndex < sourceText.length && sourceText[sourceIndex] === targetText[targetIndex]) {
      targetStyles[targetIndex] = sourceStyles[sourceIndex] ?? null;
      sourceIndex += 1;
      targetIndex += 1;
      continue;
    }

    // 目标文本里新增的字符：在源文本后向前找相同字符
    let inserted = false;

    for (
      let probe = sourceIndex + 1;
      probe < Math.min(sourceText.length, sourceIndex + 8);
      probe += 1
    ) {
      if (sourceText[probe] === targetText[targetIndex]) {
        sourceIndex = probe;
        inserted = true;
        break;
      }
    }

    if (inserted) {
      continue;
    }

    // 源文本里被替换 / 删除的字符：在目标文本后向前找相同字符
    let deleted = false;

    if (sourceIndex < sourceText.length) {
      for (
        let probe = targetIndex + 1;
        probe < Math.min(targetText.length, targetIndex + 8);
        probe += 1
      ) {
        if (targetText[probe] === sourceText[sourceIndex]) {
          sourceIndex += 1;
          deleted = true;
          break;
        }
      }
    }

    if (deleted) {
      continue;
    }

    if (sourceIndex < sourceText.length) {
      targetStyles[targetIndex] = sourceStyles[sourceIndex] ?? null;
      sourceIndex += 1;
    } else if (sourceText.length > 0) {
      targetStyles[targetIndex] = sourceStyles[sourceText.length - 1] ?? null;
    }

    targetIndex += 1;
  }

  const result: EpubInlineRange[] = [];
  let runStart = -1;
  let runKey = '';
  let runStyle: EpubInlineStyle | null = null;

  const flush = (end: number): void => {
    if (runStyle && end > runStart) {
      result.push({ start: runStart, end, style: runStyle });
    }
  };

  for (let index = 0; index < targetStyles.length; index += 1) {
    const style = targetStyles[index] ?? null;
    const key = style ? JSON.stringify(style) : '';

    if (key !== runKey) {
      flush(index);
      runStart = index;
      runKey = key;
      runStyle = style;
    }
  }

  flush(targetStyles.length);

  return result.length > 0 ? result : undefined;
}

function mapEpubBlock(block: EpubContentBlock, text: string): ChapterBlock {
  const mapped: ChapterBlock = {
    text,
    bubbles: [],
    kind: block.kind,
    headingLevel: block.level,
    imageSrc: block.imageSrc,
    imageAlt: block.imageAlt,
    tableHeader: block.tableHeader,
    tableRows: block.tableRows,
    listItems: block.listItems,
    listOrdered: block.listOrdered,
    align: block.align,
    color: block.color,
    fontSizeScale: block.fontSizeScale,
    textIndent: block.textIndent,
    indentLeft: block.indentLeft,
    imageWidth: block.imageWidth,
    imageHeight: block.imageHeight,
    imageAlign: block.imageAlign,
  };

  if (block.inlineStyles && block.inlineStyles.length > 0) {
    mapped.inlineStyles = block.inlineStyles;
  }

  return mapped;
}

export function formatChapterContent(
  title: string,
  rawContent: string,
  options: FormatChapterOptions = {},
): FormattedChapterText {
  const chineseTypography = options.chineseTypography === true;
  const normalize = (text: string) =>
    chineseTypography ? normalizeChinesePunctuation(text) : text;

  // EPUB 章节以结构化块存储，直接还原为渲染块
  const stored = parseStoredEpubContent(rawContent);

  if (stored) {
    return {
      title,
      body: normalize(stored.plainText),
      blocks: stored.blocks.map((block) => {
        const text = normalize(block.text);
        let inlineStyles = block.inlineStyles;

        if (chineseTypography && inlineStyles && text !== block.text) {
          inlineStyles = remapInlineRanges(block.text, text, inlineStyles);
        }

        const mapped = mapEpubBlock(block, text);

        if (chineseTypography) {
          if (mapped.tableHeader) {
            mapped.tableHeader = mapped.tableHeader.map((cell) => normalize(cell));
          }

          if (mapped.tableRows) {
            mapped.tableRows = mapped.tableRows.map((row) => row.map((cell) => normalize(cell)));
          }

          if (mapped.listItems) {
            mapped.listItems = mapped.listItems.map((item) => normalize(item));
          }
        }

        if (inlineStyles) {
          mapped.inlineStyles = inlineStyles;
        } else {
          mapped.inlineStyles = undefined;
        }

        return mapped;
      }),
    };
  }

  const rawNormalized = rawContent.replace(/\r\n?/g, '\n').trim();
  const normalized = chineseTypography ? normalizeChineseLines(rawNormalized) : rawNormalized;
  const parsed = splitTagMarks(normalized);
  const lines = parsed.text.split('\n');
  const firstLine = lines[0]?.trim() ?? '';
  const displayTitle = normalize(title.trim());
  const compareTitles = [
    displayTitle,
    options.bookName && displayTitle ? normalize(options.bookName.trim()) + displayTitle : '',
  ]
    .map((value) => normalizeTitleForCompare(value))
    .filter((value) => value.length > 0);
  const dropFirstLine =
    firstLine.length > 0 && compareTitles.includes(normalizeTitleForCompare(firstLine));

  let content: string;
  let shift: number;

  if (dropFirstLine) {
    content = lines.slice(1).join('\n');
    // 去掉与标题重复的首行后，标签区间整体前移
    shift = (lines[0]?.length ?? 0) + 1;
  } else {
    const prefixLength = matchDuplicateTitlePrefix(
      parsed.text,
      displayTitle,
      options.bookName ?? '',
    );
    content = prefixLength > 0 ? parsed.text.slice(prefixLength) : parsed.text;
    shift = prefixLength;
  }

  const contentMarks = parsed.marks
    .map((mark) => ({ start: mark.start - shift, end: mark.end - shift, tag: mark.tag }))
    .filter((mark) => mark.end > 0 && mark.start < content.length);

  const blocks: ChapterBlock[] = [];
  /** 正文段落序号（从 1 开始，与新版段评协议 paraIndex 一致） */
  let paragraphIndex = 0;

  const pushPlainBlocks = (text: string, baseOffset: number): void => {
    let lineStart = 0;

    const pushTextLine = (rawLine: string, lineOffset: number, paraIndex: number): void => {
      const trimmedLine = rawLine.trim();

      if (trimmedLine.length === 0) {
        return;
      }

      const leading = rawLine.length - rawLine.trimStart().length;
      const block = { ...splitBubbles(trimmedLine, paraIndex), paraIndex };

      if (block.text.length === 0 && block.bubbles.length === 0) {
        return;
      }

      const tagMarks = collectBlockMarks(
        contentMarks,
        lineOffset + leading,
        trimmedLine,
        block.text,
      );
      blocks.push(tagMarks.length > 0 ? { ...block, tagMarks } : block);
    };

    for (const line of text.split('\n')) {
      const lineOffset = baseOffset + lineStart;
      lineStart += line.length + 1;

      const trimmed = line.trim();
      const lineLeading = line.length - line.trimStart().length;
      const trimmedStart = lineOffset + lineLeading;

      if (trimmed.length === 0) {
        continue;
      }

      if (chineseTypography && trimmed === '[newpage]') {
        blocks.push({ text: '', bubbles: [], kind: 'pagebreak' });
        continue;
      }

      paragraphIndex += 1;
      const currentParaIndex = paragraphIndex;

      if (!trimmed.includes('{{IMG|')) {
        pushTextLine(line, lineOffset, currentParaIndex);
        continue;
      }

      let cursor = 0;
      let match: RegExpExecArray | null;
      IMAGE_MARKER.lastIndex = 0;

      while ((match = IMAGE_MARKER.exec(trimmed)) !== null) {
        const before = trimmed.slice(cursor, match.index);

        if (before.trim().length > 0) {
          pushTextLine(before, trimmedStart + cursor, currentParaIndex);
        }

        const rawImageSrc = decodeMarkerPart(match[1] ?? '');
        const imageAlt = decodeMarkerPart(match[2] ?? '');
        const markerStyleText = decodeMarkerPart(match[3] ?? '')
          .trim()
          .toUpperCase();
        const markerStyle: ChapterImageStyle | undefined =
          markerStyleText === 'FULL' || markerStyleText === 'SINGLE' || markerStyleText === 'TEXT'
            ? markerStyleText
            : undefined;
        const paramText = decodeMarkerPart(match[4] ?? '').trim();
        // 兼容旧缓存：参数可能仍粘在图片地址上；新标记放在第 5 段。
        const parsedImage = parseLegadoImageParams(
          paramText ? `${rawImageSrc},${paramText}` : rawImageSrc,
        );
        const imageSrc = parsedImage ? parsedImage.url : rawImageSrc;
        const original = decodeMarkerPart(match[5] ?? '');
        const imageActionSrc =
          /^https?:\/\//i.test(original) && imageSrc.startsWith('data:image/')
            ? original
            : undefined;
        // 阅读菜单的「铺满 / 单图」优先于书源写在占位符上的默认样式
        let imageStyle: ChapterImageStyle | undefined = options.imageStyle ?? markerStyle;
        let imageAlign: EpubImageAlign | undefined;
        const optionStyle = parsedImage?.style?.trim().toLowerCase() ?? '';

        if (optionStyle === 'text' || optionStyle === 'full' || optionStyle === 'single') {
          imageStyle = optionStyle.toUpperCase() as ChapterImageStyle;
        } else if (optionStyle === 'left' || optionStyle === 'right' || optionStyle === 'center') {
          imageAlign = optionStyle;
        }

        const imageWidth = normalizeImageOptionWidth(parsedImage?.width);
        const imageClick = parsedImage?.click?.trim() ? parsedImage.click : undefined;
        const imageJs = parsedImage?.js?.trim() ? parsedImage.js : undefined;
        const imageParams = parsedImage?.rawOption?.trim() || undefined;

        if (imageStyle === 'TEXT' && imageSrc && (imageClick || imageJs)) {
          // 段末的可点击小图沿用图片动作通道，和所属文字共用段落序号。
          const previous = blocks[blocks.length - 1];
          const target =
            previous?.paraIndex === currentParaIndex && !previous.imageSrc
              ? previous
              : { text: '', bubbles: [], paraIndex: currentParaIndex };
          Object.assign(target, {
            imageSrc,
            imageActionSrc,
            imageAlt,
            imageStyle,
            imageClick,
            imageJs,
            imageParams,
          });
          if (target !== previous) blocks.push(target);
        } else if (imageStyle === 'TEXT') {
          if (imageSrc.length > 0 || imageAlt.trim().length > 0) {
            const label = imageAlt.trim() || '图片';
            blocks.push({
              text: `${PARAGRAPH_INDENT}[${label}]`,
              bubbles: [],
              paraIndex: currentParaIndex,
            });
          }
        } else if (imageSrc.length > 0) {
          blocks.push({
            text: '',
            bubbles: [],
            kind: 'image',
            imageSrc,
            ...(imageActionSrc ? { imageActionSrc } : {}),
            imageAlt,
            ...(imageStyle ? { imageStyle } : {}),
            ...(imageAlign ? { imageAlign } : {}),
            ...(imageWidth ? { imageWidth } : {}),
            ...(imageClick ? { imageClick } : {}),
            ...(imageJs ? { imageJs } : {}),
            ...(imageParams ? { imageParams } : {}),
          });
        }

        cursor = match.index + match[0].length;
      }

      const after = trimmed.slice(cursor);

      if (after.trim().length > 0) {
        pushTextLine(after, trimmedStart + cursor, currentParaIndex);
      }
    }
  };

  if (chineseTypography) {
    let cursor = 0;

    for (const match of content.matchAll(USE_HTML_SEGMENT)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;

      if (start > cursor) {
        pushPlainBlocks(content.slice(cursor, start), cursor);
      }

      blocks.push(...parseUseHtmlBlocks(match[1] ?? ''));
      cursor = end;
    }

    if (cursor < content.length) {
      pushPlainBlocks(content.slice(cursor), cursor);
    }
  } else {
    pushPlainBlocks(content, 0);
  }

  const body = blocks
    .filter((block) => (block.kind ?? 'text') === 'text')
    .map((block) => block.text)
    .filter((text) => text.trim().length > 0)
    .join('\n');

  return { title, body, blocks };
}
