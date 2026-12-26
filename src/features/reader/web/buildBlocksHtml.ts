/**
 * 把格式化后的章节段落拼成 WebView 正文 HTML。
 *
 * 与 React Native 渲染的差别：段评与本章说是行内元素，占用真实宽度，
 * 行末放不下时由浏览器连同后续内容一起换行，不会压住正文，
 * 也不会因为绝对定位被页面底部裁掉。
 *
 * EPUB 原书样式以 inline style 输出：块级属性放在块元素上，
 * 行内样式按字符区间把文本拆成多个 span，文本内容本身保持不变，
 * 因此搜索、划线与朗读使用的字符偏移仍然对得上。
 */

import { parseLegadoImageParams } from '@/engine/source/legadoImageParams';
import type { EpubInlineRange, EpubInlineStyle } from '@/features/local-books/epub/styles';
import type { ChapterBubble, ChapterBlock } from '@/features/reader/utils/formatChapter';
import { splitParagraphIndent } from '@/features/reader/utils/formatChapter';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttribute(text: string): string {
  return escapeHtml(text).replace(/'/g, '&#39;');
}

function renderBubble(bubble: ChapterBubble): string {
  let inner: string;

  if (bubble.svg) {
    inner = bubble.svg;
  } else if (bubble.image) {
    inner = `<img src="${escapeAttribute(bubble.image)}" alt="">`;
  } else {
    inner = `<span class="bubble-label">${escapeHtml(bubble.label)}</span>`;
  }

  // 本章说是书源标记为 FULL 的横幅，独占整行；段评跟在段落末尾
  const className = bubble.kind === 'chapter' ? 'bubble bubble-full' : 'bubble';
  const paraIndexAttr =
    bubble.paraIndex !== undefined ? ` data-para-index="${bubble.paraIndex}"` : '';
  const paraDataAttr = bubble.paraData
    ? ` data-para-data="${escapeAttribute(bubble.paraData)}"`
    : '';

  return `<span class="${className}" data-url="${escapeAttribute(bubble.url)}" data-kind="${bubble.kind}"${paraIndexAttr}${paraDataAttr}>${inner}</span>`;
}

/** 段落评论计数气泡：由段评 summary 的段落计数生成，点击打开该段评论面板 */
function renderReviewCountBubble(paraIndex: number, count: number, paraData?: string): string {
  const paraDataAttr = paraData ? ` data-para-data="${escapeAttribute(paraData)}"` : '';

  return `<span class="bubble bubble-count" data-url="" data-kind="para" data-para-index="${paraIndex}"${paraDataAttr}><span class="bubble-label">${count}</span></span>`;
}

function inlineStyleCss(style: EpubInlineStyle): string {
  const parts: string[] = [];

  if (style.bold) {
    parts.push('font-weight:700');
  }

  if (style.italic) {
    parts.push('font-style:italic');
  }

  const decorations: string[] = [];

  if (style.underline) {
    decorations.push('underline');
  }

  if (style.strike) {
    decorations.push('line-through');
  }

  if (decorations.length > 0) {
    parts.push(`text-decoration:${decorations.join(' ')}`);
  }

  if (style.color) {
    parts.push(`color:${style.color}`);
  }

  if (style.fontSize !== undefined && Math.abs(style.fontSize - 1) > 0.01) {
    parts.push(`font-size:${style.fontSize}em`);
  }

  return parts.join(';');
}

/** 把段落文本按行内样式区间拆成 span；offset 用于去掉段首缩进后的坐标偏移 */
function renderInlineText(
  text: string,
  ranges: readonly EpubInlineRange[] | undefined,
  offset: number,
): string {
  if (!ranges || ranges.length === 0) {
    return escapeHtml(text);
  }

  const clipped = ranges
    .map((range) => ({
      start: Math.max(0, Math.min(text.length, range.start - offset)),
      end: Math.max(0, Math.min(text.length, range.end - offset)),
      style: range.style,
    }))
    .filter((range) => range.end > range.start)
    .sort((a, b) => a.start - b.start);

  if (clipped.length === 0) {
    return escapeHtml(text);
  }

  const parts: string[] = [];
  let cursor = 0;

  for (const range of clipped) {
    if (range.start < cursor) {
      continue;
    }

    if (range.start > cursor) {
      parts.push(escapeHtml(text.slice(cursor, range.start)));
    }

    const css = inlineStyleCss(range.style);
    const chunk = escapeHtml(text.slice(range.start, range.end));

    parts.push(css.length > 0 ? `<span style="${escapeAttribute(css)}">${chunk}</span>` : chunk);
    cursor = range.end;
  }

  if (cursor < text.length) {
    parts.push(escapeHtml(text.slice(cursor)));
  }

  return parts.join('');
}

interface BlockStyleOptions {
  /** 标题在阅读器里的基础字号系数（与 readerDocument.ts 中 .block-heading 保持一致） */
  headingFactor?: number;
  /** 是否包含左缩进（表格自身已有外边距时关闭，避免叠加） */
  includeMargin?: boolean;
}

function blockStyleAttr(block: ChapterBlock, options: BlockStyleOptions = {}): string {
  const parts: string[] = [];

  if (block.align) {
    parts.push(`text-align:${block.align}`);
  }

  if (block.color) {
    parts.push(`color:${block.color}`);
  }

  if (block.fontSizeScale && Math.abs(block.fontSizeScale - 1) > 0.01) {
    const scale = Math.round(block.fontSizeScale * 100) / 100;

    parts.push(
      options.headingFactor !== undefined
        ? `font-size:calc(var(--font-size) * var(--title-scale) * ${options.headingFactor} * ${scale})`
        : `font-size:calc(var(--font-size) * ${scale})`,
    );
  }

  if (block.textIndent !== undefined) {
    parts.push(`text-indent:${block.textIndent}em`);
  }

  if (block.indentLeft && block.indentLeft > 0 && options.includeMargin !== false) {
    parts.push(`margin-left:calc(var(--pad-x) + ${block.indentLeft}em)`);
  }

  return parts.length > 0 ? ` style="${escapeAttribute(parts.join(';'))}"` : '';
}

function imageActionLabel(block: ChapterBlock): string {
  if (block.imageAlt) return escapeAttribute(block.imageAlt);
  const action = block.imageClick || block.imageJs || '';
  if (/^\s*showCmt\s*\(/.test(action)) {
    return /['"]本章说['"]\s*\)/.test(action) ? '查看本章说' : '查看段评';
  }
  return '打开图片操作';
}

/** 两个位置分别绑定本地章节字段，HTML 只携带展示地址。 */
function renderChapterIcon(src: string, review: boolean): string {
  const params = parseLegadoImageParams(src);
  const url = params?.url ?? src;
  if (!/^(?:https?:\/\/|data:image\/)/i.test(url)) return '';

  const actionable = Boolean(params?.click?.trim() || params?.js?.trim());
  const iconClass = review ? 'chapter-review-icon' : 'chapter-title-icon';
  const image = `<img class="${iconClass}${actionable ? ' actionable' : ''}" src="${escapeAttribute(url)}" alt="" referrerpolicy="no-referrer" draggable="false">`;
  if (!actionable) return image;

  const label = review ? '查看章评' : '打开章节插图';
  return `<button type="button" class="chapter-icon-action" aria-label="${label}">${image}</button>`;
}

export interface BuildBlocksHtmlOptions {
  /** 章名前的插图，来自目录或脚本。 */
  titleImgUrl?: string | null;
  /** 章名后的 MD3 段评图标。 */
  reviewImg?: string | null;
  /** 段评段落计数（summary counts）：段落序号到评论数；无数据时不渲染段落气泡 */
  reviewCounts?: Readonly<Record<number, number>> | null;
  /** 段评段落标识数据（summary keys）：段落序号到 paraData */
  reviewParaData?: Readonly<Record<number, string>> | null;
}

export function buildBlocksHtml(
  title: string,
  blocks: readonly ChapterBlock[],
  options: BuildBlocksHtmlOptions = {},
): string {
  const parts: string[] = [];
  /** 每个段落序号最后一个正文块下标，段落计数气泡只跟在该块末尾 */
  const lastBlockByParaIndex = new Map<number, number>();

  blocks.forEach((block, index) => {
    const paraIndex = block.paraIndex;

    if (paraIndex === undefined) {
      return;
    }

    const kind = block.kind ?? 'text';

    if (kind === 'text' || kind === 'heading' || kind === 'quote') {
      lastBlockByParaIndex.set(paraIndex, index);
    }
  });

  if (title) {
    const titleImgUrl = options.titleImgUrl?.trim() ?? '';
    const reviewImg = options.reviewImg?.trim() ?? '';
    // 旧版本曾把同一段评写到 img_url，升级后只显示一次。
    const artwork = titleImgUrl !== reviewImg ? renderChapterIcon(titleImgUrl, false) : '';
    const review = renderChapterIcon(reviewImg, true);
    parts.push(`<h1 class="chapter-title">${artwork}${escapeHtml(title)}${review}</h1>`);
  }

  blocks.forEach((block, index) => {
    const kind = block.kind ?? 'text';

    if (kind === 'pagebreak') {
      parts.push(`<div class="block-pagebreak" data-block-index="${index}"></div>`);
      return;
    }

    if (kind === 'divider') {
      parts.push(`<hr class="block-divider" data-block-index="${index}">`);
      return;
    }

    if (kind === 'image') {
      if (!block.imageSrc) {
        return;
      }

      const figureStyle =
        block.imageAlign && block.imageAlign !== 'center'
          ? ` style="text-align:${block.imageAlign}"`
          : '';
      const figureClass = block.imageStyle
        ? `block-image block-image-${block.imageStyle.toLowerCase()}`
        : 'block-image';
      const imageStyles: string[] = [];

      if (block.imageWidth) {
        imageStyles.push(`width:${block.imageWidth};max-width:100%`);
      }

      if (block.imageHeight) {
        imageStyles.push(`height:${block.imageHeight};max-height:62vh`);
      }

      const imageStyleAttr =
        imageStyles.length > 0 ? ` style="${escapeAttribute(imageStyles.join(';'))}"` : '';

      const image = `<img src="${escapeAttribute(block.imageSrc)}" alt="${escapeAttribute(
        block.imageAlt ?? '',
      )}"${imageStyleAttr} referrerpolicy="no-referrer" draggable="false">`;
      const content =
        block.imageClick || block.imageJs
          ? `<button type="button" class="block-image-action" data-block-index="${index}" aria-label="${imageActionLabel(block)}">${image}</button>`
          : image;
      parts.push(
        `<figure class="${figureClass}"${figureStyle} data-block-index="${index}">${content}</figure>`,
      );
      return;
    }

    if (kind === 'table') {
      const header = block.tableHeader ?? [];
      const rows = block.tableRows ?? [];

      if (header.length === 0 && rows.length === 0) {
        return;
      }

      const headHtml =
        header.length > 0
          ? `<thead><tr>${header.map((cell) => `<th>${escapeHtml(cell)}</th>`).join('')}</tr></thead>`
          : '';
      const bodyHtml = rows
        .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`)
        .join('');

      parts.push(
        `<div class="block-table" data-block-index="${index}"><table${blockStyleAttr(block, {
          includeMargin: false,
        })}>${headHtml}<tbody>${bodyHtml}</tbody></table></div>`,
      );
      return;
    }

    if (kind === 'list') {
      const items = block.listItems ?? [];

      if (items.length === 0) {
        return;
      }

      const tag = block.listOrdered ? 'ol' : 'ul';
      const listHtml = items.map((item) => `<li>${escapeHtml(item)}</li>`).join('');

      parts.push(
        `<${tag} class="block-list"${blockStyleAttr(block)} data-block-index="${index}">${listHtml}</${tag}>`,
      );
      return;
    }

    const inlineImage =
      block.imageStyle === 'TEXT' && block.imageSrc && (block.imageClick || block.imageJs)
        ? `<button type="button" class="bubble inline-image" data-block-index="${index}" aria-label="${imageActionLabel(block)}"><img src="${escapeAttribute(block.imageSrc)}" alt="" referrerpolicy="no-referrer" draggable="false"></button>`
        : '';
    const bubbles = block.bubbles.map(renderBubble).join('') + inlineImage;
    const paraIndex = block.paraIndex;
    const reviewCount = paraIndex !== undefined ? (options.reviewCounts?.[paraIndex] ?? 0) : 0;
    const reviewBubble =
      paraIndex !== undefined && reviewCount > 0 && lastBlockByParaIndex.get(paraIndex) === index
        ? renderReviewCountBubble(paraIndex, reviewCount, options.reviewParaData?.[paraIndex])
        : '';

    if (block.text.length === 0 && bubbles.length === 0 && reviewBubble.length === 0) {
      return;
    }

    if (kind === 'heading') {
      const level = Math.min(6, Math.max(2, block.headingLevel ?? 2));
      const headingClass = `para block-heading block-heading-${level}`;
      const headingFactor = level >= 3 ? 0.87 : 0.95;

      parts.push(
        `<h${level} class="${headingClass}"${blockStyleAttr(block, {
          headingFactor,
        })} data-block-index="${index}"><span class="para-text">${renderInlineText(
          block.text,
          block.inlineStyles,
          0,
        )}</span>${bubbles}${reviewBubble}</h${level}>`,
      );
      return;
    }

    if (kind === 'quote') {
      parts.push(
        `<blockquote class="para block-quote"${blockStyleAttr(
          block,
        )} data-block-index="${index}"><span class="para-text">${renderInlineText(
          block.text,
          block.inlineStyles,
          0,
        )}</span>${bubbles}${reviewBubble}</blockquote>`,
      );
      return;
    }

    const { body } = splitParagraphIndent(block.text);
    const className = body.length > 0 ? 'para para-indent' : 'para';
    const offset = block.text.length - body.length;

    parts.push(
      `<p class="${className}"${blockStyleAttr(block)} data-block-index="${index}"><span class="para-text">${renderInlineText(
        body,
        block.inlineStyles,
        offset,
      )}</span>${bubbles}${reviewBubble}</p>`,
    );
  });

  return parts.join('');
}

export function measureBlocksTextLength(blocks: readonly ChapterBlock[]): number {
  return blocks.reduce((total, block) => total + block.text.length, 0);
}
