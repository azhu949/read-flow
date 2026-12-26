/**
 * Repository 接口定义。
 *
 * UI 与业务层只通过接口访问数据，禁止在组件中直接执行 SQL。
 * Phase 1 只实现书架、书源、设置、阅读进度四组基础能力。
 */

import type {
  AppSetting,
  Book,
  BookGroup,
  Bookmark,
  BookSource,
  BookSourceGroup,
  BookStatus,
  BookWithProgress,
  Chapter,
  ChapterHighlight,
  ReadingProgress,
  SourceDebugLog,
} from '@/domain';
import type { BookSortKey, BookStatusFilter } from '@/types';
import type { SqlDatabase } from '../sqlite';

export type { BookSortKey, BookStatusFilter } from '@/types';

export interface BookQuery {
  /** 按书名或作者模糊匹配 */
  keyword?: string;
  /** undefined 表示不过滤；null 表示未分组 */
  groupId?: string | null;
  /** 按阅读状态过滤 */
  status?: BookStatusFilter;
  /** 只看收藏书籍 */
  favoriteOnly?: boolean;
  /** 排序方式，只允许白名单内的值 */
  sortKey?: BookSortKey;
  limit?: number;
}

/** 详情页可编辑的书籍信息 */
export interface BookInfoPatch {
  title: string;
  author: string | null;
  coverUrl: string | null;
  intro: string | null;
}

export interface BookRepository {
  list(query?: BookQuery): Promise<Book[]>;
  /** 联查阅读进度，供书架展示进度条 */
  listWithProgress(query?: BookQuery): Promise<BookWithProgress[]>;
  getById(id: string): Promise<Book | null>;
  /** 按 id 批量读取书籍；ids 数量大时分批查询 */
  getByIds(ids: string[]): Promise<Book[]>;
  /** 按来源与详情页地址查找在线书籍，用于加入书架去重 */
  getByOrigin(sourceId: string, originUrl: string): Promise<Book | null>;
  /** 按来源地址查 RSS 转书籍（sourceId 为空） */
  getByOriginUrl(originUrl: string): Promise<Book | null>;
  /** 订阅源地址变更后，把 RSS 转书籍的绑定迁到新地址，返回更新条数 */
  renameRssOriginUrl(oldOriginUrl: string, nextOriginUrl: string): Promise<number>;
  /** 书源重新搜索到新书址后回写来源地址，不动目录与阅读进度 */
  updateOriginUrl(bookId: string, originUrl: string, updatedAt: number): Promise<void>;
  save(book: Book): Promise<void>;
  /** 目录同步后更新章节数量与最新章节，不整条读改写 */
  updateCatalogInfo(bookId: string, info: BookCatalogInfo): Promise<void>;
  /** 替换本地书文件：更新来源文件与目录统计，保留书名、作者、封面、分组与状态 */
  updateLocalSource(bookId: string, patch: BookLocalSourcePatch, updatedAt: number): Promise<void>;
  /** 清除更新提示：读到最新章节或用户确认后调用 */
  clearNewChapterCount(bookId: string): Promise<void>;
  /** 只更新收藏标记 */
  updateFavorite(bookId: string, favorite: boolean): Promise<void>;
  /** 更新书名、作者、封面与简介，不触碰目录与阅读进度 */
  updateInfo(bookId: string, info: BookInfoPatch, updatedAt: number): Promise<void>;
  /** 只更新阅读状态，不改变最近阅读时间 */
  updateStatus(bookId: string, status: BookStatus, updatedAt: number): Promise<void>;
  /** 批量把书籍移动到分组，groupId 传 null 表示移回未分组 */
  updateGroup(bookIds: string[], groupId: string | null, updatedAt: number): Promise<number>;
  /** 记录一次阅读：更新最近阅读时间，未读的书标记为在读 */
  touchRead(bookId: string, at: number): Promise<void>;
  remove(id: string): Promise<void>;
  count(): Promise<number>;
}

/** 书源列表排序方式：weight 为手工自定义顺序，其余按元数据（无值排最后） */
export type BookSourceSortKey = 'weight' | 'respondTime' | 'lastUpdateTime';
export type BookSourceSortDirection = 'asc' | 'desc';

export interface BookSourceQuery {
  keyword?: string;
  enabledOnly?: boolean;
  /** undefined 表示不过滤；null 表示未分组 */
  groupId?: string | null;
  /** 排序方式，默认 weight；方向未传时按该排序方式的产品默认方向处理 */
  sort?: BookSourceSortKey;
  /** 排序方向：响应时间默认升序，其余默认降序 */
  sortDirection?: BookSourceSortDirection;
  limit?: number;
}

/** 书源选择列表用的轻量投影：不含 raw_config，避免大批量列表把规则全文读进内存 */
export interface BookSourceOption {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
}

export interface BookSourceRepository {
  list(query?: BookSourceQuery): Promise<BookSource[]>;
  /** 只查 id/name/url/enabled，供批量选择列表使用 */
  listOptions(query?: BookSourceQuery): Promise<BookSourceOption[]>;
  getById(id: string): Promise<BookSource | null>;
  /** 按 Legado 书源地址查询，用于导入去重 */
  getByUrl(url: string): Promise<BookSource | null>;
  save(source: BookSource): Promise<void>;
  /** 只更新启用开关，避免整条读改写 */
  updateEnabled(id: string, enabled: boolean, updatedAt: number): Promise<void>;
  remove(id: string): Promise<void>;
  count(): Promise<number>;
  countEnabled(): Promise<number>;
  listGroups(): Promise<BookSourceGroup[]>;
  getGroupByName(name: string): Promise<BookSourceGroup | null>;
  saveGroup(group: BookSourceGroup): Promise<void>;
}

export interface SettingsRepository {
  get(key: string): Promise<string | null>;
  getAll(): Promise<AppSetting[]>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface ReadingProgressRepository {
  get(bookId: string): Promise<ReadingProgress | null>;
  save(progress: ReadingProgress): Promise<void>;
  remove(bookId: string): Promise<void>;
}

/** 阅读历史页展示的一行：每本书最近一条记录 + 书籍信息 */
export interface ReadingHistoryEntry {
  id: string;
  bookId: string;
  chapterId: string | null;
  chapterTitle: string | null;
  readAt: number;
  durationSeconds: number;
  bookTitle: string;
  bookAuthor: string | null;
  bookCoverUrl: string | null;
  bookFormat: Book['format'];
  totalChapters: number;
}

export interface ReadingHistoryRecordInput {
  bookId: string;
  chapterId: string | null;
  chapterTitle: string | null;
  readAt: number;
  /** 本次新增的前台阅读秒数 */
  durationSeconds: number;
}

export interface ReadingHistoryRepository {
  /** 按最近阅读时间倒序，每本书只返回最近一条 */
  list(limit?: number): Promise<ReadingHistoryEntry[]>;
  /** 每本书只保留一条：更新最近章节与阅读时间，并累加阅读时长 */
  record(input: ReadingHistoryRecordInput): Promise<void>;
  /** 删除某本书的阅读历史 */
  removeByBook(bookId: string): Promise<void>;
  clear(): Promise<void>;
}

/** 跨书书签列表的一行：书签本身 + 书籍与章节信息 */
export interface BookmarkWithBook extends Bookmark {
  bookTitle: string;
  bookAuthor: string | null;
  bookCoverUrl: string | null;
  chapterTitle: string | null;
}

export interface BookmarkRepository {
  /** 按章节顺序返回一本书的全部书签 */
  listByBook(bookId: string): Promise<Bookmark[]>;
  /** 返回全部书籍的书签，按创建时间倒序 */
  listAll(): Promise<BookmarkWithBook[]>;
  save(bookmark: Bookmark): Promise<void>;
  remove(id: string): Promise<void>;
  countByBook(bookId: string): Promise<number>;
}

export interface ChapterHighlightWithBook extends ChapterHighlight {
  bookTitle: string;
  bookAuthor: string | null;
  bookCoverUrl: string | null;
  chapterTitle: string | null;
}

export interface ChapterHighlightRepository {
  /** 返回一章的全部划线，按段落与字符顺序排列 */
  listByChapter(chapterId: string): Promise<ChapterHighlight[]>;
  /** 返回一本书的全部划线，按章节顺序排列 */
  listByBook(bookId: string): Promise<ChapterHighlight[]>;
  /** 返回全部书籍的划线，按创建时间倒序 */
  listAll(): Promise<ChapterHighlightWithBook[]>;
  save(highlight: ChapterHighlight): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface BookGroupRepository {
  list(): Promise<BookGroup[]>;
  getById(id: string): Promise<BookGroup | null>;
  save(group: BookGroup): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface BookCatalogInfo {
  totalChapters: number;
  latestChapterTitle: string | null;
  /** 最近一次检查更新新增的章节数，无新增时传 0 */
  newChapterCount: number;
  /** 传 null 时保留原有字数 */
  wordCount: number | null;
  /** 以下为刷新书籍信息时的详情字段，传 null/不传时保留原值 */
  title?: string | null;
  author?: string | null;
  coverUrl?: string | null;
  intro?: string | null;
  /** 书籍类型位掩码（来源书源或 JS 源详情返回），传 null/不传时保留原值 */
  sourceType?: number | null;
  /** 书源详情解析的分类标签（逗号拼接），传 null/不传时保留原值 */
  kind?: string | null;
  /** 书源详情解析的目录页地址，传 null/不传时保留原值 */
  tocUrl?: string | null;
}

/** 替换本地书文件后更新的技术字段，保留书名、作者、封面、分组与状态 */
export interface BookLocalSourcePatch {
  format: Book['format'];
  localPath: string;
  totalChapters: number;
  latestChapterTitle: string | null;
  newChapterCount: number;
  wordCount: number | null;
}

export interface ChapterInput {
  tocLevel?: number;
  tocHeadings?: string[];
  title: string;
  /** 正文内容；在线书籍只写目录时传 null */
  content: string | null;
  /** 在线章节地址，本地书籍为 null */
  url?: string | null;
  /** 书源目录里的分卷名 */
  volume?: string | null;
  /** 书源目录给出的更新时间文本 */
  chapterUpdatedAt?: string | null;
  /** 章节图标地址（JS 源章节对象 imgUrl）；缺省不写入 */
  imgUrl?: string | null;
  /** 音频章节真实播放地址（JS 源章节对象 resourceUrl） */
  resourceUrl?: string | null;
  /** 章节变量表 JSON（JS 源章节对象 variable） */
  variables?: string | null;
  /** JS 源章节起始位置（BookChapter.start） */
  start?: number | null;
  /** JS 源章节结束位置（BookChapter.end） */
  end?: number | null;
}

export interface ChapterCatalogMeta {
  /** 按章节地址匹配已有章节 */
  url: string;
  volume: string | null;
  chapterUpdatedAt: string | null;
  /** 目录格式化后的标题；null 表示本次不更新标题 */
  title?: string | null;
  /** 音频章节播放地址；undefined 表示本次不回填，null 表示清空 */
  resourceUrl?: string | null;
  /** JS 源章节起始位置；undefined 表示本次不回填，null 表示清空 */
  start?: number | null;
  /** JS 源章节结束位置；undefined 表示本次不回填，null 表示清空 */
  end?: number | null;
}

export interface ChapterContentState {
  content: string;
  themeFingerprint: string | null;
  /** 是否由读者手动编辑，刷新章节时不覆盖 */
  editedByUser: boolean;
}

/** 章节级扩展字段补丁：只写入显式传入的字段，空串按无值（null）处理 */
export interface ChapterExtrasPatch {
  /** 章节变量表 JSON（不含单独的 lyric / danmaku 键） */
  variables?: string | null;
  /** 音频章节歌词文本 */
  lyric?: string | null;
  /** 视频章节弹幕文本 */
  danmaku?: string | null;
  /** 章节图标地址 */
  imgUrl?: string | null;
}

/** 仅在本次正文写入成功时一并提交的章节字段。 */
export interface ChapterContentPatch extends ChapterExtrasPatch {
  title?: string;
  /** undefined 保留原图标，null 表示标题规则成功返回了纯文本。 */
  reviewImg?: string | null;
}

export interface SaveChapterContentOptions {
  editedByUser?: boolean;
  overwriteEdited?: boolean;
  themeFingerprint?: string;
  /** 目录重建可能复用章节 ID，在线请求写回时核对原地址。 */
  expectedUrl?: string;
  chapterPatch?: ChapterContentPatch;
  /** 等待写事务时，原请求或配色可能已经失效。 */
  isCurrent?: () => boolean;
}

export interface ChapterRepository {
  /** 提供配色时只把同色缓存及手改正文标为已缓存。 */
  listByBook(bookId: string, themeFingerprint?: string): Promise<Chapter[]>;
  countByBook(bookId: string): Promise<number>;
  /** 读取章节正文缓存，未缓存时返回 null */
  getContent(chapterId: string): Promise<string | null>;
  /** 读取章节正文缓存及手动编辑标记，未缓存时返回 null */
  getContentState(chapterId: string): Promise<ChapterContentState | null>;
  /** 整体替换一本书的章节与正文缓存，返回写入的章节数；默认在标题与地址一致时保留手改正文 */
  replaceChapters(
    bookId: string,
    chapters: readonly ChapterInput[],
    options?: { preserveEdited?: boolean },
  ): Promise<number>;
  /** 在现有目录末尾追加章节（保留已有正文缓存），返回新增章节数 */
  appendChapters(bookId: string, chapters: readonly ChapterInput[]): Promise<number>;
  /** 按章节地址回填分卷、更新时间与目录标题，返回更新的章节数 */
  updateCatalogMeta(bookId: string, metas: readonly ChapterCatalogMeta[]): Promise<number>;
  /** 更新单章标题（正文规则 ruleContent.title 解析出标题时使用） */
  updateTitle(chapterId: string, title: string): Promise<void>;
  /** 更新单章插图（chapter.putImgUrl，null 表示清空） */
  updateImgUrl(chapterId: string, imgUrl: string | null): Promise<void>;
  /** 按需更新章节级扩展字段（变量表、歌词、弹幕、图标），未传的字段保持原值 */
  updateChapterExtras(chapterId: string, patch: ChapterExtrasPatch): Promise<void>;
  /** 清除一本书的正文缓存（保留手动编辑的章节），返回清除的章节数 */
  clearContents(bookId: string): Promise<number>;
  /** 统计一本书中手动编辑过的正文条数 */
  countEditedContents(bookId: string): Promise<number>;
  /** 写入正文并标记已缓存。请求失效或已有受保护的手改正文时返回 false。 */
  saveContent(
    chapterId: string,
    content: string,
    options?: SaveChapterContentOptions,
  ): Promise<boolean>;
}

export interface SourceDebugLogRepository {
  append(log: SourceDebugLog): Promise<void>;
  /** 按时间倒序读取某个书源的日志 */
  listBySource(sourceId: string, limit?: number): Promise<SourceDebugLog[]>;
  clear(sourceId: string): Promise<void>;
}

export interface Repositories {
  books: BookRepository;
  chapters: ChapterRepository;
  groups: BookGroupRepository;
  sources: BookSourceRepository;
  settings: SettingsRepository;
  progress: ReadingProgressRepository;
  history: ReadingHistoryRepository;
  bookmarks: BookmarkRepository;
  highlights: ChapterHighlightRepository;
  sourceLogs: SourceDebugLogRepository;
}

export type RepositoryFactory<T> = (db: SqlDatabase) => T;
