import type { BookSource, BookSourceGroup } from '@/domain';
import type { SqlDatabase, SqlParams } from '../sqlite';
import {
  mapBookSourceGroupRow,
  mapBookSourceOptionRow,
  mapBookSourceRow,
  mapBookSourceToParams,
  type BookSourceGroupRow,
  type BookSourceOptionRow,
  type BookSourceRow,
} from './mappers';
import type {
  BookSourceOption,
  BookSourceQuery,
  BookSourceRepository,
  BookSourceSortDirection,
  BookSourceSortKey,
} from './types';

const DEFAULT_LIMIT = 2000;

/** 构造书源列表的筛选条件，供完整查询与轻量查询共用 */
function buildSourceFilter(query: BookSourceQuery): { where: string; params: SqlParams } {
  const clauses: string[] = [];
  const params: SqlParams = [];

  if (query.keyword) {
    clauses.push('(name LIKE ? OR url LIKE ? OR book_source_comment LIKE ?)');
    const pattern = `%${query.keyword}%`;
    params.push(pattern, pattern, pattern);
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

  return { where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

/** 构造书源列表的 ORDER BY：weight 保持手工排序语义；元数据排序把空值排最后 */
function buildSourceOrder(
  sort: BookSourceSortKey | undefined,
  sortDirection: BookSourceSortDirection | undefined,
): string {
  const direction = sortDirection ?? (sort === 'respondTime' ? 'asc' : 'desc');

  if (sort === 'respondTime') {
    const valueDirection = direction === 'asc' ? 'ASC' : 'DESC';
    // 空值与非法值（<=0、Legado 占位 180000、超过上限）排最后，口径同 normalizeRespondTime
    return `(respond_time IS NULL OR respond_time <= 0 OR respond_time = 180000 OR respond_time > 600000) ASC, respond_time ${valueDirection}, weight DESC, name ASC`;
  }

  if (sort === 'lastUpdateTime') {
    const valueDirection = direction === 'asc' ? 'ASC' : 'DESC';
    return `last_update_time IS NULL ASC, last_update_time ${valueDirection}, weight DESC, name ASC`;
  }

  return `weight ${direction === 'asc' ? 'ASC' : 'DESC'}, name ASC`;
}

export function createBookSourceRepository(db: SqlDatabase): BookSourceRepository {
  return {
    async list(query: BookSourceQuery = {}): Promise<BookSource[]> {
      const { where, params } = buildSourceFilter(query);
      params.push(query.limit ?? DEFAULT_LIMIT);

      const rows = await db.getAllAsync<BookSourceRow>(
        `SELECT * FROM book_sources ${where} ORDER BY ${buildSourceOrder(query.sort, query.sortDirection)} LIMIT ?`,
        params,
      );

      return rows.map(mapBookSourceRow);
    },

    async listOptions(query: BookSourceQuery = {}): Promise<BookSourceOption[]> {
      const { where, params } = buildSourceFilter(query);
      params.push(query.limit ?? DEFAULT_LIMIT);

      const rows = await db.getAllAsync<BookSourceOptionRow>(
        `SELECT id, name, url, enabled FROM book_sources ${where} ORDER BY ${buildSourceOrder(query.sort, query.sortDirection)} LIMIT ?`,
        params,
      );

      return rows.map(mapBookSourceOptionRow);
    },

    async getById(id: string): Promise<BookSource | null> {
      const row = await db.getFirstAsync<BookSourceRow>(
        'SELECT * FROM book_sources WHERE id = ? LIMIT 1',
        [id],
      );

      return row ? mapBookSourceRow(row) : null;
    },

    async getByUrl(url: string): Promise<BookSource | null> {
      const row = await db.getFirstAsync<BookSourceRow>(
        'SELECT * FROM book_sources WHERE url = ? LIMIT 1',
        [url],
      );

      return row ? mapBookSourceRow(row) : null;
    },

    async save(source: BookSource): Promise<void> {
      await db.runAsync(
        `INSERT INTO book_sources (
          id, name, url, group_id, enabled, enabled_search, enabled_explore, weight,
          raw_config, last_error, last_error_at, last_update_time, respond_time,
          book_source_comment, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          last_update_time = excluded.last_update_time,
          respond_time = excluded.respond_time,
          book_source_comment = excluded.book_source_comment,
          updated_at = excluded.updated_at`,
        mapBookSourceToParams(source),
      );
    },

    async updateEnabled(id: string, enabled: boolean, updatedAt: number): Promise<void> {
      await db.runAsync('UPDATE book_sources SET enabled = ?, updated_at = ? WHERE id = ?', [
        enabled ? 1 : 0,
        updatedAt,
        id,
      ]);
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

    async getGroupByName(name: string): Promise<BookSourceGroup | null> {
      const row = await db.getFirstAsync<BookSourceGroupRow>(
        'SELECT * FROM book_source_groups WHERE name = ? LIMIT 1',
        [name],
      );

      return row ? mapBookSourceGroupRow(row) : null;
    },

    async saveGroup(group: BookSourceGroup): Promise<void> {
      await db.runAsync(
        `INSERT INTO book_source_groups (id, name, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           sort_order = excluded.sort_order,
           updated_at = excluded.updated_at`,
        [group.id, group.name, group.sortOrder, group.createdAt, group.updatedAt],
      );
    },
  };
}
