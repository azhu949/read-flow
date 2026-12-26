/**
 * 领域模型与校验规则。
 *
 * 这一层只描述业务数据结构，不依赖 SQLite 与 React Native，
 * 数据库层负责行与模型的相互转换。
 */

import { z } from 'zod';

export const bookStatusSchema = z.enum(['unread', 'reading', 'finished', 'abandoned']);
export type BookStatus = z.infer<typeof bookStatusSchema>;

export const bookFormatSchema = z.enum(['online', 'txt', 'epub', 'rss']);
export type BookFormat = z.infer<typeof bookFormatSchema>;

export const readerModeSchema = z.enum(['scroll', 'slide', 'simulation', 'cover']);
export type ReaderMode = z.infer<typeof readerModeSchema>;

export const bookSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  author: z.string().nullable(),
  coverUrl: z.string().nullable(),
  intro: z.string().nullable(),
  sourceId: z.string().nullable(),
  groupId: z.string().nullable(),
  localPath: z.string().nullable(),
  /** 在线书籍的来源详情页地址，本地书籍为 null */
  originUrl: z.string().nullable(),
  /** 书籍类型位掩码（Legado BookType，来自来源书源 bookSourceType 或 JS 源覆盖），旧数据为 null/undefined */
  sourceType: z.number().int().nonnegative().nullable().optional(),
  /** 书源详情解析出的分类标签（逗号拼接），旧数据 / 本地书为 null/undefined */
  kind: z.string().nullable().optional(),
  /** 书源详情解析出的目录页地址（为空时回落书籍地址），旧数据 / 本地书为 null/undefined */
  tocUrl: z.string().nullable().optional(),
  format: bookFormatSchema,
  status: bookStatusSchema,
  totalChapters: z.number().int().nonnegative(),
  latestChapterTitle: z.string().nullable(),
  /** 最近一次检查更新发现的新增章节数，读到最新章节或再次检查后更新 */
  newChapterCount: z.number().int().nonnegative(),
  wordCount: z.number().int().nonnegative().nullable(),
  isFavorite: z.boolean(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  lastReadAt: z.number().int().nonnegative().nullable(),
});
export type Book = z.infer<typeof bookSchema>;

/**
 * 书籍与阅读进度的联查结果，供书架展示。
 * 不属于数据库表结构，由 Repository 组装。
 */
export interface BookWithProgress extends Book {
  /** 0 到 1 的阅读进度 */
  percent: number;
  progressChapterIndex: number;
}

export const chapterSchema = z.object({
  id: z.string().min(1),
  bookId: z.string().min(1),
  index: z.number().int().nonnegative(),
  title: z.string().min(1),
  url: z.string().nullable(),
  /** 章节插图，来自 JS 目录、chapter.putImgUrl 或旧版本缓存 */
  imgUrl: z.string().nullable(),
  /** 正文标题附带的 MD3 段评图标，含书源点击参数 */
  reviewImg: z.string().nullable().optional(),
  /** 本地书目录深度，顶层为 0。无正文的 EPUB 父标题仅用于目录展示。 */
  tocLevel: z.number().int().nonnegative().optional(),
  tocHeadings: z.array(z.string()).optional(),
  /** 音频章节真实播放地址（章节对象 resourceUrl 带入）；无或旧数据为 null */
  resourceUrl: z.string().nullable().optional(),
  /** JS 源章节起始位置（BookChapter.start）；无或旧数据为 null */
  start: z.number().int().nullable().optional(),
  /** JS 源章节结束位置（BookChapter.end）；无或旧数据为 null */
  end: z.number().int().nullable().optional(),
  /** 章节变量表 JSON（脚本 chapter.putVariable 写入），不含单独的 lyric / danmaku 键；旧数据或未写入时为 null */
  variables: z.string().nullable().optional(),
  /** 音频章节歌词文本（脚本 chapter.putLyric / ruleContent.subContent）；无则为 null */
  lyric: z.string().nullable().optional(),
  /** 视频章节弹幕文本（脚本 chapter.putDanmaku / ruleContent.subContent）；无则为 null */
  danmaku: z.string().nullable().optional(),
  /** 书源目录里的分卷名，只用于目录分组 */
  volume: z.string().nullable(),
  /** 书源目录给出的更新时间文本，保留原始格式 */
  chapterUpdatedAt: z.string().nullable(),
  isCached: z.boolean(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type Chapter = z.infer<typeof chapterSchema>;

export const chapterContentSchema = z.object({
  chapterId: z.string().min(1),
  content: z.string(),
  cachedAt: z.number().int().nonnegative(),
  byteSize: z.number().int().nonnegative().nullable(),
});
export type ChapterContent = z.infer<typeof chapterContentSchema>;

export const bookSourceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z.string().min(1),
  groupId: z.string().nullable(),
  enabled: z.boolean(),
  enabledSearch: z.boolean(),
  enabledExplore: z.boolean(),
  weight: z.number().int(),
  /** 书源 JSON 的 lastUpdateTime（最后更新时间），仅展示/兼容保留，不参与规则解析 */
  lastUpdateTime: z.number().int().nullable().optional(),
  /** 最近一次测源/调试搜索阶段成功且有结果的耗时（毫秒），仅用于后续按响应时间排序，不影响 weight 排序 */
  respondTime: z.number().int().nullable().optional(),
  /** 书源 JSON 的 bookSourceComment 原文（兼容保留；错误信息仍写 lastError/lastErrorAt） */
  bookSourceComment: z.string().nullable().optional(),
  /** Legado 原始规则配置，原样保留避免导入导出丢失字段 */
  rawConfig: z.string(),
  lastError: z.string().nullable(),
  lastErrorAt: z.number().int().nonnegative().nullable(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type BookSource = z.infer<typeof bookSourceSchema>;

export const bookSourceGroupSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  sortOrder: z.number().int(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type BookSourceGroup = z.infer<typeof bookSourceGroupSchema>;

export const bookGroupSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  sortOrder: z.number().int(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type BookGroup = z.infer<typeof bookGroupSchema>;

export const readingProgressSchema = z.object({
  bookId: z.string().min(1),
  chapterId: z.string().nullable(),
  chapterIndex: z.number().int().nonnegative(),
  paragraphIndex: z.number().int().nonnegative(),
  characterOffset: z.number().int().nonnegative(),
  percent: z.number().min(0).max(1),
  /** 滚动模式下当前章节的滚动比例，分页模式为 0 */
  scrollRatio: z.number().min(0).max(1),
  updatedAt: z.number().int().nonnegative(),
});
export type ReadingProgress = z.infer<typeof readingProgressSchema>;

/** 滚动比例统一限制在 0 到 1 之间，非法值回退为 0 */
export function normalizeScrollRatio(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

export const readingHistorySchema = z.object({
  id: z.string().min(1),
  bookId: z.string().min(1),
  chapterId: z.string().nullable(),
  chapterTitle: z.string().nullable(),
  readAt: z.number().int().nonnegative(),
  durationSeconds: z.number().int().nonnegative(),
});
export type ReadingHistory = z.infer<typeof readingHistorySchema>;

export const BOOKMARK_STYLES = ['yellow', 'orange', 'green', 'blue', 'purple', 'pink'] as const;
export const bookmarkStyleSchema = z.enum(BOOKMARK_STYLES);
export type BookmarkStyle = z.infer<typeof bookmarkStyleSchema>;

/** 兼容旧数据与外部导入：无效样式回退为黄色 */
export function normalizeBookmarkStyle(value: unknown): BookmarkStyle {
  return typeof value === 'string' && (BOOKMARK_STYLES as readonly string[]).includes(value)
    ? (value as BookmarkStyle)
    : 'yellow';
}

export const bookmarkSchema = z.object({
  id: z.string().min(1),
  bookId: z.string().min(1),
  chapterId: z.string().nullable(),
  chapterIndex: z.number().int().nonnegative(),
  paragraphIndex: z.number().int().nonnegative(),
  characterOffset: z.number().int().nonnegative(),
  excerpt: z.string().nullable(),
  note: z.string().nullable(),
  style: bookmarkStyleSchema,
  createdAt: z.number().int().nonnegative(),
});
export type Bookmark = z.infer<typeof bookmarkSchema>;

export const HIGHLIGHT_COLORS = ['yellow', 'orange', 'green', 'blue', 'purple', 'pink'] as const;
export const highlightColorSchema = z.enum(HIGHLIGHT_COLORS);
export type HighlightColor = z.infer<typeof highlightColorSchema>;

/** 兼容旧数据与外部导入：无效颜色回退为黄色 */
export function normalizeHighlightColor(value: unknown): HighlightColor {
  return typeof value === 'string' && (HIGHLIGHT_COLORS as readonly string[]).includes(value)
    ? (value as HighlightColor)
    : 'yellow';
}

export const HIGHLIGHT_STYLES = ['background', 'underline', 'wavy', 'strike'] as const;
export const highlightStyleSchema = z.enum(HIGHLIGHT_STYLES);
export type HighlightStyle = z.infer<typeof highlightStyleSchema>;

/** 兼容旧数据与外部导入：无效样式回退为底色 */
export function normalizeHighlightStyle(value: unknown): HighlightStyle {
  return typeof value === 'string' && (HIGHLIGHT_STYLES as readonly string[]).includes(value)
    ? (value as HighlightStyle)
    : 'background';
}

/**
 * 正文划线。
 *
 * blockIndex 对应格式化后的段落下标，startOffset / endOffset 是该段
 * 纯文本内的字符区间（左闭右开），text 保存划线原文用于校验锚点。
 */
export const chapterHighlightSchema = z.object({
  id: z.string().min(1),
  bookId: z.string().min(1),
  chapterId: z.string().min(1),
  chapterIndex: z.number().int().nonnegative(),
  blockIndex: z.number().int().nonnegative(),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().nonnegative(),
  text: z.string(),
  color: highlightColorSchema,
  style: highlightStyleSchema,
  note: z.string().nullable(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type ChapterHighlight = z.infer<typeof chapterHighlightSchema>;

export const readerSettingsSchema = z.object({
  id: z.string().min(1),
  mode: readerModeSchema,
  fontSize: z.number().min(12).max(32),
  lineHeight: z.number().min(1).max(2.4),
  paragraphSpacing: z.number().min(0).max(2),
  paddingHorizontal: z.number().min(0).max(60),
  paddingVertical: z.number().min(0).max(60),
  theme: z.enum(['paper', 'sepia', 'night', 'green', 'wechat', 'blue', 'purple', 'brown', 'ink']),
  updatedAt: z.number().int().nonnegative(),
});
export type ReaderSettings = z.infer<typeof readerSettingsSchema>;

export const appSettingSchema = z.object({
  key: z.string().min(1),
  value: z.string(),
  updatedAt: z.number().int().nonnegative(),
});
export type AppSetting = z.infer<typeof appSettingSchema>;

export const sourceDebugLogLevelSchema = z.enum(['debug', 'info', 'warn', 'error']);
export type SourceDebugLogLevel = z.infer<typeof sourceDebugLogLevelSchema>;

export const sourceDebugLogSchema = z.object({
  id: z.string().min(1),
  sourceId: z.string().nullable(),
  level: sourceDebugLogLevelSchema,
  message: z.string(),
  detail: z.string().nullable(),
  createdAt: z.number().int().nonnegative(),
});
export type SourceDebugLog = z.infer<typeof sourceDebugLogSchema>;
