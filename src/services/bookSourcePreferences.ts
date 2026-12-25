import { createRepositories, getDatabase } from '@/database';
import type { BookSourceSortDirection, BookSourceSortKey } from '@/database';

/** 书源列表排序的持久化偏好，保存当前排序方式及其方向。 */
export interface BookSourceSortPreferences {
  sortKey: BookSourceSortKey;
  sortDirection: BookSourceSortDirection;
}

export const DEFAULT_BOOK_SOURCE_SORT_PREFERENCES: BookSourceSortPreferences = {
  sortKey: 'weight',
  sortDirection: 'desc',
};

const BOOK_SOURCE_PREFERENCES_KEY = 'preferences.bookSources';
const SORT_KEYS: readonly BookSourceSortKey[] = ['weight', 'respondTime', 'lastUpdateTime'];
const SORT_DIRECTIONS: readonly BookSourceSortDirection[] = ['asc', 'desc'];

export function defaultBookSourceSortDirection(
  sortKey: BookSourceSortKey,
): BookSourceSortDirection {
  return sortKey === 'respondTime' ? 'asc' : 'desc';
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function parsePreferences(raw: string | null): BookSourceSortPreferences {
  if (!raw) {
    return { ...DEFAULT_BOOK_SOURCE_SORT_PREFERENCES };
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_BOOK_SOURCE_SORT_PREFERENCES };
    }

    const value = parsed as Record<string, unknown>;
    const sortKey = isOneOf(SORT_KEYS, value.sortKey) ? value.sortKey : 'weight';
    const sortDirection = isOneOf(SORT_DIRECTIONS, value.sortDirection)
      ? value.sortDirection
      : defaultBookSourceSortDirection(sortKey);

    return { sortKey, sortDirection };
  } catch {
    return { ...DEFAULT_BOOK_SOURCE_SORT_PREFERENCES };
  }
}

/** 读取书源列表排序偏好；没有记录或数据损坏时返回默认的自定义顺序。 */
export async function loadBookSourceSortPreferences(): Promise<BookSourceSortPreferences> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    return parsePreferences(await repositories.settings.get(BOOK_SOURCE_PREFERENCES_KEY));
  } catch {
    return { ...DEFAULT_BOOK_SOURCE_SORT_PREFERENCES };
  }
}

export async function saveBookSourceSortPreferences(
  preferences: BookSourceSortPreferences,
): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    await repositories.settings.set(BOOK_SOURCE_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // 偏好保存失败不影响当前列表操作，下一次修改会再次尝试。
  }
}

let saveChain: Promise<void> = Promise.resolve();

/** 按用户操作顺序串行持久化，避免快速切换排序时旧值覆盖新值。 */
export function queueBookSourceSortPreferencesSave(preferences: BookSourceSortPreferences): void {
  saveChain = saveChain.then(() => saveBookSourceSortPreferences(preferences));
}
