import type { Book } from '@/domain';
import type { SqlDatabase, SqlParams } from '../sqlite';
import { BOOK_COLUMNS, mapBookRow, mapBookToParams, type BookRow } from './mappers';
import type { BookQuery, BookRepository } from './types';

const DEFAULT_LIMIT = 200;

export function createBookRepository(db: SqlDatabase): BookRepository {
  return {
    async list(query: BookQuery = {}): Promise<Book[]> {
      const clauses: string[] = [];
      const params: SqlParams = [];

      if (query.keyword) {
        clauses.push('(title LIKE ? OR author LIKE ?)');
        const pattern = `%${query.keyword}%`;
        params.push(pattern, pattern);
      }

      if (query.groupId !== undefined) {
        if (query.groupId === null) {
          clauses.push('group_id IS NULL');
        } else {
          clauses.push('group_id = ?');
          params.push(query.groupId);
        }
      }

      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      params.push(query.limit ?? DEFAULT_LIMIT);

      const rows = await db.getAllAsync<BookRow>(
        `SELECT ${BOOK_COLUMNS} FROM books ${where} ORDER BY COALESCE(last_read_at, updated_at) DESC LIMIT ?`,
        params,
      );

      return rows.map(mapBookRow);
    },

    async getById(id: string): Promise<Book | null> {
      const row = await db.getFirstAsync<BookRow>(
        `SELECT ${BOOK_COLUMNS} FROM books WHERE id = ? LIMIT 1`,
        [id],
      );

      return row ? mapBookRow(row) : null;
    },

    async save(book: Book): Promise<void> {
      await db.runAsync(
        `INSERT INTO books (
          id, title, author, cover_url, intro, source_id, group_id, local_path, format, status,
          total_chapters, latest_chapter_title, word_count, is_favorite, created_at, updated_at,
          last_read_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          author = excluded.author,
          cover_url = excluded.cover_url,
          intro = excluded.intro,
          source_id = excluded.source_id,
          group_id = excluded.group_id,
          local_path = excluded.local_path,
          format = excluded.format,
          status = excluded.status,
          total_chapters = excluded.total_chapters,
          latest_chapter_title = excluded.latest_chapter_title,
          word_count = excluded.word_count,
          is_favorite = excluded.is_favorite,
          updated_at = excluded.updated_at,
          last_read_at = excluded.last_read_at`,
        mapBookToParams(book),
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
