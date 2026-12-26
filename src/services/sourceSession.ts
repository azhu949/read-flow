import { createRepositories, getDatabase } from '@/database';
import { AppError, toAppError } from '@/utils/errors';

import { cloneSessionState, createEmptySessionState } from '@/engine/legado-js/interpreter';
import type { LegadoSessionState } from '@/engine/legado-js/types';

import { enqueueBookSourceWrite } from './bookSourceWriteQueue';

/**
 * 书源运行时状态的持久化。
 *
 * 变量、登录信息、Cookie 与 java.put 的临时数据都存在 app_settings 中，
 * 以 source.session.<书源 id> 为键，避免为了脚本运行时再扩一张表。
 */

/** 书源和订阅源可以有相同的 id，持久化时必须显式指定命名空间。 */
export type SourceSessionKey = string | { rssId: string };

function settingKey(sourceId: SourceSessionKey): string {
  return typeof sourceId === 'string'
    ? `source.session.${sourceId}`
    : `rss.session.${sourceId.rssId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringMap(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};

  if (!isRecord(value)) {
    return result;
  }

  Object.entries(value).forEach(([key, item]) => {
    if (typeof item === 'string') {
      result[key] = item;
    } else if (typeof item === 'number' || typeof item === 'boolean') {
      result[key] = String(item);
    }
  });

  return result;
}

/**
 * 旧版本把 java.cacheFile 的缓存索引写进会话 locals（现由 legado-js/fileCacheIndex
 * 独立持久化），也把章节变量逐章写进会话，读取时按前缀剔除以缩小会话体积。
 */
function dropStaleLocals(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    return {};
  }

  const result: Record<string, unknown> = {};

  Object.keys(value).forEach((key) => {
    if (
      !key.startsWith('java.cacheFile.') &&
      !key.startsWith('chapter.') &&
      !key.startsWith('ruleData.')
    ) {
      result[key] = value[key];
    }
  });

  return result;
}

export function parseSessionState(text: string | null): LegadoSessionState {
  const base = createEmptySessionState();

  if (!text) {
    return base;
  }

  try {
    const parsed: unknown = JSON.parse(text);

    if (!isRecord(parsed)) {
      return base;
    }

    return {
      variables: isRecord(parsed.variables) ? parsed.variables : {},
      loginInfo: toStringMap(parsed.loginInfo),
      cookies: toStringMap(parsed.cookies),
      // java.cacheFile 的缓存索引已改为独立的索引文件，旧版本写入的前缀记录在读取时丢弃
      locals: dropStaleLocals(parsed.locals),
      infoMap: toStringMap(parsed.infoMap),
      deviceId:
        typeof parsed.deviceId === 'string' && parsed.deviceId ? parsed.deviceId : base.deviceId,
    };
  } catch {
    return base;
  }
}

export async function loadSourceSession(sourceId: SourceSessionKey): Promise<LegadoSessionState> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const value = await repositories.settings.get(settingKey(sourceId));

    return parseSessionState(value);
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书源登录状态失败');
  }
}

export async function saveSourceSession(
  sourceId: SourceSessionKey,
  state: LegadoSessionState,
): Promise<void> {
  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();
      const repositories = createRepositories(db);

      await repositories.settings.set(
        settingKey(sourceId),
        JSON.stringify(cloneSessionState(state)),
      );
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '保存书源登录状态失败');
    }
  });
}

/**
 * 原子更新会话状态：在串行队列与 SQLite 独占事务里完成读取、修改与写回，
 * 避免并发清理 Cookie、变量或脚本写回互相覆盖。
 */
export async function updateSourceSession(
  sourceId: SourceSessionKey,
  update: (state: LegadoSessionState) => LegadoSessionState,
): Promise<LegadoSessionState> {
  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();
      let next = createEmptySessionState();

      await db.withExclusiveTransactionAsync(async (tx) => {
        const repositories = createRepositories(tx);
        const value = await repositories.settings.get(settingKey(sourceId));
        const current = parseSessionState(value);
        next = cloneSessionState(update(current));
        await repositories.settings.set(settingKey(sourceId), JSON.stringify(next));
      });

      return next;
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '更新书源登录状态失败');
    }
  });
}

export async function resetSourceSession(sourceId: SourceSessionKey): Promise<LegadoSessionState> {
  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();
      const repositories = createRepositories(db);
      const state = createEmptySessionState();

      await repositories.settings.set(settingKey(sourceId), JSON.stringify(state));

      return state;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }

      throw toAppError(error, 'DATABASE_QUERY_FAILED', '清除书源登录状态失败');
    }
  });
}

function sameSessionValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }

  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false;
  }

  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/** 比较两份会话快照的内容是否一致，口径与 mergeSessionChanges 的条目比较保持一致 */
export function isSameSessionState(a: LegadoSessionState, b: LegadoSessionState): boolean {
  return sameSessionValue(a, b);
}

/** 按条目合并：只有运行时相对基线真正改动的条目才覆盖最新持久化值 */
function mergeChangedEntries<T>(
  base: Record<string, T>,
  current: Record<string, T>,
  latest: Record<string, T>,
): Record<string, T> {
  const next: Record<string, T> = { ...latest };
  const keys = new Set([...Object.keys(base), ...Object.keys(current)]);

  keys.forEach((key) => {
    const inBase = Object.prototype.hasOwnProperty.call(base, key);
    const inCurrent = Object.prototype.hasOwnProperty.call(current, key);
    const unchanged =
      inBase === inCurrent && (!inBase || sameSessionValue(base[key], current[key]));

    if (unchanged) {
      return;
    }

    if (inCurrent) {
      next[key] = current[key] as T;
    } else {
      delete next[key];
    }
  });

  return next;
}

/** 把域名下的 Cookie 串拆成 name=value 表；会话里的 Cookie 已只保留 name=value 形式 */
function parseCookieEntries(text: string | undefined): Map<string, string> {
  const entries = new Map<string, string>();

  (text ?? '').split(';').forEach((raw) => {
    const part = raw.trim();
    const index = part.indexOf('=');

    if (index > 0) {
      entries.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
    }
  });

  return entries;
}

/** 同一域名只合并相对基线发生过变化的 Cookie 名，保留 latest 中其他并发写入的字段 */
function mergeCookieValue(
  base: string | undefined,
  current: string | undefined,
  latest: string | undefined,
): string {
  const baseMap = parseCookieEntries(base);
  const currentMap = parseCookieEntries(current);
  const merged = parseCookieEntries(latest);

  new Set([...baseMap.keys(), ...currentMap.keys()]).forEach((name) => {
    const inBase = baseMap.has(name);
    const inCurrent = currentMap.has(name);
    const unchanged =
      inBase === inCurrent && (!inBase || baseMap.get(name) === currentMap.get(name));

    if (unchanged) {
      return;
    }

    if (inCurrent) {
      merged.set(name, currentMap.get(name) as string);
    } else {
      merged.delete(name);
    }
  });

  return [...merged.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

function mergeCookieMaps(
  base: Record<string, string>,
  current: Record<string, string>,
  latest: Record<string, string>,
): Record<string, string> {
  const next: Record<string, string> = { ...latest };

  new Set([...Object.keys(base), ...Object.keys(current)]).forEach((host) => {
    const merged = mergeCookieValue(base[host], current[host], latest[host]);

    if (!merged) {
      delete next[host];
    } else if (merged !== (latest[host] ?? '')) {
      next[host] = merged;
    }
  });

  return next;
}

/** 把运行时相对基线的改动合并进最新会话状态，避免旧快照复活并发清理的数据 */
export function mergeSessionChanges(
  base: LegadoSessionState,
  current: LegadoSessionState,
  latest: LegadoSessionState,
): LegadoSessionState {
  return {
    variables: mergeChangedEntries(base.variables, current.variables, latest.variables),
    loginInfo: mergeChangedEntries(base.loginInfo, current.loginInfo, latest.loginInfo),
    cookies: mergeCookieMaps(base.cookies, current.cookies, latest.cookies),
    // 章节变量不再落盘：合并结果同样过滤，避免运行时快照把旧键写回会话
    locals: dropStaleLocals(mergeChangedEntries(base.locals, current.locals, latest.locals)),
    infoMap: mergeChangedEntries(base.infoMap, current.infoMap, latest.infoMap),
    deviceId: current.deviceId !== base.deviceId ? current.deviceId : latest.deviceId,
  };
}

/**
 * 脚本结束时的内存写回：按条目合并到最新的 runtime.state。
 * 与落库合并的区别：locals 不做落盘专用过滤（运行期写入的任意键在内存中必须可用）。
 */
export function mergeRuntimeSessionChanges(
  base: LegadoSessionState,
  current: LegadoSessionState,
  latest: LegadoSessionState,
): LegadoSessionState {
  return {
    variables: mergeChangedEntries(base.variables, current.variables, latest.variables),
    loginInfo: mergeChangedEntries(base.loginInfo, current.loginInfo, latest.loginInfo),
    cookies: mergeCookieMaps(base.cookies, current.cookies, latest.cookies),
    locals: mergeChangedEntries(base.locals, current.locals, latest.locals),
    infoMap: mergeChangedEntries(base.infoMap, current.infoMap, latest.infoMap),
    deviceId: current.deviceId !== base.deviceId ? current.deviceId : latest.deviceId,
  };
}

export async function persistRuntimeSession(
  sourceId: SourceSessionKey,
  base: LegadoSessionState,
  current: LegadoSessionState,
): Promise<LegadoSessionState> {
  return updateSourceSession(sourceId, (latest) => mergeSessionChanges(base, current, latest));
}

/** 登录信息为空意味着用户还没有填写过登录表单 */
export function hasLoginInfo(state: LegadoSessionState): boolean {
  return Object.keys(state.loginInfo).length > 0;
}
