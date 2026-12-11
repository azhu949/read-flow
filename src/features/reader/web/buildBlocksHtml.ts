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

  return `<span class="${className}" data-url="${escapeAttribute(bubble.url)}">${inner}</span>`;
}

export function buildBlocksHtml(title: string, blocks: readonly ChapterBlock[]): string {
  const parts: string[] = [];

  if (title) {
    parts.push(`<h1 class="chapter-title">${escapeHtml(title)}</h1>`);
  }

  blocks.forEach((block, index) => {
    const bubbles = block.bubbles.map(renderBubble).join('');

    if (block.text.length === 0 && bubbles.length === 0) {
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
