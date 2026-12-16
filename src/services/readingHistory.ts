import { createRepositories, getDatabase, type ReadingHistoryEntry } from '@/database';
import { toAppError } from '@/utils/errors';

/**
 * 阅读历史服务。
 *
 * 记录写入由阅读器的 saveReadingProgress 统一完成（每本书一条，累加前台阅读时长）；
 * 页面通过这里读取列表、删除单本记录或清空全部记录，不直接接触仓储。
 */

export type { ReadingHistoryEntry };

const DEFAULT_HISTORY_LIMIT = 200;

export async function loadReadingHistory(
  limit: number = DEFAULT_HISTORY_LIMIT,
): Promise<ReadingHistoryEntry[]> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    return await repositories.history.list(limit);
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取阅读历史失败');
  }
}

export async function removeBookReadingHistory(bookId: string): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    await repositories.history.removeByBook(bookId);
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '删除阅读记录失败');
  }
}

export async function clearReadingHistory(): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    await repositories.history.clear();
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '清空阅读历史失败');
  }
}
