import type { Chapter } from '@/domain';
import type { SqlDatabase } from '../sqlite';
import type { ChapterInput, ChapterRepository } from './types';

interface ChapterRow {
  id: string;
  book_id: string;
  chapter_index: number;
  title: string;
  url: string | null;
  is_cached: number;
  created_at: number;
  updated_at: number;
}

function mapChapterRow(row: ChapterRow): Chapter {
  return {
    id: row.id,
    bookId: row.book_id,
    index: row.chapter_index,
    title: row.title,
    url: row.url,
    isCached: row.is_cached === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createChapterRepository(db: SqlDatabase): ChapterRepository {
  return {
    async listByBook(bookId: string): Promise<Chapter[]> {
      const rows = await db.getAllAsync<ChapterRow>(
        'SELECT * FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC',
        [bookId],
      );

      return rows.map(mapChapterRow);
    },

    async countByBook(bookId: string): Promise<number> {
      const row = await db.getFirstAsync<{ count: number }>(
        'SELECT COUNT(*) AS count FROM chapters WHERE book_id = ?',
        [bookId],
      );

      return row?.count ?? 0;
    },

    async getContent(chapterId: string): Promise<string | null> {
      const row = await db.getFirstAsync<{ content: string }>(
        'SELECT content FROM chapter_contents WHERE chapter_id = ? LIMIT 1',
        [chapterId],
      );

      return row?.content ?? null;
    },

    async replaceChapters(bookId: string, chapters: readonly ChapterInput[]): Promise<number> {
      const now = Date.now();
      let inserted = 0;

      await db.withTransactionAsync(async () => {
        // 显式清理正文缓存，避免依赖连接级外键开关
        await db.runAsync(
          'DELETE FROM chapter_contents WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)',
          [bookId],
        );
        await db.runAsync('DELETE FROM chapters WHERE book_id = ?', [bookId]);

        for (let index = 0; index < chapters.length; index += 1) {
          const chapter = chapters[index];

          if (!chapter) {
            continue;
          }

          const id = `${bookId}-c${index + 1}`;
          const content = chapter.content;

          await db.runAsync(
            `INSERT INTO chapters (
              id, book_id, chapter_index, title, url, is_cached, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              bookId,
              index,
              chapter.title,
              chapter.url ?? null,
              content !== null ? 1 : 0,
              now,
              now,
            ],
          );

          if (content !== null) {
            await db.runAsync(
              `INSERT INTO chapter_contents (chapter_id, content, byte_size, cached_at)
               VALUES (?, ?, ?, ?)`,
              [id, content, content.length, now],
            );
          }

          inserted += 1;
        }
      });

      return inserted;
    },

    async saveContent(chapterId: string, content: string): Promise<void> {
      const now = Date.now();

      await db.withTransactionAsync(async () => {
        await db.runAsync(
          `INSERT INTO chapter_contents (chapter_id, content, byte_size, cached_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(chapter_id) DO UPDATE SET
             content = excluded.content,
             byte_size = excluded.byte_size,
             cached_at = excluded.cached_at`,
          [chapterId, content, content.length, now],
        );

        await db.runAsync('UPDATE chapters SET is_cached = 1, updated_at = ? WHERE id = ?', [
          now,
          chapterId,
        ]);
      });
    },
  };
}
