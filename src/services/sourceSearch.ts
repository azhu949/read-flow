import { requestSourceContent } from '@/engine/legado-js/transport';
import {
  buildSearchRequest,
  parseSearchResults,
  readLegadoSearchConfig,
  type SourceSearchBook,
} from '@/engine/source/legadoSearch';
import { loadSources } from '@/services/bookSources';
import { loadNetworkSettings } from '@/services/networkSettings';
import {
  createRuleRunner,
  createSourceRuntime,
  flushSourceRuntime,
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
}

export async function searchAcrossSources(
  keyword: string,
  onProgress?: (done: number, total: number) => void,
): Promise<MultiSourceSearchResult> {
  const trimmed = keyword.trim();

  if (!trimmed) {
    throw new AppError('VALIDATION_FAILED', '请输入搜索关键词');
  }

  const data = await loadSources({ enabledOnly: true, limit: 500 });
  const sources = data.sources.filter((source) => source.enabledSearch).slice(0, MAX_SOURCES);

  if (sources.length === 0) {
    throw new AppError('VALIDATION_FAILED', '没有可用的搜索书源，请先在书源页导入并启用');
  }

  const { searchConcurrency } = await loadNetworkSettings();
  const groups: (SourceSearchGroup | undefined)[] = new Array(sources.length);
  let cursor = 0;
  let done = 0;

  const worker = async (): Promise<void> => {
    while (cursor < sources.length) {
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
        const runner = createRuleRunner(runtime);
        const config = readLegadoSearchConfig(source.rawConfig);
        const request = await buildSearchRequest(source.url, config, trimmed, runner);
        const response = await requestSourceContent(request.url, {
          method: request.method,
          headers: request.headers,
          body: request.body,
        });
        const books = await parseSearchResults(response.text, config, response.url, runner);

        groups[index] = {
          sourceId: source.id,
          sourceName: source.name,
          sourceUrl: source.url,
          books,
          error: null,
          elapsedMs: Date.now() - startedAt,
        };
      } catch (error) {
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
        if (runtime) {
          await flushSourceRuntime(runtime).catch(() => undefined);
        }

        done += 1;
        onProgress?.(done, sources.length);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(searchConcurrency, sources.length) }, () => worker()),
  );

  const resolvedGroups = groups.filter((group): group is SourceSearchGroup => Boolean(group));

  return {
    groups: resolvedGroups,
    totalBooks: resolvedGroups.reduce((total, group) => total + group.books.length, 0),
    searchedSources: sources.length,
    failedSources: resolvedGroups.filter((group) => group.error !== null).length,
  };
}
