import type { SqlDatabase } from '../sqlite';
import type { Migration } from './types';

/** 章节级变量表、歌词与弹幕列；缺哪列补哪列，新库命中时直接跳过 */
const CHAPTER_EXTRA_COLUMNS = ['variables', 'lyric', 'danmaku'] as const;

/**
 * 章节级变量持久化（chapter.putVariable / putLyric / putDanmaku）。
 *
 * 已有安装升级时保留章节数据，因此追加迁移而不是递增 DEV_SCHEMA_VERSION；
 * 新库由 schema/tables.ts 建表时已带这三列，这里检查列存在后跳过。
 */
async function addChapterExtras(db: SqlDatabase): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(chapters)');
  const existing = new Set(columns.map((column) => column.name));

  for (const column of CHAPTER_EXTRA_COLUMNS) {
    if (!existing.has(column)) {
      await db.execAsync(`ALTER TABLE chapters ADD COLUMN ${column} TEXT`);
    }
  }
}

export const chapterExtrasMigration: Migration = {
  version: 9,
  name: 'chapter_extras',
  statements: [],
  apply: addChapterExtras,
};
