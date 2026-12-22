import type { ExploreEntry } from '@/engine/source/legadoExplore';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
import { normalizeSearchText, searchBookDedupKey } from '@/utils/searchRanking';
import { AppError } from '@/utils/errors';

import { loadNetworkSettings } from './networkSettings';
import { loadExploreBooks, loadExploreEntries } from './sourceExplore';

/**
 * 书城发现的多源聚合。
 *
 * 发现阶段：并发读取所有启用发现书源的 exploreUrl 分类，把分类名按「忽略空白与标点」
 * 归一化后聚合成同名分类；标题包含「排行 / 榜 / 热门 / 最新」的分类标记为榜单类，
 * 由页面统一汇入榜单聚合入口。
 *
 * 加载阶段：对选中的聚合分类（或榜单汇总）并发拉取各书源对应分类的书籍，
 * 按「书名 + 作者」归一化合并同一本书，记录出现该书的不同书源，并按来源数倒序排列。
 * 单个书源失败只影响自己，不中断其他书源。
 */

export interface ExploreAggregateSourceRef {
  sourceId: string;
  sourceName: string;
}

export interface ExploreAggregateEntry {
  ref: ExploreAggregateSourceRef;
  entry: ExploreEntry & { url: string };
}

export interface ExploreAggregateCategory {
  /** 归一化后的同名分类键 */
  key: string;
  /** 首次出现时的分类标题（原始标题，展示前由页面清洗装饰符号） */
  title: string;
  /** 榜单类分类：标题包含「排行 / 榜 / 热门 / 最新」 */
  ranking: boolean;
  entries: ExploreAggregateEntry[];
  /** 提供该分类的不同书源 id，保持首次出现顺序 */
  sourceIds: string[];
}

export interface ExploreAggregatedBookSource {
  sourceId: string;
  sourceName: string;
  book: SourceSearchBook;
}

export interface ExploreAggregatedBook {
  key: string;
  /** 合并后的展示信息，取首个来源的书并补齐缺失字段 */
  book: SourceSearchBook;
  /** 出现该书的不同书源，同一书源只记一次 */
  sources: ExploreAggregatedBookSource[];
}

export interface ExploreAggregateOptions {
  signal?: AbortSignal;
  /** 返回 true 时停止继续调度新请求，并放弃本次聚合结果 */
  shouldCancel?: () => boolean;
}

/** 单次聚合最多读取的发现书源数，避免启用大量书源时请求总量失控 */
const MAX_AGGREGATE_SOURCES = 60;
/** 单次聚合最多加载的分类条目数，避免榜单汇总请求总量过大 */
const MAX_AGGREGATE_ENTRIES = 60;

function isAggregateCanceled(options: ExploreAggregateOptions): boolean {
  return Boolean(options.shouldCancel?.()) || Boolean(options.signal?.aborted);
}

const RANKING_TITLE_PATTERN = /排行|榜|热门|最新/;

/** 分类标题是否属于榜单类（用原始标题判断，避免清洗装饰符号时误删） */
export function isRankingTitle(title: string): boolean {
  return RANKING_TITLE_PATTERN.test(title);
}

/** 当前生效的并发数，与多书源搜索共用「网络设置」 */
async function resolveConcurrency(): Promise<number> {
  const settings = await loadNetworkSettings();
  return Math.max(1, Math.min(64, Math.round(settings.searchConcurrency) || 4));
}

/** 固定并发的任务池，结果顺序与输入一致 */
async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
  shouldCancel?: () => boolean,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const worker = async () => {
    while (nextIndex < items.length && !shouldCancel?.()) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await task(items[index] as T, index);
    }
  };

  const workerCount = Math.min(Math.max(1, limit), items.length);

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return results;
}

/**
 * 汇总各发现书源的分类，按归一化分类名合并。
 *
 * 只收集带地址的分类；读取某个书源失败时跳过该源。
 */
export async function loadAggregateCategories(
  sources: readonly { id: string; name: string }[],
  options: ExploreAggregateOptions = {},
): Promise<ExploreAggregateCategory[]> {
  if (sources.length === 0) {
    return [];
  }

  const limitedSources = sources.slice(0, MAX_AGGREGATE_SOURCES);
  const concurrency = await resolveConcurrency();
  const resolved = await runWithConcurrency(
    limitedSources,
    concurrency,
    async (source) => {
      try {
        return { source, entries: await loadExploreEntries(source.id), ok: true };
      } catch (error) {
        if (error instanceof AppError && error.code === 'CANCELLED') {
          throw error;
        }

        return { source, entries: [] as ExploreEntry[], ok: false };
      }
    },
    () => isAggregateCanceled(options),
  );

  if (isAggregateCanceled(options)) {
    throw new AppError('CANCELLED', '已取消聚合分类加载');
  }

  if (resolved.every((item) => !item.ok)) {
    throw new AppError(
      'RULE_UNSUPPORTED',
      `聚合分类加载失败：全部 ${limitedSources.length} 个书源请求失败`,
    );
  }

  const groups = new Map<string, ExploreAggregateCategory>();

  resolved.forEach(({ source, entries }) => {
    entries.forEach((entry) => {
      if (!entry.url) {
        return;
      }

      const key = normalizeSearchText(entry.title);

      if (!key) {
        return;
      }

      let category = groups.get(key);

      if (!category) {
        category = {
          key,
          title: entry.title,
          ranking: isRankingTitle(entry.title),
          entries: [],
          sourceIds: [],
        };
        groups.set(key, category);
      } else if (!category.ranking && isRankingTitle(entry.title)) {
        category.ranking = true;
      }

      category.entries.push({
        ref: { sourceId: source.id, sourceName: source.name },
        entry: { ...entry, url: entry.url },
      });

      if (!category.sourceIds.includes(source.id)) {
        category.sourceIds.push(source.id);
      }
    });
  });

  return [...groups.values()];
}

/** 汇总所有榜单类分类的条目，同一书源的相同地址只保留一次 */
export function collectRankingEntries(
  categories: readonly ExploreAggregateCategory[],
): ExploreAggregateEntry[] {
  const seen = new Set<string>();
  const entries: ExploreAggregateEntry[] = [];

  categories.forEach((category) => {
    if (!category.ranking) {
      return;
    }

    category.entries.forEach((item) => {
      const dedupKey = `${item.ref.sourceId}|${item.entry.url}`;

      if (seen.has(dedupKey)) {
        return;
      }

      seen.add(dedupKey);
      entries.push(item);
    });
  });

  return entries;
}

/** 书名与作者都缺失时退回用地址当唯一键，避免不同空书被误合并 */
function resolveBookKey(book: SourceSearchBook): string {
  const baseKey = searchBookDedupKey(book);

  if (baseKey !== '|') {
    return baseKey;
  }

  return book.bookUrl ? `url:${book.bookUrl}` : '';
}

/**
 * 并发拉取一组分类条目的书籍，合并同一本书并标注来源。
 *
 * 结果按来源数降序排列，来源数相同时保持首次出现顺序。
 */
export async function loadAggregatedBooks(
  entries: readonly ExploreAggregateEntry[],
  options: ExploreAggregateOptions = {},
): Promise<ExploreAggregatedBook[]> {
  if (entries.length === 0) {
    return [];
  }

  const limitedEntries = entries.slice(0, MAX_AGGREGATE_ENTRIES);
  const concurrency = await resolveConcurrency();
  const fetched = await runWithConcurrency(
    limitedEntries,
    concurrency,
    async (item) => {
      try {
        const { books } = await loadExploreBooks(item.ref.sourceId, item.entry.url, options.signal);

        if (isAggregateCanceled(options)) {
          throw new AppError('CANCELLED', '已取消聚合书籍加载');
        }

        return { item, books, ok: true };
      } catch (error) {
        if (
          isAggregateCanceled(options) ||
          (error instanceof AppError && error.code === 'CANCELLED')
        ) {
          throw new AppError('CANCELLED', '已取消聚合书籍加载', error);
        }

        return { item, books: [] as SourceSearchBook[], ok: false };
      }
    },
    () => isAggregateCanceled(options),
  );

  if (isAggregateCanceled(options)) {
    throw new AppError('CANCELLED', '已取消聚合书籍加载');
  }

  if (fetched.every((item) => !item.ok)) {
    throw new AppError(
      'RULE_UNSUPPORTED',
      `聚合书籍加载失败：全部 ${limitedEntries.length} 个条目请求失败`,
    );
  }

  const merged = new Map<string, ExploreAggregatedBook>();

  fetched.forEach(({ item, books }) => {
    books.forEach((book) => {
      const key = resolveBookKey(book);

      if (!key) {
        return;
      }

      const existing = merged.get(key);
      const sourceInfo = {
        sourceId: item.ref.sourceId,
        sourceName: item.ref.sourceName,
        book,
      };

      if (!existing) {
        merged.set(key, { key, book, sources: [sourceInfo] });
        return;
      }

      if (existing.sources.some((source) => source.sourceId === item.ref.sourceId)) {
        return;
      }

      existing.sources.push(sourceInfo);
      existing.book = {
        ...existing.book,
        author: existing.book.author || book.author,
        coverUrl: existing.book.coverUrl || book.coverUrl,
        intro: existing.book.intro || book.intro,
        latestChapter: existing.book.latestChapter || book.latestChapter,
        updateTime: existing.book.updateTime || book.updateTime,
      };
    });
  });

  return [...merged.values()].sort((left, right) => right.sources.length - left.sources.length);
}
