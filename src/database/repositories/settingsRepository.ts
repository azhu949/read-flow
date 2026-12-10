import type { AppSetting } from '@/domain';
import type { SqlDatabase } from '../sqlite';
import type { SettingsRepository } from './types';

interface AppSettingRow {
  key: string;
  value: string;
  updated_at: number;
}

export function createSettingsRepository(db: SqlDatabase): SettingsRepository {
  return {
    async get(key: string): Promise<string | null> {
      const row = await db.getFirstAsync<{ value: string }>(
        'SELECT value FROM app_settings WHERE key = ? LIMIT 1',
        [key],
      );

      return row?.value ?? null;
    },

    async getAll(): Promise<AppSetting[]> {
      const rows = await db.getAllAsync<AppSettingRow>(
        'SELECT key, value, updated_at FROM app_settings ORDER BY key ASC',
      );

      return rows.map((row) => ({
        key: row.key,
        value: row.value,
        updatedAt: row.updated_at,
      }));
    },

    async set(key: string, value: string): Promise<void> {
      await db.runAsync(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [key, value, Date.now()],
      );
    },

    async remove(key: string): Promise<void> {
      await db.runAsync('DELETE FROM app_settings WHERE key = ?', [key]);
    },
  };
}
