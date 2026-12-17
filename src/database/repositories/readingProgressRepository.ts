import type { ReadingProgress } from '@/domain';
import type { SqlDatabase } from '../sqlite';
import {
  mapReadingProgressRow,
  mapReadingProgressToParams,
  type ReadingProgressRow,
} from './mappers';
import type { ReadingProgressRepository } from './types';

export function createReadingProgressRepository(db: SqlDatabase): ReadingProgressRepository {
  return {
    async get(bookId: string): Promise<ReadingProgress | null> {
      const row = await db.getFirstAsync<ReadingProgressRow>(
        'SELECT * FROM reading_progress WHERE book_id = ? LIMIT 1',
        [bookId],
      );

      return row ? mapReadingProgressRow(row) : null;
    },

    async save(progress: ReadingProgress): Promise<void> {
      await db.runAsync(
        `INSERT INTO reading_progress (
          book_id, chapter_id, chapter_index, paragraph_index, character_offset, percent, scroll_ratio, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(book_id) DO UPDATE SET
          chapter_id = excluded.chapter_id,
          chapter_index = excluded.chapter_index,
          paragraph_index = excluded.paragraph_index,
          character_offset = excluded.character_offset,
          percent = excluded.percent,
          scroll_ratio = excluded.scroll_ratio,
          updated_at = excluded.updated_at`,
        mapReadingProgressToParams(progress),
      );
    },

    async remove(bookId: string): Promise<void> {
      await db.runAsync('DELETE FROM reading_progress WHERE book_id = ?', [bookId]);
    },
  };
}
