import type { BookSource, BookSourceGroup } from '@/domain';
import type { SqlDatabase, SqlParams } from '../sqlite';
import {
  mapBookSourceGroupRow,
  mapBookSourceRow,
  mapBookSourceToParams,
  type BookSourceGroupRow,
  type BookSourceRow,
} from './mappers';
import type { BookSourceQuery, BookSourceRepository } from './types';

const DEFAULT_LIMIT = 500;

export function createBookSourceRepository(db: SqlDatabase): BookSourceRepository {
  return {
    async list(query: BookSourceQuery = {}): Promise<BookSource[]> {
      const clauses: string[] = [];
      const params: SqlParams = [];

      if (query.keyword) {
        clauses.push('(name LIKE ? OR url LIKE ?)');
        const pattern = `%${query.keyword}%`;
        params.push(pattern, pattern);
      }

      if (query.enabledOnly) {
        clauses.push('enabled = 1');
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
      params.push(DEFAULT_LIMIT);

      const rows = await db.getAllAsync<BookSourceRow>(
        `SELECT * FROM book_sources ${where} ORDER BY weight DESC, name ASC LIMIT ?`,
        params,
      );

      return rows.map(mapBookSourceRow);
    },

    async getById(id: string): Promise<BookSource | null> {
      const row = await db.getFirstAsync<BookSourceRow>(
        'SELECT * FROM book_sources WHERE id = ? LIMIT 1',
        [id],
      );

      return row ? mapBookSourceRow(row) : null;
    },

    async save(source: BookSource): Promise<void> {
      await db.runAsync(
        `INSERT INTO book_sources (
          id, name, url, group_id, enabled, enabled_search, enabled_explore, weight,
          raw_config, last_error, last_error_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          url = excluded.url,
          group_id = excluded.group_id,
          enabled = excluded.enabled,
          enabled_search = excluded.enabled_search,
          enabled_explore = excluded.enabled_explore,
          weight = excluded.weight,
          raw_config = excluded.raw_config,
          last_error = excluded.last_error,
          last_error_at = excluded.last_error_at,
          updated_at = excluded.updated_at`,
        mapBookSourceToParams(source),
      );
    },

    async remove(id: string): Promise<void> {
      await db.runAsync('DELETE FROM book_sources WHERE id = ?', [id]);
    },

    async count(): Promise<number> {
      const row = await db.getFirstAsync<{ count: number }>(
        'SELECT COUNT(*) AS count FROM book_sources',
      );
      return row?.count ?? 0;
    },

    async countEnabled(): Promise<number> {
      const row = await db.getFirstAsync<{ count: number }>(
        'SELECT COUNT(*) AS count FROM book_sources WHERE enabled = 1',
      );
      return row?.count ?? 0;
    },

    async listGroups(): Promise<BookSourceGroup[]> {
      const rows = await db.getAllAsync<BookSourceGroupRow>(
        'SELECT * FROM book_source_groups ORDER BY sort_order ASC, name ASC',
      );

      return rows.map(mapBookSourceGroupRow);
    },
  };
}
