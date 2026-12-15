import { createRepositories, getDatabase } from '@/database';

/**
 * RSS 文章收藏与已读记录。
 *
 * 收藏保存文章快照（标题、摘要与正文），源被删除或网络不可用时
 * 仍能打开；已读只记文章链接，用于列表置灰，不保存正文。
 * 两者都存 app_settings，不新增表。
 */

const FAVORITES_KEY = 'rss.favorites';
/** 收藏正文单独存一条：收藏/取消/列表不再反复解析 8M 级正文 JSON */
const FAVORITE_BODIES_KEY = 'rss.favoriteBodies';
const READ_RECORDS_KEY = 'rss.readRecords';
export const RSS_FAVORITE_LIMIT = 200;
const READ_RECORD_LIMIT = 800;
/** 单条收藏正文上限：约 200KB 文本，避免一次收藏把整表撑大 */
const MAX_FAVORITE_BODY_CHARS = 200_000;
/** 全部收藏正文的总上限，超出时从最旧的收藏开始丢弃正文（保留标题快照） */
const MAX_FAVORITE_BODY_TOTAL_CHARS = 8_000_000;

export interface RssFavoriteArticle {
  link: string;
  title: string;
  sourceId: string;
  sourceName: string;
  pubDate: string | null;
  summary: string | null;
  /** 收藏时已经加载到的正文纯文本，可为空 */
  body: string | null;
  image: string | null;
  savedAt: number;
}

export interface RssReadRecord {
  link: string;
  readAt: number;
}

function readText(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.slice(0, limit) : '';
}

/** 正文超限时截断而不是整条收藏失败；空正文统一为 null */
export function normalizeFavoriteBody(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const body = value.trim();

  if (!body) {
    return null;
  }

  return body.length > MAX_FAVORITE_BODY_CHARS ? body.slice(0, MAX_FAVORITE_BODY_CHARS) : body;
}

function normalizeFavorite(value: unknown): RssFavoriteArticle | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const link = readText(record.link, 2000).trim();
  const title = readText(record.title, 500).trim();

  if (!link || !title) {
    return null;
  }

  return {
    link,
    title,
    sourceId: readText(record.sourceId, 120),
    sourceName: readText(record.sourceName, 120),
    pubDate: typeof record.pubDate === 'string' && record.pubDate.trim() ? record.pubDate : null,
    summary: typeof record.summary === 'string' && record.summary.trim() ? record.summary : null,
    body: normalizeFavoriteBody(record.body),
    image: typeof record.image === 'string' && record.image.trim() ? record.image : null,
    savedAt:
      typeof record.savedAt === 'number' && Number.isFinite(record.savedAt)
        ? record.savedAt
        : Date.now(),
  };
}

/** 正文表解析：损坏时只丢正文，元数据仍可读 */
function parseFavoriteBodies(raw: string | null): Record<string, string> {
  if (!raw) {
    return {};
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }

  const bodies: Record<string, string> = {};

  Object.entries(parsed as Record<string, unknown>).forEach(([link, body]) => {
    const target = link.trim();
    const text = normalizeFavoriteBody(body);

    if (target && text) {
      bodies[target] = text;
    }
  });

  return bodies;
}

/** 直接从数据库读取；写路径必须用它，避免内存缓存与库不一致 */
async function loadRssFavoritesFromDatabase(): Promise<RssFavoriteArticle[]> {
  const db = await getDatabase();
  const repositories = createRepositories(db);
  const raw = await repositories.settings.get(FAVORITES_KEY);

  if (raw === null) {
    return [];
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('收藏数据已损坏，已阻止读取与覆盖写入');
  }

  if (!Array.isArray(parsed)) {
    throw new Error('收藏数据格式异常，已阻止读取与覆盖写入');
  }

  const bodies = parseFavoriteBodies(await repositories.settings.get(FAVORITE_BODIES_KEY));
  const seen = new Set<string>();

  return trimFavoriteBodies(
    parsed
      .flatMap((item) => {
        const favorite = normalizeFavorite(item);

        if (!favorite || seen.has(favorite.link)) {
          return [];
        }

        seen.add(favorite.link);

        // 新格式正文在独立 key，旧格式仍带在条目里；首次保存时自动迁移
        return [{ ...favorite, body: bodies[favorite.link] ?? favorite.body }];
      })
      .slice(0, RSS_FAVORITE_LIMIT),
  );
}

/** 读缓存，减少打开文章/收藏列表时的重复解析 */
let favoritesCache: RssFavoriteArticle[] | null = null;

/**
 * 读取收藏。
 *
 * 没有记录时返回空数组；读取失败或 JSON 损坏必须抛错，
 * 否则后续收藏/取消会用空数组覆盖真实数据。
 */
export async function loadRssFavorites(): Promise<RssFavoriteArticle[]> {
  if (favoritesCache) {
    return favoritesCache.map((favorite) => ({ ...favorite }));
  }

  const favorites = await loadRssFavoritesFromDatabase();
  favoritesCache = favorites;

  return favorites.map((favorite) => ({ ...favorite }));
}

/** 总量超限时从最旧的收藏开始清空正文，保留可打开的文章快照 */
function trimFavoriteBodies(favorites: readonly RssFavoriteArticle[]): RssFavoriteArticle[] {
  let total = favorites.reduce((sum, favorite) => sum + (favorite.body?.length ?? 0), 0);

  if (total <= MAX_FAVORITE_BODY_TOTAL_CHARS) {
    return [...favorites];
  }

  const next = [...favorites];

  for (
    let index = next.length - 1;
    index >= 0 && total > MAX_FAVORITE_BODY_TOTAL_CHARS;
    index -= 1
  ) {
    const body = next[index].body;

    if (!body) {
      continue;
    }

    total -= body.length;
    next[index] = { ...next[index], body: null };
  }

  return next;
}

async function saveRssFavorites(favorites: readonly RssFavoriteArticle[]): Promise<void> {
  const db = await getDatabase();
  const repositories = createRepositories(db);
  const trimmed = trimFavoriteBodies(favorites);
  const metadata: Omit<RssFavoriteArticle, 'body'>[] = [];
  const bodies: Record<string, string> = {};

  trimmed.forEach((favorite) => {
    const { body, ...rest } = favorite;

    metadata.push(rest);

    if (body) {
      bodies[favorite.link] = body;
    }
  });

  // 两条 key 必须一起更新：元数据先写、正文后写会短时间读到无正文的收藏，
  // 包在一个事务里避免中途失败留下不一致状态。
  await db.withTransactionAsync(async () => {
    await repositories.settings.set(FAVORITES_KEY, JSON.stringify(metadata));
    await repositories.settings.set(FAVORITE_BODIES_KEY, JSON.stringify(bodies));
  });

  favoritesCache = trimmed.map((favorite) => ({ ...favorite }));
}

let writeChain: Promise<unknown> = Promise.resolve();

/**
 * 串行执行收藏/已读的「读 — 改 — 写」。
 *
 * 快速连续操作（连续取消收藏、连续打开文章）时并发的 load→save
 * 会互相覆盖，排队后每次都在上一次落盘之后重新读取。
 */
function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = writeChain.then(task);

  writeChain = next.then(
    () => undefined,
    () => undefined,
  );

  return next;
}

export async function isRssArticleFavorite(link: string): Promise<boolean> {
  const favorites = await loadRssFavorites();

  return favorites.some((favorite) => favorite.link === link);
}

/**
 * 切换收藏状态，返回操作后的状态。
 *
 * 取消收藏只需 link；新增收藏时传入文章快照与当前已加载的正文。
 */
export async function toggleRssFavorite(
  article: Omit<RssFavoriteArticle, 'savedAt'>,
  favorite: boolean,
): Promise<boolean> {
  return enqueueWrite(async () => {
    const favorites = await loadRssFavoritesFromDatabase();
    const rest = favorites.filter((item) => item.link !== article.link);

    if (!favorite) {
      await saveRssFavorites(rest);

      return false;
    }

    if (favorites.length >= RSS_FAVORITE_LIMIT) {
      throw new Error(`最多收藏 ${RSS_FAVORITE_LIMIT} 篇文章，请先取消不用的收藏`);
    }

    await saveRssFavorites(
      [
        { ...article, body: normalizeFavoriteBody(article.body), savedAt: Date.now() },
        ...rest,
      ].slice(0, RSS_FAVORITE_LIMIT),
    );

    return true;
  });
}

export async function removeRssFavorite(link: string): Promise<void> {
  await enqueueWrite(async () => {
    const favorites = await loadRssFavoritesFromDatabase();

    await saveRssFavorites(favorites.filter((favorite) => favorite.link !== link));
  });
}

/**
 * 收藏时正文可能还在加载，这里在正文到手后补写快照，
 * 保证之后即使源删除也能从收藏读到全文。
 */
export async function backfillRssFavoriteBody(link: string, body: string): Promise<void> {
  const target = normalizeFavoriteBody(body);

  if (!target) {
    return;
  }

  try {
    await enqueueWrite(async () => {
      const favorites = await loadRssFavoritesFromDatabase();
      const matched = favorites.find((favorite) => favorite.link === link);

      if (!matched || matched.body) {
        return;
      }

      await saveRssFavorites(
        favorites.map((favorite) =>
          favorite.link === link ? { ...favorite, body: target } : favorite,
        ),
      );
    });
  } catch {
    // 补写只是提升收藏完整性，失败不影响当前阅读
  }
}

export async function loadRssReadRecords(): Promise<RssReadRecord[]> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const raw = await repositories.settings.get(READ_RECORDS_KEY);

    if (raw === null) {
      return [];
    }

    const parsed: unknown = JSON.parse(raw);

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.flatMap((item): RssReadRecord[] => {
      if (!item || typeof item !== 'object') {
        return [];
      }

      const record = item as Record<string, unknown>;
      const link = readText(record.link, 2000).trim();

      if (!link) {
        return [];
      }

      return [
        {
          link,
          readAt:
            typeof record.readAt === 'number' && Number.isFinite(record.readAt) ? record.readAt : 0,
        },
      ];
    });
  } catch {
    return [];
  }
}

export async function loadRssReadLinks(): Promise<Set<string>> {
  const records = await loadRssReadRecords();

  return new Set(records.map((record) => record.link));
}

export async function markRssArticleRead(link: string): Promise<void> {
  const target = link.trim();

  if (!target) {
    return;
  }

  try {
    await enqueueWrite(async () => {
      const records = await loadRssReadRecords();
      const next = [
        { link: target, readAt: Date.now() },
        ...records.filter((record) => record.link !== target),
      ].slice(0, READ_RECORD_LIMIT);
      const db = await getDatabase();
      const repositories = createRepositories(db);

      await repositories.settings.set(READ_RECORDS_KEY, JSON.stringify(next));
    });
  } catch {
    // 已读标记只是展示状态，失败不影响阅读
  }
}

/**
 * 备份恢复时整体替换收藏与正文。
 *
 * 与收藏/取消共用写队列与落盘逻辑，恢复后模块缓存与数据库保持一致，
 * 不需要重启应用才能看到新的收藏列表。
 */
export async function replaceRssFavorites(favorites: readonly RssFavoriteArticle[]): Promise<void> {
  await enqueueWrite(async () => {
    await saveRssFavorites(
      favorites.slice(0, RSS_FAVORITE_LIMIT).map((favorite) => ({ ...favorite })),
    );
  });
}
