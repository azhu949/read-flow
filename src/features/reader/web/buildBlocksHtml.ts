/**
 * 把格式化后的章节段落拼成 WebView 正文 HTML。
 *
 * 与 React Native 渲染的差别：段评与本章说是行内元素，占用真实宽度，
 * 行末放不下时由浏览器连同后续内容一起换行，不会压住正文，
 * 也不会因为绝对定位被页面底部裁掉。
 */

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

  return `<span class="${className}" data-url="${escapeAttribute(bubble.url)}" data-kind="${bubble.kind}">${inner}</span>`;
}

export function buildBlocksHtml(title: string, blocks: readonly ChapterBlock[]): string {
  const parts: string[] = [];

  if (title) {
    parts.push(`<h1 class="chapter-title">${escapeHtml(title)}</h1>`);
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

      parts.push(
        `<figure class="block-image" data-block-index="${index}"><img src="${escapeAttribute(
          block.imageSrc,
        )}" alt="${escapeAttribute(block.imageAlt ?? '')}" referrerpolicy="no-referrer" draggable="false"></figure>`,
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
        `<div class="block-table" data-block-index="${index}"><table>${headHtml}<tbody>${bodyHtml}</tbody></table></div>`,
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

      parts.push(`<${tag} class="block-list" data-block-index="${index}">${listHtml}</${tag}>`);
      return;
    }

    const bubbles = block.bubbles.map(renderBubble).join('');

    if (block.text.length === 0 && bubbles.length === 0) {
      return;
    }

    if (kind === 'heading') {
      const level = Math.min(6, Math.max(2, block.headingLevel ?? 2));
      const headingClass = `para block-heading block-heading-${level}`;

      parts.push(
        `<h${level} class="${headingClass}" data-block-index="${index}"><span class="para-text">${escapeHtml(
          block.text,
        )}</span>${bubbles}</h${level}>`,
      );
      return;
    }

    if (kind === 'quote') {
      parts.push(
        `<blockquote class="para block-quote" data-block-index="${index}"><span class="para-text">${escapeHtml(
          block.text,
        )}</span>${bubbles}</blockquote>`,
      );
      return;
    }

    const { body } = splitParagraphIndent(block.text);
    const className = body.length > 0 ? 'para para-indent' : 'para';

    parts.push(
      `<p class="${className}" data-block-index="${index}"><span class="para-text">${escapeHtml(body)}</span>${bubbles}</p>`,
    );
  });

  return parts.join('');
}

export function measureBlocksTextLength(blocks: readonly ChapterBlock[]): number {
  return blocks.reduce((total, block) => total + block.text.length, 0);
}
