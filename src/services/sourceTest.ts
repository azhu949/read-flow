import { requestSourceContent } from '@/engine/legado-js/transport';
import {
  buildSearchRequest,
  parseSearchResults,
  readLegadoSearchConfig,
  type SourceSearchBook,
} from '@/engine/source/legadoSearch';
import { loadBookSource, recordSourceError } from '@/services/bookSources';
import { getNetworkSettings } from '@/services/networkSettings';
import {
  createRuleRunner,
  flushSourceRuntime,
  loadSourceRuntime,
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

export async function testSourceSearch(
  sourceId: string,
  keyword: string,
): Promise<SourceSearchTestResult> {
  const trimmed = keyword.trim();

  if (!trimmed) {
    throw new AppError('VALIDATION_FAILED', '请输入搜索关键词');
  }

  const startedAt = Date.now();
  let sourceName = '';
  let requestUrl = '';
  let runtime: SourceRuntime | null = null;

  try {
    const { source } = await loadBookSource(sourceId);
    sourceName = source.name;

    runtime = await loadSourceRuntime(sourceId);
    const runner = createRuleRunner(runtime);
    const config = readLegadoSearchConfig(source.rawConfig);
    const request = await buildSearchRequest(source.url, config, trimmed, runner);
    requestUrl = request.url;

    const response = await requestSourceContent(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
    });

    const books = await parseSearchResults(response.text, config, response.url, runner);
    const elapsedMs = Date.now() - startedAt;

    await recordSourceError(sourceId, null).catch(() => undefined);
    await appendSourceDebugLog({
      sourceId,
      level: 'info',
      message: `搜索「${trimmed}」成功，解析到 ${books.length} 条结果`,
      detail: requestUrl,
    }).catch(() => undefined);

    return {
      sourceId,
      sourceName,
      keyword: trimmed,
      requestUrl: response.url,
      elapsedMs,
      total: books.length,
      books,
    };
  } catch (error) {
    const message = getErrorMessage(error);

    await recordSourceError(sourceId, message).catch(() => undefined);
    await appendSourceDebugLog({
      sourceId,
      level: 'error',
      message: `搜索「${trimmed}」失败：${message}`,
      detail: requestUrl || null,
    }).catch(() => undefined);

    throw error instanceof AppError ? error : new AppError('UNKNOWN', message, error);
  } finally {
    if (runtime) {
      await flushSourceRuntime(runtime).catch(() => undefined);
    }
  }
}

export interface SourceBatchTestItem {
  sourceId: string;
  /** 失败时可能为空，页面用书源列表里的名称兜底 */
  sourceName: string;
  /** success 有解析结果；empty 请求成功但没解析到结果；failed 请求失败 */
  status: 'success' | 'empty' | 'failed';
  /** 解析到的结果条数，失败时为 0 */
  total: number;
  elapsedMs: number;
  /** 失败原因，或「请求成功但没有结果」这类提示 */
  message: string | null;
}

export interface SourceBatchTestOptions {
  /** 并发数，默认取「网络设置」里的搜索并发 */
  concurrency?: number;
  onProgress?: (item: SourceBatchTestItem, done: number, total: number) => void;
  shouldStop?: () => boolean;
}

async function runBatchItem(sourceId: string, keyword: string): Promise<SourceBatchTestItem> {
  try {
    const result = await testSourceSearch(sourceId, keyword);
    const hasResults = result.total > 0;

    return {
      sourceId,
      sourceName: result.sourceName,
      status: hasResults ? 'success' : 'empty',
      total: result.total,
      elapsedMs: result.elapsedMs,
      message: hasResults ? null : '请求成功但没有解析到结果',
    };
  } catch (error) {
    return {
      sourceId,
      sourceName: '',
      status: 'failed',
      total: 0,
      elapsedMs: 0,
      message: getErrorMessage(error),
    };
  }
}

/**
 * 批量测源。
 *
 * 逐个复用单源测试（同样的请求、解析与日志），用固定数量的 worker 控制并发，
 * 避免一次对几十上百个书源同时发起请求。结果按传入顺序返回。
 */
export async function testSourcesBatch(
  sourceIds: readonly string[],
  keyword: string,
  options: SourceBatchTestOptions = {},
): Promise<SourceBatchTestItem[]> {
  const trimmed = keyword.trim();

  if (!trimmed) {
    throw new AppError('VALIDATION_FAILED', '请输入搜索关键词');
  }

  if (sourceIds.length === 0) {
    return [];
  }

  const configured = options.concurrency ?? getNetworkSettings().searchConcurrency;
  const workerCount = Math.max(1, Math.min(configured, sourceIds.length));
  const results: SourceBatchTestItem[] = [];
  let cursor = 0;
  let done = 0;

  const runWorker = async (): Promise<void> => {
    while (true) {
      if (options.shouldStop?.()) {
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

      const item = await runBatchItem(sourceId, trimmed);
      results.push(item);
      done += 1;
      options.onProgress?.(item, done, sourceIds.length);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  const order = new Map(sourceIds.map((id, index) => [id, index]));

  return results.sort((left, right) => {
    return (order.get(left.sourceId) ?? 0) - (order.get(right.sourceId) ?? 0);
  });
}
