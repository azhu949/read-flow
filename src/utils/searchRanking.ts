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
