import type { SqlDatabase } from '../sqlite';
import type { Migration } from './types';

/** 章节音频地址与 JS 源章节位置列；缺哪列补哪列，新库命中时直接跳过 */
const CHAPTER_RESOURCE_COLUMNS: readonly { name: string; type: string }[] = [
  { name: 'resource_url', type: 'TEXT' },
  // SQLite 的 END 是关键字，列名用 start_pos / end_pos 对应 BookChapter.start / end
  { name: 'start_pos', type: 'INTEGER' },
  { name: 'end_pos', type: 'INTEGER' },
];

/**
 * 章节 resourceUrl 与 JS 章节 start/end（缺口 96）。
 *
 * 已有安装升级时保留章节数据，因此追加迁移；新库由 schema/tables.ts 建表时已带这三列，
 * 这里检查列存在后跳过，重复执行幂等。
 */
async function addChapterResourceColumns(db: SqlDatabase): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(chapters)');
  const existing = new Set(columns.map((column) => column.name));

  for (const column of CHAPTER_RESOURCE_COLUMNS) {
    if (!existing.has(column.name)) {
      await db.execAsync(`ALTER TABLE chapters ADD COLUMN ${column.name} ${column.type}`);
    }
  }
}

export const chapterResourceFieldsMigration: Migration = {
  version: 11,
  name: 'chapter_resource_fields',
  statements: [],
  apply: addChapterResourceColumns,
};
