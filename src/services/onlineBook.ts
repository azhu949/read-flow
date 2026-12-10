import { createRepositories, getDatabase } from '@/database';
import type { Book } from '@/domain';
import { requestText } from '@/engine/network/client';
import { parseContent, type SourceChapter } from '@/engine/source/legadoBook';
import { readLegadoSourceConfig } from '@/engine/source/legadoConfig';
import { loadBookSource } from '@/services/bookSources';
import { loadSourceCatalog } from '@/services/sourcePreview';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';

/**
 * 在线书籍。
 *
 * 加入书架时只保存书籍信息与章节目录（含章节地址），
 * 正文在阅读器打开章节时按需请求并写入本地缓存。
 */

export interface AddOnlineBookInput {
  sourceId: string;
  bookUrl: string;
  /** 详情解析失败时的备用书名 */
  title: string;
}

export interface AddOnlineBookResult {
  bookId: string;
  chapterCount: number;
  existed: boolean;
}

function parseWordCount(value: string | null): number | null {
  if (!value) {
    return null;
  }

  const match = /([\d.]+)\s*(万|千)?/.exec(value.replace(/,/g, ''));
  const number = match?.[1] ? Number.parseFloat(match[1]) : NaN;

  if (!Number.isFinite(number)) {
    return null;
  }

  const unit = match?.[2];

  if (unit === '万') {
    return Math.round(number * 10000);
  }

  if (unit === '千') {
    return Math.round(number * 1000);
  }

  return Math.round(number);
}

export async function addOnlineBook(input: AddOnlineBookInput): Promise<AddOnlineBookResult> {
  if (!input.sourceId || !input.bookUrl) {
    throw new AppError('VALIDATION_FAILED', '缺少书源或书籍地址');
  }

  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const existing = await repositories.books.getByOrigin(input.sourceId, input.bookUrl);

    if (existing) {
      return {
        bookId: existing.id,
        chapterCount: existing.totalChapters,
        existed: true,
      };
    }

    const catalog = await loadSourceCatalog(input.sourceId, input.bookUrl);
    const now = Date.now();
    const bookId = createId('book');
    const lastChapter =
      catalog.detail.lastChapter ?? catalog.chapters[catalog.chapters.length - 1]?.name ?? null;

    const book: Book = {
      id: bookId,
      title: catalog.detail.name ?? input.title,
      author: catalog.detail.author,
      coverUrl: catalog.detail.coverUrl,
      intro: catalog.detail.intro,
      sourceId: input.sourceId,
      groupId: null,
      localPath: null,
      originUrl: input.bookUrl,
      format: 'online',
      status: 'unread',
      totalChapters: catalog.chapters.length,
      latestChapterTitle: lastChapter,
      wordCount: parseWordCount(catalog.detail.wordCount),
      isFavorite: false,
      createdAt: now,
      updatedAt: now,
      lastReadAt: null,
    };

    await repositories.books.save(book);
    const chapterCount = await repositories.chapters.replaceChapters(
      bookId,
      catalog.chapters.map((chapter) => ({
        title: chapter.name,
        content: null,
        url: chapter.url,
      })),
    );

    return { bookId, chapterCount, existed: false };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `加入书架失败：${getErrorMessage(error)}`);
  }
}

export interface RefreshOnlineBookResult {
  /** 本次新增的章节数 */
  addedCount: number;
  totalChapters: number;
  latestChapterTitle: string | null;
  book: Book;
}

/**
 * 检查在线书籍更新。
 *
 * 重新抓取详情与目录，只追加目录中尚未出现的章节，
 * 已有章节（含正文缓存、书签与阅读进度）保持不变。
 */
export async function refreshOnlineBook(bookId: string): Promise<RefreshOnlineBookResult> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const book = await repositories.books.getById(bookId);

    if (!book) {
      throw new AppError('NOT_FOUND', '书籍不存在或已被删除');
    }

    if (book.format !== 'online' || !book.sourceId || !book.originUrl) {
      throw new AppError('VALIDATION_FAILED', '只有在线书籍支持检查更新');
    }

    const catalog = await loadSourceCatalog(book.sourceId, book.originUrl);

    if (catalog.chapters.length === 0) {
      throw new AppError('UNKNOWN', '目录解析结果为空，请检查书源的目录规则');
    }

    const existing = await repositories.chapters.listByBook(bookId);
    const knownUrls = new Set(
      existing.map((chapter) => chapter.url).filter((url): url is string => Boolean(url)),
    );
    const pending: SourceChapter[] = [];

    for (const chapter of catalog.chapters) {
      if (!chapter.url || knownUrls.has(chapter.url)) {
        continue;
      }

      knownUrls.add(chapter.url);
      pending.push(chapter);
    }

    const addedCount = await repositories.chapters.appendChapters(
      bookId,
      pending.map((chapter) => ({ title: chapter.name, content: null, url: chapter.url })),
    );

    const totalChapters = existing.length + addedCount;
    const latestChapterTitle =
      catalog.detail.lastChapter ??
      catalog.chapters[catalog.chapters.length - 1]?.name ??
      book.latestChapterTitle;
    const wordCount = parseWordCount(catalog.detail.wordCount);

    if (
      addedCount > 0 ||
      totalChapters !== book.totalChapters ||
      latestChapterTitle !== book.latestChapterTitle ||
      (wordCount !== null && wordCount !== book.wordCount)
    ) {
      await repositories.books.updateCatalogInfo(bookId, {
        totalChapters,
        latestChapterTitle,
        wordCount,
      });
    }

    return {
      addedCount,
      totalChapters,
      latestChapterTitle,
      book: { ...book, totalChapters, latestChapterTitle, wordCount: wordCount ?? book.wordCount },
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `检查更新失败：${getErrorMessage(error)}`);
  }
}

/** 按书源规则请求单章正文 */
export async function fetchOnlineChapter(sourceId: string, chapterUrl: string): Promise<string> {
  const { source } = await loadBookSource(sourceId);
  const config = readLegadoSourceConfig(source.rawConfig);
  const response = await requestText(chapterUrl, { headers: config.header });

  return parseContent(response.text, config, response.url);
}
