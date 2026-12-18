import { createRepositories, getDatabase } from '@/database';
import type { ChapterInput } from '@/database/repositories/types';
import type { Book } from '@/domain';
import { AppError } from '@/utils/errors';
import { createId } from '@/utils/id';

import { fetchRssArticles, cleanRssArticleHtml, RSS_BOOK_MAX_PAGES, type RssArticle } from './rss';
import type { RssSource } from './rssSources';

/**
 * RSS 转书籍。
 *
 * 一个订阅源转为一本书：每篇文章一章，章节地址就是文章链接。
 * 列表里带 feed 正文的章节直接写入 chapter_contents，避免阅读时重复抓取；
 * 没有正文的章节仍由阅读器按需请求 RSS 源并缓存。
 *
 * 书籍用 format = 'rss' 与 originUrl = 源地址标记，sourceId 保持空，
 * 不影响换源、更新检查等只处理在线书籍的流程。
 */

export { RSS_BOOK_MAX_PAGES };
const MAX_CHAPTERS = 500;
const MAX_CHAPTER_TITLE = 200;

export interface RssBookResult {
  bookId: string;
  /** 本次是否新建了书籍 */
  created: boolean;
  /** 本次新增章节数 */
  added: number;
  /** 同步后的章节总数 */
  total: number;
}

/**
 * 取最近的 MAX_CHAPTERS 篇文章并反转成时间正序（最早在前）。
 *
 * feed 通常按时间倒序（最新在前），转书与同步都先把列表反转，
 * 保证目录从最早的文章开始、越往后越新，与在线书籍「下一章=更新的章节」一致。
 * 反转前先截断，确保保留的是最新的一批文章。
 */
function toOrderedArticleList(articles: readonly RssArticle[]): RssArticle[] {
  return [...articles].slice(0, MAX_CHAPTERS).reverse();
}

function toChapterInputs(articles: readonly RssArticle[]): ChapterInput[] {
  return articles
    .flatMap((article): ChapterInput[] => {
      const title = article.title.trim().slice(0, MAX_CHAPTER_TITLE);
      const url = article.link.trim();

      if (!title || !url) {
        return [];
      }

      return [
        {
          title,
          url,
          volume: null,
          chapterUpdatedAt: article.pubDate,
          content: article.content ? cleanRssArticleHtml(article.content).trim() || null : null,
        },
      ];
    })
    .slice(0, MAX_CHAPTERS);
}

function dedupeArticles(articles: readonly RssArticle[]): RssArticle[] {
  const seen = new Set<string>();
  const result: RssArticle[] = [];

  articles.forEach((article) => {
    if (seen.has(article.link)) {
      return;
    }

    seen.add(article.link);
    result.push(article);
  });

  return result;
}

/** 解析 feed 时间原文；各站点格式差异大，解析不出来返回 null */
function parseArticleTime(value: string | null | undefined): number | null {
  if (!value) {
    return null;
  }

  const time = Date.parse(value);

  return Number.isFinite(time) ? time : null;
}

/** 最新的一篇：优先取可解析发布时间最大者，取不到时间时退回列表首条 */
function pickLatestArticle(articles: readonly RssArticle[]): RssArticle | null {
  let latest: RssArticle | null = null;
  let latestTime = Number.NEGATIVE_INFINITY;

  articles.forEach((article) => {
    const time = parseArticleTime(article.pubDate);

    if (time !== null && time > latestTime) {
      latestTime = time;
      latest = article;
    }
  });

  return latest ?? articles[0] ?? null;
}

/** 转书/同步串行执行：避免并发点击时同一源同时建出两本书 */
let convertChain: Promise<unknown> = Promise.resolve();

function enqueueConvert<T>(task: () => Promise<T>): Promise<T> {
  const next = convertChain.then(task);

  convertChain = next.then(
    () => undefined,
    () => undefined,
  );

  return next;
}

/** 转书/同步时使用的分类：不传时抓取第一个分类 */
export interface RssCollectOptions {
  sortName?: string;
  sortUrl?: string;
}

/**
 * 连续拉取订阅源文章，最多翻 3 页。
 *
 * RSS 站点通常第一页就是最新一批；转书与同步都用这个上限，
 * 避免一次导入几百页历史把站点拖慢。
 */
export async function collectRssArticles(
  source: RssSource,
  maxPages = RSS_BOOK_MAX_PAGES,
  options: RssCollectOptions = {},
): Promise<RssArticle[]> {
  const collected: RssArticle[] = [];
  let page = 1;
  let nextUrl: string | null = null;
  let mode: 'page' | 'url' = 'page';

  for (let index = 0; index < Math.max(1, maxPages); index += 1) {
    const result = await fetchRssArticles(source, {
      page,
      nextUrl: mode === 'url' ? nextUrl : null,
      sortName: options.sortName,
      sortUrl: options.sortUrl,
    });

    collected.push(...result.articles);

    if (result.nextUrl) {
      nextUrl = result.nextUrl;
      mode = 'url';
    } else if (result.nextPage !== null) {
      page = result.nextPage;
      mode = 'page';
    } else {
      break;
    }
  }

  return dedupeArticles(collected);
}

async function findBookByOriginUrl(originUrl: string): Promise<Book | null> {
  const db = await getDatabase();
  const repositories = createRepositories(db);

  return repositories.books.getByOriginUrl(originUrl);
}

/**
 * 把订阅源转为书籍，已经转过时只同步新文章。
 */
export function convertRssSourceToBook(
  source: RssSource,
  articles?: readonly RssArticle[],
  options: RssCollectOptions = {},
): Promise<RssBookResult> {
  // 串行执行：前端 convertBusy 只能防单页重复点击，多入口并发时仍可能
  // 同时查不到已有书、各自建一本相同 origin_url 的书。
  return enqueueConvert(() => runConvertRssSourceToBook(source, articles, options));
}

async function runConvertRssSourceToBook(
  source: RssSource,
  articles?: readonly RssArticle[],
  options: RssCollectOptions = {},
): Promise<RssBookResult> {
  const list = articles
    ? dedupeArticles(articles)
    : await collectRssArticles(source, RSS_BOOK_MAX_PAGES, options);
  const existing = await findBookByOriginUrl(source.sourceUrl);

  if (existing) {
    return syncRssBook(existing, list);
  }

  const chapterInputs = toChapterInputs(toOrderedArticleList(list));

  // 一条都没解析到（新源暂无文章、规则未命中、feed 解析失败）时不能建 0 章书：
  // 书架可以点进去，但阅读器没有章节会停在加载态。
  if (chapterInputs.length === 0) {
    throw new AppError('VALIDATION_FAILED', '订阅源没有解析到文章，请检查规则或稍后重试');
  }

  const db = await getDatabase();
  const repositories = createRepositories(db);
  const now = Date.now();
  const bookId = createId('book');
  const book: Book = {
    id: bookId,
    title: source.sourceName.trim() || source.sourceUrl,
    author: null,
    coverUrl: source.sourceIcon.trim() || null,
    intro: source.sourceComment.trim() || `RSS 订阅：${source.sourceUrl}`,
    sourceId: null,
    groupId: null,
    localPath: null,
    originUrl: source.sourceUrl,
    format: 'rss',
    status: 'unread',
    totalChapters: chapterInputs.length,
    latestChapterTitle: list[0]?.title.trim().slice(0, MAX_CHAPTER_TITLE) || null,
    newChapterCount: 0,
    wordCount: null,
    isFavorite: false,
    createdAt: now,
    updatedAt: now,
    lastReadAt: null,
  };

  await repositories.books.save(book);

  try {
    await repositories.chapters.replaceChapters(bookId, chapterInputs);
  } catch (error) {
    // replaceChapters 内部已是一个事务，外层不能再套 withTransactionAsync。
    // 写目录失败时清掉刚建的书，避免留下 0 章书。
    await repositories.chapters.replaceChapters(bookId, []).catch(() => undefined);
    await repositories.books.remove(bookId).catch(() => undefined);

    throw error;
  }

  return { bookId, created: true, added: chapterInputs.length, total: chapterInputs.length };
}

/** 把新文章追加到已有书籍，按章节地址去重 */
export async function syncRssBook(
  book: Book,
  articles: readonly RssArticle[],
): Promise<RssBookResult> {
  const db = await getDatabase();
  const repositories = createRepositories(db);
  const existing = await repositories.chapters.listByBook(book.id);
  const knownLinks = new Set(existing.flatMap((chapter) => (chapter.url ? [chapter.url] : [])));
  const additions = articles.filter((article) => !knownLinks.has(article.link));
  // 已知章节里最新的发布时间：用于识别第 2/3 页翻出来的旧文章。
  // 这类文章不能追加到目录末尾（目录约定越往后越新），也不能当最新章节。
  const latestKnownTime = existing.reduce<number>((max, chapter) => {
    const time = parseArticleTime(chapter.chapterUpdatedAt);

    return time !== null && time > max ? time : max;
  }, Number.NEGATIVE_INFINITY);

  const fresh = additions.filter((article) => {
    const time = parseArticleTime(article.pubDate);

    // 任一侧没有可解析时间时不猜顺序，保留原有行为
    if (time === null || latestKnownTime === Number.NEGATIVE_INFINITY) {
      return true;
    }

    return time > latestKnownTime;
  });

  // 都有发布时间时按时间升序追加；否则退回「先截断再反转」的原顺序
  const orderedFresh = fresh.every((article) => parseArticleTime(article.pubDate) !== null)
    ? [...fresh].sort(
        (left, right) =>
          (parseArticleTime(left.pubDate) ?? 0) - (parseArticleTime(right.pubDate) ?? 0),
      )
    : toOrderedArticleList(fresh);

  const chapterInputs = toChapterInputs(orderedFresh);

  // 已有书籍仍是 0 章（此前版本建的坏数据）且这次也没解析到文章：
  // 明确报错，避免用户以为同步成功、实际阅读器还是打不开。
  if (existing.length === 0 && chapterInputs.length === 0) {
    throw new AppError('VALIDATION_FAILED', '订阅源没有解析到文章，请检查规则或稍后重试');
  }

  const added = await repositories.chapters.appendChapters(book.id, chapterInputs);
  const total = existing.length + added;
  const latestArticle = pickLatestArticle(articles);
  const latestTitle = latestArticle?.title.trim().slice(0, MAX_CHAPTER_TITLE) ?? '';

  await repositories.books.updateCatalogInfo(book.id, {
    totalChapters: total,
    latestChapterTitle: latestTitle || book.latestChapterTitle,
    newChapterCount: added > 0 ? book.newChapterCount + added : book.newChapterCount,
    wordCount: null,
  });

  return { bookId: book.id, created: false, added, total };
}

/** 查询订阅源是否已经转为书籍 */
export async function findRssBookId(sourceUrl: string): Promise<string | null> {
  try {
    const book = await findBookByOriginUrl(sourceUrl);

    return book?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * 订阅源地址变更后迁移已转书籍的绑定。
 *
 * 书籍用 origin_url 与订阅源关联，改地址后不同步会导致未缓存章节抓取失败、
 * 再转书又会生成第二本书；这里在原地址上直接把绑定改到新地址，
 * 章节、阅读进度与收藏都不受影响。
 */
export async function updateRssBookOriginUrl(oldUrl: string, newUrl: string): Promise<number> {
  const from = oldUrl.trim();
  const to = newUrl.trim();

  if (!from || !to || from === to) {
    return 0;
  }

  const db = await getDatabase();
  const repositories = createRepositories(db);

  return repositories.books.renameRssOriginUrl(from, to);
}
