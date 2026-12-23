import { createRepositories, getDatabase } from '@/database';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
import type { SourceSearchGroup } from '@/services/sourceSearch';

/**
 * 书城搜索缓存。
 *
 * 按「关键词 + 书源」粒度以 JSON 写入 app_settings（`bookstore.searchCache`），
 * 不新增表、不改数据库版本，也不随备份导出。只缓存成功返回的书源结果；
 * 命中有效缓存时先展示旧结果，搜索页再在后台刷新并覆盖。
 */

/** 缓存有效期：30 分钟 */
export const SEARCH_CACHE_TTL_MS = 30 * 60 * 1000;

const CACHE_KEY = 'bookstore.searchCache';
/** 最多保留的关键词条目数，避免设置项无限增大 */
const MAX_CACHED_KEYWORDS = 8;
/** 每个书源最多缓存的条目数，与结果页默认展示条数一致 */
const MAX_CACHED_BOOKS_PER_SOURCE = 20;
/** 单条设置总字符上限，超出后按更新时间从旧到新淘汰关键词条目 */
const MAX_CACHE_CHARS = 512 * 1024;
/** 缓存只保留列表展示与跳转所需字段，以下为保留字符串的长度上限 */
const MAX_CACHED_NAME_LENGTH = 200;
const MAX_CACHED_AUTHOR_LENGTH = 100;
const MAX_CACHED_LATEST_CHAPTER_LENGTH = 200;
const MAX_CACHED_UPDATE_TIME_LENGTH = 100;
const MAX_CACHED_URL_LENGTH = 2048;

interface CachedSourceGroup {
  sourceId: string;
  cachedAt: number;
  group: SourceSearchGroup;
}

interface CachedKeywordEntry {
  /** 归一化后的关键词（去首尾空白并转小写） */
  keyword: string;
  updatedAt: number;
  sources: CachedSourceGroup[];
}

function normalizeKeyword(keyword: string): string {
  return keyword.trim().toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function readNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function truncateOptionalString(value: string | null, maxLength: number): string | null {
  if (value === null) {
    return null;
  }

  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

/**
 * 缓存书籍只保留列表展示与跳转所需字段。
 *
 * 简介等长文本不写入缓存，并对保留字段做长度截断，避免单条设置持续膨胀。
 */
function toCachedBook(book: SourceSearchBook): SourceSearchBook {
  return {
    name: book.name.slice(0, MAX_CACHED_NAME_LENGTH),
    author: truncateOptionalString(book.author, MAX_CACHED_AUTHOR_LENGTH),
    bookUrl: truncateOptionalString(book.bookUrl, MAX_CACHED_URL_LENGTH),
    // 缓存必须保留书址来源标记，否则命中缓存后回落地址会被误判为可打开
    bookUrlFromRule: book.bookUrlFromRule !== false,
    coverUrl: truncateOptionalString(book.coverUrl, MAX_CACHED_URL_LENGTH),
    intro: null,
    kind: null,
    latestChapter: truncateOptionalString(book.latestChapter, MAX_CACHED_LATEST_CHAPTER_LENGTH),
    updateTime: truncateOptionalString(book.updateTime, MAX_CACHED_UPDATE_TIME_LENGTH),
    wordCount: null,
    ...(typeof book.type === 'number' ? { type: book.type } : {}),
  };
}

function normalizeBook(value: unknown): SourceSearchBook | null {
  if (!isRecord(value)) {
    return null;
  }

  const name = readString(value.name);

  if (!name) {
    return null;
  }

  // 旧缓存缺少书址来源标记，无法区分回落地址，丢弃后等待重新搜索
  if (typeof value.bookUrlFromRule !== 'boolean') {
    return null;
  }

  return toCachedBook({
    name,
    author: readOptionalString(value.author),
    bookUrl: readOptionalString(value.bookUrl),
    bookUrlFromRule: value.bookUrlFromRule,
    coverUrl: readOptionalString(value.coverUrl),
    intro: readOptionalString(value.intro),
    kind: readOptionalString(value.kind),
    latestChapter: readOptionalString(value.latestChapter),
    updateTime: readOptionalString(value.updateTime),
    wordCount: readOptionalString(value.wordCount),
    ...(typeof value.type === 'number' && Number.isInteger(value.type) ? { type: value.type } : {}),
  });
}

function normalizeCachedGroup(value: unknown): SourceSearchGroup | null {
  if (!isRecord(value)) {
    return null;
  }

  const sourceId = readString(value.sourceId);
  const sourceName = readString(value.sourceName);

  if (!sourceId || !sourceName) {
    return null;
  }

  const books = Array.isArray(value.books)
    ? value.books.map(normalizeBook).filter((book): book is SourceSearchBook => Boolean(book))
    : [];

  return {
    sourceId,
    sourceName,
    sourceUrl: typeof value.sourceUrl === 'string' ? value.sourceUrl : '',
    books,
    error: null,
    elapsedMs: readNumber(value.elapsedMs),
  };
}

function normalizeCachedSource(value: unknown): CachedSourceGroup | null {
  if (!isRecord(value)) {
    return null;
  }

  const sourceId = readString(value.sourceId);
  const group = normalizeCachedGroup(value.group);

  if (!sourceId || !group) {
    return null;
  }

  return {
    sourceId,
    cachedAt: readNumber(value.cachedAt),
    group,
  };
}

function parseEntries(raw: string | null): CachedKeywordEntry[] {
  if (!raw) {
    return [];
  }

  let value: unknown;

  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }

  if (!Array.isArray(value)) {
    return [];
  }

  const entries: CachedKeywordEntry[] = [];

  value.forEach((item) => {
    if (!isRecord(item)) {
      return;
    }

    const keyword = readString(item.keyword);

    if (!keyword) {
      return;
    }

    const sources = Array.isArray(item.sources)
      ? item.sources
          .map(normalizeCachedSource)
          .filter((source): source is CachedSourceGroup => Boolean(source))
      : [];

    if (sources.length === 0) {
      return;
    }

    entries.push({
      keyword,
      updatedAt: readNumber(item.updatedAt),
      sources,
    });
  });

  return entries;
}

function isFresh(cachedAt: number, now: number): boolean {
  return cachedAt > 0 && cachedAt <= now && now - cachedAt <= SEARCH_CACHE_TTL_MS;
}

/** 读取关键词在有效期内（30 分钟）的缓存结果；无缓存或读取失败时返回空数组。 */
export async function loadSearchCache(keyword: string): Promise<SourceSearchGroup[]> {
  const normalized = normalizeKeyword(keyword);

  if (!normalized) {
    return [];
  }

  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const entries = parseEntries(await repositories.settings.get(CACHE_KEY));
    const entry = entries.find((item) => item.keyword === normalized);

    if (!entry) {
      return [];
    }

    const now = Date.now();

    return entry.sources.filter((item) => isFresh(item.cachedAt, now)).map((item) => item.group);
  } catch {
    return [];
  }
}

let writeQueue: Promise<void> = Promise.resolve();

export interface SaveSearchResultsOptions {
  /** 本次实际参与搜索的书源 id，未参与的旧缓存会被清理 */
  activeSourceIds?: readonly string[];
}

/**
 * 写入一次搜索的成功结果。
 *
 * 相同关键词下按书源覆盖，刷新失败的参与书源仍保留旧缓存到过期；未参与本次搜索的书源
 * 会从缓存中移除。写入前清理过期条目，并把关键词数量限制在 MAX_CACHED_KEYWORDS。
 * 多个写入串行执行，避免交错读改写。
 */
export function saveSearchResults(
  keyword: string,
  groups: readonly SourceSearchGroup[],
  options: SaveSearchResultsOptions = {},
): Promise<void> {
  const normalized = normalizeKeyword(keyword);

  if (!normalized) {
    return Promise.resolve();
  }

  const task = async (): Promise<void> => {
    try {
      const db = await getDatabase();
      const repositories = createRepositories(db);
      const now = Date.now();
      const entries = parseEntries(await repositories.settings.get(CACHE_KEY))
        .map((entry) => ({
          ...entry,
          sources: entry.sources.filter((source) => isFresh(source.cachedAt, now)),
        }))
        .filter((entry) => entry.sources.length > 0);

      const existing = entries.find((entry) => entry.keyword === normalized);
      const activeSourceIds = options.activeSourceIds ? new Set(options.activeSourceIds) : null;
      const mergedSources = new Map<string, CachedSourceGroup>();

      groups.forEach((group) => {
        if (group.error !== null) {
          return;
        }

        mergedSources.set(group.sourceId, {
          sourceId: group.sourceId,
          cachedAt: now,
          group: {
            ...group,
            books: group.books.slice(0, MAX_CACHED_BOOKS_PER_SOURCE).map(toCachedBook),
            error: null,
          },
        });
      });

      existing?.sources.forEach((source) => {
        if (activeSourceIds && !activeSourceIds.has(source.sourceId)) {
          return;
        }

        if (!mergedSources.has(source.sourceId)) {
          mergedSources.set(source.sourceId, source);
        }
      });

      const nextEntry: CachedKeywordEntry = {
        keyword: normalized,
        updatedAt: now,
        sources: Array.from(mergedSources.values()),
      };

      const orderedEntries = [nextEntry, ...entries.filter((entry) => entry.keyword !== normalized)]
        .filter((entry) => entry.sources.length > 0)
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .slice(0, MAX_CACHED_KEYWORDS);

      const keptEntries = orderedEntries.filter((entry) => entry.keyword === normalized);
      const otherEntries = orderedEntries.filter((entry) => entry.keyword !== normalized);
      let serialized = JSON.stringify(keptEntries);

      for (const entry of otherEntries) {
        const candidate = [...keptEntries, entry];
        const candidateSerialized = JSON.stringify(candidate);

        if (candidateSerialized.length > MAX_CACHE_CHARS) {
          break;
        }

        keptEntries.push(entry);
        serialized = candidateSerialized;
      }

      await repositories.settings.set(CACHE_KEY, serialized);
    } catch {
      // 缓存不是关键数据，写入失败不影响搜索
    }
  };

  writeQueue = writeQueue.then(task, task);

  return writeQueue;
}

/**
 * 合并缓存结果与后台刷新结果。
 *
 * 保留缓存的书源顺序；刷新成功的书源用新结果覆盖，刷新中尚未返回的书源继续展示缓存，
 * 避免结果列表在后台刷新过程中闪烁或消失。刷新失败时保留缓存书目但带入失败的 error，
 * 便于继续统计失败数；传入 activeSourceIds 时过滤掉本次未参与搜索的书源。
 */
export function mergeCachedSearchGroups(
  cachedGroups: readonly SourceSearchGroup[],
  freshGroups: readonly SourceSearchGroup[],
  activeSourceIds?: readonly string[],
): SourceSearchGroup[] {
  if (cachedGroups.length === 0) {
    return [...freshGroups];
  }

  const freshById = new Map(freshGroups.map((group) => [group.sourceId, group]));
  const activeIds = activeSourceIds ? new Set(activeSourceIds) : null;
  const merged: SourceSearchGroup[] = [];
  const included = new Set<string>();

  cachedGroups.forEach((cached) => {
    if (activeIds && !activeIds.has(cached.sourceId)) {
      return;
    }

    included.add(cached.sourceId);

    const fresh = freshById.get(cached.sourceId);

    if (!fresh) {
      merged.push(cached);
      return;
    }

    if (fresh.error !== null && cached.books.length > 0) {
      merged.push({ ...cached, error: fresh.error, elapsedMs: fresh.elapsedMs });
      return;
    }

    merged.push(fresh);
  });

  freshGroups.forEach((fresh) => {
    if (!included.has(fresh.sourceId)) {
      merged.push(fresh);
    }
  });

  return merged;
}
