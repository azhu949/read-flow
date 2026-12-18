/**
 * EPUB 内 HTML / XHTML 的纯文本转换。
 *
 * 阅读器只渲染纯文本，因此这里去掉脚本、样式与标签，
 * 把段落级标签转换成换行，并解码常见 HTML 实体。
 */

import { markInlineTags } from '@/features/reader/utils/tagMarks';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  zwnj: '',
  zwj: '',
  shy: '',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
  bull: '•',
  laquo: '«',
  raquo: '»',
  times: '×',
  divide: '÷',
  deg: '°',
  plusmn: '±',
  sect: '§',
  para: '¶',
  yen: '¥',
  euro: '€',
  pound: '£',
  cent: '¢',
  larr: '←',
  rarr: '→',
  uarr: '↑',
  darr: '↓',
  harr: '↔',
};

function decodeNumericEntity(entity: string): string | null {
  const isHex = entity.startsWith('#x') || entity.startsWith('#X');
  const code = Number.parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);

  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) {
    return null;
  }

  try {
    return String.fromCodePoint(code);
  } catch {
    return null;
  }
}

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, entity: string) => {
    if (entity.startsWith('#')) {
      return decodeNumericEntity(entity) ?? match;
    }

    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/** 单行片段转文本：去标签、解实体、压缩空白 */
export function decodeInlineHtml(fragment: string): string {
  return decodeHtmlEntities(fragment.replace(/<[^>]+>/g, ' '))
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const BLOCK_END_TAG = /<\/(?:p|div|section|article|li|h[1-6]|blockquote|pre|tr|td|title)\s*>/gi;
const NOISE_TAG = /<(script|style|head|noscript|template)\b[\s\S]*?<\/\1\s*>/gi;

export function htmlToText(html: string): string {
  const withoutNoise = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(NOISE_TAG, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(BLOCK_END_TAG, '\n')
    .replace(/<[^>]+>/g, ' ');

  const normalized = decodeHtmlEntities(withoutNoise)
    .replace(/\r\n?/g, '\n')
    // 零宽字符不可见，残留会把相邻文字粘连在一起
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    // NBSP 与全角空格统一成普通空白，再由逐行 trim 去掉
    .replace(/[ \t\u00a0\u3000]+/g, ' ')
    .replace(/ *\n */g, '\n');

  return normalized
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

/**
 * 与 htmlToText 相同，但把内联标签（i/em/b/strong…）转换成不可见标记，
 * 供阅读页按「高亮标签规则」着色；标记字符不会进入渲染文本。
 */
export function htmlToTextWithTagMarks(html: string): string {
  return htmlToText(markInlineTags(html));
}

/** 从 HTML 中提取章节标题：优先 h1，其次 h2/h3，最后 title 标签 */
export function extractHtmlTitle(html: string): string | null {
  const patterns = [
    /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i,
    /<h2\b[^>]*>([\s\S]*?)<\/h2\s*>/i,
    /<h3\b[^>]*>([\s\S]*?)<\/h3\s*>/i,
    /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(html);

    if (match?.[1]) {
      const title = decodeInlineHtml(match[1]);

      if (title.length > 0) {
        return title.slice(0, 100);
      }
    }
  }

  return null;
}
