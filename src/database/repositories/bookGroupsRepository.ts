import type { BookGroup } from '@/domain';
import type { SqlDatabase } from '../sqlite';
import { mapBookGroupRow, mapBookGroupToParams, type BookGroupRow } from './mappers';
import type { BookGroupRepository } from './types';

export function createBookGroupRepository(db: SqlDatabase): BookGroupRepository {
  return {
    async list(): Promise<BookGroup[]> {
      const rows = await db.getAllAsync<BookGroupRow>(
        'SELECT * FROM book_groups ORDER BY sort_order ASC, name ASC',
      );

      return rows.map(mapBookGroupRow);
    },

    async getById(id: string): Promise<BookGroup | null> {
      const row = await db.getFirstAsync<BookGroupRow>(
        'SELECT * FROM book_groups WHERE id = ? LIMIT 1',
        [id],
      );

      return row ? mapBookGroupRow(row) : null;
    },

    async save(group: BookGroup): Promise<void> {
      await db.runAsync(
        `INSERT INTO book_groups (id, name, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           sort_order = excluded.sort_order,
           updated_at = excluded.updated_at`,
        mapBookGroupToParams(group),
      );
    },

    async remove(id: string): Promise<void> {
      await db.runAsync('DELETE FROM book_groups WHERE id = ?', [id]);
    },
  };
}
