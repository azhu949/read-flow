import { createRepositories, getDatabase, type Repositories } from '@/database';
import type { Book, Bookmark, Chapter, ReadingProgress } from '@/domain';
import { fetchOnlineChapter } from '@/services/onlineBook';
import { resolveRssChapterBody } from '@/services/rss';
import { findRssSourceByUrl } from '@/services/rssSources';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';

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
  };
}

/** 读取单章正文：优先本地缓存，在线书籍未缓存时按需请求并写回 */
export interface LoadChapterInput {
  book: Book;
  chapter: Chapter;
  /** 跳过本地缓存重新向书源请求，仅对在线书籍有效 */
  forceRefresh?: boolean;
}

export async function loadChapterContent(input: LoadChapterInput): Promise<string | null> {
  try {
    const cached = await withRepositories((repositories) =>
      repositories.chapters.getContent(input.chapter.id),
    );

    if (cached !== null && !input.forceRefresh) {
      return cached;
    }

    // RSS 转书籍没有书源，正文按订阅源的 ruleContent 或 feed 条目抓取
    if (input.book.format === 'rss') {
      const source = await findRssSourceByUrl(input.book.originUrl ?? '');

      if (!source || !input.chapter.url) {
        return cached;
      }

      const result = await resolveRssChapterBody(source, input.chapter.url);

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

    const content = await fetchOnlineChapter(input.book.sourceId, input.chapter.url);

    await withRepositories((repositories) =>
      repositories.chapters.saveContent(input.chapter.id, content),
    );

    return content;
  } catch (error) {
    throw toAppError(error, 'UNKNOWN', `读取章节内容失败：${getErrorMessage(error)}`);
  }
}

export interface SaveProgressInput {
  bookId: string;
  chapterId: string;
  chapterIndex: number;
  totalChapters: number;
  /** 分页模式下的页码，滚动模式为 0 */
  paragraphIndex?: number;
}

/** 保存阅读进度，同时更新书籍的最近阅读时间 */
export async function saveReadingProgress(input: SaveProgressInput): Promise<void> {
  const now = Date.now();
  const percent =
    input.totalChapters > 0 ? Math.min(1, (input.chapterIndex + 1) / input.totalChapters) : 0;

  try {
    await withRepositories(async (repositories) => {
      await repositories.progress.save({
        bookId: input.bookId,
        chapterId: input.chapterId,
        chapterIndex: input.chapterIndex,
        paragraphIndex: input.paragraphIndex ?? 0,
        characterOffset: 0,
        percent,
        updatedAt: now,
      });

      await repositories.books.touchRead(input.bookId, now);

      // 读到最后一章即视为追平更新，清掉书架上的新章提示
      if (input.totalChapters > 0 && input.chapterIndex + 1 >= input.totalChapters) {
        await repositories.books.clearNewChapterCount(input.bookId);
      }
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '保存阅读进度失败');
  }
}
