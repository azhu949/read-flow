import type { SqlDatabase } from '../sqlite';
import type { Migration } from './types';

/**
 * 章节图标地址（ruleContent.title 拆出的 imgUrl）。
 *
 * 已有安装升级时保留章节数据，因此追加迁移而不是递增 DEV_SCHEMA_VERSION；
 * 新库由 schema/tables.ts 建表时已带 img_url 列，这里检查列存在后直接跳过。
 */
async function addChapterImgUrl(db: SqlDatabase): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(chapters)');

  if (columns.some((column) => column.name === 'img_url')) {
    return;
  }

  await db.execAsync('ALTER TABLE chapters ADD COLUMN img_url TEXT');
}

export const chapterImgUrlMigration: Migration = {
  version: 8,
  name: 'chapter_img_url',
  statements: [],
  apply: addChapterImgUrl,
};
