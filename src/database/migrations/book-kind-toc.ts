import type { SqlDatabase } from '../sqlite';
import type { Migration } from './types';

/**
 * 书源详情分类与目录页地址（books.kind / books.toc_url）。
 *
 * 旧库升级时保留既有书籍数据，仅补列；新库由 schema/tables.ts 建表时已包含这两列，
 * 这里检查列存在后跳过。历史行的值为 NULL，复制目录地址时按 originUrl 回落。
 */
async function addBookKindToc(db: SqlDatabase): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(books)');
  const existing = new Set(columns.map((column) => column.name));

  if (!existing.has('kind')) {
    await db.execAsync('ALTER TABLE books ADD COLUMN kind TEXT');
  }

  if (!existing.has('toc_url')) {
    await db.execAsync('ALTER TABLE books ADD COLUMN toc_url TEXT');
  }
}

export const bookKindTocMigration: Migration = {
  version: 13,
  name: 'book_kind_toc',
  statements: [],
  apply: addBookKindToc,
};
