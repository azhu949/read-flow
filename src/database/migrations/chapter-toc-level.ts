import type { Migration } from './types';

/** 旧书重新分章或导入时再从原文件解析层级。 */
export const chapterTocLevelMigration: Migration = {
  version: 16,
  name: 'chapter_toc_level',
  statements: [],
  async apply(db) {
    const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(chapters)');
    if (!columns.some((column) => column.name === 'toc_level')) {
      await db.execAsync('ALTER TABLE chapters ADD COLUMN toc_level INTEGER NOT NULL DEFAULT 0');
    }
    if (!columns.some((column) => column.name === 'toc_headings')) {
      await db.execAsync('ALTER TABLE chapters ADD COLUMN toc_headings TEXT');
    }
  },
};
