import type { ChapterContentPatch, ChapterExtrasPatch } from '@/database';
import type { Chapter } from '@/domain';

/**
 * 章节级扩展字段的读写约定。
 *
 * 与 Legado BookChapter 对齐：章节变量表（variable）与歌词/弹幕同在章节实体上，
 * ReadFlow 把歌词与弹幕单独成列，变量表 JSON 里不再重复保存这两个键；
 * 注入脚本上下文时再把章节列里的歌词/弹幕补回变量表，保持 chapter.getVariable('lyric') 可用。
 */

/** 章节已持久化或本次解析出的扩展字段，空值统一为 null */
export interface ChapterExtras {
  /** 章节变量表 JSON（不含单独的 lyric / danmaku 键） */
  variables: string | null;
  lyric: string | null;
  danmaku: string | null;
}

/** 读取已持久化的章节扩展字段，旧数据或可选字段缺失时按 null 处理 */
export function readChapterExtras(
  chapter: Pick<Chapter, 'variables' | 'lyric' | 'danmaku'> | null | undefined,
): ChapterExtras {
  return {
    variables: normalizeExtrasText(chapter?.variables),
    lyric: normalizeExtrasText(chapter?.lyric),
    danmaku: normalizeExtrasText(chapter?.danmaku),
  };
}

/** 解析章节变量表 JSON，非法值按空表处理 */
export function parseChapterVariables(raw: string | null | undefined): Record<string, unknown> {
  const text = raw?.trim() ?? '';

  if (!text) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(text);

    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? { ...(parsed as Record<string, unknown>) }
      : {};
  } catch {
    return {};
  }
}

/** 构造注入脚本 chapter 上下文的共享变量表：持久变量 + 单独成列的歌词与弹幕 */
export function buildChapterVariableMap(
  chapter: Pick<Chapter, 'variables' | 'lyric' | 'danmaku'> | null | undefined,
): Record<string, unknown> {
  const map = parseChapterVariables(chapter?.variables);

  if (chapter?.lyric) {
    map.lyric = chapter.lyric;
  }

  if (chapter?.danmaku) {
    map.danmaku = chapter.danmaku;
  }

  return map;
}

/** 单章、批量和回调共用的已持久化脚本字段。位置为 0 时也要传给书源。 */
export function chapterScriptExtras(chapter: Chapter) {
  return {
    resourceUrl: chapter.resourceUrl ?? null,
    start: chapter.start ?? null,
    end: chapter.end ?? null,
    imgUrl: chapter.imgUrl ?? '',
    reviewImg: chapter.reviewImg ?? null,
    lyric: chapter.lyric ?? '',
    danmaku: chapter.danmaku ?? '',
    variableMap: buildChapterVariableMap(chapter),
  };
}

/**
 * 计算章节扩展字段的最小写入补丁：沿用第 45/53 项写回惯例，
 * 只有非空且与旧值不同的字段才写入，空值不覆盖旧值。
 */
export function planChapterExtrasPatch(
  previous: ChapterExtras,
  next: { variables?: string | null; lyric?: string | null; danmaku?: string | null },
): ChapterExtrasPatch {
  const patch: ChapterExtrasPatch = {};
  const nextVariables = normalizeExtrasText(next.variables);

  if (nextVariables !== null && nextVariables !== previous.variables) {
    patch.variables = nextVariables;
  }

  const nextLyric = normalizeExtrasText(next.lyric);

  if (nextLyric !== null && nextLyric !== previous.lyric) {
    patch.lyric = nextLyric;
  }

  const nextDanmaku = normalizeExtrasText(next.danmaku);

  if (nextDanmaku !== null && nextDanmaku !== previous.danmaku) {
    patch.danmaku = nextDanmaku;
  }

  return patch;
}

/** 单章、批量与恢复原文共用。只有标题规则的 reviewImg 支持显式清空。 */
export function planChapterContentPatch(
  chapter: Chapter,
  next: ChapterExtras & { title: string | null; imgUrl?: string | null; reviewImg?: string | null },
): ChapterContentPatch {
  const patch: ChapterContentPatch = planChapterExtrasPatch(readChapterExtras(chapter), next);
  const title = next.title?.replace(/\s+/g, ' ').trim();
  const imgUrl = next.imgUrl?.trim();
  if (title && title !== chapter.title) patch.title = title;
  if (imgUrl && imgUrl !== chapter.imgUrl) patch.imgUrl = imgUrl;
  if (next.reviewImg !== undefined) patch.reviewImg = next.reviewImg;
  return patch;
}

function normalizeExtrasText(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';

  return text ? text : null;
}
