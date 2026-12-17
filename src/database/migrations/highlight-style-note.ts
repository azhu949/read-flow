import type { SqlDatabase } from '../sqlite';
import type { Migration } from './types';

/**
 * 划线样式与备注。
 *
 * 已有安装升级时保留划线数据，因此追加迁移而不是递增 DEV_SCHEMA_VERSION；
 * 新库由 schema/tables.ts 建表时已带 style / note 列，这里检查列存在后直接跳过。
 */
async function addHighlightStyleNote(db: SqlDatabase): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(chapter_highlights)');
  const names = new Set(columns.map((column) => column.name));

  if (!names.has('style')) {
    await db.execAsync(
      "ALTER TABLE chapter_highlights ADD COLUMN style TEXT NOT NULL DEFAULT 'background'",
    );
  }

  if (!names.has('note')) {
    await db.execAsync('ALTER TABLE chapter_highlights ADD COLUMN note TEXT');
  }
}

export const highlightStyleNoteMigration: Migration = {
  version: 5,
  name: 'highlight_style_note',
  statements: [],
  apply: addHighlightStyleNote,
};
