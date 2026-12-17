import {
  createRepositories,
  getDatabase,
  type BookmarkWithBook,
  type Repositories,
} from '@/database';
import type { Bookmark, BookmarkStyle } from '@/domain';
import { toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';

/**
 * 书签服务。
 *
 * 当前阅读器按章节定位，因此同一章节只保留一条书签；
 * 段落与字符偏移字段为后续文本选择书签预留。
 */

export type { BookmarkWithBook };

async function withRepositories<T>(task: (repositories: Repositories) => Promise<T>): Promise<T> {
  const db = await getDatabase();
  return task(createRepositories(db));
}

/** 读取一本书的全部书签，按章节顺序排列 */
export async function loadBookmarks(bookId: string): Promise<Bookmark[]> {
  try {
    return await withRepositories((repositories) => repositories.bookmarks.listByBook(bookId));
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书签失败');
  }
}

/** 读取全部书籍的书签，按创建时间倒序 */
export async function loadAllBookmarks(): Promise<BookmarkWithBook[]> {
  try {
    return await withRepositories((repositories) => repositories.bookmarks.listAll());
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书签失败');
  }
}

export interface AddBookmarkInput {
  bookId: string;
  chapterId: string;
  chapterIndex: number;
  /** 书签摘录，通常取当前章节正文开头 */
  excerpt?: string | null;
}

/** 为章节添加书签，已存在时返回原有书签 */
export async function addChapterBookmark(input: AddBookmarkInput): Promise<Bookmark> {
  try {
    return await withRepositories(async (repositories) => {
      const existing = await repositories.bookmarks.listByBook(input.bookId);
      const found = existing.find(
        (bookmark) =>
          bookmark.chapterId === input.chapterId && bookmark.chapterIndex === input.chapterIndex,
      );

      if (found) {
        return found;
      }

      const bookmark: Bookmark = {
        id: createId('bookmark'),
        bookId: input.bookId,
        chapterId: input.chapterId,
        chapterIndex: input.chapterIndex,
        paragraphIndex: 0,
        characterOffset: 0,
        excerpt: input.excerpt ?? null,
        note: null,
        style: 'yellow',
        createdAt: Date.now(),
      };

      await repositories.bookmarks.save(bookmark);

      return bookmark;
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '添加书签失败');
  }
}

/** 删除书签 */
export async function removeBookmark(id: string): Promise<void> {
  try {
    await withRepositories((repositories) => repositories.bookmarks.remove(id));
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '删除书签失败');
  }
}

export interface UpdateBookmarkInput {
  note: string | null;
  style: BookmarkStyle;
}

/** 更新书签备注与颜色样式，其余字段保持不变 */
export async function updateBookmark(
  bookmark: Bookmark,
  input: UpdateBookmarkInput,
): Promise<Bookmark> {
  try {
    const trimmedNote = input.note?.trim() ?? '';
    const updated: Bookmark = {
      ...bookmark,
      note: trimmedNote.length > 0 ? trimmedNote : null,
      style: input.style,
    };

    await withRepositories((repositories) => repositories.bookmarks.save(updated));

    return updated;
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '保存书签失败');
  }
}
