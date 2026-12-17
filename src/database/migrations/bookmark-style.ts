import type { SqlDatabase } from '../sqlite';
import type { Migration } from './types';

/**
 * 书签颜色样式。
 *
 * 已有安装升级时保留书签数据，因此追加迁移而不是递增 DEV_SCHEMA_VERSION；
 * 新库由 schema/tables.ts 建表时已带 style 列，这里检查列存在后直接跳过。
 */
async function addBookmarkStyle(db: SqlDatabase): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(bookmarks)');

  if (columns.some((column) => column.name === 'style')) {
    return;
  }

  await db.execAsync("ALTER TABLE bookmarks ADD COLUMN style TEXT NOT NULL DEFAULT 'yellow'");
}

export const bookmarkStyleMigration: Migration = {
  version: 4,
  name: 'bookmark_style',
  statements: [],
  apply: addBookmarkStyle,
};
