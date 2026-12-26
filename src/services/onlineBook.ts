import { createRepositories, getDatabase } from '@/database';
import type { Book, Chapter } from '@/domain';
import { hostOfUrl, jarCookieFor } from '@/engine/legado-js/interpreter';
import {
  captureChapterTheme,
  isCurrentChapterTheme,
  type ChapterTheme,
} from '@/engine/legado-js/readBookConfig';
import type { LegadoJsAction, LegadoScriptValues } from '@/engine/legado-js/types';
import {
  cacheDirectChapterImages,
  createLegadoBookContext,
  createLegadoChapterContext,
  finalizeBatchSourceContent,
  getContentWebViewOptions,
  parseContentResult,
  type ParsedSourceContent,
  type SourceBookDetail,
  type SourceChapter,
} from '@/engine/source/legadoBook';
import {
  getLegadoBookKind,
  isJsSource,
  legadoBookTypeOf,
  sourceUsesChapterTheme,
  validateLegadoBookType,
} from '@/engine/source/legadoConfig';
import { jsSourceBatchSize } from '@/engine/source/jsSource';
import {
  contentBatchSize,
  parseContentBatch,
  resolveBatchMediaBaseUrl,
  supportsContentBatch,
  type ContentBatchChapter,
} from '@/engine/source/legadoContentBatch';
import { resolveSourceHeaders } from '@/engine/source/legadoHeader';
import { getOrigin, resolveRuleUrl } from '@/engine/network/url';
import { scriptValueToText } from '@/engine/rule/script';
import { deleteBookCoverFile, materializeBookCover } from '@/services/bookCover';
import { scheduleChapterCacheLimitCleanup } from '@/services/chapterCacheLimit';
import { chapterScriptExtras, planChapterContentPatch } from '@/services/chapterExtras';
import { appendSourceDebugLog } from '@/services/sourceDebugLogs';
import { loadJsSourceMeta, runJsSourceContent, runJsSourceContentBatch } from '@/services/jsSource';
import { loadSourceCatalog, type SourceCatalogPreview } from '@/services/sourcePreview';
import {
  dispatchSourceCallback,
  notifySourceCallback,
  SOURCE_CALLBACK_EVENTS,
  type SourceCallbackResult,
} from '@/services/sourceCallback';
import {
  bindChapterTheme,
  createRuleRunner,
  flushSourceRuntime,
  isDuplicateLegadoAction,
  loadSourceRuntime,
  requestRuntimeSourceContent,
  runSourceScript,
  type SourceRuntime,
} from '@/services/sourceScript';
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
  type?: number;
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

/** 与章节仓储写入时一致的标题规范化，用于判断目录标题是否真的变了 */
function normalizeCatalogTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim();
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
export function buildOnlineBookContext(
  book: Book,
  chapter?: Chapter,
  fallbackBookType?: number,
): Record<string, unknown> {
  const storedType = validateLegadoBookType(book.sourceType);

  return createLegadoBookContext({
    bookUrl: book.originUrl,
    tocUrl: book.tocUrl ?? book.originUrl ?? null,
    name: book.title,
    author: book.author,
    kind: book.kind ?? null,
    coverUrl: book.coverUrl,
    intro: book.intro,
    latestChapterTitle: book.latestChapterTitle,
    totalChapterNum: book.totalChapters,
    wordCount: book.wordCount,
    durChapterIndex: chapter?.index,
    durChapterTitle: chapter?.title,
    type: storedType ?? fallbackBookType,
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
    ...chapterScriptExtras(chapter),
  });
}

interface RefreshedBookInfo {
  title: string;
  author: string | null;
  coverUrl: string | null;
  intro: string | null;
  changed: boolean;
}

/**
 * 刷新书籍信息时按详情解析结果补齐书名、作者、封面与简介。
 *
 * 刷新以 canReName = false 解析详情：字段上下文里的 name/author 已被本地值替换，
 * 因此比较与采用都必须用 parsedName/parsedAuthor 这两个书源解析原值。
 * 采用策略：本地为空时用书源值补齐，本地已有值保持不动（不覆盖用户编辑过的书名/作者）。
 */
function resolveRefreshedBookInfo(book: Book, detail: SourceBookDetail): RefreshedBookInfo {
  const parsedTitle = detail.parsedName?.trim() ?? '';
  const parsedAuthor = detail.parsedAuthor?.trim() ?? '';
  const title = parsedTitle && !book.title.trim() ? parsedTitle : book.title;
  const author = parsedAuthor && !book.author?.trim() ? parsedAuthor : book.author;
  const coverUrl = book.coverUrl?.trim() ? book.coverUrl : detail.coverUrl?.trim() || null;
  const intro = book.intro?.trim() ? book.intro : detail.intro?.trim() || null;

  return {
    title,
    author,
    coverUrl,
    intro,
    changed:
      title !== book.title ||
      author !== book.author ||
      coverUrl !== book.coverUrl ||
      intro !== book.intro,
  };
}

type RelocationDecision = 'unchanged' | 'overlapping' | 'relocated';

/** 换址判定的具体原因：只用于日志与提示措辞，不参与「是否追加」的决策 */
type RelocationReason =
  'overlap' | 'catalogEmpty' | 'catalogShrunk' | 'hostChanged' | 'urlSchemeChanged';

/** 换址判定结果：decision 决定是否追加，reason 用于日志与用户提示 */
export interface RelocationReport {
  decision: RelocationDecision;
  /** 本地已有章节里带地址的条数，作为目录规模的比较基准 */
  localCount: number;
  /** 新目录里带地址的章节数 */
  nextCount: number;
  /** 新书址与旧址的域名是否变化 */
  hostChanged: boolean;
  /** unchanged 时为 null */
  reason: RelocationReason | null;
}

/** 新目录章节数低于本地这个比例时，视为目录残缺而不是整站换址 */
const RELOCATION_MIN_RATIO = 0.5;

/**
 * 判定 reGetBook 结果是否属于整站换址。
 *
 * 新书址生效但新目录与本地已有章节没有任何地址交集时，说明整站换了域名或路径：
 * 此时既不能回写来源地址，也不能把新目录追加进来。
 *
 * 追加决策保持保守（零交集一律不追加），章节数比例与域名变化只用于给出可读的判定原因：
 * 目录规则临时失效、错误页或 isVolume 规则失效都会让新目录骤减，需要让用户看到
 * 「疑似目录残缺」而不是笼统的「已是最新」。
 */
function classifyRelocation(
  bookUrl: string | null,
  finalBookUrl: string | undefined,
  chapters: readonly SourceChapter[],
  existingUrls: ReadonlySet<string>,
): RelocationReport {
  const nextBookUrl = finalBookUrl?.trim() ?? '';
  const localCount = existingUrls.size;
  const nextCount = chapters.filter((chapter) => Boolean(chapter.url)).length;
  const origin = getOrigin(bookUrl ?? '');
  const nextOrigin = getOrigin(nextBookUrl);
  const hostChanged = Boolean(origin && nextOrigin && origin !== nextOrigin);

  if (!nextBookUrl || !bookUrl) {
    return { decision: 'unchanged', localCount, nextCount, hostChanged, reason: null };
  }

  const bookUrlChanged = nextBookUrl !== bookUrl;

  // 本地没有带地址的章节时无从比较交集：书址未变按正常更新处理
  if (localCount === 0 && !bookUrlChanged) {
    return { decision: 'unchanged', localCount, nextCount, hostChanged, reason: null };
  }

  // 书址不变也要判交集：章节地址规则变化时本地 URL 全部失效，
  // 整份新目录不能当作新章追加
  const overlapping = chapters.some((chapter) =>
    chapter.url ? existingUrls.has(chapter.url) : false,
  );

  if (overlapping) {
    if (!bookUrlChanged) {
      return { decision: 'unchanged', localCount, nextCount, hostChanged, reason: null };
    }

    return { decision: 'overlapping', localCount, nextCount, hostChanged, reason: 'overlap' };
  }

  return {
    decision: 'relocated',
    localCount,
    nextCount,
    hostChanged,
    reason:
      nextCount === 0
        ? 'catalogEmpty'
        : nextCount < localCount * RELOCATION_MIN_RATIO
          ? 'catalogShrunk'
          : hostChanged
            ? 'hostChanged'
            : 'urlSchemeChanged',
  };
}

/** 换址判定原因对应的日志说明，供书源调试日志直接展示 */
function describeRelocation(report: RelocationReport): string {
  return (
    formatRelocationNotice(report) ?? '书源重新搜索到新书址，章节地址整体迁移，未自动回写来源地址'
  );
}

/**
 * 换址判定原因对应的用户可读说明。
 *
 * 只在「本次因目录不可信而未追加」时返回文案，让用户知道不是「已是最新」，
 * 而是需要检查书源目录规则或换源；其余判定返回 null，由调用方沿用原有提示。
 */
export function formatRelocationNotice(report: RelocationReport | undefined): string | null {
  if (!report || report.decision !== 'relocated') {
    return null;
  }

  switch (report.reason) {
    case 'catalogEmpty':
      return '书源目录本次解析结果为空，可能是错误页或目录规则失效，目录未更新。';
    case 'catalogShrunk':
      return `书源目录本次仅解析到 ${report.nextCount} 章，明显少于本地 ${report.localCount} 章，疑似目录残缺，目录未更新。`;
    case 'hostChanged':
      return `书源搜索到的新书址域名已变化（新目录 ${report.nextCount} 章 / 本地 ${report.localCount} 章），章节地址整体迁移，目录未更新。`;
    case 'urlSchemeChanged':
      return `章节地址生成规则变化导致目录无交集（新目录 ${report.nextCount} 章 / 本地 ${report.localCount} 章），目录未更新。`;
    default:
      return null;
  }
}

/**
 * reGetBook 搜索到新书址后按判定结果计算应回写的 books.origin_url。
 *
 * 只有与本地章节仍有地址交集时才回写，避免把书源修复能力变成数据损坏；
 * 整站换址（relocated）不回写，只记一条带判定原因的告警日志。
 * 实际回写延后到章节与书籍信息写入成功之后，避免中途失败导致地址与目录错位。
 */
async function resolveRelocatedBookUrl(
  book: Book,
  finalBookUrl: string | undefined,
  report: RelocationReport,
): Promise<string | null> {
  if (report.decision === 'unchanged') {
    return book.originUrl;
  }

  if (report.decision === 'relocated') {
    await appendSourceDebugLog({
      sourceId: book.sourceId ?? null,
      level: 'warn',
      message: describeRelocation(report),
      detail: `${finalBookUrl?.trim() ?? ''}\n本地章节：${report.localCount}\n新目录章节：${report.nextCount}`,
    }).catch(() => undefined);

    return book.originUrl;
  }

  const nextBookUrl = finalBookUrl?.trim() ?? '';
  const currentOriginUrl = book.originUrl?.trim() ?? '';

  if (!nextBookUrl || nextBookUrl === currentOriginUrl) {
    return book.originUrl;
  }

  return nextBookUrl;
}

export async function addOnlineBook(input: AddOnlineBookInput): Promise<AddOnlineBookResult> {
  if (!input.sourceId || !input.bookUrl) {
    throw new AppError('VALIDATION_FAILED', '缺少书源或书籍地址');
  }

  // 调用方已经解析过目录时先拦截文件书源，省掉一次数据库查询
  if (input.catalog?.bookKind === 'file') {
    throw new AppError('RULE_UNSUPPORTED', '文件书源不支持加入书架，只能使用详情里的下载链接');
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
        // 不预置临时标题：详情页书名更准确，预置会让详情解析把它当成已有书名而不再覆盖
        book: createLegadoBookContext({ bookUrl: input.bookUrl, type: input.type }),
      }));
    // 文件书源（bookSourceType=3）只提供下载链接，没有章节目录；加入书架必然失败，
    // 这里提前拦截并给出语义明确的错误，避免落到“检查目录规则”的误导提示
    if (catalog.bookKind === 'file') {
      throw new AppError('RULE_UNSUPPORTED', '文件书源不支持加入书架，只能使用详情里的下载链接');
    }
    // 分卷标题只用于目录分组，不能写进章节目录，否则阅读器会把它当成正文
    const chapters = catalog.chapters.filter((chapter) => !chapter.isVolume);

    if (chapters.length === 0) {
      throw new AppError('VALIDATION_FAILED', '没有解析到章节目录，请检查书源的目录规则');
    }

    // reGetBook 可能把书址换成搜索到的新地址，入库时以最终地址为准；
    // 这本书若曾以新地址入库，入参地址查不到，必须再按最终地址查重一次，
    // 否则同一本书会在书架里出现两条
    const finalBookUrl = catalog.finalBookUrl?.trim() ?? '';

    if (finalBookUrl && finalBookUrl !== input.bookUrl) {
      const relocated = await repositories.books.getByOrigin(input.sourceId, finalBookUrl);

      if (relocated) {
        return {
          bookId: relocated.id,
          chapterCount: relocated.totalChapters,
          existed: true,
        };
      }
    }

    const now = Date.now();
    const bookId = createId('book');
    const originUrl = finalBookUrl || input.bookUrl;
    const coverUrl = await materializeBookCover(bookId, catalog.detail.coverUrl);
    const lastChapter = catalog.detail.lastChapter ?? chapters[chapters.length - 1]?.name ?? null;

    const book: Book = {
      id: bookId,
      // 详情页书名优先，解析不到时才退回调用方给的临时标题（搜索/书单结果常带网站后缀）
      title: catalog.detail.name?.trim() || input.title,
      author: catalog.detail.author?.trim() || null,
      coverUrl,
      intro: catalog.detail.intro,
      sourceId: input.sourceId,
      groupId: null,
      localPath: null,
      originUrl,
      sourceType: catalog.detail.type ?? null,
      kind: catalog.detail.kind ?? null,
      tocUrl: catalog.detail.tocUrl ?? null,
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
        imgUrl: chapter.imgUrl ?? null,
        resourceUrl: chapter.resourceUrl ?? null,
        variables: chapter.variable ?? null,
        start: chapter.start ?? null,
        end: chapter.end ?? null,
      })),
    );

    // 对齐 SourceCallBack.ADD_BOOK_SHELF：加入书架成功后派发 callBackJs
    notifySourceCallback({
      sourceId: input.sourceId,
      event: SOURCE_CALLBACK_EVENTS.addBookShelf,
      book,
    });

    return { bookId, chapterCount, existed: false };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `加入书架失败：${getErrorMessage(error)}`);
  }
}

export interface RefreshOnlineBookResult {
  /** 目录脚本动作只作为结果传递，由阅读页在刷新成功后处理。 */
  actions?: readonly LegadoJsAction[];
  /** 本次新增的章节数 */
  addedCount: number;
  /** 本次新增章节的 id，供自动下载新章使用 */
  addedChapterIds: string[];
  totalChapters: number;
  latestChapterTitle: string | null;
  book: Book;
  /** 换址判定结果；仅在 reGetBook 换址时给出，供调用方区分「确实没有新章」与「疑似目录异常未追加」 */
  relocation?: RelocationReport;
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
      canReName: false,
      collectActions: true,
      // 已有本地封面时刷新不会采用详情封面，跳过下载解密
      skipCoverDecode: Boolean(book.coverUrl?.trim()),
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

    // 先判定是否整站换址：整站换址时新目录的章节地址与本地完全没有交集，
    // 若照常计算 pending 会把整份新目录当成新章追加，书架里出现「旧目录+新目录」两份
    const report = classifyRelocation(book.originUrl, catalog.finalBookUrl, chapters, knownUrls);
    const effectiveBookUrl = await resolveRelocatedBookUrl(book, catalog.finalBookUrl, report);

    if (report.decision === 'relocated') {
      // 目录来自另一个站点或本次目录明显异常：本次不追加、不改目录元信息，
      // 保留原目录与阅读进度，由用户决定是否换源
      return {
        addedCount: 0,
        addedChapterIds: [],
        totalChapters: existing.length,
        latestChapterTitle: book.latestChapterTitle,
        book,
        relocation: report,
      };
    }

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
        imgUrl: chapter.imgUrl ?? null,
        resourceUrl: chapter.resourceUrl ?? null,
        variables: chapter.variable ?? null,
        start: chapter.start ?? null,
        end: chapter.end ?? null,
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
    const refreshedInfo = resolveRefreshedBookInfo(book, catalog.detail);
    const coverUrl = await materializeBookCover(bookId, refreshedInfo.coverUrl);
    const nextSourceType = catalog.detail.type ?? null;
    const nextKind = catalog.detail.kind?.trim() || book.kind || null;
    const nextTocUrl = catalog.detail.tocUrl?.trim() || book.tocUrl || null;

    if (
      addedCount > 0 ||
      totalChapters !== book.totalChapters ||
      latestChapterTitle !== book.latestChapterTitle ||
      (wordCount !== null && wordCount !== book.wordCount) ||
      refreshedInfo.changed ||
      coverUrl !== book.coverUrl ||
      (nextSourceType !== null && nextSourceType !== book.sourceType) ||
      (nextKind ?? null) !== (book.kind ?? null) ||
      (nextTocUrl ?? null) !== (book.tocUrl ?? null)
    ) {
      await repositories.books.updateCatalogInfo(bookId, {
        totalChapters,
        latestChapterTitle,
        // 没有新章时保留原有提示，直到用户读到最后一章
        newChapterCount: addedCount > 0 ? addedCount : book.newChapterCount,
        wordCount,
        title: refreshedInfo.title,
        author: refreshedInfo.author,
        coverUrl,
        intro: refreshedInfo.intro,
        sourceType: nextSourceType,
        kind: nextKind,
        tocUrl: nextTocUrl,
      });

      // 新封面确实写库后才回收旧文件，避免写入失败时封面指向已删除文件
      if (coverUrl && coverUrl !== book.coverUrl) {
        await deleteBookCoverFile(book.coverUrl);
      }
    }

    // 章节与书籍信息都更新成功后再回写来源地址，失败时保持旧址与旧目录一致
    if (effectiveBookUrl && effectiveBookUrl !== book.originUrl) {
      await repositories.books.updateOriginUrl(book.id, effectiveBookUrl, Date.now());
    }

    return {
      actions: catalog.actions,
      addedCount,
      addedChapterIds,
      totalChapters,
      latestChapterTitle,
      book: {
        ...book,
        originUrl: effectiveBookUrl,
        title: refreshedInfo.title,
        author: refreshedInfo.author,
        coverUrl,
        intro: refreshedInfo.intro,
        totalChapters,
        latestChapterTitle,
        newChapterCount: addedCount > 0 ? addedCount : book.newChapterCount,
        wordCount: wordCount ?? book.wordCount,
        kind: nextKind,
        tocUrl: nextTocUrl,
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
  /** 本轮实际使用的书源和提交后的书址，供阅读页校验共享任务的归属。 */
  sourceId: string;
  originUrl: string | null;
  /** 目录提交前不执行脚本动作，疑似整站换址时不返回动作。 */
  actions?: readonly LegadoJsAction[];
  /** 回填了分卷或更新时间的章节数 */
  updatedCount: number;
  /** 新追加的章节数 */
  addedCount: number;
  totalChapters: number;
  /** 换址判定结果；仅在 reGetBook 换址时给出，供 UI 区分「已是最新」与「疑似目录异常未追加」 */
  relocation?: RelocationReport;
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
      canReName: false,
      collectActions: true,
      // 已有本地封面时刷新不会采用详情封面，跳过下载解密
      skipCoverDecode: Boolean(book.coverUrl?.trim()),
    });
    const chapters = catalog.chapters.filter((chapter) => !chapter.isVolume);

    if (chapters.length === 0) {
      throw new AppError('UNKNOWN', '目录解析结果为空，请检查书源的目录规则');
    }

    const existing = await repositories.chapters.listByBook(bookId);
    const knownUrls = new Set(
      existing.map((chapter) => chapter.url).filter((url): url is string => Boolean(url)),
    );
    const existingByUrl = new Map(
      existing
        .filter((chapter) => Boolean(chapter.url))
        .map((chapter) => [chapter.url as string, chapter]),
    );

    // 与检查更新一致：reGetBook 搜到新书址且章节地址仍有交集时回写来源地址
    const report = classifyRelocation(book.originUrl, catalog.finalBookUrl, chapters, knownUrls);
    const effectiveBookUrl = await resolveRelocatedBookUrl(book, catalog.finalBookUrl, report);

    if (report.decision === 'relocated') {
      // 与检查更新一致：整站换址时新站详情不可信，本次不追加、不回填元信息，也不下载新封面
      return {
        sourceId: book.sourceId,
        originUrl: book.originUrl,
        updatedCount: 0,
        addedCount: 0,
        totalChapters: existing.length,
        relocation: report,
      };
    }

    // 目录标题可能被 formatJs 改写：标题、分卷、更新时间任一变化都要回填，只推真正变化的行
    const metas = chapters.flatMap((chapter) => {
      const current = chapter.url ? existingByUrl.get(chapter.url) : undefined;

      if (!chapter.url || !current) {
        return [];
      }

      const title = normalizeCatalogTitle(chapter.name);
      const titleChanged = title.length > 0 && title !== normalizeCatalogTitle(current.title);
      const volume = chapter.volume ?? null;
      const chapterUpdatedAt = chapter.updateTime ?? null;
      const resourceUrl =
        chapter.resourceUrl === undefined ? undefined : chapter.resourceUrl?.trim() || null;
      const start = chapter.start;
      const end = chapter.end;
      const resourceChanged =
        resourceUrl !== undefined && resourceUrl !== (current.resourceUrl ?? null);
      const startChanged = start !== undefined && start !== (current.start ?? null);
      const endChanged = end !== undefined && end !== (current.end ?? null);

      if (
        !titleChanged &&
        volume === current.volume &&
        chapterUpdatedAt === current.chapterUpdatedAt &&
        !resourceChanged &&
        !startChanged &&
        !endChanged
      ) {
        return [];
      }

      return [
        {
          url: chapter.url,
          volume,
          chapterUpdatedAt,
          title: titleChanged ? title : null,
          resourceUrl: resourceChanged ? resourceUrl : undefined,
          start: startChanged ? start : undefined,
          end: endChanged ? end : undefined,
        },
      ];
    });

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
        imgUrl: chapter.imgUrl ?? null,
        resourceUrl: chapter.resourceUrl ?? null,
        variables: chapter.variable ?? null,
        start: chapter.start ?? null,
        end: chapter.end ?? null,
      })),
    );

    const totalChapters = await repositories.chapters.countByBook(bookId);
    const latestChapterTitle =
      catalog.detail.lastChapter ?? chapters[chapters.length - 1]?.name ?? book.latestChapterTitle;
    const wordCount = parseWordCount(catalog.detail.wordCount);
    const refreshedInfo = resolveRefreshedBookInfo(book, catalog.detail);
    const coverUrl = await materializeBookCover(bookId, refreshedInfo.coverUrl);
    const nextSourceType = catalog.detail.type ?? null;
    const nextKind = catalog.detail.kind?.trim() || book.kind || null;
    const nextTocUrl = catalog.detail.tocUrl?.trim() || book.tocUrl || null;

    if (
      addedCount > 0 ||
      totalChapters !== book.totalChapters ||
      latestChapterTitle !== book.latestChapterTitle ||
      (wordCount !== null && wordCount !== book.wordCount) ||
      refreshedInfo.changed ||
      coverUrl !== book.coverUrl ||
      (nextSourceType !== null && nextSourceType !== book.sourceType) ||
      (nextKind ?? null) !== (book.kind ?? null) ||
      (nextTocUrl ?? null) !== (book.tocUrl ?? null)
    ) {
      await repositories.books.updateCatalogInfo(bookId, {
        totalChapters,
        latestChapterTitle,
        newChapterCount: addedCount > 0 ? addedCount : book.newChapterCount,
        wordCount,
        title: refreshedInfo.title,
        author: refreshedInfo.author,
        coverUrl,
        intro: refreshedInfo.intro,
        sourceType: nextSourceType,
        kind: nextKind,
        tocUrl: nextTocUrl,
      });

      // 新封面确实写库后才回收旧文件，避免写入失败时封面指向已删除文件
      if (coverUrl && coverUrl !== book.coverUrl) {
        await deleteBookCoverFile(book.coverUrl);
      }
    }

    // 目录与书籍信息都更新成功后再回写来源地址，失败时保持旧址与旧目录一致
    if (effectiveBookUrl && effectiveBookUrl !== book.originUrl) {
      await repositories.books.updateOriginUrl(book.id, effectiveBookUrl, Date.now());
    }

    return {
      sourceId: book.sourceId,
      originUrl: effectiveBookUrl,
      updatedCount,
      addedCount,
      totalChapters,
      relocation: report,
      actions: catalog.actions,
    };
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

/** 书源事件回调（书架刷新、清除缓存等）单次执行超时 */
const SOURCE_CALLBACK_TIMEOUT_MS = 60000;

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

    // 书源首次实际参与时才派发，取消后尚未轮到的书源不参与本轮事件。
    const startedSources = new Map<string, Promise<SourceCallbackResult>>();

    try {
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

        if (options.shouldCancel?.()) {
          break;
        }

        if (!book?.sourceId) {
          continue;
        }

        if (!startedSources.has(book.sourceId)) {
          // 后台派发，慢回调不阻塞书架刷新。记录任务以确保同源的结束事件排在开始之后。
          startedSources.set(
            book.sourceId,
            dispatchSourceCallback({
              sourceId: book.sourceId,
              event: SOURCE_CALLBACK_EVENTS.startShelfRefresh,
              hooks: { timeoutMs: SOURCE_CALLBACK_TIMEOUT_MS },
            }),
          );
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
    } finally {
      // 取消和异常结束也要配对派发，不能再用 shouldCancel 跳过清理回调。
      startedSources.forEach((started, sourceId) => {
        void started.then(({ called }) => {
          if (called) {
            notifySourceCallback({
              sourceId,
              event: SOURCE_CALLBACK_EVENTS.endShelfRefresh,
              hooks: { timeoutMs: SOURCE_CALLBACK_TIMEOUT_MS },
            });
          }
        });
      });
    }

    options.onProgress?.(summary.checked, books.length);

    return summary;
  } catch (error) {
    throw toAppError(error, 'UNKNOWN', `检查书架更新失败：${getErrorMessage(error)}`);
  }
}

export interface ClearOnlineBookContentResult {
  /** 书源 clickClearCache 回调消费了事件，未执行清除 */
  skipped: boolean;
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

    // 对齐 BookInfoActivity 的点击清除缓存：回调返回非 true 时跳过原操作
    if (book.sourceId) {
      const callback = await dispatchSourceCallback({
        sourceId: book.sourceId,
        event: SOURCE_CALLBACK_EVENTS.clickClearCache,
        book,
        hooks: { timeoutMs: SOURCE_CALLBACK_TIMEOUT_MS },
      });

      if (!callback.proceed) {
        return { skipped: true, removedCount: 0, preservedCount: 0 };
      }
    }

    const preservedCount = await repositories.chapters.countEditedContents(bookId);
    const removedCount = await repositories.chapters.clearContents(bookId);
    return { skipped: false, removedCount, preservedCount };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `清除缓存失败：${getErrorMessage(error)}`);
  }
}

/** 在线书籍章节转成批量正文脚本里的章节对象 */
function toContentBatchChapter(
  chapter: Chapter & { url: string },
  book: Book,
): ContentBatchChapter {
  return {
    id: chapter.id,
    index: chapter.index,
    url: chapter.url,
    title: chapter.title,
    bookUrl: book.originUrl ?? '',
    baseUrl: book.originUrl ?? '',
    tag: chapter.chapterUpdatedAt,
    ...chapterScriptExtras(chapter),
  };
}

function buildBatchChapterContext(
  chapter: ContentBatchChapter,
  bookUrl: string,
  previous?: Chapter,
): Record<string, unknown> {
  return createLegadoChapterContext({
    url: chapter.url,
    title: chapter.title,
    baseUrl: bookUrl,
    bookUrl,
    index: chapter.index,
    tag: chapter.tag ?? null,
    resourceUrl: chapter.resourceUrl,
    start: chapter.start,
    end: chapter.end,
    ...(previous ? chapterScriptExtras(previous) : {}),
  });
}

/** 只对实际阅读和下载的 JS 源正文处理配图，预览和测源不发图片请求。 */
async function cacheJsChapterImages(
  runtime: SourceRuntime,
  parsed: ParsedSourceContent,
  book: Record<string, unknown>,
  chapter: Record<string, unknown>,
  chapterUrl: string,
): Promise<ParsedSourceContent> {
  if (!runtime.chapterTheme) return parsed;
  const content = await cacheDirectChapterImages(parsed.content, runtime.config, chapterUrl, {
    runner: createRuleRunner(runtime),
    values: { book, chapter },
    cookieFor: (url) => jarCookieFor(runtime.state, hostOfUrl(url)),
  });
  return { ...parsed, content };
}

/** 纯 JS 单文件书源的批量正文：执行 mainJs 的 getContentBatch 并按章节 index 收集回存结果 */
async function cacheJsOnlineChapterBatch(
  runtime: SourceRuntime,
  book: Book,
  batchChapters: readonly (Chapter & { url: string })[],
): Promise<Map<number, ParsedSourceContent>> {
  try {
    const chapterInputs = batchChapters.map((chapter) => toContentBatchChapter(chapter, book));
    const bookContext = buildOnlineBookContext(
      book,
      undefined,
      legadoBookTypeOf(runtime.config.bookSourceType),
    );
    const baseUrl = runtime.config.sourceUrl || runtime.source.url || book.originUrl || '';
    const saved = await runJsSourceContentBatch(runtime, chapterInputs, bookContext, { baseUrl });
    if (runtime.chapterTheme) {
      for (const chapter of batchChapters) {
        const parsed = saved.get(chapter.index);
        if (!parsed) continue;
        const result = await cacheJsChapterImages(
          runtime,
          parsed,
          bookContext,
          buildOnlineChapterContext(chapter, book),
          chapter.url,
        );
        saved.set(chapter.index, result);
      }
    }

    if (saved.size < chapterInputs.length) {
      await appendSourceDebugLog({
        sourceId: runtime.source.id,
        level: 'warn',
        message: `JS 源批量正文未回存全部章节：成功 ${saved.size} / ${chapterInputs.length}`,
      }).catch(() => undefined);
    }

    return saved;
  } catch (error) {
    if (error instanceof AppError && error.code === 'CANCELLED') {
      throw error;
    }

    await appendSourceDebugLog({
      sourceId: runtime.source.id,
      level: 'warn',
      message: `JS 源批量正文失败，退回单章缓存：${getErrorMessage(error)}`,
    }).catch(() => undefined);

    return new Map();
  }
}

export interface ContentBatchRunOptions {
  /** 脚本变量 book */
  bookContext: Record<string, unknown>;
  /** 目录页地址 / 书源地址，批量脚本内的相对地址按它解析 */
  baseUrl: string;
  chapters: readonly ContentBatchChapter[];
  /** 已持久化章节（按 id）：按地址解析正文时沿用章节变量与扩展字段；测源等临时场景不传 */
  persistedChapters?: ReadonlyMap<string, Chapter>;
  /** 取消信号，批量测源停止时中止批量脚本与其中请求 */
  signal?: AbortSignal;
}

export interface ContentBatchRunResult {
  /** 已回存章节：章节 index -> ParsedSourceContent */
  saved: Map<number, ParsedSourceContent>;
  /** 脚本或回存后处理错误（不影响已回存章节） */
  errors: string[];
}

/**
 * 执行规则书源的批量正文规则（contentBatch），只解析不落库。
 *
 * 供整书离线缓存与测源探测复用：按 contentBatch 脚本或返回的地址列表逐章取正文，
 * 回存结果与错误原样返回，写回章节与单章兜底由调用方决定。
 */
export async function runSourceContentBatch(
  runtime: SourceRuntime,
  options: ContentBatchRunOptions,
): Promise<ContentBatchRunResult> {
  if (!runtime.chapterTheme) bindChapterTheme(runtime);
  const config = runtime.config;
  const runner = createRuleRunner(runtime, { signal: options.signal });
  const bookUrl =
    typeof options.bookContext.bookUrl === 'string' ? options.bookContext.bookUrl : '';
  const persistedOf = (chapter: ContentBatchChapter): Chapter | undefined =>
    chapter.id ? options.persistedChapters?.get(chapter.id) : undefined;

  const result = await parseContentBatch({
    config,
    chapters: options.chapters,
    book: options.bookContext,
    baseUrl: options.baseUrl,
    isCancelled: () => options.signal?.aborted === true,
    runScript: (code, values, onCacheContent) =>
      runSourceScript(runtime, code, {
        values,
        persist: false,
        signal: options.signal,
        onCacheContent,
      }).then((outcome) => outcome.value),
    finalizeContent: (chapter, raw, scriptContext) => {
      const chapterContext =
        scriptContext ?? buildBatchChapterContext(chapter, bookUrl, persistedOf(chapter));
      const bookKind = getLegadoBookKind(config.bookSourceType);
      const absoluteUrl =
        bookKind === 'audio' || bookKind === 'video'
          ? resolveBatchMediaBaseUrl(chapter, options.baseUrl, bookUrl)
          : resolveRuleUrl(options.baseUrl, chapter.url) || chapter.url;

      return finalizeBatchSourceContent(
        raw,
        config,
        absoluteUrl,
        {
          runner,
          values: { book: options.bookContext, chapter: chapterContext },
          cookieFor: (url) => jarCookieFor(runtime.state, hostOfUrl(url)),
        },
        { signal: options.signal, decodeImages: Boolean(options.persistedChapters) },
      );
    },
    parseChapterFromTarget: async (chapter, target, values) => {
      const url = target.url || chapter.url;
      const valuesChapter =
        values.chapter && typeof values.chapter === 'object' && !Array.isArray(values.chapter)
          ? (values.chapter as Record<string, unknown>)
          : null;
      const chapterContext =
        valuesChapter ?? buildBatchChapterContext(chapter, bookUrl, persistedOf(chapter));
      const targetValues: LegadoScriptValues = {
        ...values,
        book: options.bookContext,
        chapter: chapterContext,
        title: chapter.title,
        baseUrl: url,
      };
      const headers = await resolveSourceHeaders(config.headerText, config.header, runner, {
        ...targetValues,
        baseUrl: url,
      });
      const response = await requestRuntimeSourceContent(runtime, url, {
        headers,
        charset: config.charset ?? undefined,
        sourceUrl: runtime.source.url,
        concurrentRate: config.concurrentRate,
        runScript: runner,
        scriptValues: targetValues,
        ...getContentWebViewOptions(config),
        ...(options.signal ? { signal: options.signal } : {}),
      });

      return parseContentResult(
        response.text,
        config,
        response.url,
        {
          runner,
          values: { ...targetValues, baseUrl: response.url },
          cookieFor: (imgUrl) => jarCookieFor(runtime.state, hostOfUrl(imgUrl)),
        },
        {
          firstPageUrl: response.url,
          signal: options.signal,
          decodeImages: Boolean(options.persistedChapters),
          requestContent: (targetUrl, requestOptions) =>
            requestRuntimeSourceContent(runtime, targetUrl, requestOptions),
        },
      );
    },
  });

  return { saved: result.saved, errors: result.errors };
}

/**
 * 批量抓取一组章节的正文。
 *
 * 书源支持 contentBatch 时由脚本一次或多次请求取回多章正文（java.cacheContent 回存），
 * 返回章节 index -> ParsedSourceContent；不支持的、脚本失败的或未回存的章节不在结果里，
 * 由调用方按现有单章流程兜底。
 */
async function cacheOnlineChapterBatch(
  sourceId: string,
  book: Book,
  batchChapters: readonly (Chapter & { url: string })[],
  theme?: ChapterTheme,
): Promise<Map<number, ParsedSourceContent>> {
  if (batchChapters.length < 2) {
    return new Map();
  }

  let runtime: SourceRuntime | null = null;

  try {
    runtime = await loadSourceRuntime(sourceId);
    const activeRuntime = runtime;
    if (bindChapterTheme(activeRuntime, theme)?.fingerprint !== theme?.fingerprint) {
      return new Map();
    }

    if (isJsSource(activeRuntime.config)) {
      return await cacheJsOnlineChapterBatch(activeRuntime, book, batchChapters);
    }

    if (!supportsContentBatch(activeRuntime.config)) {
      return new Map();
    }

    const bookContext = buildOnlineBookContext(
      book,
      undefined,
      legadoBookTypeOf(activeRuntime.config.bookSourceType),
    );
    const baseUrl =
      activeRuntime.config.sourceUrl || activeRuntime.source.url || book.originUrl || '';
    const result = await runSourceContentBatch(activeRuntime, {
      bookContext,
      baseUrl,
      chapters: batchChapters.map((chapter) => toContentBatchChapter(chapter, book)),
      persistedChapters: new Map(batchChapters.map((chapter) => [chapter.id, chapter])),
    });

    if (result.errors.length > 0) {
      await appendSourceDebugLog({
        sourceId,
        level: 'warn',
        message: '批量正文部分章节未回存，将退回单章缓存',
        detail: result.errors.join('\n'),
      }).catch(() => undefined);
    }

    return result.saved;
  } catch (error) {
    if (error instanceof AppError && error.code === 'CANCELLED') {
      throw error;
    }

    await appendSourceDebugLog({
      sourceId,
      level: 'warn',
      message: `批量正文解析失败，退回单章缓存：${getErrorMessage(error)}`,
    }).catch(() => undefined);

    return new Map();
  } finally {
    if (runtime) {
      await flushSourceRuntime(runtime).catch(() => undefined);
    }
  }
}

export interface CacheBookContentOptions {
  /** 仅启动时的书架后台下载受 noShelfWarm 限制。 */
  shelfWarm?: boolean;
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
    const source = await repositories.sources.getById(sourceId);
    const theme = sourceUsesChapterTheme(source?.rawConfig) ? captureChapterTheme() : undefined;
    const chapters = await repositories.chapters.listByBook(bookId, theme?.fingerprint);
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
    const isCurrent = () => !options.shouldCancel?.() && isCurrentChapterTheme(theme?.fingerprint);
    const failedChapterIds: string[] = [];
    let requestCount = 0;

    // 书源声明支持批量正文时按 contentBatchSize 分批，批量失败或未回存章节退回单章流程
    let batchLimit = 1;

    try {
      const probeRuntime = await loadSourceRuntime(sourceId);

      try {
        bindChapterTheme(probeRuntime, theme);
        if (options.shelfWarm && probeRuntime.config.noShelfWarm) {
          return { cached: 0, failed: 0, canceled: false, failedChapterIds: [] };
        }
        batchLimit = isJsSource(probeRuntime.config)
          ? jsSourceBatchSize(await loadJsSourceMeta(probeRuntime))
          : contentBatchSize(probeRuntime.config);
      } finally {
        await flushSourceRuntime(probeRuntime).catch(() => undefined);
      }
    } catch {
      batchLimit = 1;
    }

    const waitBetweenRequests = async (): Promise<boolean> => {
      if (requestCount > 0) {
        await delay(CACHE_REQUEST_INTERVAL_MS);
      }

      if (!isCurrent()) {
        canceled = true;
        return false;
      }

      requestCount += 1;
      return true;
    };

    // 批量回存、批量缺章兜底和普通单章共用写入保护。正文与章节字段在同一事务内保存。
    const storeChapter = async (
      chapter: Chapter,
      parsed: ParsedSourceContent | OnlineChapterResult,
    ): Promise<'cached' | 'skipped'> => {
      if (!isCurrent()) return 'skipped';
      const saved = await repositories.chapters.saveContent(chapter.id, parsed.content, {
        expectedUrl: chapter.url ?? undefined,
        chapterPatch: planChapterContentPatch(chapter, parsed),
        themeFingerprint: theme?.fingerprint,
        isCurrent,
      });
      if (saved === false || !isCurrent()) return 'skipped';
      return 'cached';
    };

    const cacheSingleChapter = async (
      chapter: Chapter & { url: string },
    ): Promise<'cached' | 'failed' | 'skipped'> => {
      try {
        const nextChapter =
          chapters.find((item) => item.index === chapter.index + 1 && Boolean(item.url)) ??
          chapters.find((item) => item.index === 0 && Boolean(item.url));
        const fetched = await fetchOnlineChapter(sourceId, chapter.url, {
          book,
          chapter,
          chapterTheme: theme,
          isCurrent,
          nextChapterUrl: nextChapter?.url ?? '',
        });

        if (!isCurrent() || fetched.themeFingerprint !== theme?.fingerprint) return 'skipped';
        // 空规则可能回落成章节地址，不能用它覆盖离线正文。
        if (fetched.contentFromEmptyRule || !fetched.content.trim()) {
          failedChapterIds.push(chapter.id);
          return 'failed';
        }
        return await storeChapter(chapter, fetched);
      } catch {
        if (!isCurrent()) return 'skipped';
        failedChapterIds.push(chapter.id);
        return 'failed';
      }
    };

    for (let index = 0; index < pending.length; index += 1) {
      if (!isCurrent()) {
        canceled = true;
        break;
      }

      const chapter = pending[index];

      if (!chapter) {
        continue;
      }

      if (index % 5 === 0) {
        options.onProgress?.(index, pending.length);
      }

      if (batchLimit > 1) {
        const batchChapters: (Chapter & { url: string })[] = [];

        for (
          let offset = index;
          offset < pending.length && batchChapters.length < batchLimit;
          offset += 1
        ) {
          const candidate = pending[offset];

          if (candidate?.url) {
            batchChapters.push(candidate);
          }
        }

        if (batchChapters.length >= 2) {
          if (!(await waitBetweenRequests())) {
            break;
          }

          const savedBatch = await cacheOnlineChapterBatch(sourceId, book, batchChapters, theme);
          let stopBatch = false;

          for (const batchChapter of batchChapters) {
            if (!isCurrent()) {
              canceled = true;
              stopBatch = true;
              break;
            }

            const parsed = savedBatch.get(batchChapter.index);
            let saved = false;

            if (parsed?.content.trim()) {
              try {
                if ((await storeChapter(batchChapter, parsed)) === 'cached') cached += 1;
                saved = true;
              } catch {
                saved = false;
              }
            }

            if (saved) {
              continue;
            }

            if (!(await waitBetweenRequests())) {
              stopBatch = true;
              break;
            }

            const singleResult = await cacheSingleChapter(batchChapter);

            if (singleResult === 'cached') {
              cached += 1;
            } else if (singleResult === 'failed') {
              failed += 1;
            }
          }

          if (stopBatch) {
            break;
          }

          index += batchChapters.length - 1;
          continue;
        }
      }

      if (!(await waitBetweenRequests())) {
        break;
      }

      const singleResult = await cacheSingleChapter(chapter);

      if (singleResult === 'cached') {
        cached += 1;
      } else if (singleResult === 'failed') {
        failed += 1;
      }
    }

    if (cached > 0) {
      scheduleChapterCacheLimitCleanup();
    }

    options.onProgress?.(cached + failed, pending.length);

    return { cached, failed, canceled: canceled || !isCurrent(), failedChapterIds };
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

/**
 * 书源正文抓取结果。
 *
 * 图片样式不在这里返回：ruleContent.imageStyle 由书源引擎直接写进正文的
 * {{IMG|...|STYLE}} 占位符，阅读侧从占位符解析，同一份样式不走两条通道。
 */
export interface OnlineChapterResult {
  content: string;
  themeFingerprint?: string;
  /** ruleContent.title 解析出的章节标题；未配置或解析为空时为 null */
  title: string | null;
  /** 独立章名插图。 */
  imgUrl?: string | null;
  /** 标题规则附带的段评图标。undefined 不变，null 清除。 */
  reviewImg?: string | null;
  /** 章节变量表 JSON（chapter.putVariable 写入）；无则为 null */
  variables: string | null;
  /** 音频章歌词（chapter.putLyric 或 ruleContent.subContent）；无则为 null */
  lyric: string | null;
  /** 视频章弹幕（chapter.putDanmaku 或 ruleContent.subContent）；无则为 null */
  danmaku: string | null;
  /** 文本书源未配置正文规则时按 Legado 语义回落的章节地址，缓存层据此跳过保存 */
  contentFromEmptyRule?: boolean;
  /** 正文/字段脚本触发的宿主动作（按调用顺序去重） */
  actions?: LegadoJsAction[];
}

export interface FetchOnlineChapterContext {
  /** 批量任务的单章兜底沿用同一配色。 */
  chapterTheme?: ChapterTheme;
  isCurrent?: () => boolean;
  book?: Book;
  chapter?: Chapter;
  /** 下一章地址；未传时按本地目录推算（后一章，没有则回到第一章） */
  nextChapterUrl?: string;
  /**
   * 缺口 72：脚本动作的即时回调。阅读页通过它复用 dispatchAction 处理
   * chapter.update() / refreshBookInfo / refreshBookToc / refreshContent / openVideoPlayer。
   */
  onSourceAction?: (action: LegadoJsAction) => void;
}

/** 按书源规则请求单章正文 */
export async function fetchOnlineChapter(
  sourceId: string,
  chapterUrl: string,
  context: FetchOnlineChapterContext = {},
): Promise<OnlineChapterResult> {
  // MD3 最多补发两次。每次从首页重来，不能把新旧配色的分页拼到一起。
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (context.isCurrent && !context.isCurrent()) break;
    const result = await fetchOnlineChapterOnce(sourceId, chapterUrl, context);
    if (isCurrentChapterTheme(result.themeFingerprint)) return result;
    if (context.chapterTheme) break;
  }
  throw new AppError('CANCELLED', '阅读配色或章节已切换，请重新加载');
}

async function fetchOnlineChapterOnce(
  sourceId: string,
  chapterUrl: string,
  context: FetchOnlineChapterContext,
): Promise<OnlineChapterResult> {
  const runtime = await loadSourceRuntime(sourceId);
  const theme = bindChapterTheme(runtime, context.chapterTheme);
  const themeFingerprint = theme?.fingerprint;
  const actions: LegadoJsAction[] = [];
  const collectAction = (action: LegadoJsAction): void => {
    if (
      isDuplicateLegadoAction(actions, action) ||
      !isCurrentChapterTheme(themeFingerprint) ||
      context.isCurrent?.() === false
    ) {
      return;
    }

    actions.push(action);
    context.onSourceAction?.(action);
  };

  try {
    // 纯 JS 单文件书源：执行 mainJs 的 getContent，不走正文规则与请求
    if (isJsSource(runtime.config)) {
      const chapterMeta = context.chapter as unknown as
        | {
            title?: string;
            isVolume?: boolean;
            tag?: string | null;
            chapterUpdatedAt?: string | null;
          }
        | undefined;

      if (
        chapterMeta?.isVolume === true &&
        typeof chapterMeta.title === 'string' &&
        chapterMeta.title &&
        chapterUrl.startsWith(chapterMeta.title)
      ) {
        return {
          content: chapterMeta.tag ?? chapterMeta.chapterUpdatedAt ?? '',
          themeFingerprint,
          title: null,
          imgUrl: null,
          variables: null,
          lyric: null,
          danmaku: null,
          actions,
        };
      }

      let jsNextChapterUrl = context.nextChapterUrl;

      if (jsNextChapterUrl === undefined && context.book && context.chapter) {
        jsNextChapterUrl = await resolveNextOnlineChapterUrl(context.book.id, context.chapter);
      }

      const jsBookContext = context.book
        ? buildOnlineBookContext(
            context.book,
            context.chapter,
            legadoBookTypeOf(runtime.config.bookSourceType),
          )
        : {};
      const jsChapterContext = createLegadoChapterContext(
        { url: chapterUrl },
        context.chapter ? buildOnlineChapterContext(context.chapter, context.book) : {},
      );
      const rawContent = await runJsSourceContent(
        runtime,
        {
          book: jsBookContext,
          chapter: jsChapterContext,
          nextChapterUrl: jsNextChapterUrl ?? '',
          baseUrl: chapterUrl,
        },
        { onSourceAction: collectAction },
      );
      const parsedJsContent = await cacheJsChapterImages(
        runtime,
        rawContent,
        jsBookContext,
        jsChapterContext,
        chapterUrl,
      );

      return {
        content: parsedJsContent.content,
        themeFingerprint,
        title: parsedJsContent.title,
        imgUrl: parsedJsContent.imgUrl,
        variables: parsedJsContent.variables,
        lyric: parsedJsContent.lyric,
        danmaku: parsedJsContent.danmaku,
        actions,
      };
    }

    const contentRule = (runtime.config.ruleContent.content ?? '').trim();

    if (!contentRule) {
      // Legado：正文规则为空时直接把章节地址作为正文，不再请求章节页
      const emptyRuleText = getLegadoBookKind(runtime.config.bookSourceType) === 'text';

      if (emptyRuleText) {
        await appendSourceDebugLog({
          sourceId,
          level: 'warn',
          message: '书源未配置正文规则，已按 Legado 语义把章节地址作为正文',
          detail: chapterUrl,
        }).catch(() => undefined);
      }

      return {
        content: chapterUrl,
        themeFingerprint,
        title: null,
        imgUrl: null,
        variables: null,
        lyric: null,
        danmaku: null,
        ...(emptyRuleText ? { contentFromEmptyRule: true } : {}),
        actions,
      };
    }

    const chapterMeta = context.chapter as unknown as
      | {
          title?: string;
          isVolume?: boolean;
          tag?: string | null;
          chapterUpdatedAt?: string | null;
        }
      | undefined;

    if (
      chapterMeta?.isVolume === true &&
      typeof chapterMeta.title === 'string' &&
      chapterMeta.title &&
      chapterUrl.startsWith(chapterMeta.title)
    ) {
      // 分卷章节没有正文页，直接返回其 tag
      return {
        content: chapterMeta.tag ?? chapterMeta.chapterUpdatedAt ?? '',
        themeFingerprint,
        title: null,
        imgUrl: null,
        variables: null,
        lyric: null,
        danmaku: null,
        actions,
      };
    }

    const runner = createRuleRunner(runtime, { onSourceAction: collectAction });
    let nextChapterUrl = context.nextChapterUrl;

    if (nextChapterUrl === undefined && context.book && context.chapter) {
      nextChapterUrl = await resolveNextOnlineChapterUrl(context.book.id, context.chapter);
    }

    const bookContext = context.book
      ? buildOnlineBookContext(
          context.book,
          context.chapter,
          legadoBookTypeOf(runtime.config.bookSourceType),
        )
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
    const response = await requestRuntimeSourceContent(runtime, chapterUrl, {
      headers,
      charset: runtime.config.charset ?? undefined,
      sourceUrl: runtime.source.url,
      concurrentRate: runtime.config.concurrentRate,
      runScript: runner,
      scriptValues: { ...values, baseUrl: chapterUrl },
      ...getContentWebViewOptions(runtime.config),
    });

    // 段评地址是相对路径，存储正文时就要拼成完整地址。书源当前线路由
    // jsLib 的 BaseUrl() 给出，正文规则本身基于它生成请求；该地址作为全章
    // 统一的内容 baseUrl，response.url 仅作为首页页地址用于分页解析。
    let baseUrl = response.url;

    try {
      const base = await runSourceScript(runtime, 'BaseUrl()', {
        persist: false,
        onSourceAction: collectAction,
      });
      const origin = scriptValueToText(base.value).trim();

      if (/^https?:\/\//i.test(origin)) {
        baseUrl = origin;
      }
    } catch {
      // 取不到线路时保留原地址，不影响正文解析
    }

    const parsed = await parseContentResult(
      response.text,
      runtime.config,
      baseUrl,
      {
        runner,
        values,
        // 正文图片走独立下载通道，需要会话 Cookie 才能访问需要登录的图床
        cookieFor: (url: string) => jarCookieFor(runtime.state, hostOfUrl(url)),
      },
      {
        firstPageUrl: response.url,
        requestContent: (url, requestOptions) =>
          requestRuntimeSourceContent(runtime, url, requestOptions),
      },
    );

    return {
      content: parsed.content,
      themeFingerprint,
      title: parsed.title,
      imgUrl: parsed.imgUrl,
      reviewImg: parsed.reviewImg,
      variables: parsed.variables,
      lyric: parsed.lyric,
      danmaku: parsed.danmaku,
      actions,
    };
  } finally {
    await flushSourceRuntime(runtime).catch(() => undefined);
  }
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
