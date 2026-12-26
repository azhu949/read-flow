import { getDatabase } from '@/database';
import { captureChapterTheme } from '@/engine/legado-js/readBookConfig';
import { sourceUsesChapterTheme } from '@/engine/source/legadoConfig';
import { clearOnlineBookContent, type ClearOnlineBookContentResult } from '@/services/onlineBook';
import { clearChapterCache, invalidateStorageOverview } from '@/services/storage';
import { AppError, toAppError } from '@/utils/errors';

/**
 * 整书离线：按书统计在线书的缓存进度与占用，并提供单本/全部清理。
 *
 * 统计直接读 chapters 与 chapter_contents（byte_size），不新增表；
 * 缓存任务由 offlineBooksStore 复用 onlineBook 的串行缓存队列执行。
 */

export interface OfflineBookItem {
  bookId: string;
  title: string;
  author: string | null;
  coverUrl: string | null;
  /** 目录总章节数 */
  totalChapters: number;
  /** 已有正文的章节数（含手动编辑过的章节） */
  cachedChapters: number;
  /** 仍可离线阅读，但配色已失效的章节数 */
  outdatedChapters: number;
  /** 有章节地址且缺少当前配色正文的章节数 */
  pendingChapters: number;
  /** 已缓存正文的占用字节数（按 UTF-8 字节计） */
  cachedBytes: number;
  /** 手动编辑过的正文条数，清除缓存时会保留 */
  editedChapters: number;
}

export interface OfflineBooksSummary {
  totalBooks: number;
  offlineBooks: number;
  totalChapters: number;
  cachedChapters: number;
  cachedBytes: number;
}

export interface OfflineBooksData {
  books: OfflineBookItem[];
  summary: OfflineBooksSummary;
}

export interface OnlineBookOfflineStats {
  totalChapters: number;
  cachedChapters: number;
  outdatedChapters: number;
  pendingChapters: number;
  cachedBytes: number;
  editedChapters: number;
}

interface OfflineBookRow extends OfflineStatsRow {
  book_id: string;
  title: string;
  author: string | null;
  cover_url: string | null;
}

interface OfflineStatsRow {
  theme_config: string | null;
  outdated_chapters: number;
  total_chapters: number;
  cached_chapters: number;
  pending_chapters: number;
  cached_bytes: number;
  edited_chapters: number;
}

const OFFLINE_STATS_SELECT = `
  CASE WHEN instr(s.raw_config, 'themeAware') > 0 THEN s.raw_config END AS theme_config,
  COALESCE(SUM(CASE WHEN cc.edited_by_user = 0 AND cc.theme_fingerprint IS NOT ?
                    AND c.url IS NOT NULL AND TRIM(c.url) <> '' THEN 1 ELSE 0 END), 0) AS outdated_chapters,
  COUNT(c.id) AS total_chapters,
  COALESCE(SUM(CASE WHEN cc.chapter_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS cached_chapters,
  COALESCE(SUM(CASE WHEN cc.chapter_id IS NULL AND c.url IS NOT NULL AND TRIM(c.url) <> ''
                    THEN 1 ELSE 0 END), 0) AS pending_chapters,
  COALESCE(SUM(CASE WHEN cc.chapter_id IS NOT NULL THEN COALESCE(cc.byte_size, 0) ELSE 0 END), 0)
    AS cached_bytes,
  COALESCE(SUM(CASE WHEN cc.edited_by_user = 1 THEN 1 ELSE 0 END), 0) AS edited_chapters`;

function mapOfflineStats(row: OfflineStatsRow): OnlineBookOfflineStats {
  const outdatedChapters = sourceUsesChapterTheme(row.theme_config) ? row.outdated_chapters : 0;
  return {
    totalChapters: row.total_chapters,
    cachedChapters: row.cached_chapters,
    outdatedChapters,
    pendingChapters: row.pending_chapters + outdatedChapters,
    cachedBytes: row.cached_bytes,
    editedChapters: row.edited_chapters,
  };
}

/** 旧配色仍计入占用、清除与导出，只有当前配色下可直接使用的整本书显示为已离线。 */
export function isBookOffline(
  item: Pick<OfflineBookItem, 'totalChapters' | 'cachedChapters' | 'outdatedChapters'>,
): boolean {
  return (
    item.totalChapters > 0 && item.cachedChapters - item.outdatedChapters >= item.totalChapters
  );
}

/** 离线管理页列表：全部在线书 + 汇总信息 */
export async function loadOfflineBooks(): Promise<OfflineBooksData> {
  try {
    const db = await getDatabase();
    const rows = await db.getAllAsync<OfflineBookRow>(
      `SELECT b.id AS book_id,
              b.title AS title,
              b.author AS author,
              b.cover_url AS cover_url,
              ${OFFLINE_STATS_SELECT}
         FROM books b
         LEFT JOIN book_sources s ON s.id = b.source_id
         LEFT JOIN chapters c ON c.book_id = b.id
         LEFT JOIN chapter_contents cc ON cc.chapter_id = c.id
        WHERE b.format = 'online'
          AND b.source_id IS NOT NULL
          AND TRIM(b.source_id) <> ''
        GROUP BY b.id
        ORDER BY COALESCE(b.last_read_at, b.updated_at) DESC, b.created_at DESC`,
      [captureChapterTheme().fingerprint],
    );

    const books: OfflineBookItem[] = rows.map((row) => ({
      bookId: row.book_id,
      title: row.title,
      author: row.author,
      coverUrl: row.cover_url,
      ...mapOfflineStats(row),
    }));

    const summary = books.reduce<OfflineBooksSummary>(
      (accumulator, book) => ({
        totalBooks: accumulator.totalBooks + 1,
        offlineBooks: accumulator.offlineBooks + (isBookOffline(book) ? 1 : 0),
        totalChapters: accumulator.totalChapters + book.totalChapters,
        cachedChapters: accumulator.cachedChapters + book.cachedChapters,
        cachedBytes: accumulator.cachedBytes + book.cachedBytes,
      }),
      {
        totalBooks: 0,
        offlineBooks: 0,
        totalChapters: 0,
        cachedChapters: 0,
        cachedBytes: 0,
      },
    );

    return { books, summary };
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取离线书籍失败');
  }
}

/** 单本在线书的离线进度与占用 */
export async function loadOnlineBookOfflineStats(bookId: string): Promise<OnlineBookOfflineStats> {
  try {
    const db = await getDatabase();
    const row = await db.getFirstAsync<OfflineStatsRow>(
      `SELECT ${OFFLINE_STATS_SELECT}
         FROM books b
         LEFT JOIN book_sources s ON s.id = b.source_id
         LEFT JOIN chapters c ON c.book_id = b.id
         LEFT JOIN chapter_contents cc ON cc.chapter_id = c.id
        WHERE b.id = ?
          AND b.format = 'online'
          AND b.source_id IS NOT NULL
          AND TRIM(b.source_id) <> ''
        GROUP BY b.id`,
      [captureChapterTheme().fingerprint, bookId],
    );

    if (!row) {
      throw new AppError('NOT_FOUND', '书籍不存在或不是在线书籍');
    }

    return mapOfflineStats(row);
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取离线进度失败');
  }
}

/** 清除单本在线书的正文缓存，手动编辑过的章节保留 */
export async function clearOfflineBookCache(bookId: string): Promise<ClearOnlineBookContentResult> {
  const result = await clearOnlineBookContent(bookId);
  invalidateStorageOverview();
  return result;
}

/** 清除全部在线书的正文缓存（保留手动编辑章节），返回清除的章节数 */
export async function clearAllOfflineCaches(): Promise<number> {
  return clearChapterCache();
}
