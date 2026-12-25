import type { BookSource } from '@/domain';
import { isJsSource } from '@/engine/source/legadoConfig';
import {
  buildSearchRequest,
  parseSearchResults,
  readLegadoSearchConfig,
  type SourceSearchBook,
} from '@/engine/source/legadoSearch';
import { loadBookSource, loadSources } from '@/services/bookSources';
import { runJsSourceSearch } from '@/services/jsSource';
import { loadNetworkSettings } from '@/services/networkSettings';
import {
  createRuleRunner,
  createSourceRuntime,
  flushSourceRuntime,
  requestRuntimeSourceContent,
  type SourceRuntime,
} from '@/services/sourceScript';
import { appendSourceDebugLog } from '@/services/sourceDebugLogs';
import { AppError, getErrorMessage } from '@/utils/errors';

/**
 * 多书源并发搜索。
 *
 * 单次最多搜索 MAX_SOURCES 个书源，同时发出的请求数取自「我的 → 网络设置」
 * （1-64，默认 4），单个书源失败不会中断整次搜索，失败原因随结果一起返回。
 */

const MAX_SOURCES = 30;

export interface SourceSearchGroup {
  sourceId: string;
  sourceName: string;
  sourceUrl: string;
  books: SourceSearchBook[];
  error: string | null;
  elapsedMs: number;
}

export interface MultiSourceSearchResult {
  groups: SourceSearchGroup[];
  totalBooks: number;
  searchedSources: number;
  failedSources: number;
  canceled: boolean;
}

export interface SearchAcrossSourcesOptions {
  /** 已加载的书源列表；传入时不再重复读取数据库 */
  sources?: readonly BookSource[];
  /** 本次搜索最多使用的书源数量，不超过 MAX_SOURCES */
  maxSources?: number;
  shouldCancel?: () => boolean;
  signal?: AbortSignal;
  /** 显式传入 sources 时是否忽略 enabledSearch 过滤（书源详情内的指定书源搜索） */
  ignoreEnabledSearch?: boolean;
  /** 每个书源完成后回调当前已返回的结果（按书源原顺序），用于渐进展示 */
  onUpdate?: (result: MultiSourceSearchResult) => void;
  /** 书源列表确定后回调本次参与搜索的 sourceId 列表 */
  onSourcesResolved?: (sourceIds: readonly string[]) => void;
}

export async function searchAcrossSources(
  keyword: string,
  onProgress?: (done: number, total: number) => void,
  options: SearchAcrossSourcesOptions = {},
): Promise<MultiSourceSearchResult> {
  const trimmed = keyword.trim();

  if (!trimmed) {
    throw new AppError('VALIDATION_FAILED', '请输入搜索关键词');
  }

  const isCanceled = () => Boolean(options.shouldCancel?.()) || Boolean(options.signal?.aborted);

  const rawSources =
    options.sources ?? (await loadSources({ enabledOnly: true, limit: 500 })).sources;
  const maxSources = Math.max(1, Math.min(options.maxSources ?? MAX_SOURCES, MAX_SOURCES));
  const searchableSources = options.ignoreEnabledSearch
    ? rawSources
    : rawSources.filter((source) => source.enabledSearch);
  const sources = searchableSources.slice(0, maxSources);

  if (sources.length === 0) {
    throw new AppError('VALIDATION_FAILED', '没有可用的搜索书源，请先在书源页导入并启用');
  }

  options.onSourcesResolved?.(sources.map((source) => source.id));

  const { searchConcurrency } = await loadNetworkSettings();
  const groups: (SourceSearchGroup | undefined)[] = new Array(sources.length);
  let cursor = 0;
  let done = 0;
  let canceled = false;

  const buildResult = (): MultiSourceSearchResult => {
    const resolvedGroups = groups.filter((group): group is SourceSearchGroup => Boolean(group));

    return {
      groups: resolvedGroups,
      totalBooks: resolvedGroups.reduce((total, group) => total + group.books.length, 0),
      searchedSources: resolvedGroups.length,
      failedSources: resolvedGroups.filter((group) => group.error !== null).length,
      canceled: canceled || isCanceled(),
    };
  };

  const worker = async (): Promise<void> => {
    while (cursor < sources.length && !canceled && !isCanceled()) {
      const index = cursor;
      cursor += 1;

      const source = sources[index];

      if (!source) {
        continue;
      }

      const startedAt = Date.now();
      let runtime: SourceRuntime | null = null;

      try {
        runtime = await createSourceRuntime(source);
        const activeRuntime = runtime;
        let books: SourceSearchBook[];

        if (isJsSource(activeRuntime.config)) {
          // 纯 JS 单文件书源：执行 mainJs 的 search(key, page)
          books = await runJsSourceSearch(activeRuntime, trimmed, 1, { signal: options.signal });
        } else {
          const runner = createRuleRunner(activeRuntime);
          const config = readLegadoSearchConfig(source.rawConfig);
          const request = await buildSearchRequest(source.url, config, trimmed, runner);

          if (canceled || isCanceled()) {
            canceled = true;
            break;
          }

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

          if (canceled || isCanceled()) {
            canceled = true;
            break;
          }

          books = await parseSearchResults(
            response.text,
            config,
            response.url,
            runner,
            undefined,
            request.url,
          );
        }

        if (canceled || isCanceled()) {
          canceled = true;
          break;
        }

        groups[index] = {
          sourceId: source.id,
          sourceName: source.name,
          sourceUrl: source.url,
          books,
          error: null,
          elapsedMs: Date.now() - startedAt,
        };
      } catch (error) {
        if (isCanceled() || (error instanceof AppError && error.code === 'CANCELLED')) {
          canceled = true;
          break;
        }

        const message = getErrorMessage(error);

        groups[index] = {
          sourceId: source.id,
          sourceName: source.name,
          sourceUrl: source.url,
          books: [],
          error: message,
          elapsedMs: Date.now() - startedAt,
        };

        await appendSourceDebugLog({
          sourceId: source.id,
          level: 'warn',
          message: `多书源搜索「${trimmed}」失败：${message}`,
          detail: source.url,
        }).catch(() => undefined);
      } finally {
        if (!canceled && !isCanceled()) {
          done += 1;
          onProgress?.(done, sources.length);
          options.onUpdate?.(buildResult());
        }

        if (runtime) {
          await flushSourceRuntime(runtime).catch(() => undefined);
        }
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(searchConcurrency, sources.length) }, () => worker()),
  );

  return buildResult();
}

/**
 * 单个书源的指定页搜索，用于搜索结果的「加载更多」。
 *
 * 复用与多书源搜索相同的请求与解析流程，把 page 传给 searchUrl 的 `{{page}}`
 * 占位、POST 请求体与 `<js>` 搜索脚本；失败时把原因放进返回的 error 字段，
 * 便于结果页原地重试。
 */
export async function searchSourcePage(
  sourceId: string,
  keyword: string,
  page: number,
): Promise<SourceSearchGroup> {
  const trimmed = keyword.trim();
  const safePage = Math.max(1, Math.floor(page));

  if (!trimmed) {
    throw new AppError('VALIDATION_FAILED', '请输入搜索关键词');
  }

  const { source } = await loadBookSource(sourceId);
  const startedAt = Date.now();
  let runtime: SourceRuntime | null = null;

  try {
    runtime = await createSourceRuntime(source);
    const activeRuntime = runtime;
    let books: SourceSearchBook[];

    if (isJsSource(activeRuntime.config)) {
      books = await runJsSourceSearch(activeRuntime, trimmed, safePage);
    } else {
      const runner = createRuleRunner(activeRuntime);
      const config = readLegadoSearchConfig(source.rawConfig);
      const request = await buildSearchRequest(source.url, config, trimmed, runner, safePage);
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
        scriptValues: { key: trimmed, page: safePage, baseUrl: source.url },
        sourceUrl: source.url,
        concurrentRate: runtime.config.concurrentRate,
        urlTemplateEvaluated: true,
      });
      books = await parseSearchResults(
        response.text,
        config,
        response.url,
        runner,
        undefined,
        request.url,
      );
    }

    return {
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: source.url,
      books,
      error: null,
      elapsedMs: Date.now() - startedAt,
    };
  } catch (error) {
    const message = getErrorMessage(error);

    await appendSourceDebugLog({
      sourceId: source.id,
      level: 'warn',
      message: `书源「${source.name}」第 ${safePage} 页搜索「${trimmed}」失败：${message}`,
      detail: source.url,
    }).catch(() => undefined);

    return {
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: source.url,
      books: [],
      error: message,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    if (runtime) {
      await flushSourceRuntime(runtime).catch(() => undefined);
    }
  }
}
