import type { Bookmark } from '@/domain';
import type { SqlDatabase } from '../sqlite';
import { mapBookmarkRow, mapBookmarkToParams, type BookmarkRow } from './mappers';
import type { BookmarkRepository } from './types';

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

    async save(bookmark: Bookmark): Promise<void> {
      await db.runAsync(
        `INSERT INTO bookmarks (
          id, book_id, chapter_id, chapter_index, paragraph_index, character_offset,
          excerpt, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          chapter_id = excluded.chapter_id,
          chapter_index = excluded.chapter_index,
          paragraph_index = excluded.paragraph_index,
          character_offset = excluded.character_offset,
          excerpt = excluded.excerpt,
          note = excluded.note`,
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
