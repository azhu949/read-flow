import {
  createRepositories,
  getDatabase,
  type ChapterExtrasPatch,
  type Repositories,
} from '@/database';
import type { LegadoChapterUpdate, LegadoJsAction } from '@/engine/legado-js/types';
import {
  normalizeScrollRatio,
  type Book,
  type Bookmark,
  type Chapter,
  type ReadingProgress,
} from '@/domain';
import { scheduleChapterCacheLimitCleanup } from '@/services/chapterCacheLimit';
import {
  parseChapterVariables,
  readChapterExtras,
  writeBackChapterExtras,
} from '@/services/chapterExtras';
import { fetchOnlineChapter } from '@/services/onlineBook';
import { resolveRssChapterBody } from '@/services/rss';
import { findRssSourceByUrl } from '@/services/rssSources';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';
import { logger } from '@/utils/logger';

/**
 * 阅读相关数据服务。
 *
 * 页面只通过这里读写书籍详情、章节正文与阅读进度，
 * 不直接接触 Repository 或 SQL。
 */

async function withRepositories<T>(task: (repositories: Repositories) => Promise<T>): Promise<T> {
  const db = await getDatabase();
  return task(createRepositories(db));
}

export interface BookDetailData {
  book: Book;
  chapters: Chapter[];
  progress: ReadingProgress | null;
  bookmarks: Bookmark[];
}

/** 书籍详情：基础信息 + 章节目录 + 上次阅读进度 + 书签 */
export async function loadBookDetail(bookId: string): Promise<BookDetailData> {
  try {
    return await withRepositories(async (repositories) => {
      const book = await repositories.books.getById(bookId);

      if (!book) {
        throw new AppError('NOT_FOUND', '书籍不存在或已被删除');
      }

      const [chapters, progress, bookmarks] = await Promise.all([
        repositories.chapters.listByBook(bookId),
        repositories.progress.get(bookId),
        repositories.bookmarks.listByBook(bookId),
      ]);

      return { book, chapters, progress, bookmarks };
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书籍详情失败');
  }
}

export interface ReaderSession extends BookDetailData {
  /** 打开阅读器时应定位到的章节序号 */
  initialChapterIndex: number;
  /** 分页模式下打开时定位到的页码 */
  initialParagraphIndex: number;
  /** 滚动模式下打开时定位到的滚动比例 */
  initialScrollRatio: number;
}

/** 阅读器启动数据：在书籍详情基础上补齐合法的起始章节 */
export async function loadReaderSession(bookId: string): Promise<ReaderSession> {
  const detail = await loadBookDetail(bookId);
  const lastIndex = Math.max(detail.chapters.length - 1, 0);
  const savedIndex = detail.progress?.chapterIndex ?? 0;

  return {
    ...detail,
    initialChapterIndex: Math.min(Math.max(savedIndex, 0), lastIndex),
    initialParagraphIndex: detail.progress?.paragraphIndex ?? 0,
    initialScrollRatio: detail.progress?.scrollRatio ?? 0,
  };
}

/** 读取单章正文：优先本地缓存，在线书籍未缓存时按需请求并写回 */
export interface LoadChapterInput {
  book: Book;
  chapter: Chapter;
  /** 跳过本地缓存重新向书源请求，仅对在线书籍有效 */
  forceRefresh?: boolean;
  /** 正文规则 ruleContent.title 修正章节标题后回调（数据库已同步） */
  onChapterTitle?: (title: string) => void;
  /** 正文规则 ruleContent.title 拆出章节图标地址后回调（数据库已同步） */
  onChapterImgUrl?: (imgUrl: string) => void;
  /** 缺口 72：正文脚本触发的宿主动作（updateChapter / refresh* / openVideoPlayer） */
  onSourceAction?: (action: LegadoJsAction) => void;
}

export async function loadChapterContent(input: LoadChapterInput): Promise<string | null> {
  try {
    const record = await withRepositories((repositories) =>
      repositories.chapters.getContentState(input.chapter.id),
    );
    const cached = record?.content ?? null;

    // 手动编辑过的章节即使强制刷新也保留手改内容，需要先恢复原文
    if (cached !== null && (!input.forceRefresh || record?.editedByUser)) {
      return cached;
    }

    // RSS 转书籍没有书源，正文按订阅源的 ruleContent 或 feed 条目抓取
    if (input.book.format === 'rss') {
      const source = await findRssSourceByUrl(input.book.originUrl ?? '');

      if (!source || !input.chapter.url) {
        return cached;
      }

      const result = await resolveRssChapterBody(source, input.chapter.url, {
        title: input.chapter.title,
        pubDate: input.chapter.chapterUpdatedAt,
      });

      if (!result.text) {
        return cached;
      }

      // 摘要只用于当前显示：不写入章节缓存，也不覆盖已经缓存的全文
      if (result.kind === 'summary') {
        return cached ?? result.text;
      }

      await withRepositories((repositories) =>
        repositories.chapters.saveContent(input.chapter.id, result.text),
      );

      return result.text;
    }

    if (input.book.format !== 'online' || !input.book.sourceId || !input.chapter.url) {
      return cached;
    }

    const fetched = await fetchOnlineChapter(input.book.sourceId, input.chapter.url, {
      book: input.book,
      chapter: input.chapter,
      onSourceAction: input.onSourceAction,
    });

    // 文本书源未配置正文规则时回落的是章节地址，不写入正文缓存，避免把 URL 当成正文缓存；
    // 空正文同样不落缓存，避免章节永久显示空白
    if (!fetched.contentFromEmptyRule && fetched.content.trim()) {
      // 先写正文缓存再修正标题：标题回调会更新会话并可能触发布局重算，
      // 提前落缓存保证重入时直接命中，不再重复请求书源
      await withRepositories((repositories) =>
        repositories.chapters.saveContent(input.chapter.id, fetched.content),
      );

      scheduleChapterCacheLimitCleanup({ protectChapterIds: [input.chapter.id] });
    }

    if (fetched.title && fetched.title !== input.chapter.title) {
      await withRepositories((repositories) =>
        repositories.chapters.updateTitle(input.chapter.id, fetched.title ?? ''),
      );
      input.onChapterTitle?.(fetched.title);
    }

    // 图标地址只在解析到非空值时写回，未命中时保留章节原有图标
    const nextImgUrl = fetched.imgUrl?.trim() ?? '';

    if (nextImgUrl && nextImgUrl !== (input.chapter.imgUrl ?? '')) {
      await withRepositories((repositories) =>
        repositories.chapters.updateImgUrl(input.chapter.id, nextImgUrl),
      );
      input.onChapterImgUrl?.(nextImgUrl);
    }

    // 章节变量、歌词与弹幕只在非空且与旧值不同时写回，空值不覆盖旧值
    await withRepositories((repositories) =>
      writeBackChapterExtras(
        repositories.chapters,
        input.chapter.id,
        readChapterExtras(input.chapter),
        fetched,
      ),
    );

    return fetched.content;
  } catch (error) {
    throw toAppError(error, 'UNKNOWN', `读取章节内容失败：${getErrorMessage(error)}`);
  }
}

/** 章节更新动作实际落库的字段，供阅读页同步内存会话 */
export interface AppliedSourceChapterUpdate {
  title?: string;
  imgUrl?: string | null;
  variables?: string | null;
  lyric?: string | null;
  danmaku?: string | null;
}

/**
 * 缺口 72：把正文/目录脚本 produce 的 updateChapter 快照写入章节表。
 *
 * 对齐 Legado chapter.update() / putImgUrl()：空值不覆盖旧值；
 * 章节变量表里单独成列的 lyric / danmaku 会拆出来写入对应列。
 */
export async function applySourceChapterUpdate(
  chapterId: string,
  update: LegadoChapterUpdate,
): Promise<AppliedSourceChapterUpdate> {
  if (!chapterId) {
    return {};
  }

  try {
    return await withRepositories(async (repositories) => {
      const applied: AppliedSourceChapterUpdate = {};
      const title = update.title.trim();

      if (title) {
        await repositories.chapters.updateTitle(chapterId, title);
        applied.title = title;
      }

      const imgUrl = update.imgUrl?.trim() ?? '';

      if (imgUrl) {
        await repositories.chapters.updateImgUrl(chapterId, imgUrl);
        applied.imgUrl = imgUrl;
      }

      const parsedVariables = parseChapterVariables(update.variables);
      const lyricFromVariables =
        typeof parsedVariables.lyric === 'string' ? parsedVariables.lyric.trim() : '';
      const danmakuFromVariables =
        typeof parsedVariables.danmaku === 'string' ? parsedVariables.danmaku.trim() : '';

      delete parsedVariables.lyric;
      delete parsedVariables.danmaku;

      const variables =
        Object.keys(parsedVariables).length > 0 ? JSON.stringify(parsedVariables) : null;
      const lyric = update.lyric?.trim() || lyricFromVariables || null;
      const danmaku = update.danmaku?.trim() || danmakuFromVariables || null;
      const patch: ChapterExtrasPatch = {};

      if (variables) {
        patch.variables = variables;
        applied.variables = variables;
      }

      if (lyric) {
        patch.lyric = lyric;
        applied.lyric = lyric;
      }

      if (danmaku) {
        patch.danmaku = danmaku;
        applied.danmaku = danmaku;
      }

      if (Object.keys(patch).length > 0) {
        await repositories.chapters.updateChapterExtras(chapterId, patch);
      }

      return applied;
    });
  } catch (error) {
    logger.warn('[reader] 章节更新动作落库失败', {
      chapterId,
      error: getErrorMessage(error),
    });
    return {};
  }
}

export interface SaveProgressInput {
  bookId: string;
  chapterId: string;
  chapterIndex: number;
  totalChapters: number;
  /** 分页模式下的页码，滚动模式为 0 */
  paragraphIndex?: number;
  /** 滚动模式下的滚动比例 0-1，分页模式传 0 */
  scrollRatio?: number;
  /** 当前章节标题，写入阅读历史 */
  chapterTitle?: string | null;
  /** 本次新增的前台阅读秒数，累加到阅读历史时长 */
  readingSeconds?: number;
}

let readingProgressQueue: Promise<void> = Promise.resolve();

const SAVE_PROGRESS_MAX_RETRIES = 3;
const SAVE_PROGRESS_RETRY_DELAYS_MS = [100, 300, 800];

function isDatabaseBusyError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();

  return (
    message.includes('database is locked') ||
    message.includes('database table is locked') ||
    message.includes('sqlite_busy')
  );
}

function waitBeforeProgressRetry(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 保存阅读进度，同时更新最近阅读时间与阅读历史 */
export function saveReadingProgress(input: SaveProgressInput): Promise<void> {
  const task = readingProgressQueue.then(() => saveReadingProgressInternal(input));

  readingProgressQueue = task.then(
    () => undefined,
    () => undefined,
  );

  return task;
}

async function saveReadingProgressInternal(input: SaveProgressInput): Promise<void> {
  const now = Date.now();
  const percent =
    input.totalChapters > 0 ? Math.min(1, (input.chapterIndex + 1) / input.totalChapters) : 0;
  const scrollRatio = normalizeScrollRatio(input.scrollRatio);

  try {
    const db = await getDatabase();

    for (let attempt = 0; ; attempt += 1) {
      try {
        await db.withExclusiveTransactionAsync(async (tx) => {
          const repositories = createRepositories(tx);

          await repositories.progress.save({
            bookId: input.bookId,
            chapterId: input.chapterId,
            chapterIndex: input.chapterIndex,
            paragraphIndex: input.paragraphIndex ?? 0,
            characterOffset: 0,
            percent,
            scrollRatio,
            updatedAt: now,
          });

          await repositories.books.touchRead(input.bookId, now);

          // 每本书保留一条阅读历史：更新最近章节与时间，并累加本次前台阅读时长
          await repositories.history.record({
            bookId: input.bookId,
            chapterId: input.chapterId,
            chapterTitle: input.chapterTitle ?? null,
            readAt: now,
            durationSeconds: input.readingSeconds ?? 0,
          });

          // 读到最后一章即视为追平更新，清掉书架上的新章提示
          if (input.totalChapters > 0 && input.chapterIndex + 1 >= input.totalChapters) {
            await repositories.books.clearNewChapterCount(input.bookId);
          }
        });

        return;
      } catch (error) {
        if (attempt >= SAVE_PROGRESS_MAX_RETRIES || !isDatabaseBusyError(error)) {
          throw error;
        }

        await waitBeforeProgressRetry(SAVE_PROGRESS_RETRY_DELAYS_MS[attempt] ?? 800);
      }
    }
  } catch (error) {
    logger.error('保存阅读进度失败', { bookId: input.bookId, chapterId: input.chapterId }, error);
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '保存阅读进度失败');
  }
}
