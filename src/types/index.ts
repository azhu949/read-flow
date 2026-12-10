/**
 * 通用类型定义。
 */

export type Nullable<T> = T | null;

export type AsyncStatus = 'idle' | 'loading' | 'success' | 'error';

/**
 * 统一结果类型，用于不会抛出异常的业务方法。
 */
export type Result<T, E = string> = { ok: true; value: T } | { ok: false; error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function fail<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

/** 书架排序键，Repository 与 Store 共用 */
export type BookSortKey = 'lastReadAt' | 'addedAt' | 'title' | 'author';

/** 阅读状态筛选，all 表示不过滤 */
export type BookStatusFilter = 'all' | 'reading' | 'unread' | 'finished';
