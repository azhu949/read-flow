import type { Book, BookStatus, BookWithProgress } from '@/domain';
import type { SqlDatabase, SqlParams } from '../sqlite';
import {
  BOOK_COLUMNS_ALIASED,
  mapBookRow,
  mapBookToParams,
  mapBookWithProgressRow,
  type BookRow,
  type BookWithProgressRow,
} from './mappers';
import type {
  BookCatalogInfo,
  BookInfoPatch,
  BookLocalSourcePatch,
  BookQuery,
  BookRepository,
  BookSortKey,
} from './types';

const DEFAULT_LIMIT = 200;

/**
 * 排序白名单。
 * 只允许映射表内的固定 SQL 片段，绝不把外部输入拼进 ORDER BY。
 */
const ORDER_BY: Record<BookSortKey, string> = {
  lastReadAt: 'COALESCE(b.last_read_at, b.updated_at) DESC',
  addedAt: 'b.created_at DESC',
  title: 'b.title COLLATE NOCASE ASC',
  author: "COALESCE(b.author, '') COLLATE NOCASE ASC",
};

interface BookFilters {
  where: string;
  params: SqlParams;
}

function buildFilters(query: BookQuery): BookFilters {
  const clauses: string[] = [];
  const params: SqlParams = [];

  if (query.keyword) {
    clauses.push("(b.title LIKE ? OR COALESCE(b.author, '') LIKE ?)");
    const pattern = `%${query.keyword}%`;
    params.push(pattern, pattern);
  }

  if (query.groupId !== undefined) {
    if (query.groupId === null) {
      clauses.push('b.group_id IS NULL');
    } else {
      clauses.push('b.group_id = ?');
      params.push(query.groupId);
    }
  }

  if (query.status && query.status !== 'all') {
    clauses.push('b.status = ?');
    params.push(query.status);
  }

  if (query.favoriteOnly) {
    clauses.push('b.is_favorite = 1');
  }

  return {
    where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

function resolveOrderBy(sortKey: BookSortKey | undefined): string {
  return ORDER_BY[sortKey ?? 'lastReadAt'] ?? ORDER_BY.lastReadAt;
}

export function createBookRepository(db: SqlDatabase): BookRepository {
  return {
    async list(query: BookQuery = {}): Promise<Book[]> {
      const { where, params } = buildFilters(query);

      const rows = await db.getAllAsync<BookRow>(
        `SELECT ${BOOK_COLUMNS_ALIASED} FROM books b ${where} ORDER BY ${resolveOrderBy(
          query.sortKey,
        )} LIMIT ?`,
        [...params, query.limit ?? DEFAULT_LIMIT],
      );

      return rows.map(mapBookRow);
    },

    async listWithProgress(query: BookQuery = {}): Promise<BookWithProgress[]> {
      const { where, params } = buildFilters(query);

      const rows = await db.getAllAsync<BookWithProgressRow>(
        `SELECT ${BOOK_COLUMNS_ALIASED},
           p.percent AS percent,
           COALESCE(p.chapter_index, 0) AS progress_chapter_index
         FROM books b
         LEFT JOIN reading_progress p ON p.book_id = b.id
         ${where}
         ORDER BY ${resolveOrderBy(query.sortKey)}
         LIMIT ?`,
        [...params, query.limit ?? DEFAULT_LIMIT],
      );

      return rows.map(mapBookWithProgressRow);
    },

    async getById(id: string): Promise<Book | null> {
      const row = await db.getFirstAsync<BookRow>(
        `SELECT ${BOOK_COLUMNS_ALIASED} FROM books b WHERE b.id = ? LIMIT 1`,
        [id],
      );

      return row ? mapBookRow(row) : null;
    },

    async getByIds(ids: string[]): Promise<Book[]> {
      const uniqueIds = Array.from(new Set(ids));

      if (uniqueIds.length === 0) {
        return [];
      }

      const books: Book[] = [];

      for (let index = 0; index < uniqueIds.length; index += 200) {
        const chunk = uniqueIds.slice(index, index + 200);
        const placeholders = chunk.map(() => '?').join(', ');
        const rows = await db.getAllAsync<BookRow>(
          `SELECT ${BOOK_COLUMNS_ALIASED} FROM books b WHERE b.id IN (${placeholders})`,
          chunk,
        );

        books.push(...rows.map(mapBookRow));
      }

      return books;
    },

    async getByOrigin(sourceId: string, originUrl: string): Promise<Book | null> {
      const row = await db.getFirstAsync<BookRow>(
        `SELECT ${BOOK_COLUMNS_ALIASED} FROM books b
         WHERE b.source_id = ? AND b.origin_url = ?
         LIMIT 1`,
        [sourceId, originUrl],
      );

      return row ? mapBookRow(row) : null;
    },

    async getByOriginUrl(originUrl: string): Promise<Book | null> {
      const row = await db.getFirstAsync<BookRow>(
        `SELECT ${BOOK_COLUMNS_ALIASED} FROM books b
         WHERE b.origin_url = ? AND b.format = 'rss'
         LIMIT 1`,
        [originUrl],
      );

      return row ? mapBookRow(row) : null;
    },

    async renameRssOriginUrl(oldOriginUrl: string, nextOriginUrl: string): Promise<number> {
      const result = await db.runAsync(
        "UPDATE books SET origin_url = ?, updated_at = ? WHERE origin_url = ? AND format = 'rss'",
        [nextOriginUrl, Date.now(), oldOriginUrl],
      );

      return result.changes;
    },

    async updateOriginUrl(bookId: string, originUrl: string, updatedAt: number): Promise<void> {
      await db.runAsync('UPDATE books SET origin_url = ?, updated_at = ? WHERE id = ?', [
        originUrl,
        updatedAt,
        bookId,
      ]);
    },

    async save(book: Book): Promise<void> {
      await db.runAsync(
        `INSERT INTO books (
          id, title, author, cover_url, intro, source_id, group_id, local_path, origin_url, source_type,
          kind, toc_url,
          format, status, total_chapters, latest_chapter_title, new_chapter_count, word_count,
          is_favorite, created_at, updated_at, last_read_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          author = excluded.author,
          cover_url = excluded.cover_url,
          intro = excluded.intro,
          source_id = excluded.source_id,
          group_id = excluded.group_id,
          local_path = excluded.local_path,
          origin_url = excluded.origin_url,
          source_type = excluded.source_type,
          kind = excluded.kind,
          toc_url = excluded.toc_url,
          format = excluded.format,
          status = excluded.status,
          total_chapters = excluded.total_chapters,
          latest_chapter_title = excluded.latest_chapter_title,
          new_chapter_count = excluded.new_chapter_count,
          word_count = excluded.word_count,
          is_favorite = excluded.is_favorite,
          updated_at = excluded.updated_at,
          last_read_at = excluded.last_read_at`,
        mapBookToParams(book),
      );
    },

    async updateCatalogInfo(bookId: string, info: BookCatalogInfo): Promise<void> {
      await db.runAsync(
        `UPDATE books
         SET total_chapters = ?,
             latest_chapter_title = ?,
             new_chapter_count = ?,
             word_count = COALESCE(?, word_count),
             title = COALESCE(?, title),
             author = COALESCE(?, author),
             cover_url = COALESCE(?, cover_url),
             intro = COALESCE(?, intro),
             source_type = COALESCE(?, source_type),
             kind = COALESCE(?, kind),
             toc_url = COALESCE(?, toc_url),
             updated_at = ?
         WHERE id = ?`,
        [
          info.totalChapters,
          info.latestChapterTitle,
          info.newChapterCount,
          info.wordCount,
          info.title ?? null,
          info.author ?? null,
          info.coverUrl ?? null,
          info.intro ?? null,
          info.sourceType ?? null,
          info.kind ?? null,
          info.tocUrl ?? null,
          Date.now(),
          bookId,
        ],
      );
    },

    async updateLocalSource(
      bookId: string,
      patch: BookLocalSourcePatch,
      updatedAt: number,
    ): Promise<void> {
      await db.runAsync(
        `UPDATE books
         SET format = ?,
             local_path = ?,
             total_chapters = ?,
             latest_chapter_title = ?,
             new_chapter_count = ?,
             word_count = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          patch.format,
          patch.localPath,
          patch.totalChapters,
          patch.latestChapterTitle,
          patch.newChapterCount,
          patch.wordCount,
          updatedAt,
          bookId,
        ],
      );
    },

    async clearNewChapterCount(bookId: string): Promise<void> {
      await db.runAsync('UPDATE books SET new_chapter_count = 0 WHERE id = ?', [bookId]);
    },

    async updateFavorite(bookId: string, favorite: boolean): Promise<void> {
      await db.runAsync('UPDATE books SET is_favorite = ? WHERE id = ?', [
        favorite ? 1 : 0,
        bookId,
      ]);
    },

    async updateInfo(bookId: string, info: BookInfoPatch, updatedAt: number): Promise<void> {
      await db.runAsync(
        `UPDATE books
         SET title = ?, author = ?, cover_url = ?, intro = ?, updated_at = ?
         WHERE id = ?`,
        [info.title, info.author, info.coverUrl, info.intro, updatedAt, bookId],
      );
    },

    async updateStatus(bookId: string, status: BookStatus, updatedAt: number): Promise<void> {
      await db.runAsync('UPDATE books SET status = ?, updated_at = ? WHERE id = ?', [
        status,
        updatedAt,
        bookId,
      ]);
    },

    async updateGroup(
      bookIds: string[],
      groupId: string | null,
      updatedAt: number,
    ): Promise<number> {
      if (bookIds.length === 0) {
        return 0;
      }

      const ids = Array.from(new Set(bookIds));
      let changes = 0;

      for (let index = 0; index < ids.length; index += 200) {
        const chunk = ids.slice(index, index + 200);
        const placeholders = chunk.map(() => '?').join(', ');
        const result = await db.runAsync(
          `UPDATE books SET group_id = ?, updated_at = ? WHERE id IN (${placeholders})`,
          [groupId, updatedAt, ...chunk],
        );

        changes += result.changes;
      }

      return changes;
    },

    async touchRead(bookId: string, at: number): Promise<void> {
      // 完结与弃书是用户手动标记，阅读时保留；只有未读状态自动转为在读
      await db.runAsync(
        `UPDATE books
         SET last_read_at = ?,
             status = CASE WHEN status IN ('finished', 'abandoned') THEN status ELSE 'reading' END,
             updated_at = ?
         WHERE id = ?`,
        [at, at, bookId],
      );
    },

    async remove(id: string): Promise<void> {
      await db.runAsync('DELETE FROM books WHERE id = ?', [id]);
    },

    async count(): Promise<number> {
      const row = await db.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM books');
      return row?.count ?? 0;
    },
  };
}
