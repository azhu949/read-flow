import type { SourceDebugLog } from '@/domain';
import type { SqlDatabase } from '../sqlite';
import { mapSourceDebugLogRow, mapSourceDebugLogToParams, type SourceDebugLogRow } from './mappers';
import type { SourceDebugLogRepository } from './types';

export function createSourceDebugLogRepository(db: SqlDatabase): SourceDebugLogRepository {
  return {
    async append(log: SourceDebugLog): Promise<void> {
      await db.runAsync(
        `INSERT INTO source_debug_logs (id, source_id, level, message, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        mapSourceDebugLogToParams(log),
      );
    },

    async listBySource(sourceId: string, limit = 50): Promise<SourceDebugLog[]> {
      const rows = await db.getAllAsync<SourceDebugLogRow>(
        `SELECT * FROM source_debug_logs
         WHERE source_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
        [sourceId, limit],
      );

      return rows.map(mapSourceDebugLogRow);
    },

    async clear(sourceId: string): Promise<void> {
      await db.runAsync('DELETE FROM source_debug_logs WHERE source_id = ?', [sourceId]);
    },
  };
}
