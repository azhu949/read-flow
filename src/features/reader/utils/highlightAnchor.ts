/**
 * 划线锚点解析。
 *
 * 中文排版开启或关闭会改写段落标点并改变块下标，
 * 旧锚点直接校验会失败。这里优先沿用原锚点，失败后按当前
 * 排版文本重新定位，供渲染与跳转共用。
 */

import { normalizeChinesePunctuation } from './chineseTypography';
import { splitParagraphIndent, type ChapterBlock } from './formatChapter';

export interface HighlightAnchor {
  blockIndex: number;
  startOffset: number;
  endOffset: number;
  text: string;
}

/** 单个块内参与候选比较的命中次数上限，避免超长段落大量重复文本时无休止解析 */
const MAX_CANDIDATES_PER_BLOCK = 64;

/** 可划线的段落纯文本，与 Web 端 .para-text 保持一致 */
function highlightBlockText(block: ChapterBlock | undefined): string | null {
  if (!block) {
    return null;
  }

  const kind = block.kind ?? 'text';

  if (kind === 'text') {
    return splitParagraphIndent(block.text).body;
  }

  if (kind === 'heading' || kind === 'quote') {
    return block.text;
  }

  return null;
}

interface PreparedBlock {
  blockIndex: number;
  text: string;
  normalized: string | null;
  boundaryMap: Map<number, number> | null;
}

/** 预计算各块原文；规范化文本与边界映射按需生成并在本次解析内复用 */
function prepareBlocks(blocks: readonly ChapterBlock[]): (PreparedBlock | null)[] {
  const prepared: (PreparedBlock | null)[] = new Array(blocks.length).fill(null);

  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const text = highlightBlockText(blocks[blockIndex]);

    if (text !== null) {
      prepared[blockIndex] = { blockIndex, text, normalized: null, boundaryMap: null };
    }
  }

  return prepared;
}

function getNormalizedText(block: PreparedBlock): string {
  if (block.normalized === null) {
    block.normalized = normalizeChinesePunctuation(block.text);
  }

  return block.normalized;
}

/**
 * 预计算规范化文本边界到原文偏移的映射，语义与逐前缀规范化一致：
 * 取满足 normalizeChinesePunctuation(raw.slice(0, end)) === normalized.slice(0, boundary)
 * 的最小 raw end。
 */
function getBoundaryMap(block: PreparedBlock): Map<number, number> {
  if (block.boundaryMap) {
    return block.boundaryMap;
  }

  const raw = block.text;
  const normalized = getNormalizedText(block);
  const map = new Map<number, number>();
  map.set(0, 0);

  for (let end = 1; end <= raw.length; end += 1) {
    const prefix = normalizeChinesePunctuation(raw.slice(0, end));

    if (normalized.startsWith(prefix) && !map.has(prefix.length)) {
      map.set(prefix.length, end);
    }
  }

  block.boundaryMap = map;
  return map;
}

function resolveExactAnchor(
  prepared: readonly (PreparedBlock | null)[],
  anchor: HighlightAnchor,
): HighlightAnchor | null {
  const block = prepared[anchor.blockIndex];
  const text = block?.text ?? null;

  if (text === null) {
    return null;
  }

  const start = Math.max(0, anchor.startOffset);
  const end = Math.max(0, anchor.endOffset);

  if (end <= start || end > text.length) {
    return null;
  }

  if (text.slice(start, end) !== anchor.text) {
    return null;
  }

  return {
    blockIndex: anchor.blockIndex,
    startOffset: start,
    endOffset: end,
    text: anchor.text,
  };
}

interface AnchorCandidate {
  anchor: HighlightAnchor;
  distance: number;
  offsetDistance: number;
}

function isBetterCandidate(candidate: AnchorCandidate, current: AnchorCandidate | null): boolean {
  if (!current) {
    return true;
  }

  if (candidate.distance !== current.distance) {
    return candidate.distance < current.distance;
  }

  if (candidate.offsetDistance !== current.offsetDistance) {
    return candidate.offsetDistance < current.offsetDistance;
  }

  return candidate.anchor.blockIndex < current.anchor.blockIndex;
}

/**
 * 按与锚点块的距离由近到远访问候选块，距离相同时优先低块下标。
 * visit 返回 true 时终止遍历。
 */
function visitNearestBlocks(
  prepared: readonly (PreparedBlock | null)[],
  anchorBlockIndex: number,
  visit: (block: PreparedBlock, distance: number) => boolean,
): void {
  const total = prepared.length;

  if (total === 0) {
    return;
  }

  const center = Math.min(Math.max(anchorBlockIndex, 0), total - 1);

  for (let offset = 0; offset < total; offset += 1) {
    const leftIndex = center - offset;

    if (leftIndex >= 0) {
      const block = prepared[leftIndex];

      if (block && visit(block, Math.abs(leftIndex - anchorBlockIndex))) {
        return;
      }
    }

    const rightIndex = center + offset;

    if (offset > 0 && rightIndex < total && rightIndex !== leftIndex) {
      const block = prepared[rightIndex];

      if (block && visit(block, Math.abs(rightIndex - anchorBlockIndex))) {
        return;
      }
    }
  }
}

function resolveExactText(
  prepared: readonly (PreparedBlock | null)[],
  anchor: HighlightAnchor,
): HighlightAnchor | null {
  if (anchor.text.length === 0) {
    return null;
  }

  const state: { best: AnchorCandidate | null } = { best: null };

  visitNearestBlocks(prepared, anchor.blockIndex, (block, distance) => {
    if (state.best && distance > state.best.distance) {
      return true;
    }

    if (!block.text) {
      return false;
    }

    let index = block.text.indexOf(anchor.text);
    let scanned = 0;

    while (index >= 0 && scanned < MAX_CANDIDATES_PER_BLOCK) {
      scanned += 1;

      const candidate: AnchorCandidate = {
        anchor: {
          blockIndex: block.blockIndex,
          startOffset: index,
          endOffset: index + anchor.text.length,
          text: anchor.text,
        },
        distance,
        offsetDistance: Math.abs(index - anchor.startOffset),
      };

      if (isBetterCandidate(candidate, state.best)) {
        state.best = candidate;
      }

      index = block.text.indexOf(anchor.text, index + 1);
    }

    return false;
  });

  return state.best?.anchor ?? null;
}

function resolveRawRange(
  block: PreparedBlock,
  normalized: string,
  normalizedStart: number,
  normalizedEnd: number,
  anchorNormalized: string,
): HighlightAnchor | null {
  if (normalized === block.text) {
    return {
      blockIndex: block.blockIndex,
      startOffset: normalizedStart,
      endOffset: normalizedEnd,
      text: block.text.slice(normalizedStart, normalizedEnd),
    };
  }

  const map = getBoundaryMap(block);
  const startOffset = map.get(normalizedStart) ?? -1;
  const endOffset = map.get(normalizedEnd) ?? -1;

  if (startOffset < 0 || endOffset <= startOffset) {
    return null;
  }

  if (normalized.slice(0, normalizedStart) + anchorNormalized !== normalized.slice(0, normalizedEnd)) {
    return null;
  }

  return {
    blockIndex: block.blockIndex,
    startOffset,
    endOffset,
    text: block.text.slice(startOffset, endOffset),
  };
}

function resolveNormalizedText(
  prepared: readonly (PreparedBlock | null)[],
  anchor: HighlightAnchor,
): HighlightAnchor | null {
  const anchorNormalized = normalizeChinesePunctuation(anchor.text);

  if (anchorNormalized.length === 0) {
    return null;
  }

  const state: { best: AnchorCandidate | null } = { best: null };

  visitNearestBlocks(prepared, anchor.blockIndex, (block, distance) => {
    if (state.best && distance > state.best.distance) {
      return true;
    }

    if (!block.text) {
      return false;
    }

    const normalized = getNormalizedText(block);
    let index = normalized.indexOf(anchorNormalized);

    if (index < 0) {
      return false;
    }

    let scanned = 0;

    while (index >= 0 && scanned < MAX_CANDIDATES_PER_BLOCK) {
      scanned += 1;

      const normalizedEnd = index + anchorNormalized.length;
      const resolved = resolveRawRange(
        block,
        normalized,
        index,
        normalizedEnd,
        anchorNormalized,
      );

      if (resolved) {
        const candidate: AnchorCandidate = {
          anchor: resolved,
          distance,
          offsetDistance: Math.abs(resolved.startOffset - anchor.startOffset),
        };

        if (isBetterCandidate(candidate, state.best)) {
          state.best = candidate;
        }
      }

      index = normalized.indexOf(anchorNormalized, index + 1);
    }

    return false;
  });

  return state.best?.anchor ?? null;
}

export interface HighlightAnchorResolver {
  resolve(anchor: HighlightAnchor): HighlightAnchor | null;
}

/** 为一组块构建解析器：块原文、规范化文本与边界映射在本次解析内复用 */
export function createHighlightResolver(blocks: readonly ChapterBlock[]): HighlightAnchorResolver {
  const prepared = prepareBlocks(blocks);

  return {
    resolve(anchor: HighlightAnchor): HighlightAnchor | null {
      return (
        resolveExactAnchor(prepared, anchor) ??
        resolveExactText(prepared, anchor) ??
        resolveNormalizedText(prepared, anchor)
      );
    },
  };
}

export function resolveHighlightAnchor(
  blocks: readonly ChapterBlock[],
  anchor: HighlightAnchor,
): HighlightAnchor | null {
  return createHighlightResolver(blocks).resolve(anchor);
}
