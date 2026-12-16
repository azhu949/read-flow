import type { Chapter } from '@/domain';
import type { SqlDatabase } from '../sqlite';
import type { ChapterInput, ChapterCatalogMeta, ChapterRepository } from './types';

interface ChapterRow {
  id: string;
  book_id: string;
  chapter_index: number;
  title: string;
  url: string | null;
  volume: string | null;
  chapter_updated_at: string | null;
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
    volume: row.volume,
    chapterUpdatedAt: row.chapter_updated_at,
    isCached: row.is_cached === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 写入一章目录（可选正文）。导出给换源等需要跨表原子写入的场景复用，
 * 保证章节 id 生成规则只有一处实现。
 */
export async function insertChapter(
  db: SqlDatabase,
  input: {
    bookId: string;
    index: number;
    title: string;
    url: string | null;
    volume: string | null;
    chapterUpdatedAt: string | null;
    content: string | null;
    now: number;
  },
): Promise<void> {
  const id = `${input.bookId}-c${input.index + 1}`;

  await db.runAsync(
    `INSERT INTO chapters (
      id, book_id, chapter_index, title, url, volume, chapter_updated_at,
      is_cached, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.bookId,
      input.index,
      input.title,
      input.url,
      input.volume,
      input.chapterUpdatedAt,
      input.content !== null ? 1 : 0,
      input.now,
      input.now,
    ],
  );

  if (input.content !== null) {
    // byte_size 按 UTF-8 字节数记录（content.length 是字符数，中文正文会低估约三倍）
    await db.runAsync(
      `INSERT INTO chapter_contents (chapter_id, content, byte_size, cached_at)
       VALUES (?, ?, LENGTH(CAST(? AS BLOB)), ?)`,
      [id, input.content, input.content, input.now],
    );
  }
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

          await insertChapter(db, {
            bookId,
            index,
            title: chapter.title,
            url: chapter.url ?? null,
            volume: chapter.volume ?? null,
            chapterUpdatedAt: chapter.chapterUpdatedAt ?? null,
            content: chapter.content,
            now,
          });

          inserted += 1;
        }
      });

      return inserted;
    },

    async appendChapters(bookId: string, chapters: readonly ChapterInput[]): Promise<number> {
      if (chapters.length === 0) {
        return 0;
      }

      const now = Date.now();
      let inserted = 0;

      await db.withTransactionAsync(async () => {
        const row = await db.getFirstAsync<{ max_index: number | null }>(
          'SELECT MAX(chapter_index) AS max_index FROM chapters WHERE book_id = ?',
          [bookId],
        );
        const urlRows = await db.getAllAsync<{ url: string | null }>(
          'SELECT url FROM chapters WHERE book_id = ? AND url IS NOT NULL',
          [bookId],
        );
        const seenUrls = new Set(
          urlRows.map((item) => item.url).filter((url): url is string => Boolean(url)),
        );
        let nextIndex = (row?.max_index ?? -1) + 1;

        for (const chapter of chapters) {
          if (!chapter) {
            continue;
          }

          const url = chapter.url ?? null;

          if (url) {
            if (seenUrls.has(url)) {
              continue;
            }

            seenUrls.add(url);
          }

          await insertChapter(db, {
            bookId,
            index: nextIndex,
            title: chapter.title,
            url,
            volume: chapter.volume ?? null,
            chapterUpdatedAt: chapter.chapterUpdatedAt ?? null,
            content: chapter.content,
            now,
          });

          nextIndex += 1;
          inserted += 1;
        }
      });

      return inserted;
    },

    async updateCatalogMeta(bookId: string, metas: readonly ChapterCatalogMeta[]): Promise<number> {
      if (metas.length === 0) {
        return 0;
      }

      const now = Date.now();
      let updated = 0;

      await db.withTransactionAsync(async () => {
        for (const meta of metas) {
          const result = await db.runAsync(
            `UPDATE chapters SET volume = ?, chapter_updated_at = ?, updated_at = ?
             WHERE book_id = ? AND url = ?`,
            [meta.volume, meta.chapterUpdatedAt, now, bookId, meta.url],
          );

          updated += result.changes;
        }
      });

      return updated;
    },

    async clearContents(bookId: string): Promise<number> {
      let removed = 0;

      await db.withTransactionAsync(async () => {
        const row = await db.getFirstAsync<{ count: number }>(
          `SELECT COUNT(*) AS count FROM chapter_contents
           WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`,
          [bookId],
        );

        removed = row?.count ?? 0;

        await db.runAsync(
          `DELETE FROM chapter_contents
           WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`,
          [bookId],
        );
        await db.runAsync('UPDATE chapters SET is_cached = 0 WHERE book_id = ?', [bookId]);
      });

      return removed;
    },

    async saveContent(chapterId: string, content: string): Promise<void> {
      const now = Date.now();

      await db.withTransactionAsync(async () => {
        // byte_size 按 UTF-8 字节数记录，供存储统计直接累加而不用读正文
        await db.runAsync(
          `INSERT INTO chapter_contents (chapter_id, content, byte_size, cached_at)
           VALUES (?, ?, LENGTH(CAST(? AS BLOB)), ?)
           ON CONFLICT(chapter_id) DO UPDATE SET
             content = excluded.content,
             byte_size = excluded.byte_size,
             cached_at = excluded.cached_at`,
          [chapterId, content, content, now],
        );

        await db.runAsync('UPDATE chapters SET is_cached = 1, updated_at = ? WHERE id = ?', [
          now,
          chapterId,
        ]);
      });
    },
  };
}
