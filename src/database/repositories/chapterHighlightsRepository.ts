import type { ChapterHighlight } from '@/domain';
import type { SqlDatabase } from '../sqlite';
import {
  mapChapterHighlightRow,
  mapChapterHighlightToParams,
  type ChapterHighlightRow,
} from './mappers';
import type { ChapterHighlightRepository } from './types';

export function createChapterHighlightRepository(db: SqlDatabase): ChapterHighlightRepository {
  return {
    async listByChapter(chapterId: string): Promise<ChapterHighlight[]> {
      const rows = await db.getAllAsync<ChapterHighlightRow>(
        `SELECT * FROM chapter_highlights
         WHERE chapter_id = ?
         ORDER BY block_index ASC, start_offset ASC`,
        [chapterId],
      );

      return rows.map(mapChapterHighlightRow);
    },

    async listByBook(bookId: string): Promise<ChapterHighlight[]> {
      const rows = await db.getAllAsync<ChapterHighlightRow>(
        `SELECT * FROM chapter_highlights
         WHERE book_id = ?
         ORDER BY chapter_index ASC, block_index ASC, start_offset ASC`,
        [bookId],
      );

      return rows.map(mapChapterHighlightRow);
    },

    async save(highlight: ChapterHighlight): Promise<void> {
      await db.runAsync(
        `INSERT INTO chapter_highlights (
          id, book_id, chapter_id, chapter_index, block_index, start_offset, end_offset,
          text, color, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          chapter_index = excluded.chapter_index,
          block_index = excluded.block_index,
          start_offset = excluded.start_offset,
          end_offset = excluded.end_offset,
          text = excluded.text,
          color = excluded.color,
          updated_at = excluded.updated_at`,
        mapChapterHighlightToParams(highlight),
      );
    },

    async remove(id: string): Promise<void> {
      await db.runAsync('DELETE FROM chapter_highlights WHERE id = ?', [id]);
    },
  };
}
