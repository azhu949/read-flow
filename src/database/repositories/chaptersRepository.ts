import type { Chapter } from '@/domain';
import type { SqlDatabase } from '../sqlite';
import type {
  ChapterCatalogMeta,
  ChapterContentPatch,
  ChapterContentState,
  ChapterExtrasPatch,
  ChapterInput,
  ChapterRepository,
  SaveChapterContentOptions,
} from './types';

interface ChapterRow {
  id: string;
  book_id: string;
  chapter_index: number;
  title: string;
  url: string | null;
  img_url: string | null;
  review_img: string | null;
  toc_level: number;
  toc_headings: string | null;
  variables: string | null;
  resource_url: string | null;
  start_pos: number | null;
  end_pos: number | null;
  lyric: string | null;
  danmaku: string | null;
  volume: string | null;
  chapter_updated_at: string | null;
  is_cached: number;
  theme_cached?: number;
  created_at: number;
  updated_at: number;
}

function normalizeChapterTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim();
}

function readTocHeadings(raw: string | null): string[] | undefined {
  if (!raw) return undefined;
  try {
    const headings: unknown = JSON.parse(raw);
    if (Array.isArray(headings) && headings.every((value) => typeof value === 'string'))
      return headings;
  } catch {
    // 元数据损坏不阻断阅读。
  }
  return undefined;
}

function mapChapterRow(row: ChapterRow): Chapter {
  return {
    id: row.id,
    bookId: row.book_id,
    index: row.chapter_index,
    title: row.title,
    url: row.url,
    imgUrl: row.img_url ?? null,
    reviewImg: row.review_img ?? null,
    tocLevel: row.toc_level ?? 0,
    tocHeadings: readTocHeadings(row.toc_headings),
    variables: row.variables ?? null,
    resourceUrl: row.resource_url ?? null,
    start: row.start_pos ?? null,
    end: row.end_pos ?? null,
    lyric: row.lyric ?? null,
    danmaku: row.danmaku ?? null,
    volume: row.volume,
    chapterUpdatedAt: row.chapter_updated_at,
    isCached: (row.theme_cached ?? row.is_cached) === 1,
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
    /** 目录阶段携带的章节扩展字段；缺省不写入 */
    imgUrl?: string | null;
    reviewImg?: string | null;
    tocLevel?: number;
    tocHeadings?: string[];
    resourceUrl?: string | null;
    variables?: string | null;
    start?: number | null;
    end?: number | null;
  },
): Promise<void> {
  const id = `${input.bookId}-c${input.index + 1}`;

  await db.runAsync(
    `INSERT INTO chapters (
      id, book_id, chapter_index, title, url, volume, chapter_updated_at,
      img_url, review_img, toc_level, toc_headings, variables, resource_url, start_pos, end_pos,
      is_cached, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.bookId,
      input.index,
      input.title,
      input.url,
      input.volume,
      input.chapterUpdatedAt,
      input.imgUrl ?? null,
      input.reviewImg ?? null,
      input.tocLevel ?? 0,
      input.tocHeadings?.length ? JSON.stringify(input.tocHeadings) : null,
      input.variables ?? null,
      input.resourceUrl ?? null,
      input.start ?? null,
      input.end ?? null,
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

export async function replaceChaptersInTransaction(
  db: SqlDatabase,
  bookId: string,
  chapters: readonly ChapterInput[],
  options?: { preserveEdited?: boolean },
): Promise<number> {
  const now = Date.now();
  let inserted = 0;
  const preserveEdited = options?.preserveEdited !== false;
  const reviews = new Map<number, { title: string; review_img: string }>();
  const preservedById = new Map<
    string,
    { id: string; title: string; url: string | null; content: string; cached_at: number }
  >();

  if (preserveEdited) {
    // MD3 的目录刷新按序号和章名匹配，允许章节地址更新。显式替换原书时不继承。
    const rows = await db.getAllAsync<{ chapter_index: number; title: string; review_img: string }>(
      'SELECT chapter_index, title, review_img FROM chapters WHERE book_id = ? AND review_img IS NOT NULL',
      [bookId],
    );
    for (const row of rows) reviews.set(row.chapter_index, row);

    // 暂存手改正文：章节 id 按序号生成，重建后仅在序号、标题与地址都一致时回填，避免错绑到新章
    const preservedEdited = await db.getAllAsync<{
      id: string;
      title: string;
      url: string | null;
      content: string;
      cached_at: number;
    }>(
      `SELECT c.id, c.title, c.url, cc.content, cc.cached_at
         FROM chapter_contents cc
         JOIN chapters c ON c.id = cc.chapter_id
        WHERE c.book_id = ? AND cc.edited_by_user = 1`,
      [bookId],
    );

    preservedEdited.forEach((row) => preservedById.set(row.id, row));
  }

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
    const preserved = preservedById.get(id);
    const review = reviews.get(index);
    const sameChapter =
      preserved !== undefined &&
      normalizeChapterTitle(preserved.title) === normalizeChapterTitle(chapter.title) &&
      (preserved.url ?? null) === (chapter.url ?? null);

    await insertChapter(db, {
      bookId,
      index,
      title: chapter.title,
      url: chapter.url ?? null,
      volume: chapter.volume ?? null,
      chapterUpdatedAt: chapter.chapterUpdatedAt ?? null,
      content: chapter.content,
      now,
      imgUrl: chapter.imgUrl ?? null,
      tocLevel: chapter.tocLevel,
      tocHeadings: chapter.tocHeadings,
      reviewImg: review?.title === chapter.title ? review.review_img : null,
      resourceUrl: chapter.resourceUrl ?? null,
      variables: chapter.variables ?? null,
      start: chapter.start ?? null,
      end: chapter.end ?? null,
    });

    if (sameChapter && preserved) {
      await db.runAsync(
        `INSERT INTO chapter_contents (chapter_id, content, byte_size, cached_at, edited_by_user)
         VALUES (?, ?, LENGTH(CAST(? AS BLOB)), ?, 1)
         ON CONFLICT(chapter_id) DO UPDATE SET
           content = excluded.content,
           byte_size = excluded.byte_size,
           cached_at = excluded.cached_at,
           edited_by_user = 1`,
        [id, preserved.content, preserved.content, preserved.cached_at],
      );
      await db.runAsync('UPDATE chapters SET is_cached = 1 WHERE id = ?', [id]);
    }

    inserted += 1;
  }

  return inserted;
}

/** 正文写入与脚本的单独更新共用字段映射，未传入的列保持原值。 */
async function updateChapterFields(
  db: SqlDatabase,
  chapterId: string,
  patch: ChapterContentPatch,
  cachedAt?: number,
): Promise<void> {
  const assignments: string[] = [];
  const values: (string | number | null)[] = [];
  const assign = (column: keyof ChapterRow, value: string | null | undefined) => {
    if (value === undefined) return;
    assignments.push(`${column} = ?`);
    values.push(value?.trim() || null);
  };

  if (cachedAt !== undefined) assignments.push('is_cached = 1');
  if (patch.title?.trim()) assign('title', normalizeChapterTitle(patch.title));
  assign('review_img', patch.reviewImg);
  assign('variables', patch.variables);
  assign('lyric', patch.lyric);
  assign('danmaku', patch.danmaku);
  assign('img_url', patch.imgUrl);
  if (assignments.length === 0) return;

  await db.runAsync(`UPDATE chapters SET ${assignments.join(', ')}, updated_at = ? WHERE id = ?`, [
    ...values,
    cachedAt ?? Date.now(),
    chapterId,
  ]);
}

export function createChapterRepository(db: SqlDatabase): ChapterRepository {
  return {
    async listByBook(bookId: string, themeFingerprint?: string): Promise<Chapter[]> {
      const rows = themeFingerprint
        ? await db.getAllAsync<ChapterRow>(
            `SELECT c.*, CASE WHEN cc.edited_by_user = 1 OR cc.theme_fingerprint = ?
                         THEN 1 ELSE 0 END AS theme_cached
               FROM chapters c LEFT JOIN chapter_contents cc ON cc.chapter_id = c.id
              WHERE c.book_id = ? ORDER BY c.chapter_index ASC`,
            [themeFingerprint, bookId],
          )
        : await db.getAllAsync<ChapterRow>(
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

    async getContentState(chapterId: string): Promise<ChapterContentState | null> {
      const row = await db.getFirstAsync<{
        content: string;
        edited_by_user: number;
        theme_fingerprint: string | null;
      }>(
        'SELECT content, edited_by_user, theme_fingerprint FROM chapter_contents WHERE chapter_id = ? LIMIT 1',
        [chapterId],
      );

      if (!row) {
        return null;
      }

      return {
        content: row.content,
        editedByUser: row.edited_by_user === 1,
        themeFingerprint: row.theme_fingerprint,
      };
    },

    async replaceChapters(
      bookId: string,
      chapters: readonly ChapterInput[],
      options?: { preserveEdited?: boolean },
    ): Promise<number> {
      let inserted = 0;

      await db.withTransactionAsync(async () => {
        inserted = await replaceChaptersInTransaction(db, bookId, chapters, options);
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
            imgUrl: chapter.imgUrl ?? null,
            tocLevel: chapter.tocLevel,
            tocHeadings: chapter.tocHeadings,
            resourceUrl: chapter.resourceUrl ?? null,
            variables: chapter.variables ?? null,
            start: chapter.start ?? null,
            end: chapter.end ?? null,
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
          const assignments = [
            'volume = ?',
            'chapter_updated_at = ?',
            'title = COALESCE(?, title)',
          ];
          const values: (string | number | null)[] = [
            meta.volume,
            meta.chapterUpdatedAt,
            meta.title ?? null,
          ];

          // undefined 表示本次不回填，null 表示显式清空旧值
          if (meta.resourceUrl !== undefined) {
            assignments.push('resource_url = ?');
            values.push(meta.resourceUrl?.trim() || null);
          }

          if (meta.start !== undefined) {
            assignments.push('start_pos = ?');
            values.push(meta.start);
          }

          if (meta.end !== undefined) {
            assignments.push('end_pos = ?');
            values.push(meta.end);
          }

          assignments.push('updated_at = ?');
          values.push(now, bookId, meta.url);

          const result = await db.runAsync(
            `UPDATE chapters SET ${assignments.join(', ')} WHERE book_id = ? AND url = ?`,
            values,
          );

          updated += result.changes;
        }
      });

      return updated;
    },

    async updateTitle(chapterId: string, title: string): Promise<void> {
      const normalized = normalizeChapterTitle(title);

      if (!normalized) {
        return;
      }

      await db.runAsync('UPDATE chapters SET title = ?, updated_at = ? WHERE id = ?', [
        normalized,
        Date.now(),
        chapterId,
      ]);
    },

    async updateImgUrl(chapterId: string, imgUrl: string | null): Promise<void> {
      // 空串按无值处理，写入可空列；是否覆盖已有地址由调用方按「无值不覆盖」决定
      const normalized = imgUrl?.trim() ?? '';

      await db.runAsync('UPDATE chapters SET img_url = ?, updated_at = ? WHERE id = ?', [
        normalized || null,
        Date.now(),
        chapterId,
      ]);
    },

    async updateChapterExtras(chapterId: string, patch: ChapterExtrasPatch): Promise<void> {
      await updateChapterFields(db, chapterId, patch);
    },

    async clearContents(bookId: string): Promise<number> {
      let removed = 0;

      await db.withTransactionAsync(async () => {
        const row = await db.getFirstAsync<{ count: number }>(
          `SELECT COUNT(*) AS count FROM chapter_contents
           WHERE edited_by_user = 0
             AND chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`,
          [bookId],
        );

        removed = row?.count ?? 0;

        await db.runAsync(
          `DELETE FROM chapter_contents
           WHERE edited_by_user = 0
             AND chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`,
          [bookId],
        );
        await db.runAsync(
          `UPDATE chapters
              SET is_cached = CASE WHEN EXISTS (
                    SELECT 1 FROM chapter_contents cc WHERE cc.chapter_id = chapters.id
                  ) THEN 1 ELSE 0 END
            WHERE book_id = ?`,
          [bookId],
        );
      });

      return removed;
    },

    async countEditedContents(bookId: string): Promise<number> {
      const row = await db.getFirstAsync<{ count: number }>(
        `SELECT COUNT(*) AS count FROM chapter_contents
         WHERE edited_by_user = 1
           AND chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`,
        [bookId],
      );

      return row?.count ?? 0;
    },

    async saveContent(
      chapterId: string,
      content: string,
      options?: SaveChapterContentOptions,
    ): Promise<boolean> {
      const now = Date.now();
      let saved = false;
      const editedByUser = options?.editedByUser === true ? 1 : 0;
      // 手改正文优先：非用户编辑写入默认不覆盖已手改行，「恢复原文」等场景显式放行
      const allowOverwrite = editedByUser === 1 || options?.overwriteEdited === true ? 1 : 0;

      await db.withTransactionAsync(async () => {
        if (options?.expectedUrl !== undefined) {
          const target = await db.getFirstAsync<{ id: string }>(
            'SELECT id FROM chapters WHERE id = ? AND url = ?',
            [chapterId, options.expectedUrl],
          );
          if (!target) return;
        }
        if (options?.isCurrent && !options.isCurrent()) return;
        // byte_size 按 UTF-8 字节数记录，供存储统计直接累加而不用读正文
        const result = await db.runAsync(
          `INSERT INTO chapter_contents (chapter_id, content, byte_size, cached_at, edited_by_user, theme_fingerprint)
           VALUES (?, ?, LENGTH(CAST(? AS BLOB)), ?, ?, ?)
           ON CONFLICT(chapter_id) DO UPDATE SET
             content = excluded.content,
             byte_size = excluded.byte_size,
             cached_at = excluded.cached_at,
             edited_by_user = excluded.edited_by_user,
             theme_fingerprint = excluded.theme_fingerprint
           WHERE ? = 1 OR chapter_contents.edited_by_user = 0`,
          [
            chapterId,
            content,
            content,
            now,
            editedByUser,
            editedByUser ? null : (options?.themeFingerprint ?? null),
            allowOverwrite,
          ],
        );

        if (!result.changes) return;
        await updateChapterFields(db, chapterId, options?.chapterPatch ?? {}, now);
        saved = true;
      });
      return saved;
    },
  };
}
