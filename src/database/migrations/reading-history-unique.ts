import type { Migration } from './types';

/**
 * 阅读历史唯一约束。
 *
 * 项目开发期默认通过递增 DEV_SCHEMA_VERSION 换用新库；这里按确认采用追加迁移
 * 以保留现有数据：先把同一本书的累计时长汇总到最新一条并删除重复行，
 * 再建立 book_id 唯一索引，供 record() 的 ON CONFLICT(book_id) 使用。
 */
const mergeDuplicateHistory = `
UPDATE reading_history
   SET duration_seconds = (
     SELECT MAX(0, COALESCE(SUM(h2.duration_seconds), 0))
       FROM reading_history h2
      WHERE h2.book_id = reading_history.book_id
   )
 WHERE id IN (
   SELECT (
     SELECT h2.id
       FROM reading_history h2
      WHERE h2.book_id = h1.book_id
      ORDER BY h2.read_at DESC, h2.id DESC
      LIMIT 1
   )
     FROM (SELECT DISTINCT book_id FROM reading_history) h1
 );`;

const removeDuplicateHistory = `
DELETE FROM reading_history
 WHERE id NOT IN (
   SELECT (
     SELECT h2.id
       FROM reading_history h2
      WHERE h2.book_id = h1.book_id
      ORDER BY h2.read_at DESC, h2.id DESC
      LIMIT 1
   )
     FROM (SELECT DISTINCT book_id FROM reading_history) h1
 );`;

const createUniqueBookIndex = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_reading_history_book ON reading_history(book_id);`;

export const readingHistoryUniqueMigration: Migration = {
  version: 3,
  name: 'reading_history_unique_book',
  statements: [mergeDuplicateHistory, removeDuplicateHistory, createUniqueBookIndex],
};
