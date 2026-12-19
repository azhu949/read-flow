import { createRepositories, getDatabase } from '@/database';
import type { Book, Chapter } from '@/domain';
import { requestSourceContent } from '@/engine/legado-js/transport';
import type { LegadoScriptValues } from '@/engine/legado-js/types';
import {
  createLegadoBookContext,
  createLegadoChapterContext,
  parseContent,
  type SourceChapter,
} from '@/engine/source/legadoBook';
import { resolveSourceHeaders } from '@/engine/source/legadoHeader';
import { scriptValueToText } from '@/engine/rule/script';
import { scheduleChapterCacheLimitCleanup } from '@/services/chapterCacheLimit';
import { loadSourceCatalog, type SourceCatalogPreview } from '@/services/sourcePreview';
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
  /** 调用方已解析好的详情与目录，传入后不再重复请求 */
  catalog?: SourceCatalogPreview;
}

export interface AddOnlineBookResult {
  bookId: string;
  chapterCount: number;
  existed: boolean;
}

export function parseWordCount(value: string | null): number | null {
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

/** 把书架里的在线书籍转成规则脚本里的 book 对象 */
export function buildOnlineBookContext(book: Book, chapter?: Chapter): Record<string, unknown> {
  return createLegadoBookContext({
    bookUrl: book.originUrl,
    name: book.title,
    author: book.author,
    coverUrl: book.coverUrl,
    intro: book.intro,
    latestChapterTitle: book.latestChapterTitle,
    totalChapterNum: book.totalChapters,
    wordCount: book.wordCount,
    durChapterIndex: chapter?.index,
    durChapterTitle: chapter?.title,
  });
}

/** 把书架章节转成规则脚本里的 chapter 对象 */
export function buildOnlineChapterContext(
  chapter: Chapter,
  book?: Book | null,
): Record<string, unknown> {
  return createLegadoChapterContext({
    url: chapter.url,
    title: chapter.title,
    baseUrl: book?.originUrl ?? '',
    bookUrl: book?.originUrl ?? '',
    index: chapter.index,
    tag: chapter.chapterUpdatedAt,
  });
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

    const catalog =
      input.catalog ??
      (await loadSourceCatalog(input.sourceId, input.bookUrl, {
        book: createLegadoBookContext({ bookUrl: input.bookUrl, name: input.title }),
      }));
    // 分卷标题只用于目录分组，不能写进章节目录，否则阅读器会把它当成正文
    const chapters = catalog.chapters.filter((chapter) => !chapter.isVolume);
    const now = Date.now();
    const bookId = createId('book');
    const lastChapter = catalog.detail.lastChapter ?? chapters[chapters.length - 1]?.name ?? null;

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
      newChapterCount: 0,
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
        volume: chapter.volume ?? null,
        chapterUpdatedAt: chapter.updateTime ?? null,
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
  /** 本次新增章节的 id，供自动下载新章使用 */
  addedChapterIds: string[];
  totalChapters: number;
  latestChapterTitle: string | null;
  book: Book;
}

const bookCatalogQueues = new Map<string, Promise<void>>();
const refreshingBooks = new Map<string, Promise<RefreshOnlineBookResult>>();

function enqueueBookCatalogTask<T>(bookId: string, task: () => Promise<T>): Promise<T> {
  const previous = bookCatalogQueues.get(bookId) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );

  bookCatalogQueues.set(bookId, tail);
  void tail.then(() => {
    if (bookCatalogQueues.get(bookId) === tail) {
      bookCatalogQueues.delete(bookId);
    }
  });

  return run;
}

/**
 * 检查在线书籍更新。
 *
 * 重新抓取详情与目录，只追加目录中尚未出现的章节，
 * 已有章节（含正文缓存、书签与阅读进度）保持不变。
 * 同一本书的并发检查会复用同一进行中任务。
 */
export function refreshOnlineBook(bookId: string): Promise<RefreshOnlineBookResult> {
  const existing = refreshingBooks.get(bookId);

  if (existing) {
    return existing;
  }

  const task = enqueueBookCatalogTask(bookId, () => runRefreshOnlineBook(bookId));
  refreshingBooks.set(bookId, task);

  void task.then(
    () => {
      if (refreshingBooks.get(bookId) === task) {
        refreshingBooks.delete(bookId);
      }
    },
    () => {
      if (refreshingBooks.get(bookId) === task) {
        refreshingBooks.delete(bookId);
      }
    },
  );

  return task;
}

async function runRefreshOnlineBook(bookId: string): Promise<RefreshOnlineBookResult> {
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

    const catalog = await loadSourceCatalog(book.sourceId, book.originUrl, {
      book: buildOnlineBookContext(book),
    });
    const chapters = catalog.chapters.filter((chapter) => !chapter.isVolume);

    if (chapters.length === 0) {
      throw new AppError('UNKNOWN', '目录解析结果为空，请检查书源的目录规则');
    }

    const existing = await repositories.chapters.listByBook(bookId);
    const existingIds = new Set(existing.map((chapter) => chapter.id));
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
      pending.map((chapter) => ({
        title: chapter.name,
        content: null,
        url: chapter.url,
        volume: chapter.volume ?? null,
        chapterUpdatedAt: chapter.updateTime ?? null,
      })),
    );

    let addedChapterIds: string[] = [];
    let totalChapters: number;

    if (addedCount > 0) {
      const newUrls = new Set(
        pending.map((chapter) => chapter.url).filter((url): url is string => Boolean(url)),
      );
      const nextChapters = await repositories.chapters.listByBook(bookId);
      addedChapterIds = nextChapters
        .filter(
          (chapter) =>
            !existingIds.has(chapter.id) &&
            Boolean(chapter.url) &&
            newUrls.has(chapter.url as string),
        )
        .map((chapter) => chapter.id);
      totalChapters = nextChapters.length;
    } else {
      totalChapters = await repositories.chapters.countByBook(bookId);
    }
    const latestChapterTitle =
      catalog.detail.lastChapter ?? chapters[chapters.length - 1]?.name ?? book.latestChapterTitle;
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
        // 没有新章时保留原有提示，直到用户读到最后一章
        newChapterCount: addedCount > 0 ? addedCount : book.newChapterCount,
        wordCount,
      });
    }

    return {
      addedCount,
      addedChapterIds,
      totalChapters,
      latestChapterTitle,
      book: {
        ...book,
        totalChapters,
        latestChapterTitle,
        newChapterCount: addedCount > 0 ? addedCount : book.newChapterCount,
        wordCount: wordCount ?? book.wordCount,
      },
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `检查更新失败：${getErrorMessage(error)}`);
  }
}

export interface RefreshOnlineCatalogResult {
  /** 回填了分卷或更新时间的章节数 */
  updatedCount: number;
  /** 新追加的章节数 */
  addedCount: number;
  totalChapters: number;
}

const refreshingCatalogs = new Map<string, Promise<RefreshOnlineCatalogResult>>();

/**
 * 重新抓取目录，回填分卷与更新时间。
 *
 * 与 refreshOnlineBook 只追加新章不同，这里会按章节地址匹配已有章节，
 * 把书源目录里的分卷名与更新时间补写进本地目录；
 * 正文缓存、阅读进度与书签都不受影响。
 * 同一本书的并发检查会复用同一进行中任务。
 */
export function refreshOnlineCatalog(bookId: string): Promise<RefreshOnlineCatalogResult> {
  const existing = refreshingCatalogs.get(bookId);

  if (existing) {
    return existing;
  }

  const task = enqueueBookCatalogTask(bookId, () => runRefreshOnlineCatalog(bookId));
  refreshingCatalogs.set(bookId, task);

  void task.then(
    () => {
      if (refreshingCatalogs.get(bookId) === task) {
        refreshingCatalogs.delete(bookId);
      }
    },
    () => {
      if (refreshingCatalogs.get(bookId) === task) {
        refreshingCatalogs.delete(bookId);
      }
    },
  );

  return task;
}

async function runRefreshOnlineCatalog(bookId: string): Promise<RefreshOnlineCatalogResult> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const book = await repositories.books.getById(bookId);

    if (!book) {
      throw new AppError('NOT_FOUND', '书籍不存在或已被删除');
    }

    if (book.format !== 'online' || !book.sourceId || !book.originUrl) {
      throw new AppError('VALIDATION_FAILED', '只有在线书籍支持重新抓取目录');
    }

    const catalog = await loadSourceCatalog(book.sourceId, book.originUrl, {
      book: buildOnlineBookContext(book),
    });
    const chapters = catalog.chapters.filter((chapter) => !chapter.isVolume);

    if (chapters.length === 0) {
      throw new AppError('UNKNOWN', '目录解析结果为空，请检查书源的目录规则');
    }

    const existing = await repositories.chapters.listByBook(bookId);
    const knownUrls = new Set(
      existing.map((chapter) => chapter.url).filter((url): url is string => Boolean(url)),
    );

    const metas = chapters
      .filter((chapter) => chapter.url && knownUrls.has(chapter.url))
      .filter((chapter) => Boolean(chapter.volume) || Boolean(chapter.updateTime))
      .map((chapter) => ({
        url: chapter.url,
        volume: chapter.volume ?? null,
        chapterUpdatedAt: chapter.updateTime ?? null,
      }));

    const updatedCount = await repositories.chapters.updateCatalogMeta(bookId, metas);

    const pending = chapters.filter((chapter) => chapter.url && !knownUrls.has(chapter.url));
    const addedCount = await repositories.chapters.appendChapters(
      bookId,
      pending.map((chapter) => ({
        title: chapter.name,
        content: null,
        url: chapter.url,
        volume: chapter.volume ?? null,
        chapterUpdatedAt: chapter.updateTime ?? null,
      })),
    );

    const totalChapters = await repositories.chapters.countByBook(bookId);
    const latestChapterTitle =
      catalog.detail.lastChapter ?? chapters[chapters.length - 1]?.name ?? book.latestChapterTitle;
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
        newChapterCount: addedCount > 0 ? addedCount : book.newChapterCount,
        wordCount,
      });
    }

    return { updatedCount, addedCount, totalChapters };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `重新抓取目录失败：${getErrorMessage(error)}`);
  }
}

export interface BookshelfUpdateSummary {
  /** 参与检查的在线书籍数 */
  checked: number;
  /** 发现新章节的书籍数 */
  updated: number;
  /** 新增章节总数 */
  addedChapters: number;
  /** 检查失败的书籍数 */
  failed: number;
}

export interface BookshelfBookUpdateInfo {
  bookId: string;
  addedCount: number;
  addedChapterIds: string[];
}

export interface CheckBookshelfUpdatesOptions {
  /** 每本书开始检查前回调，便于页面展示进度 */
  onProgress?: (done: number, total: number) => void;
  shouldCancel?: () => boolean;
  /** 只检查已读至最新章的在线书（用于启动自动更新） */
  onlyReadToLatest?: boolean;
  /** 单本发现新章后回调，用于后台自动下载新章正文 */
  onBookUpdated?: (info: BookshelfBookUpdateInfo) => void | Promise<void>;
}

/** 书架批量检查更新时相邻两本的间隔，避免集中请求触发站点反爬 */
const UPDATE_CHECK_INTERVAL_MS = 400;

/**
 * 书架批量检查更新。
 *
 * 逐本刷新在线书籍的详情与目录，只追加新章节；单本失败不中断整批，
 * 结果汇总供书架页提示使用。
 */
export async function checkBookshelfUpdates(
  options: CheckBookshelfUpdatesOptions = {},
): Promise<BookshelfUpdateSummary> {
  const summary: BookshelfUpdateSummary = {
    checked: 0,
    updated: 0,
    addedChapters: 0,
    failed: 0,
  };

  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    let books = (await repositories.books.list({ limit: 500 })).filter(
      (book) => book.format === 'online' && Boolean(book.sourceId) && Boolean(book.originUrl),
    );

    if (options.onlyReadToLatest) {
      const caughtUp: Book[] = [];

      for (const book of books) {
        const progress = await repositories.progress.get(book.id);

        if (progress && progress.chapterIndex >= Math.max(book.totalChapters, 1) - 1) {
          caughtUp.push(book);
        }
      }

      books = caughtUp;
    }

    for (let index = 0; index < books.length; index += 1) {
      if (options.shouldCancel?.()) {
        break;
      }

      if (index > 0) {
        await delay(UPDATE_CHECK_INTERVAL_MS);

        if (options.shouldCancel?.()) {
          break;
        }
      }

      options.onProgress?.(index, books.length);

      const book = books[index];

      if (!book) {
        continue;
      }

      summary.checked += 1;

      try {
        const result = await refreshOnlineBook(book.id);

        if (result.addedCount > 0) {
          summary.updated += 1;
          summary.addedChapters += result.addedCount;

          if (options.onBookUpdated) {
            try {
              await options.onBookUpdated({
                bookId: book.id,
                addedCount: result.addedCount,
                addedChapterIds: result.addedChapterIds,
              });
            } catch {
              // 自动下载失败不影响检查更新结果与后续书籍
            }
          }
        }
      } catch {
        summary.failed += 1;
      }
    }

    options.onProgress?.(summary.checked, books.length);

    return summary;
  } catch (error) {
    throw toAppError(error, 'UNKNOWN', `检查书架更新失败：${getErrorMessage(error)}`);
  }
}

export interface ClearOnlineBookContentResult {
  /** 清除的正文条数 */
  removedCount: number;
  /** 保留的手动编辑正文条数 */
  preservedCount: number;
}

/** 清除一本书的全部正文缓存，下次阅读时重新请求；手动编辑过的章节保留 */
export async function clearOnlineBookContent(
  bookId: string,
): Promise<ClearOnlineBookContentResult> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const book = await repositories.books.getById(bookId);

    if (!book) {
      throw new AppError('NOT_FOUND', '书籍不存在或已被删除');
    }

    if (book.format !== 'online') {
      throw new AppError('VALIDATION_FAILED', '只有在线书籍支持清除正文缓存');
    }

    const preservedCount = await repositories.chapters.countEditedContents(bookId);
    const removedCount = await repositories.chapters.clearContents(bookId);
    return { removedCount, preservedCount };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `清除缓存失败：${getErrorMessage(error)}`);
  }
}

export interface CacheBookContentOptions {
  /** 只缓存这些章节；省略时缓存全部未缓存章节 */
  chapterIds?: readonly string[];
  onProgress?: (done: number, total: number) => void;
  shouldCancel?: () => boolean;
}

export interface CacheBookContentResult {
  cached: number;
  failed: number;
  canceled: boolean;
  /** 请求失败的章节 id，用于避免自动缓存反复重试 */
  failedChapterIds: string[];
}

/** 同一时间只跑一个缓存任务，避免并发请求触发站点反爬 */
let cacheQueue: Promise<unknown> = Promise.resolve();

/** 相邻两章的请求间隔，降低触发站点反爬的概率 */
const CACHE_REQUEST_INTERVAL_MS = 500;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 批量缓存正文。
 *
 * 任务通过模块级队列串行执行，且相邻章节之间留有间隔，
 * 避免同时打满书源；单章失败只计数，不中断整批。
 * onProgress 每 5 章回调一次，长目录不会因为进度更新频繁重渲染。
 */
export async function cacheOnlineBookContent(
  bookId: string,
  options: CacheBookContentOptions = {},
): Promise<CacheBookContentResult> {
  const task = cacheQueue.then(() => runCacheOnlineBookContent(bookId, options));

  // 队列只关心上一个任务是否结束，失败不阻塞后续任务
  cacheQueue = task.then(
    () => undefined,
    () => undefined,
  );

  return task;
}

async function runCacheOnlineBookContent(
  bookId: string,
  options: CacheBookContentOptions,
): Promise<CacheBookContentResult> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const book = await repositories.books.getById(bookId);

    if (!book) {
      throw new AppError('NOT_FOUND', '书籍不存在或已被删除');
    }

    if (book.format !== 'online' || !book.sourceId) {
      throw new AppError('VALIDATION_FAILED', '只有在线书籍支持缓存正文');
    }

    const sourceId = book.sourceId;
    const chapters = await repositories.chapters.listByBook(bookId);
    const allowed = options.chapterIds ? new Set(options.chapterIds) : null;
    const requestedOrder = options.chapterIds
      ? new Map(options.chapterIds.map((id, order) => [id, order]))
      : null;
    const pending = chapters
      .filter(
        (chapter): chapter is Chapter & { url: string } =>
          Boolean(chapter.url) &&
          !chapter.isCached &&
          (allowed === null || allowed.has(chapter.id)),
      )
      .sort((left, right) => {
        if (!requestedOrder) {
          return 0;
        }

        return (
          (requestedOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
          (requestedOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER)
        );
      });

    if (pending.length === 0) {
      return { cached: 0, failed: 0, canceled: false, failedChapterIds: [] };
    }

    let cached = 0;
    let failed = 0;
    let canceled = false;
    const failedChapterIds: string[] = [];

    for (let index = 0; index < pending.length; index += 1) {
      if (options.shouldCancel?.()) {
        canceled = true;
        break;
      }

      const chapter = pending[index];

      if (!chapter) {
        continue;
      }

      if (index > 0) {
        await delay(CACHE_REQUEST_INTERVAL_MS);

        if (options.shouldCancel?.()) {
          canceled = true;
          break;
        }
      }

      if (index % 5 === 0) {
        options.onProgress?.(index, pending.length);
      }

      try {
        const nextChapter =
          chapters.find((item) => item.index === chapter.index + 1 && Boolean(item.url)) ??
          chapters.find((item) => item.index === 0 && Boolean(item.url));
        const content = await fetchOnlineChapter(sourceId, chapter.url, {
          book,
          chapter,
          nextChapterUrl: nextChapter?.url ?? '',
        });
        const state = await repositories.chapters.getContentState(chapter.id);

        // 抓取期间读者可能已手改本章，手改正文优先，跳过保存
        if (state?.editedByUser) {
          continue;
        }

        await repositories.chapters.saveContent(chapter.id, content);
        cached += 1;
      } catch {
        failed += 1;
        failedChapterIds.push(chapter.id);
      }
    }

    if (cached > 0) {
      scheduleChapterCacheLimitCleanup();
    }

    options.onProgress?.(cached + failed, pending.length);

    return { cached, failed, canceled, failedChapterIds };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `缓存正文失败：${getErrorMessage(error)}`);
  }
}

/** 按本地目录推算下一章地址：后一章，没有则回到第一章 */
async function resolveNextOnlineChapterUrl(bookId: string, chapter: Chapter): Promise<string> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const chapters = await repositories.chapters.listByBook(bookId);
    const next = chapters.find((item) => item.index === chapter.index + 1 && Boolean(item.url));

    if (next?.url) {
      return next.url;
    }

    const first = chapters.find((item) => item.index === 0 && Boolean(item.url));
    return first?.url ?? '';
  } catch {
    return '';
  }
}

export interface FetchOnlineChapterContext {
  book?: Book;
  chapter?: Chapter;
  /** 下一章地址；未传时按本地目录推算（后一章，没有则回到第一章） */
  nextChapterUrl?: string;
}

/** 按书源规则请求单章正文 */
export async function fetchOnlineChapter(
  sourceId: string,
  chapterUrl: string,
  context: FetchOnlineChapterContext = {},
): Promise<string> {
  const runtime = await loadSourceRuntime(sourceId);
  const runner = createRuleRunner(runtime);
  let nextChapterUrl = context.nextChapterUrl;

  if (nextChapterUrl === undefined && context.book && context.chapter) {
    nextChapterUrl = await resolveNextOnlineChapterUrl(context.book.id, context.chapter);
  }

  const bookContext = context.book
    ? buildOnlineBookContext(context.book, context.chapter)
    : undefined;
  const chapterContext = createLegadoChapterContext(
    { url: chapterUrl },
    context.chapter ? buildOnlineChapterContext(context.chapter, context.book) : {},
  );
  const values: LegadoScriptValues = {
    ...(bookContext ? { book: bookContext } : {}),
    chapter: chapterContext,
    nextChapterUrl: nextChapterUrl ?? '',
  };
  const headers = await resolveSourceHeaders(
    runtime.config.headerText,
    runtime.config.header,
    runner,
    {
      ...values,
      baseUrl: chapterUrl,
    },
  );
  const response = await requestSourceContent(chapterUrl, {
    headers,
    charset: runtime.config.charset ?? undefined,
    runScript: runner,
    scriptValues: { ...values, baseUrl: chapterUrl },
  });

  // 段评地址是相对路径，存储正文时就要拼成完整地址。书源当前线路由
  // jsLib 的 BaseUrl() 给出，正文规则本身基于它生成请求；该地址作为全章
  // 统一的内容 baseUrl，response.url 仅作为首页页地址用于分页解析。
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

  return parseContent(
    response.text,
    runtime.config,
    baseUrl,
    { runner, values },
    { firstPageUrl: response.url },
  );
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
