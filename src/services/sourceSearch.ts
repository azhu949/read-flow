import { requestSourceContent } from '@/engine/legado-js/transport';
import {
  buildSearchRequest,
  parseSearchResults,
  readLegadoSearchConfig,
  type SourceSearchBook,
} from '@/engine/source/legadoSearch';
import { loadSources } from '@/services/bookSources';
import { createRuleRunner, createSourceRuntime, flushSourceRuntime, type SourceRuntime } from '@/services/sourceScript';
import { appendSourceDebugLog } from '@/services/sourceDebugLogs';
import { AppError, getErrorMessage } from '@/utils/errors';

/**
 * 多书源并发搜索。
 *
 * 单次最多搜索 MAX_SOURCES 个书源，同时只发出 CONCURRENCY 个请求，
 * 单个书源失败不会中断整次搜索，失败原因随结果一起返回。
 */

const CONCURRENCY = 4;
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

/** 同名书籍聚合后的单个书源条目 */
export interface AggregatedSearchEntry {
  sourceId: string;
  sourceName: string;
  sourceUrl: string;
  book: SourceSearchBook;
}

/** 同名书籍聚合结果 */
export interface AggregatedSearchBook {
  key: string;
  name: string;
  author: string | null;
  latestChapter: string | null;
  entries: AggregatedSearchEntry[];
}

const NORMALIZE_PATTERN = /[\s《》「」『』()（）[\]【】·・,，.。:：;；!！?？'"“”‘’\-—_]+/g;

/** 归一化书名与作者：去掉空白、标点与书名号，统一小写 */
function normalizeText(value: string | null): string {
  return value ? value.toLowerCase().replace(NORMALIZE_PATTERN, '') : '';
}

/**
 * 把多书源搜索结果按「书名 + 作者」聚合成同一本书。
 *
 * 每个聚合项保留来源条目，每条结果只保留同书源同地址的一条，
 * 结果按来源数量降序排列，来源越多越靠前。
 */
export function aggregateSearchResults(
  groups: readonly SourceSearchGroup[],
): AggregatedSearchBook[] {
  const map = new Map<string, AggregatedSearchBook>();

  for (const group of groups) {
    for (const book of group.books) {
      const name = normalizeText(book.name);

      if (!name) {
        continue;
      }

      const key = `${name}|${normalizeText(book.author)}`;
      const entry: AggregatedSearchEntry = {
        sourceId: group.sourceId,
        sourceName: group.sourceName,
        sourceUrl: group.sourceUrl,
        book,
      };
      const existing = map.get(key);

      if (!existing) {
        map.set(key, {
          key,
          name: book.name,
          author: book.author,
          latestChapter: book.latestChapter,
          entries: [entry],
        });
        continue;
      }

      const duplicated = existing.entries.some(
        (item) => item.sourceId === entry.sourceId && item.book.bookUrl === entry.book.bookUrl,
      );

      if (!duplicated) {
        existing.entries.push(entry);
      }
    }
  }

  return [...map.values()].sort((left, right) => {
    if (left.entries.length !== right.entries.length) {
      return right.entries.length - left.entries.length;
    }

    return left.name.localeCompare(right.name);
  });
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

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, sources.length) }, () => worker()));

  const resolvedGroups = groups.filter((group): group is SourceSearchGroup => Boolean(group));

  return {
    groups: resolvedGroups,
    totalBooks: resolvedGroups.reduce((total, group) => total + group.books.length, 0),
    searchedSources: sources.length,
    failedSources: resolvedGroups.filter((group) => group.error !== null).length,
  };
}
