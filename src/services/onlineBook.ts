import { createRepositories, getDatabase } from '@/database';
import type { Book } from '@/domain';
import { requestText } from '@/engine/network/client';
import { parseContent } from '@/engine/source/legadoBook';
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

/** 按书源规则请求单章正文 */
export async function fetchOnlineChapter(sourceId: string, chapterUrl: string): Promise<string> {
  const { source } = await loadBookSource(sourceId);
  const config = readLegadoSourceConfig(source.rawConfig);
  const response = await requestText(chapterUrl, { headers: config.header });

  return parseContent(response.text, config, response.url);
}
