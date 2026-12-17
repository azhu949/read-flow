import type { ReaderTtsParagraph } from './useReaderTts';

/** 页首位置：段落 block 下标与段内字符偏移 */
export interface ReaderPageStart {
  block: number;
  offset: number;
}

export interface SpeechPageQueue {
  /** 实际取到内容的页码（可能跳过空页或重复页首） */
  pageIndex: number;
  paragraphs: ReaderTtsParagraph[];
}

function comparePositions(left: ReaderPageStart, right: ReaderPageStart): number {
  if (left.block !== right.block) {
    return left.block < right.block ? -1 : 1;
  }

  if (left.offset !== right.offset) {
    return left.offset < right.offset ? -1 : 1;
  }

  return 0;
}

function clampOffset(offset: number, length: number): number {
  if (!Number.isFinite(offset) || offset <= 0) {
    return 0;
  }

  return Math.min(Math.round(offset), length);
}

/** 下一页的起始位置：跳过空页与重复页首，保证区间严格向后 */
function findNextPageStart(
  pageStarts: readonly ReaderPageStart[],
  fromIndex: number,
  start: ReaderPageStart,
): ReaderPageStart | null {
  for (let index = fromIndex + 1; index < pageStarts.length; index += 1) {
    const candidate = pageStarts[index];

    if (!candidate || candidate.block < 0) {
      continue;
    }

    if (comparePositions(candidate, start) > 0) {
      return candidate;
    }
  }

  return null;
}

/** 从整章朗读段落中截取 [start, end) 区间；end 为 null 表示到章末 */
function slicePageParagraphs(
  paragraphs: readonly ReaderTtsParagraph[],
  start: ReaderPageStart,
  end: ReaderPageStart | null,
): ReaderTtsParagraph[] {
  const queue: ReaderTtsParagraph[] = [];

  for (const paragraph of paragraphs) {
    const blockIndex = paragraph.blockIndex;

    if (typeof blockIndex !== 'number') {
      continue;
    }

    if (blockIndex < start.block) {
      continue;
    }

    if (end && blockIndex > end.block) {
      break;
    }

    const from = blockIndex === start.block ? clampOffset(start.offset, paragraph.text.length) : 0;
    const to =
      end && blockIndex === end.block
        ? clampOffset(end.offset, paragraph.text.length)
        : paragraph.text.length;

    if (to <= from) {
      continue;
    }

    const text = paragraph.text.slice(from, to);

    if (text.trim().length === 0) {
      continue;
    }

    if (from > 0 || to < paragraph.text.length) {
      queue.push({
        ...paragraph,
        text,
        startOffset: from > 0 ? from : paragraph.startOffset,
      });
    } else {
      queue.push(paragraph);
    }
  }

  return queue;
}

/** 在页首表中找到包含指定段落位置（含段内偏移）的页下标；找不到返回 -1 */
export function findSpeechPageIndex(
  pageStarts: readonly ReaderPageStart[],
  block: number,
  offset: number,
): number {
  const target: ReaderPageStart = { block, offset: Math.max(0, offset) };
  let found = -1;

  for (let index = 0; index < pageStarts.length; index += 1) {
    const start = pageStarts[index];

    if (!start || start.block < 0) {
      continue;
    }

    if (comparePositions(start, target) <= 0) {
      found = index;
    }
  }

  return found;
}

/** 新排版下从当前段落位置起，截出所在页的剩余内容 */
export function buildSpeechPageQueueFromPosition(
  paragraphs: readonly ReaderTtsParagraph[],
  pageStarts: readonly ReaderPageStart[],
  block: number,
  offset: number,
): SpeechPageQueue | null {
  const pageIndex = findSpeechPageIndex(pageStarts, block, offset);

  if (pageIndex < 0) {
    return null;
  }

  const start: ReaderPageStart = { block, offset: Math.max(0, offset) };
  const queue = slicePageParagraphs(
    paragraphs,
    start,
    findNextPageStart(pageStarts, pageIndex, start),
  );

  return queue.length > 0 ? { pageIndex, paragraphs: queue } : null;
}

/**
 * 按 Web 排版回传的页首位置，从 fromPageIndex 起找第一页有可读内容的队列。
 * 页首段落在朗读队列中不存在或整页只有图片时会继续向后找。
 */
export function buildSpeechPageQueue(
  paragraphs: readonly ReaderTtsParagraph[],
  pageStarts: readonly ReaderPageStart[],
  fromPageIndex: number,
): SpeechPageQueue | null {
  const startIndex = Math.max(0, Math.round(fromPageIndex));

  for (let index = startIndex; index < pageStarts.length; index += 1) {
    const start = pageStarts[index];

    if (!start || start.block < 0) {
      continue;
    }

    const queue = slicePageParagraphs(
      paragraphs,
      start,
      findNextPageStart(pageStarts, index, start),
    );

    if (queue.length > 0) {
      return { pageIndex: index, paragraphs: queue };
    }
  }

  return null;
}
