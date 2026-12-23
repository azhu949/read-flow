import type { SqlDatabase } from '../sqlite';
import type { Migration } from './types';

/**
 * 书籍级源类型位掩码（books.source_type）。
 *
 * 旧库升级时保留既有书籍数据，仅补列；新库由 schema/tables.ts 建表时已包含该列，
 * 这里检查列存在后跳过。历史行的 source_type 为 NULL，读取时按来源书源配置回退。
 */
async function addBookSourceType(db: SqlDatabase): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(books)');
  const existing = new Set(columns.map((column) => column.name));

  if (!existing.has('source_type')) {
    await db.execAsync('ALTER TABLE books ADD COLUMN source_type INTEGER');
  }
}

export const bookSourceTypeMigration: Migration = {
  version: 10,
  name: 'book_source_type',
  statements: [],
  apply: addBookSourceType,
};
