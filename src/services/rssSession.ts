import { createRepositories, getDatabase } from '@/database';
import { cloneSessionState, createEmptySessionState } from '@/engine/legado-js/interpreter';
import type { LegadoSessionState } from '@/engine/legado-js/types';

import { mergeSessionChanges, parseSessionState } from './sourceSession';

/**
 * RSS 运行时持久化。
 *
 * 两部分数据都存 app_settings，不新增表、不升数据库版本：
 * - 源会话：rss.session.<源 id>，保存 source.getVariable() / setVariable() 读写的源变量；
 * - 文章变量：rss.articleVariables，按「源地址 -> 文章链接」保存文章级变量，
 *   列表规则写入、正文规则读取，对应 Legado 的 RssArticle.variable。
 *
 * 两种写入都串行执行，避免并发抓取时后写覆盖先写。
 */

const SESSION_KEY_PREFIX = 'rss.session.';
const ARTICLE_VARIABLES_KEY = 'rss.articleVariables';
const MAX_ARTICLE_VARIABLES = 2000;
const MAX_ARTICLE_VARIABLE_CHARS = 64 * 1024;
/** 整表总容量上限（按 UTF-16 字符计），避免单条上限乘以条数上限把设置值撑到上百 MB */
const MAX_ARTICLE_VARIABLE_TOTAL_CHARS = 2 * 1024 * 1024;

function sessionKey(sourceId: string): string {
  return `${SESSION_KEY_PREFIX}${sourceId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

let writeChain: Promise<unknown> = Promise.resolve();

/** 串行执行「读 — 改 — 写」，避免列表与正文并发保存时互相覆盖 */
function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = writeChain.then(task);

  writeChain = next.then(
    () => undefined,
    () => undefined,
  );

  return next;
}

export async function loadRssSession(sourceId: string): Promise<LegadoSessionState> {
  const db = await getDatabase();
  const repositories = createRepositories(db);
  const value = await repositories.settings.get(sessionKey(sourceId));

  return parseSessionState(value);
}

/**
 * 把运行时相对基线的改动合并进最新源会话。
 *
 * 只覆盖真正改动的条目，避免旧快照把并发清空或新写入的变量复活。
 */
export async function persistRssRuntimeSession(
  sourceId: string,
  base: LegadoSessionState,
  current: LegadoSessionState,
): Promise<LegadoSessionState> {
  return enqueueWrite(async () => {
    const db = await getDatabase();
    let next = cloneSessionState(current);

    await db.withExclusiveTransactionAsync(async (tx) => {
      const repositories = createRepositories(tx);
      const key = sessionKey(sourceId);
      const latest = parseSessionState(await repositories.settings.get(key));

      next = cloneSessionState(mergeSessionChanges(base, current, latest));
      await repositories.settings.set(key, JSON.stringify(next));
    });

    return next;
  });
}

export async function loadRssSourceVariables(sourceId: string): Promise<Record<string, unknown>> {
  const state = await loadRssSession(sourceId);

  return { ...state.variables };
}

/** 整体替换源变量，供编辑页的源变量文本框保存 */
export async function saveRssSourceVariables(
  sourceId: string,
  variables: Record<string, unknown>,
): Promise<void> {
  await enqueueWrite(async () => {
    const db = await getDatabase();

    await db.withExclusiveTransactionAsync(async (tx) => {
      const repositories = createRepositories(tx);
      const key = sessionKey(sourceId);
      const state = parseSessionState(await repositories.settings.get(key));

      await repositories.settings.set(key, JSON.stringify({ ...state, variables }));
    });
  });
}

export interface RssArticleVariableEntry {
  origin: string;
  link: string;
  variables: Record<string, unknown>;
}

type ArticleVariableStore = Record<string, Record<string, Record<string, unknown>>>;

function parseArticleStore(raw: string | null): ArticleVariableStore {
  if (!raw) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!isRecord(parsed)) {
      return {};
    }

    const store: ArticleVariableStore = {};

    Object.entries(parsed).forEach(([origin, links]) => {
      if (!origin || !isRecord(links)) {
        return;
      }

      const entries: Record<string, Record<string, unknown>> = {};

      Object.entries(links).forEach(([link, variables]) => {
        if (link && isRecord(variables) && Object.keys(variables).length > 0) {
          entries[link] = variables;
        }
      });

      if (Object.keys(entries).length > 0) {
        store[origin] = entries;
      }
    });

    return store;
  } catch {
    return {};
  }
}

function measureVariablesChars(variables: Record<string, unknown>): number {
  try {
    return JSON.stringify(variables).length;
  } catch {
    return MAX_ARTICLE_VARIABLE_CHARS;
  }
}

function pruneArticleStore(store: ArticleVariableStore): void {
  let total = 0;
  let totalChars = 0;

  Object.entries(store).forEach(([origin, links]) => {
    total += Object.keys(links).length;

    Object.entries(links).forEach(([link, variables]) => {
      totalChars += origin.length + link.length + measureVariablesChars(variables);
    });
  });

  while (total > MAX_ARTICLE_VARIABLES || totalChars > MAX_ARTICLE_VARIABLE_TOTAL_CHARS) {
    const origin = Object.keys(store)[0];

    if (!origin) {
      return;
    }

    const links = store[origin];

    if (!links) {
      delete store[origin];
      continue;
    }

    const link = Object.keys(links)[0];

    if (!link) {
      delete store[origin];
      continue;
    }

    const variables = links[link];

    delete links[link];
    total -= 1;

    if (variables) {
      totalChars -= origin.length + link.length + measureVariablesChars(variables);
    }

    if (Object.keys(links).length === 0) {
      delete store[origin];
    }
  }
}

let cachedArticleStore: ArticleVariableStore | null = null;
let articleStoreLoadPromise: Promise<ArticleVariableStore> | null = null;
let articleStoreEpoch = 0;

/** 丢弃内存里的文章变量副本，下次读写重新从数据库加载 */
export function clearRssArticleVariablesCache(): void {
  articleStoreEpoch += 1;
  cachedArticleStore = null;
  articleStoreLoadPromise = null;
}

async function loadArticleStore(): Promise<ArticleVariableStore> {
  if (cachedArticleStore !== null) {
    return cachedArticleStore;
  }

  if (!articleStoreLoadPromise) {
    const epoch = articleStoreEpoch;

    articleStoreLoadPromise = (async () => {
      const db = await getDatabase();
      const repositories = createRepositories(db);
      const store = parseArticleStore(await repositories.settings.get(ARTICLE_VARIABLES_KEY));

      if (epoch === articleStoreEpoch) {
        cachedArticleStore = store;
      }

      return store;
    })().finally(() => {
      articleStoreLoadPromise = null;
    });
  }

  return articleStoreLoadPromise;
}

export async function loadRssArticleVariables(
  origin: string,
  link: string,
): Promise<Record<string, unknown>> {
  if (!origin || !link) {
    return {};
  }

  try {
    const store = await loadArticleStore();
    const variables = store[origin]?.[link];

    return variables ? { ...variables } : {};
  } catch {
    return {};
  }
}

/**
 * 批量保存文章级变量。
 *
 * 默认跳过空变量（列表解析没写变量的文章不覆盖已有记录）；
 * removeEmpty 为 true 时，空变量会删除该文章在库里的记录。
 */
export async function saveRssArticleVariables(
  entries: readonly RssArticleVariableEntry[],
  options: { removeEmpty?: boolean } = {},
): Promise<void> {
  const usable = entries.filter((entry) => {
    if (!entry.origin || !entry.link) {
      return false;
    }

    return options.removeEmpty || Object.keys(entry.variables).length > 0;
  });

  if (usable.length === 0) {
    return;
  }

  await enqueueWrite(async () => {
    const store = await loadArticleStore();
    let changed = false;

    usable.forEach((entry) => {
      const empty = Object.keys(entry.variables).length === 0;

      if (empty && !options.removeEmpty) {
        return;
      }

      const links = store[entry.origin];

      if (empty) {
        if (!links || !Object.prototype.hasOwnProperty.call(links, entry.link)) {
          return;
        }

        delete links[entry.link];
        changed = true;

        if (Object.keys(links).length === 0) {
          delete store[entry.origin];
        }

        return;
      }

      let serialized = '';

      try {
        serialized = JSON.stringify(entry.variables);
      } catch {
        return;
      }

      if (serialized.length > MAX_ARTICLE_VARIABLE_CHARS) {
        return;
      }

      const nextLinks = links ? { ...links } : {};

      // 重新插入，让最近更新的文章与源都排在末尾，淘汰时优先丢弃最旧的
      delete nextLinks[entry.link];
      nextLinks[entry.link] = entry.variables;
      delete store[entry.origin];
      store[entry.origin] = nextLinks;
      changed = true;
    });

    if (!changed) {
      return;
    }

    pruneArticleStore(store);

    try {
      const db = await getDatabase();
      const repositories = createRepositories(db);

      await repositories.settings.set(ARTICLE_VARIABLES_KEY, JSON.stringify(store));
      cachedArticleStore = store;
    } catch (error) {
      // 写库失败时丢弃内存副本，避免内存与数据库不一致
      clearRssArticleVariablesCache();
      throw error;
    }
  });
}

/** 新源没有会话时也返回空状态，避免调用方额外判空 */
export function createEmptyRssSession(): LegadoSessionState {
  return createEmptySessionState();
}
