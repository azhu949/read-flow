import type { SourceSearchBook } from '@/engine/source/legadoSearch';

/**
 * 搜索结果的关联度排序。
 *
 * 书源返回的顺序由各站点自己决定，同一关键词在多个书源之间的顺序也无法直接比较，
 * 因此这里用「关键词与书名/作者的字符串关系」算一个可比较的分值：
 * 书名完全相同 > 书名以关键词开头 > 书名包含关键词 > 书名高度相似 > 作者命中。
 *
 * 其中「高度相似」用编辑距离衡量，处理错别字/近义写法：
 * 搜《我在当铺鉴宝的那几年》时，书名《我在当铺鉴宝的那些年》只差一个字，应当排在前面。
 * 分值只用于排序与「最佳匹配」筛选，不影响抓取结果本身。
 */

const NAME_EXACT = 1000;
const NAME_PREFIX_BASE = 850;
const NAME_CONTAINS_BASE = 650;
/** 书名相似（编辑距离）能拿到的最高分，低于「直接包含关键词」。 */
const NAME_FUZZY_MAX = 680;
/** 相似度低于该值视为无关，避免只共享一两个字就拿到分数。 */
const NAME_FUZZY_MIN_SIMILARITY = 0.6;
const AUTHOR_EXACT = 450;
const AUTHOR_CONTAINS_BASE = 350;
const ALL_TOKENS_IN_NAME = 700;
const ALL_TOKENS_ANYWHERE = 500;

/** 「最佳匹配」收录的最低关联度；低于该分值只当作书源的模糊返回。 */
export const MIN_BEST_MATCH_SCORE = 300;

/** 书名里的空白、标点、书名号等不影响匹配，先统一去掉再比较。 */
const IGNORED_PATTERN = /[\s《》〈〉「」『』【】[\]()（）·・,，.。:：;；!！?？'"“”‘’\-—_/\\|~]+/g;

export function normalizeSearchText(value: string | null | undefined): string {
  return (value ?? '').toLowerCase().replace(IGNORED_PATTERN, '');
}

function levenshteinDistance(left: string, right: string): number {
  if (left.length === 0) {
    return right.length;
  }

  if (right.length === 0) {
    return left.length;
  }

  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);

  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];

    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;

      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }

    previous = current;
  }

  return previous[right.length];
}

function scoreFuzzy(name: string, key: string): number {
  const longest = Math.max(name.length, key.length);
  const shortest = Math.min(name.length, key.length);

  // 长度相差太大说明不是同一本书，不必算编辑距离。
  if (longest === 0 || shortest / longest < 0.5) {
    return 0;
  }

  const similarity = 1 - levenshteinDistance(name, key) / longest;

  if (similarity < NAME_FUZZY_MIN_SIMILARITY) {
    return 0;
  }

  return Math.round(similarity * similarity * NAME_FUZZY_MAX);
}

function scoreName(name: string, key: string): number {
  if (!name || !key) {
    return 0;
  }

  if (name === key) {
    return NAME_EXACT;
  }

  const index = name.indexOf(key);

  if (index < 0) {
    return scoreFuzzy(name, key);
  }

  /** 关键词占书名的比例越高、出现位置越靠前，越像用户要找的那本书。 */
  const coverage = key.length / name.length;

  if (index === 0) {
    return NAME_PREFIX_BASE + Math.round(coverage * 100);
  }

  return NAME_CONTAINS_BASE + Math.round(coverage * 100) - Math.min(index * 2, 50);
}

function scoreAuthor(author: string, key: string): number {
  if (!author || !key) {
    return 0;
  }

  if (author === key) {
    return AUTHOR_EXACT;
  }

  return author.includes(key) ? AUTHOR_CONTAINS_BASE : 0;
}

function scoreTokens(name: string, author: string, tokens: string[]): number {
  if (tokens.length < 2) {
    return 0;
  }

  const inName = tokens.filter((token) => name.includes(token)).length;

  if (inName === tokens.length) {
    return ALL_TOKENS_IN_NAME;
  }

  const anywhere = tokens.filter((token) => name.includes(token) || author.includes(token)).length;

  return anywhere === tokens.length ? ALL_TOKENS_ANYWHERE : 0;
}

/**
 * 计算一本书与关键词的关联度，0 表示书名和作者都与关键词无关。
 */
export function scoreBookMatch(
  book: Pick<SourceSearchBook, 'name' | 'author'>,
  keyword: string,
): number {
  const key = normalizeSearchText(keyword);

  if (!key) {
    return 0;
  }

  const name = normalizeSearchText(book.name);
  const author = normalizeSearchText(book.author);
  const tokens = keyword
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((token) => normalizeSearchText(token))
    .filter((token) => token.length > 0);

  return Math.max(
    scoreName(name, key),
    scoreAuthor(author, key),
    scoreTokens(name, author, tokens),
  );
}

export interface RankedSearchBook {
  book: SourceSearchBook;
  score: number;
  /** 原始顺序，用于同分时保持书源自身的排序。 */
  index: number;
}

/**
 * 按关联度倒序排列书籍，同分时保持原顺序（稳定排序）。
 */
export function rankSearchBooks(
  books: readonly SourceSearchBook[],
  keyword: string,
): RankedSearchBook[] {
  return books
    .map((book, index) => ({ book, index, score: scoreBookMatch(book, keyword) }))
    .sort((left, right) => right.score - left.score || left.index - right.index);
}

/** 同名同作者视为同一本书，用于「最佳匹配」去重。 */
export function searchBookDedupKey(book: SourceSearchBook): string {
  return `${normalizeSearchText(book.name)}|${normalizeSearchText(book.author)}`;
}

/** 搜索结果的来源信息，对应 Legado 的 origin（书源地址）。 */
export interface SearchItemSource {
  sourceId: string;
  sourceName: string;
  sourceUrl: string;
}

/** mergeSearchItems 的输入条目：书目 + 来源。 */
export interface SearchResultItem {
  book: SourceSearchBook;
  source: SearchItemSource;
}

/** 多源合并的四个桶，顺序即最终输出顺序（other 仅非精确模式追加在末尾）。 */
export type SearchMergeBucket = 'equal' | 'tags' | 'contains' | 'other';

export interface MergedSearchItemCandidate {
  book: SourceSearchBook;
  source: SearchItemSource;
}

export interface MergedSearchItem {
  book: SourceSearchBook;
  bucket: SearchMergeBucket;
  /** 来源去重集合，含 sourceId/sourceName/sourceUrl */
  origins: SearchItemSource[];
  /** 每个来源对应的书目，供「选择书源」展示与打开详情 */
  candidates: MergedSearchItemCandidate[];
}

export interface MergeSearchItemsOptions {
  /** 精确模式：为 true 时丢弃 other 桶（对齐参考，默认 false）。 */
  precision?: boolean;
  /** 已有合并结果（上一次 mergeSearchItems 的返回值），同一轮参与合并。 */
  existing?: readonly MergedSearchItem[];
  /**
   * 比较前对书名、作者、分类与关键词做归一化，默认保持原值（对齐参考的 === 与 includes）。
   * 书城搜索传入 normalizeSearchText，保持原有的「忽略空白与标点」同书归并。
   */
  normalizeText?: (value: string) => string;
}

function sourceKey(source: SearchItemSource): string {
  return `${source.sourceId}\u0000${source.sourceUrl}`;
}

function cloneSource(source: SearchItemSource): SearchItemSource {
  return {
    sourceId: source.sourceId,
    sourceName: source.sourceName,
    sourceUrl: source.sourceUrl,
  };
}

interface BucketEntry {
  item: MergedSearchItem;
  originKeys: Set<string>;
}

/** 跨桶合并时条目的桶优先级：数字越小优先级越高 */
export const BUCKET_PRIORITY: Record<SearchMergeBucket, number> = {
  equal: 0,
  tags: 1,
  contains: 2,
  other: 3,
};

/**
 * 多源搜索结果合并（移植 Legado SearchModel.mergeItems）。
 *
 * 四个桶：equal（书名或作者等于关键词）、tags（分类含关键词）、
 * contains（书名或作者含关键词）、other（非精确模式下的其余结果）。
 * 同名同作者跨桶合并 origins，条目归入优先级最高的桶（equal > tags > contains > other），
 * 同一桶内按 origins 数量降序排列；输出顺序为 equal + tags + contains（+ other）。
 *
 * 与参考实现一致：已有结果先入桶、新结果后入桶，同书保留先到条目的书目身份；
 * 去重改为跨桶 Map 索引，按来源数与条目数线性处理。
 */
export function mergeSearchItems(
  items: readonly SearchResultItem[],
  keyword: string,
  options: MergeSearchItemsOptions = {},
): MergedSearchItem[] {
  const precision = options.precision === true;
  const normalizeText = options.normalizeText ?? ((value: string) => value);
  const key = normalizeText(keyword);

  const buckets: Record<SearchMergeBucket, Map<string, BucketEntry>> = {
    equal: new Map(),
    tags: new Map(),
    contains: new Map(),
    other: new Map(),
  };
  // 跨桶 identity 索引：同名同作者在各桶间只保留一个条目
  const entryIndex = new Map<string, { bucket: SearchMergeBucket; entry: BucketEntry }>();

  const bookName = (book: SourceSearchBook) => normalizeText(book.name);
  const bookAuthor = (book: SourceSearchBook) =>
    book.author === null ? null : normalizeText(book.author);
  const bookIdentity = (book: SourceSearchBook) =>
    JSON.stringify([bookName(book), bookAuthor(book)]);

  const bucketOf = (book: SourceSearchBook): SearchMergeBucket | null => {
    const name = bookName(book);
    const author = bookAuthor(book);

    if (name === key || (author !== null && author === key)) {
      return 'equal';
    }

    if (book.kind && normalizeText(book.kind).includes(key)) {
      return 'tags';
    }

    if ((name && name.includes(key)) || (author !== null && author && author.includes(key))) {
      return 'contains';
    }

    return precision ? null : 'other';
  };

  const ensureEntry = (bucket: SearchMergeBucket, book: SourceSearchBook): BucketEntry => {
    const identity = bookIdentity(book);
    const existing = entryIndex.get(identity);

    if (existing) {
      // 命中更高优先级桶时整体迁移，保留已有 origins/candidates 与代表书目
      if (BUCKET_PRIORITY[bucket] < BUCKET_PRIORITY[existing.bucket]) {
        buckets[existing.bucket].delete(identity);
        existing.bucket = bucket;
        existing.entry.item.bucket = bucket;
        buckets[bucket].set(identity, existing.entry);
      }

      return existing.entry;
    }

    const entry: BucketEntry = {
      item: { book, bucket, origins: [], candidates: [] },
      originKeys: new Set<string>(),
    };

    buckets[bucket].set(identity, entry);
    entryIndex.set(identity, { bucket, entry });
    return entry;
  };

  const addEntry = (
    bucket: SearchMergeBucket,
    book: SourceSearchBook,
    source: SearchItemSource,
  ): void => {
    const entry = ensureEntry(bucket, book);
    const originKey = sourceKey(source);

    // 同一来源重复出现时只保留首次的来源与书目，保证 origins 与 candidates 一一对应。
    if (entry.originKeys.has(originKey)) {
      return;
    }

    entry.originKeys.add(originKey);

    const origin = cloneSource(source);
    entry.item.origins.push(origin);
    entry.item.candidates.push({ book, source: origin });
  };

  const absorbExisting = (existing: MergedSearchItem): void => {
    const candidates = [
      existing.bucket,
      bucketOf(existing.book),
      ...existing.candidates.map((candidate) => bucketOf(candidate.book)),
    ];
    let bucket: SearchMergeBucket | null = null;

    for (const candidate of candidates) {
      if (!candidate || (candidate === 'other' && precision)) {
        continue;
      }

      if (!bucket || BUCKET_PRIORITY[candidate] < BUCKET_PRIORITY[bucket]) {
        bucket = candidate;
      }
    }

    if (!bucket) {
      return;
    }

    const targetBucket = bucket;
    const candidateByOrigin = new Map<string, MergedSearchItemCandidate>();

    existing.candidates.forEach((candidate) => {
      candidateByOrigin.set(sourceKey(candidate.source), candidate);
    });

    existing.origins.forEach((origin) => {
      const candidate = candidateByOrigin.get(sourceKey(origin));
      addEntry(targetBucket, candidate?.book ?? existing.book, candidate?.source ?? origin);
    });

    // 兜底：candidates 中存在 origins 未列出的来源时也并入。
    existing.candidates.forEach((candidate) => {
      addEntry(targetBucket, candidate.book, candidate.source);
    });
  };

  for (const existing of options.existing ?? []) {
    absorbExisting(existing);
  }

  for (const item of items) {
    const bucket = bucketOf(item.book);

    if (bucket) {
      addEntry(bucket, item.book, item.source);
    }
  }

  const collectBucket = (bucket: SearchMergeBucket): MergedSearchItem[] =>
    Array.from(buckets[bucket].values())
      .map((entry) => entry.item)
      .sort((left, right) => right.origins.length - left.origins.length);

  const merged: MergedSearchItem[] = [
    ...collectBucket('equal'),
    ...collectBucket('tags'),
    ...collectBucket('contains'),
  ];

  if (!precision) {
    merged.push(...Array.from(buckets.other.values()).map((entry) => entry.item));
  }

  return merged;
}
