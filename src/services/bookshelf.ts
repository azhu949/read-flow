import { File } from 'expo-file-system';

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

/**
 * 设置书籍收藏标记。书架与阅读器共用，不触碰阅读进度与排序时间。
 */
export async function setBookFavorite(bookId: string, favorite: boolean): Promise<void> {
  try {
    await withRepositories((repositories) => repositories.books.updateFavorite(bookId, favorite));
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '更新收藏状态失败');
  }
}

/**
 * 删除书籍及其章节目录、正文缓存、阅读进度、书签与历史记录，
 * 并清理导入时复制到文档目录的本地文件。
 */
export async function deleteBook(bookId: string): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const book = await repositories.books.getById(bookId);

    if (!book) {
      return;
    }

    await db.withTransactionAsync(async () => {
      await db.runAsync(
        'DELETE FROM chapter_contents WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)',
        [bookId],
      );
      await db.runAsync('DELETE FROM chapters WHERE book_id = ?', [bookId]);
      await db.runAsync('DELETE FROM reading_progress WHERE book_id = ?', [bookId]);
      await db.runAsync('DELETE FROM bookmarks WHERE book_id = ?', [bookId]);
      await db.runAsync('DELETE FROM reading_history WHERE book_id = ?', [bookId]);
      await db.runAsync('DELETE FROM books WHERE id = ?', [bookId]);
    });

    if (book.localPath) {
      try {
        const file = new File(book.localPath);

        if (file.exists) {
          file.delete();
        }
      } catch {
        // 本地文件可能已被系统清理，忽略
      }
    }
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '删除书籍失败');
  }
}
