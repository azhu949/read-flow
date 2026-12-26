import type { Migration } from './types';

/** 旧正文仍可离线阅读。NULL 表示没有可信的配色记录，不能用升级时的配色补写。 */
export const chapterContentThemeMigration: Migration = {
  version: 14,
  name: 'chapter_content_theme',
  statements: [],
  async apply(db) {
    const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(chapter_contents)');
    if (!columns.some((column) => column.name === 'theme_fingerprint')) {
      await db.execAsync('ALTER TABLE chapter_contents ADD COLUMN theme_fingerprint TEXT');
    }
  },
};
