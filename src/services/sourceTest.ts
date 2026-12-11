import { requestSourceContent } from '@/engine/legado-js/transport';
import {
  buildSearchRequest,
  parseSearchResults,
  readLegadoSearchConfig,
  type SourceSearchBook,
} from '@/engine/source/legadoSearch';
import { loadBookSource, recordSourceError } from '@/services/bookSources';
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
