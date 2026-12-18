/**
 * RSS 文章短时缓存。
 *
 * 列表页已经解析出 feed 自带的正文/摘要，打开文章、阅读转书章节时
 * 直接复用，避免为同一篇文章反复请求文章页或重新翻 3 页 feed。
 * 只放内存，不落盘：正文的长期缓存仍由 chapter_contents 负责。
 */

interface CachedRssArticle {
  title: string | null;
  pubDate: string | null;
  image: string | null;
  sort: string | null;
  content: string | null;
  summary: string | null;
  expiresAt: number;
}

interface RssArticleLike {
  link: string;
  title?: string;
  pubDate?: string | null;
  image?: string | null;
  sort?: string | null;
  content?: string | null;
  summary?: string | null;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 200;

const cache = new Map<string, CachedRssArticle>();

function toKey(sourceId: string, link: string): string {
  return `${sourceId}\n${link}`;
}

function pruneExpired(now: number): void {
  cache.forEach((entry, key) => {
    if (entry.expiresAt <= now) {
      cache.delete(key);
    }
  });
}

function readMetaText(value: string | null | undefined): string | null {
  return value?.trim() ? value : null;
}

/** 记下列表里已经拿到的文章元数据、正文与摘要；空内容不占位置 */
export function rememberRssArticles(sourceId: string, articles: readonly RssArticleLike[]): void {
  const now = Date.now();

  articles.forEach((article) => {
    const link = article.link.trim();
    const title = readMetaText(article.title);
    const pubDate = readMetaText(article.pubDate);
    const image = readMetaText(article.image);
    const sort = readMetaText(article.sort);
    const content = article.content?.trim() ? article.content : null;
    const summary = article.summary?.trim() ? article.summary : null;

    if (!link || (!title && !pubDate && !image && !sort && !content && !summary)) {
      return;
    }

    const key = toKey(sourceId, link);

    // 重新插入，让最近使用的条目排到末尾
    cache.delete(key);
    cache.set(key, {
      title,
      pubDate,
      image,
      sort,
      content,
      summary,
      expiresAt: now + CACHE_TTL_MS,
    });
  });

  pruneExpired(now);

  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;

    if (oldest === undefined) {
      break;
    }

    cache.delete(oldest);
  }
}

export interface RssArticleSnapshot {
  title: string | null;
  pubDate: string | null;
  image: string | null;
  sort: string | null;
  content: string | null;
  summary: string | null;
}

/** 取列表缓存的文章元数据、正文与摘要；过期返回 null */
export function getRssArticleSnapshot(sourceId: string, link: string): RssArticleSnapshot | null {
  const key = toKey(sourceId, link.trim());
  const entry = cache.get(key);

  if (!entry) {
    return null;
  }

  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);

    return null;
  }

  return {
    title: entry.title,
    pubDate: entry.pubDate,
    image: entry.image,
    sort: entry.sort,
    content: entry.content,
    summary: entry.summary,
  };
}
