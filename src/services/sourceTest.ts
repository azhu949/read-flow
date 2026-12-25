import { maskSensitiveUrl } from '@/engine/legado-js/transport';
import {
  buildSearchRequest,
  hasRuleBookUrl,
  parseSearchResults,
  readLegadoSearchConfig,
  resolveCheckKeyWord,
  type SourceSearchBook,
} from '@/engine/source/legadoSearch';
import { createLegadoBookContext, createLegadoChapterContext } from '@/engine/source/legadoBook';
import { isJsSource } from '@/engine/source/legadoConfig';
import {
  addSourceErrorComment,
  loadBookSource,
  recordSourceError,
  recordSourceRespondTime,
  removeSourceErrorComment,
} from '@/services/bookSources';
import {
  loadChapterCommentBootstrap,
  loadChapterCommentSummary,
  type ChapterCommentBookInfo,
  type ChapterCommentChapterInfo,
} from '@/services/chapterComments';
import { runJsSourceSearch } from '@/services/jsSource';
import { getNetworkSettings } from '@/services/networkSettings';
import { loadExploreBooks, loadExploreEntries } from '@/services/sourceExplore';
import { loadSourceCatalog, loadSourceContent } from '@/services/sourcePreview';
import {
  createRuleRunner,
  flushSourceRuntime,
  loadSourceRuntime,
  requestRuntimeSourceContent,
  type SourceRuntime,
} from '@/services/sourceScript';
import { appendSourceDebugLog } from '@/services/sourceDebugLogs';
import { AppError, getErrorMessage } from '@/utils/errors';

/**
 * 单书源搜索测试。
 *
 * 用于书源调试：按搜索规则请求一次并解析结果，
 * 同时把结果与错误写入调试日志，并更新书源的最近错误。
 */

export interface SourceSearchTestResult {
  sourceId: string;
  sourceName: string;
  keyword: string;
  requestUrl: string;
  elapsedMs: number;
  total: number;
  books: SourceSearchBook[];
}

export interface SourceSearchTestOptions {
  /** 批量测源会在汇总后统一写入健康状态，搜索步骤不单独清空或累计 */
  skipErrorRecord?: boolean;
  /** 批量测源停止时中止在途搜索请求 */
  signal?: AbortSignal;
}

export async function testSourceSearch(
  sourceId: string,
  keyword: string,
  options: SourceSearchTestOptions = {},
): Promise<SourceSearchTestResult> {
  if (options.signal?.aborted) {
    throw new AppError('CANCELLED', '已停止测试');
  }

  const startedAt = Date.now();
  let trimmed = keyword.trim();
  let sourceName = '';
  let requestUrl = '';
  let runtime: SourceRuntime | null = null;

  try {
    const { source } = await loadBookSource(sourceId);
    sourceName = source.name;
    const config = readLegadoSearchConfig(source.rawConfig);
    // 调用方关键词非空时优先，留空才回退到书源的测试关键词（缺省为「我的」）
    trimmed = trimmed || resolveCheckKeyWord(config.checkKeyWord);

    runtime = await loadSourceRuntime(sourceId);
    const activeRuntime = runtime;
    let books: SourceSearchBook[];
    let responseUrl: string;

    if (isJsSource(activeRuntime.config)) {
      // 纯 JS 单文件书源：执行 mainJs 的 search(key, page)
      requestUrl = activeRuntime.config.sourceUrl || source.url;
      books = await runJsSourceSearch(activeRuntime, trimmed, 1, { signal: options.signal });
      responseUrl = requestUrl;
    } else {
      const runner = createRuleRunner(activeRuntime, { signal: options.signal });
      const request = await buildSearchRequest(source.url, config, trimmed, runner);
      requestUrl = request.url;

      const response = await requestRuntimeSourceContent(activeRuntime, request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        charset: request.charset ?? undefined,
        encodeCharset: request.encodeCharset,
        webView: request.webView,
        webViewDelayMs: request.webViewDelayMs,
        webViewJs: request.webViewJs,
        retry: request.retry,
        responseType: request.responseType,
        bodyJs: request.bodyJs,
        timeoutMs: request.timeoutMs,
        followRedirects: request.followRedirects,
        runScript: runner,
        scriptValues: { key: trimmed, page: 1, baseUrl: source.url },
        sourceUrl: source.url,
        concurrentRate: runtime.config.concurrentRate,
        signal: options.signal,
        urlTemplateEvaluated: true,
      });

      responseUrl = response.url;
      books = await parseSearchResults(response.text, config, response.url, runner);
    }

    const elapsedMs = Date.now() - startedAt;

    // 只有解析到结果才视为测源成功：此刻才记录响应时间并清理错误状态，口径与调试一致
    if (books.length > 0) {
      await recordSourceRespondTime(sourceId, elapsedMs).catch(() => undefined);

      if (!options.skipErrorRecord) {
        await recordSourceError(sourceId, null).catch(() => undefined);
        await removeSourceErrorComment(sourceId).catch(() => undefined);
      }
    }

    await appendSourceDebugLog({
      sourceId,
      level: 'info',
      message: `搜索「${trimmed}」成功，解析到 ${books.length} 条结果`,
      detail: maskSensitiveUrl(requestUrl),
    }).catch(() => undefined);

    return {
      sourceId,
      sourceName,
      keyword: trimmed,
      requestUrl: responseUrl,
      elapsedMs,
      total: books.length,
      books,
    };
  } catch (error) {
    if (error instanceof AppError && error.code === 'CANCELLED') {
      throw error;
    }

    if (options.signal?.aborted) {
      throw new AppError('CANCELLED', '已停止测试');
    }

    const message = getErrorMessage(error);

    if (!options.skipErrorRecord) {
      await recordSourceError(sourceId, message).catch(() => undefined);
      await addSourceErrorComment(sourceId, message).catch(() => undefined);
    }

    await appendSourceDebugLog({
      sourceId,
      level: 'error',
      message: `搜索「${trimmed}」失败：${message}`,
      detail: requestUrl ? maskSensitiveUrl(requestUrl) : null,
    }).catch(() => undefined);

    throw error instanceof AppError ? error : new AppError('UNKNOWN', message, error);
  } finally {
    if (runtime) {
      await flushSourceRuntime(runtime).catch(() => undefined);
    }
  }
}

/**
 * 批量测源的检查深度：search / catalog / content 沿主链路逐级加深，越深越能发现目录与正文规则问题，耗时也越长；
 * explore（发现）与 review（段评）是可选能力探测，不判书源可用性
 */
export type SourceBatchTestDepth = 'search' | 'catalog' | 'content' | 'explore' | 'review';

export type SourceBatchStepKey = 'search' | 'catalog' | 'content' | 'explore' | 'review';

export type SourceBatchStepStatus = 'success' | 'empty' | 'failed' | 'skipped';

export interface SourceBatchStepResult {
  key: SourceBatchStepKey;
  /** skipped 表示前置步骤未通过、本步没有执行；发现 / 段评规则未配置时同样记为 skipped */
  status: SourceBatchStepStatus;
  /** 搜索条数 / 目录章节数 / 正文字数 / 发现或段评条数，未执行或失败为 0 */
  count: number;
  elapsedMs: number;
  /** 失败原因、空结果说明，成功时为目标书名或章节名 */
  message: string | null;
}

export interface SourceBatchTestItem {
  sourceId: string;
  /** 失败时可能为空，页面用书源列表里的名称兜底 */
  sourceName: string;
  /** success 所有已执行步骤成功；empty 首个未通过步骤为空结果；failed 首个未通过步骤请求失败；cancelled 测试被停止或取消 */
  status: 'success' | 'empty' | 'failed' | 'cancelled';
  /** 搜索结果条数，失败时为 0 */
  total: number;
  elapsedMs: number;
  /** 首个未通过步骤的原因 */
  message: string | null;
  steps: SourceBatchStepResult[];
}

export interface SourceBatchTestOptions {
  /** 测试深度，默认完整链路（搜索 + 目录 + 正文） */
  depth?: SourceBatchTestDepth;
  /** 并发数，默认取「网络设置」里的搜索并发 */
  concurrency?: number;
  onProgress?: (item: SourceBatchTestItem, done: number, total: number) => void;
  shouldStop?: () => boolean;
}

/** 可选能力探测的探测项：发现（explore）与段评（review） */
export type SourceProbeKey = 'explore' | 'review';

export type SourceProbeStatus = 'success' | 'empty' | 'failed' | 'skipped';

/**
 * 单次可选能力探测的结果。
 *
 * 探测只说明该能力当前是否可用，不参与书源可用性判定：
 * success 取到数据；skipped 规则未配置或前置条件不满足，没有发起列表请求；
 * empty 已请求但没有解析到数据；failed 请求或解析失败。
 */
export interface SourceProbeOutcome {
  status: SourceProbeStatus;
  /** 发现：分类第 1 页的书籍条数；段评：首章首页的评论条数；没有取到数据为 0 */
  count: number;
  elapsedMs: number;
  /** 未配置说明、失败原因；成功时为分类与首条书名 / 章节名与回复支持情况 */
  message: string | null;
}

/** 段评探测使用的书籍与章节信息（与阅读页传给段评接口的上下文一致） */
export interface SourceReviewProbeContext {
  book: ChapterCommentBookInfo;
  chapter: ChapterCommentChapterInfo;
}

function skippedProbe(message: string): SourceProbeOutcome {
  return { status: 'skipped', count: 0, elapsedMs: 0, message };
}

/**
 * 发现有无配置的探测。
 *
 * 读取发现分类，没有分类记为未配置；否则取第一个带地址的分类加载第 1 页，
 * 记录书籍条数、能否翻页与首条书名。请求或解析失败只记录原因，由调用方继续后续步骤。
 */
export async function probeSourceExplore(
  sourceId: string,
  options: { signal?: AbortSignal } = {},
): Promise<SourceProbeOutcome> {
  if (options.signal?.aborted) {
    throw new AppError('CANCELLED', '已停止测试');
  }

  const startedAt = Date.now();

  try {
    const entries = await loadExploreEntries(sourceId, { signal: options.signal });

    if (entries.length === 0) {
      return skippedProbe('书源未配置发现规则');
    }

    const entry = entries.find((item) => typeof item.url === 'string' && item.url.trim() !== '');

    if (!entry?.url) {
      return skippedProbe('发现分类都没有可用地址');
    }

    const result = await loadExploreBooks(sourceId, entry.url, options.signal, 1);
    const count = result.books.length;
    const entryName = entry.title.trim() || entry.url;

    if (count === 0) {
      return {
        status: 'empty',
        count: 0,
        elapsedMs: Date.now() - startedAt,
        message: `分类「${entryName}」第 1 页没有解析到书籍`,
      };
    }

    return {
      status: 'success',
      count,
      elapsedMs: Date.now() - startedAt,
      message: `分类「${entryName}」· 首条「${result.books[0]?.name ?? ''}」· ${
        result.canPaginate ? '可翻页' : '不支持翻页'
      }`,
    };
  } catch (error) {
    // 停止测试引起的中止不记为探测失败，原样上抛交给调用方按取消收尾
    if (options.signal?.aborted || isCancelledError(error)) {
      throw error;
    }

    return {
      status: 'failed',
      count: 0,
      elapsedMs: Date.now() - startedAt,
      message: getErrorMessage(error),
    };
  }
}

/**
 * 段评有无配置的探测。
 *
 * 取目录首章调用段评接口：书源没有评论规则记为未配置；只提供评论网页地址、
 * 或列表为空同样按未配置处理，不判失败。请求或解析失败只记录原因。
 * 新版段评协议需要段落序号，先用段落统计挑第一个有评论的段落，没有统计规则时取第 1 段。
 */
export async function probeSourceReview(
  sourceId: string,
  context: SourceReviewProbeContext,
  options: { signal?: AbortSignal } = {},
): Promise<SourceProbeOutcome> {
  if (options.signal?.aborted) {
    throw new AppError('CANCELLED', '已停止测试');
  }

  const startedAt = Date.now();
  const request = {
    sourceId,
    book: context.book,
    chapter: context.chapter,
    signal: options.signal,
  };

  try {
    // 段落统计失败不影响探测，退回第 1 段；停止测试引起的中止照常上抛
    const summary = await loadChapterCommentSummary(request).catch((error: unknown) => {
      if (options.signal?.aborted || isCancelledError(error)) {
        throw error;
      }

      return null;
    });
    const paraWithComments = summary
      ? Object.entries(summary.counts).find(([, count]) => count > 0)?.[0]
      : undefined;
    const bootstrap = await loadChapterCommentBootstrap({
      ...request,
      paraIndex: paraWithComments ?? '1',
      uri: null,
    });

    if (bootstrap.mode !== 'list' || !bootstrap.page) {
      return skippedProbe(
        bootstrap.mode === 'page'
          ? '书源只配置了评论网页地址，没有段评列表规则'
          : '书源未配置段评列表规则',
      );
    }

    const count = bootstrap.page.comments.length;
    const chapterName = context.chapter.title?.trim() || context.chapter.url?.trim() || '目录首章';

    if (count === 0) {
      return {
        status: 'empty',
        count: 0,
        elapsedMs: Date.now() - startedAt,
        message: `段评规则已启用，「${chapterName}」没有解析到评论`,
      };
    }

    return {
      status: 'success',
      count,
      elapsedMs: Date.now() - startedAt,
      message: `段评规则已启用 ·「${chapterName}」· ${
        bootstrap.supportsReplies ? '支持回复' : '不支持回复'
      }`,
    };
  } catch (error) {
    // 停止测试引起的中止不按失败或未配置处理，原样上抛交给调用方按取消收尾
    if (options.signal?.aborted || isCancelledError(error)) {
      throw error;
    }

    // 引导接口只有在书源没有任何评论规则时才抛 RULE_UNSUPPORTED，等价于「规则未启用」
    if (error instanceof AppError && error.code === 'RULE_UNSUPPORTED') {
      return skippedProbe(getErrorMessage(error));
    }

    return {
      status: 'failed',
      count: 0,
      elapsedMs: Date.now() - startedAt,
      message: getErrorMessage(error),
    };
  }
}

function skippedStep(key: SourceBatchStepKey, message: string): SourceBatchStepResult {
  return { key, status: 'skipped', count: 0, elapsedMs: 0, message };
}

interface BatchItemCancel {
  shouldStop?: () => boolean;
  signal?: AbortSignal;
}

function isCancelledError(error: unknown): boolean {
  return error instanceof AppError && error.code === 'CANCELLED';
}

/** 各测试深度依次执行的步骤：发现探测不依赖搜索结果，段评探测依赖目录首章；页面汇总文案也按此顺序展示 */
export const SOURCE_BATCH_DEPTH_STEPS: Record<SourceBatchTestDepth, readonly SourceBatchStepKey[]> =
  {
    search: ['search'],
    catalog: ['search', 'catalog'],
    content: ['search', 'catalog', 'content'],
    explore: ['search', 'explore'],
    review: ['search', 'catalog', 'review'],
  };

/** 可选能力探测步骤：未配置、无数据或失败都只记录在该步，不改变书源的测试结论 */
const OPTIONAL_PROBE_KEYS: ReadonlySet<SourceBatchStepKey> = new Set<SourceBatchStepKey>([
  'explore',
  'review',
]);

async function runBatchItem(
  sourceId: string,
  keyword: string,
  depth: SourceBatchTestDepth,
  cancel: BatchItemCancel = {},
): Promise<SourceBatchTestItem> {
  const startedAt = Date.now();
  const stopped = (): boolean => cancel.shouldStop?.() === true || cancel.signal?.aborted === true;
  const skippedByStop = (key: SourceBatchStepKey): SourceBatchStepResult =>
    skippedStep(key, '已停止测试');
  const steps: SourceBatchStepResult[] = [];
  let sourceName = '';
  let total = 0;
  let status: SourceBatchTestItem['status'] = 'success';
  let failureMessage: string | null = null;

  const addStep = (step: SourceBatchStepResult) => {
    steps.push(step);

    if (
      status === 'success' &&
      !OPTIONAL_PROBE_KEYS.has(step.key) &&
      step.status !== 'success' &&
      step.status !== 'skipped'
    ) {
      status = step.status === 'failed' ? 'failed' : 'empty';
      failureMessage = step.message;
    }
  };

  /** 把本档里排在 after 之后、尚未执行的步骤统一标记为跳过，保证步骤序列完整 */
  const addSkippedRemainder = (after: SourceBatchStepKey, message: string) => {
    const order = SOURCE_BATCH_DEPTH_STEPS[depth];

    order.slice(order.indexOf(after) + 1).forEach((key) => addStep(skippedStep(key, message)));
  };

  const finish = async (recordResult = true): Promise<SourceBatchTestItem> => {
    const item: SourceBatchTestItem = {
      sourceId,
      sourceName,
      status,
      total,
      elapsedMs: Date.now() - startedAt,
      message: failureMessage,
      steps,
    };

    if (recordResult) {
      if (status === 'success') {
        await recordSourceError(sourceId, null).catch(() => undefined);
        await removeSourceErrorComment(sourceId).catch(() => undefined);
      } else if (status === 'failed') {
        const message = failureMessage ?? '测源未通过';
        await recordSourceError(sourceId, message).catch(() => undefined);
        await addSourceErrorComment(sourceId, message).catch(() => undefined);
      }
    }

    return item;
  };

  const finishCancelled = (): Promise<SourceBatchTestItem> => {
    if (status === 'success') {
      status = 'cancelled';
      failureMessage = '已停止测试';
    }

    return finish(false);
  };

  if (stopped()) {
    addStep(skippedByStop('search'));
    addSkippedRemainder('search', '已停止测试');

    return finishCancelled();
  }

  const searchStartedAt = Date.now();
  let bookUrl: string | null = null;
  let matchedBook: SourceSearchBook | null = null;

  try {
    const result = await testSourceSearch(sourceId, keyword, {
      skipErrorRecord: true,
      signal: cancel.signal,
    });
    sourceName = result.sourceName;
    total = result.total;

    if (result.total > 0) {
      matchedBook = result.books.find(hasRuleBookUrl) ?? null;
      bookUrl = matchedBook?.bookUrl?.trim() ?? null;
      addStep({
        key: 'search',
        status: 'success',
        count: result.total,
        elapsedMs: result.elapsedMs,
        message: null,
      });
    } else {
      addStep({
        key: 'search',
        status: 'empty',
        count: 0,
        elapsedMs: result.elapsedMs,
        message: '请求成功但没有解析到结果',
      });
    }
  } catch (error) {
    if (stopped() || isCancelledError(error)) {
      addStep(skippedByStop('search'));
      addSkippedRemainder('search', '已停止测试');

      return finishCancelled();
    }

    addStep({
      key: 'search',
      status: 'failed',
      count: 0,
      elapsedMs: Date.now() - searchStartedAt,
      message: getErrorMessage(error),
    });
  }

  // 发现探测不依赖搜索结果：搜索未通过也照常探测，结果只记录在该步
  if (depth === 'explore') {
    if (stopped()) {
      addStep(skippedByStop('explore'));
      return finishCancelled();
    }

    const probeStartedAt = Date.now();

    try {
      const outcome = await probeSourceExplore(sourceId, { signal: cancel.signal });

      // 探测期间被停止：不按成功收尾，也不写回书源健康状态
      if (stopped()) {
        addStep(skippedByStop('explore'));
        return finishCancelled();
      }

      addStep({ key: 'explore', ...outcome });
    } catch (error) {
      if (stopped() || isCancelledError(error)) {
        addStep(skippedByStop('explore'));
        return finishCancelled();
      }

      addStep({
        key: 'explore',
        status: 'failed',
        count: 0,
        elapsedMs: Date.now() - probeStartedAt,
        message: getErrorMessage(error),
      });
    }

    return finish();
  }

  if (depth === 'search') {
    return finish();
  }

  if (stopped()) {
    addStep(skippedByStop('catalog'));
    addSkippedRemainder('catalog', '已停止测试');

    return finishCancelled();
  }

  if (status !== 'success') {
    addStep(skippedStep('catalog', '前置搜索未通过'));
    addSkippedRemainder('catalog', '前置搜索未通过');

    return finish();
  }

  if (!bookUrl) {
    addStep({
      key: 'catalog',
      status: 'empty',
      count: 0,
      elapsedMs: 0,
      message: '搜索结果缺少可用的书籍地址',
    });
    addSkippedRemainder('catalog', '前置目录未通过');

    return finish();
  }

  const catalogStartedAt = Date.now();
  let chapterUrl: string | null = null;
  let chapterName: string | null = null;
  let bookName: string | null = null;
  let bookAuthor: string | null = null;
  let bookContext: Record<string, unknown> | undefined;
  let chapterContext: Record<string, unknown> | undefined;
  let nextChapterUrl = '';

  try {
    bookContext = createLegadoBookContext({
      bookUrl,
      name: matchedBook?.name,
      author: matchedBook?.author,
      kind: matchedBook?.kind,
      coverUrl: matchedBook?.coverUrl,
      intro: matchedBook?.intro,
      latestChapterTitle: matchedBook?.latestChapter,
      updateTime: matchedBook?.updateTime,
      wordCount: matchedBook?.wordCount,
    });
    const catalog = await loadSourceCatalog(sourceId, bookUrl, {
      signal: cancel.signal,
      shouldStop: cancel.shouldStop,
      book: bookContext,
      // 测源只校验目录与正文，不需要下载解密封面
      skipCoverDecode: true,
    });
    const chapters = catalog.chapters.filter((chapter) => !chapter.isVolume);
    const readableChapters = chapters.filter((chapter) => Boolean(chapter.url?.trim()));
    const firstChapter = readableChapters[0];
    chapterUrl = firstChapter?.url.trim() ?? null;
    chapterName = firstChapter?.name ?? null;
    bookName = catalog.detail.name;
    bookAuthor = catalog.detail.author;
    bookContext = createLegadoBookContext(
      {
        bookUrl,
        tocUrl: catalog.detail.tocUrl,
        name: catalog.detail.name,
        author: catalog.detail.author,
        kind: catalog.detail.kind,
        coverUrl: catalog.detail.coverUrl,
        intro: catalog.detail.intro,
        latestChapterTitle: catalog.detail.lastChapter,
        updateTime: catalog.detail.updateTime,
        wordCount: catalog.detail.wordCount,
        downloadUrls: catalog.detail.downloadUrls,
      },
      bookContext,
    );

    if (firstChapter) {
      chapterContext = createLegadoChapterContext({
        url: firstChapter.url,
        title: firstChapter.name,
        baseUrl: bookUrl,
        bookUrl,
        index: 0,
        tag: firstChapter.updateTime,
      });
      const nextChapter = readableChapters[1] ?? readableChapters[0];
      nextChapterUrl = nextChapter?.url?.trim() ?? '';
    }

    if (chapters.length > 0) {
      addStep({
        key: 'catalog',
        status: 'success',
        count: chapters.length,
        elapsedMs: Date.now() - catalogStartedAt,
        message: catalog.detail.name,
      });
    } else {
      addStep({
        key: 'catalog',
        status: 'empty',
        count: 0,
        elapsedMs: Date.now() - catalogStartedAt,
        message: '目录解析结果为空，请检查书源的目录规则',
      });
    }
  } catch (error) {
    if (stopped() || isCancelledError(error)) {
      addStep(skippedByStop('catalog'));
      addSkippedRemainder('catalog', '已停止测试');

      return finishCancelled();
    }

    if (error instanceof AppError && error.code === 'TOC_EMPTY') {
      addStep({
        key: 'catalog',
        status: 'empty',
        count: 0,
        elapsedMs: Date.now() - catalogStartedAt,
        message: getErrorMessage(error),
      });
    } else {
      addStep({
        key: 'catalog',
        status: 'failed',
        count: 0,
        elapsedMs: Date.now() - catalogStartedAt,
        message: getErrorMessage(error),
      });
    }
  }

  // 段评探测依赖目录首章：目录未通过时记为未执行，探测结果不改变测试结论
  if (depth === 'review') {
    if (stopped()) {
      addStep(skippedByStop('review'));
      return finishCancelled();
    }

    if (status !== 'success') {
      addStep(skippedStep('review', '前置目录未通过'));
      return finish();
    }

    if (!chapterUrl) {
      addStep(skippedStep('review', '目录中没有可用的章节地址'));
      return finish();
    }

    const probeStartedAt = Date.now();

    try {
      const outcome = await probeSourceReview(
        sourceId,
        {
          book: { title: bookName, author: bookAuthor, url: bookUrl },
          chapter: { title: chapterName, url: chapterUrl, index: 0 },
        },
        { signal: cancel.signal },
      );

      // 探测期间被停止：不按成功收尾，也不写回书源健康状态
      if (stopped()) {
        addStep(skippedByStop('review'));
        return finishCancelled();
      }

      addStep({ key: 'review', ...outcome });
    } catch (error) {
      if (stopped() || isCancelledError(error)) {
        addStep(skippedByStop('review'));
        return finishCancelled();
      }

      addStep({
        key: 'review',
        status: 'failed',
        count: 0,
        elapsedMs: Date.now() - probeStartedAt,
        message: getErrorMessage(error),
      });
    }

    return finish();
  }

  if (depth !== 'content') {
    return finish();
  }

  if (stopped()) {
    addStep(skippedByStop('content'));
    return finishCancelled();
  }

  if (status !== 'success') {
    addStep(skippedStep('content', '前置目录未通过'));
    return finish();
  }

  if (!chapterUrl) {
    addStep({
      key: 'content',
      status: 'failed',
      count: 0,
      elapsedMs: 0,
      message: '目录中没有可用的章节地址',
    });
    return finish();
  }

  const contentStartedAt = Date.now();

  try {
    const content = await loadSourceContent(sourceId, chapterUrl, {
      signal: cancel.signal,
      shouldStop: cancel.shouldStop,
      ...(bookContext ? { book: bookContext } : {}),
      ...(chapterContext ? { chapter: chapterContext } : {}),
      nextChapterUrl,
    });
    const length = content.text.trim().length;

    if (content.contentFallback) {
      addStep({
        key: 'content',
        status: 'empty',
        count: 0,
        elapsedMs: Date.now() - contentStartedAt,
        message: '书源未配置正文规则',
      });
    } else if (length > 0) {
      addStep({
        key: 'content',
        status: 'success',
        count: length,
        elapsedMs: Date.now() - contentStartedAt,
        message: chapterName,
      });
    } else {
      addStep({
        key: 'content',
        status: 'empty',
        count: 0,
        elapsedMs: Date.now() - contentStartedAt,
        message: '请求成功但正文为空',
      });
    }
  } catch (error) {
    if (stopped() || isCancelledError(error)) {
      addStep(skippedByStop('content'));
      return finishCancelled();
    }

    addStep({
      key: 'content',
      status: 'failed',
      count: 0,
      elapsedMs: Date.now() - contentStartedAt,
      message: getErrorMessage(error),
    });
  }

  return finish();
}

/**
 * 批量测源。
 *
 * 逐个复用单源测试（同样的请求、解析与日志），用固定数量的 worker 控制并发，
 * 避免一次对几十上百个书源同时发起请求。结果按传入顺序返回。
 * 传入非空关键词时所有书源统一使用该关键词；
 * 关键词留空时使用各书源自己的 ruleSearch.checkKeyWord（缺省为「我的」）。
 *
 * 测试深度为 catalog / content 时，搜索成功后继续用第一个可用的搜索结果
 * 抓详情与目录，再取首个非分卷章节抓正文，每一步单独记录耗时与结果。
 * 深度为 explore 时在搜索之后探测发现分类第 1 页，为 review 时在目录之后探测首章段评；
 * 这两步是可选能力探测，未配置、无数据或失败只记录在该步，不改变书源的测试结论。
 */
export async function testSourcesBatch(
  sourceIds: readonly string[],
  keyword: string,
  options: SourceBatchTestOptions = {},
): Promise<SourceBatchTestItem[]> {
  const keywordText = keyword.trim();

  if (sourceIds.length === 0) {
    return [];
  }

  const depth = options.depth ?? 'content';
  const configured = options.concurrency ?? getNetworkSettings().searchConcurrency;
  const workerCount = Math.max(1, Math.min(configured, sourceIds.length));
  const results: SourceBatchTestItem[] = [];
  const controller = new AbortController();
  let cursor = 0;
  let done = 0;

  const checkStop = () => {
    if (options.shouldStop?.() && !controller.signal.aborted) {
      controller.abort();
    }
  };
  const stopWatcher = options.shouldStop !== undefined ? setInterval(checkStop, 100) : null;

  const runWorker = async (): Promise<void> => {
    while (true) {
      checkStop();

      if (controller.signal.aborted) {
        return;
      }

      const index = cursor;
      cursor += 1;

      if (index >= sourceIds.length) {
        return;
      }

      const sourceId = sourceIds[index];

      if (!sourceId) {
        continue;
      }

      const item = await runBatchItem(sourceId, keywordText, depth, {
        shouldStop: options.shouldStop,
        signal: controller.signal,
      });
      results.push(item);
      done += 1;
      options.onProgress?.(item, done, sourceIds.length);
    }
  };

  try {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  } finally {
    if (stopWatcher !== null) {
      clearInterval(stopWatcher);
    }
  }

  const order = new Map(sourceIds.map((id, index) => [id, index]));

  return results.sort((left, right) => {
    return (order.get(left.sourceId) ?? 0) - (order.get(right.sourceId) ?? 0);
  });
}
