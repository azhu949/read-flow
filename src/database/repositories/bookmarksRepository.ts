import type { Bookmark } from '@/domain';
import type { SqlDatabase } from '../sqlite';
import { mapBookmarkRow, mapBookmarkToParams, type BookmarkRow } from './mappers';
import type { BookmarkRepository, BookmarkWithBook } from './types';

interface BookmarkWithBookRow extends BookmarkRow {
  book_title: string;
  book_author: string | null;
  book_cover_url: string | null;
  chapter_title: string | null;
}

export function createBookmarkRepository(db: SqlDatabase): BookmarkRepository {
  return {
    async listByBook(bookId: string): Promise<Bookmark[]> {
      const rows = await db.getAllAsync<BookmarkRow>(
        `SELECT * FROM bookmarks
         WHERE book_id = ?
         ORDER BY chapter_index ASC, created_at ASC`,
        [bookId],
      );

      return rows.map(mapBookmarkRow);
    },

    async listAll(): Promise<BookmarkWithBook[]> {
      const rows = await db.getAllAsync<BookmarkWithBookRow>(
        `SELECT bookmarks.*,
                books.title AS book_title,
                books.author AS book_author,
                books.cover_url AS book_cover_url,
                chapters.title AS chapter_title
         FROM bookmarks
         JOIN books ON books.id = bookmarks.book_id
         LEFT JOIN chapters
           ON chapters.book_id = bookmarks.book_id
          AND chapters.chapter_index = bookmarks.chapter_index
         ORDER BY bookmarks.created_at DESC, bookmarks.chapter_index ASC`,
      );

      return rows.map((row) => ({
        ...mapBookmarkRow(row),
        bookTitle: row.book_title,
        bookAuthor: row.book_author,
        bookCoverUrl: row.book_cover_url,
        chapterTitle: row.chapter_title,
      }));
    },

    async save(bookmark: Bookmark): Promise<void> {
      await db.runAsync(
        `INSERT INTO bookmarks (
          id, book_id, chapter_id, chapter_index, paragraph_index, character_offset,
          excerpt, note, style, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          chapter_id = excluded.chapter_id,
          chapter_index = excluded.chapter_index,
          paragraph_index = excluded.paragraph_index,
          character_offset = excluded.character_offset,
          excerpt = excluded.excerpt,
          note = excluded.note,
          style = excluded.style`,
        mapBookmarkToParams(bookmark),
      );
    },

    async remove(id: string): Promise<void> {
      await db.runAsync('DELETE FROM bookmarks WHERE id = ?', [id]);
    },

    async countByBook(bookId: string): Promise<number> {
      const row = await db.getFirstAsync<{ total: number }>(
        'SELECT COUNT(*) AS total FROM bookmarks WHERE book_id = ?',
        [bookId],
      );

      return row?.total ?? 0;
    },
  };
}
