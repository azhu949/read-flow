import type { ChapterHighlight } from '@/domain';
import type { SqlDatabase } from '../sqlite';
import {
  mapChapterHighlightRow,
  mapChapterHighlightToParams,
  type ChapterHighlightRow,
} from './mappers';
import type { ChapterHighlightRepository, ChapterHighlightWithBook } from './types';

interface ChapterHighlightWithBookRow extends ChapterHighlightRow {
  book_title: string;
  book_author: string | null;
  book_cover_url: string | null;
  chapter_title: string | null;
}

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

    async listAll(): Promise<ChapterHighlightWithBook[]> {
      const rows = await db.getAllAsync<ChapterHighlightWithBookRow>(
        `SELECT chapter_highlights.*,
                books.title AS book_title,
                books.author AS book_author,
                books.cover_url AS book_cover_url,
                chapters.title AS chapter_title
         FROM chapter_highlights
         JOIN books ON books.id = chapter_highlights.book_id
         LEFT JOIN chapters
           ON chapters.book_id = chapter_highlights.book_id
          AND chapters.chapter_index = chapter_highlights.chapter_index
         ORDER BY chapter_highlights.created_at DESC, chapter_highlights.chapter_index ASC`,
      );

      return rows.map((row) => ({
        ...mapChapterHighlightRow(row),
        bookTitle: row.book_title,
        bookAuthor: row.book_author,
        bookCoverUrl: row.book_cover_url,
        chapterTitle: row.chapter_title,
      }));
    },

    async save(highlight: ChapterHighlight): Promise<void> {
      await db.runAsync(
        `INSERT INTO chapter_highlights (
          id, book_id, chapter_id, chapter_index, block_index, start_offset, end_offset,
          text, color, style, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          chapter_index = excluded.chapter_index,
          block_index = excluded.block_index,
          start_offset = excluded.start_offset,
          end_offset = excluded.end_offset,
          text = excluded.text,
          color = excluded.color,
          style = excluded.style,
          note = excluded.note,
          updated_at = excluded.updated_at`,
        mapChapterHighlightToParams(highlight),
      );
    },

    async remove(id: string): Promise<void> {
      await db.runAsync('DELETE FROM chapter_highlights WHERE id = ?', [id]);
    },
  };
}
