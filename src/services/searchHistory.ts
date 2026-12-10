import { createRepositories, getDatabase } from '@/database';
import { MAX_SEARCH_HISTORY } from '@/stores/appStore';

/**
 * 书城搜索历史。
 *
 * 搜索结果本身是临时的，但关键词需要在重新加载应用后保留，
 * 所以放进 app_settings，不额外建表。
 */

const HISTORY_KEY = 'bookstore.searchHistory';

function normalize(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .slice(0, MAX_SEARCH_HISTORY);
}

export async function loadSearchHistory(): Promise<string[]> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const value = await repositories.settings.get(HISTORY_KEY);

    if (!value) {
      return [];
    }

    return normalize(JSON.parse(value));
  } catch {
    return [];
  }
}

export async function saveSearchHistory(history: string[]): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);

    await repositories.settings.set(HISTORY_KEY, JSON.stringify(normalize(history)));
  } catch {
    // 历史记录不是关键数据，写入失败不影响搜索
  }
}
