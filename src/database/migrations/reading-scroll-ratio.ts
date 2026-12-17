import type { SqlDatabase } from '../sqlite';
import type { Migration } from './types';

/**
 * 阅读进度滚动比例。
 *
 * 已有安装升级时保留阅读进度，因此追加迁移而不是递增 DEV_SCHEMA_VERSION；
 * 新库由 schema/tables.ts 建表时已带 scroll_ratio 列，这里检查列存在后直接跳过。
 */
async function addReadingScrollRatio(db: SqlDatabase): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(reading_progress)');
  const names = new Set(columns.map((column) => column.name));

  if (!names.has('scroll_ratio')) {
    await db.execAsync(
      'ALTER TABLE reading_progress ADD COLUMN scroll_ratio REAL NOT NULL DEFAULT 0',
    );
  }
}

export const readingScrollRatioMigration: Migration = {
  version: 6,
  name: 'reading_scroll_ratio',
  statements: [],
  apply: addReadingScrollRatio,
};
