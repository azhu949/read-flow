import type { SqlDatabase } from '../sqlite';
import type { Migration } from './types';

/**
 * 章节正文手动编辑标记。
 *
 * 读者在正文编辑面板保存后标记为已编辑，刷新章节时不覆盖手改内容；
 * 恢复原文时写回抓取结果并清零标记。已有安装升级时保留正文缓存，
 * 因此追加迁移而不是递增 DEV_SCHEMA_VERSION；新库由 schema/tables.ts
 * 建表时已带 edited_by_user 列，这里检查列存在后直接跳过。
 */
async function addChapterContentEditedByUser(db: SqlDatabase): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(chapter_contents)');
  const names = new Set(columns.map((column) => column.name));

  if (!names.has('edited_by_user')) {
    await db.execAsync(
      'ALTER TABLE chapter_contents ADD COLUMN edited_by_user INTEGER NOT NULL DEFAULT 0',
    );
  }
}

export const chapterContentEditMigration: Migration = {
  version: 7,
  name: 'chapter_content_edit',
  statements: [],
  apply: addChapterContentEditedByUser,
};
