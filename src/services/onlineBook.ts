import { createRepositories, getDatabase } from '@/database';
import type { Book } from '@/domain';
import { requestSourceContent } from '@/engine/legado-js/transport';
import { parseContent, type SourceChapter } from '@/engine/source/legadoBook';
import { scriptValueToText } from '@/engine/rule/script';
import { loadSourceCatalog } from '@/services/sourcePreview';
import { createRuleRunner, loadSourceRuntime, runSourceScript } from '@/services/sourceScript';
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
    // 分卷标题只用于目录分组，不能写进章节目录，否则阅读器会把它当成正文
    const chapters = catalog.chapters.filter((chapter) => !chapter.isVolume);
    const now = Date.now();
    const bookId = createId('book');
    const lastChapter =
      catalog.detail.lastChapter ?? chapters[chapters.length - 1]?.name ?? null;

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
      totalChapters: chapters.length,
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
      chapters.map((chapter) => ({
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
    const chapters = catalog.chapters.filter((chapter) => !chapter.isVolume);

    if (chapters.length === 0) {
      throw new AppError('UNKNOWN', '目录解析结果为空，请检查书源的目录规则');
    }

    const existing = await repositories.chapters.listByBook(bookId);
    const knownUrls = new Set(
      existing.map((chapter) => chapter.url).filter((url): url is string => Boolean(url)),
    );
    const pending: SourceChapter[] = [];

    for (const chapter of chapters) {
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
      chapters[chapters.length - 1]?.name ??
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
  const runtime = await loadSourceRuntime(sourceId);
  const runner = createRuleRunner(runtime);
  const response = await requestSourceContent(chapterUrl, { headers: runtime.config.header });

  // 段评地址是相对路径，存储正文时就要拼成完整地址。书源当前线路由
  // jsLib 的 BaseUrl() 给出，正文规则本身就是基于它生成请求的。
  let baseUrl = response.url;

  try {
    const base = await runSourceScript(runtime, 'BaseUrl()', { persist: false });
    const origin = scriptValueToText(base.value).trim();

    if (/^https?:\/\//i.test(origin)) {
      baseUrl = origin;
    }
  } catch {
    // 取不到线路时保留原地址，不影响正文解析
  }

  return parseContent(response.text, runtime.config, baseUrl, { runner });
}

/** 查询这本书是否已经在书架中，返回书架里的书籍 id */
export async function findShelfBookId(sourceId: string, bookUrl: string): Promise<string | null> {
  if (!sourceId || !bookUrl) {
    return null;
  }

  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const book = await repositories.books.getByOrigin(sourceId, bookUrl);

    return book?.id ?? null;
  } catch {
    // 书架状态只影响按钮文案，查询失败时按未加入处理
    return null;
  }
}
