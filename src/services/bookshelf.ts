import { createRepositories, getDatabase, type BookQuery, type Repositories } from '@/database';
import type { Book, BookGroup, BookWithProgress } from '@/domain';
import { toAppError } from '@/utils/errors';

/**
 * 书架与首页共用的数据服务。
 * 页面只调用这里，不直接接触 Repository 或 SQL。
 */

async function withRepositories<T>(task: (repositories: Repositories) => Promise<T>): Promise<T> {
  const db = await getDatabase();
  return task(createRepositories(db));
}

export interface BookshelfData {
  books: BookWithProgress[];
  groups: BookGroup[];
}

export async function loadBookshelf(query: BookQuery = {}): Promise<BookshelfData> {
  try {
    return await withRepositories(async (repositories) => {
      const [books, groups] = await Promise.all([
        repositories.books.listWithProgress(query),
        repositories.groups.list(),
      ]);

      return { books, groups };
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书架数据失败');
  }
}

export interface HomeFeed {
  continueReading: BookWithProgress | null;
  recentRead: BookWithProgress[];
  recentlyAdded: Book[];
}

export async function loadHomeFeed(): Promise<HomeFeed> {
  try {
    return await withRepositories(async (repositories) => {
      const [recentRead, recentlyAdded] = await Promise.all([
        repositories.books.listRecentRead(10),
        repositories.books.listRecentlyAdded(10),
      ]);

      return {
        continueReading: recentRead[0] ?? null,
        recentRead,
        recentlyAdded,
      };
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取首页数据失败');
  }
}
