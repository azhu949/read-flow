import type { Book } from '@/domain';
import { createId } from '@/utils/id';
import type { SqlDatabase } from '../sqlite';
import type { ReadingHistoryRecordInput, ReadingHistoryRepository } from './types';

interface ReadingHistoryJoinedRow {
  id: string;
  book_id: string;
  chapter_id: string | null;
  chapter_title: string | null;
  read_at: number;
  duration_seconds: number;
  book_title: string;
  book_author: string | null;
  book_cover_url: string | null;
  book_format: Book['format'];
  total_chapters: number;
}

const DEFAULT_HISTORY_LIMIT = 200;

export function createReadingHistoryRepository(db: SqlDatabase): ReadingHistoryRepository {
  return {
    async list(limit = DEFAULT_HISTORY_LIMIT) {
      const rows = await db.getAllAsync<ReadingHistoryJoinedRow>(
        `SELECT h.id, h.book_id, h.chapter_id, h.chapter_title, h.read_at, h.duration_seconds,
                b.title AS book_title, b.author AS book_author, b.cover_url AS book_cover_url,
                b.format AS book_format, b.total_chapters
           FROM reading_history h
           INNER JOIN books b ON b.id = h.book_id
          WHERE h.id = (
            SELECT h2.id FROM reading_history h2
             WHERE h2.book_id = h.book_id
             ORDER BY h2.read_at DESC, h2.id DESC
             LIMIT 1
          )
          ORDER BY h.read_at DESC
          LIMIT ?`,
        [Math.max(1, Math.round(limit))],
      );

      return rows.map((row) => ({
        id: row.id,
        bookId: row.book_id,
        chapterId: row.chapter_id,
        chapterTitle: row.chapter_title,
        readAt: row.read_at,
        durationSeconds: row.duration_seconds,
        bookTitle: row.book_title,
        bookAuthor: row.book_author,
        bookCoverUrl: row.book_cover_url,
        bookFormat: row.book_format,
        totalChapters: row.total_chapters,
      }));
    },

    async record(input: ReadingHistoryRecordInput): Promise<void> {
      const addedSeconds = Math.max(0, Math.round(input.durationSeconds));

      await db.runAsync(
        `INSERT INTO reading_history (id, book_id, chapter_id, chapter_title, read_at, duration_seconds)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(book_id) DO UPDATE SET
           chapter_id = excluded.chapter_id,
           chapter_title = excluded.chapter_title,
           read_at = excluded.read_at,
           duration_seconds = MAX(0, reading_history.duration_seconds) + MAX(0, excluded.duration_seconds)`,
        [
          createId('history'),
          input.bookId,
          input.chapterId,
          input.chapterTitle,
          input.readAt,
          addedSeconds,
        ],
      );
    },

    async removeByBook(bookId: string): Promise<void> {
      await db.runAsync('DELETE FROM reading_history WHERE book_id = ?', [bookId]);
    },

    async clear(): Promise<void> {
      await db.runAsync('DELETE FROM reading_history');
    },
  };
}
