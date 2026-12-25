import { Directory, File, Paths } from 'expo-file-system';

import { DATABASE_NAME, getDatabase } from '@/database';
import { clearFileBridgeCache, measureFileBridgeCache } from '@/engine/legado-js/fileCacheIndex';
import { cleanupHttpTtsCache } from '@/features/reader/tts/httpTts';
import { compareBackupFileNamesDesc, isBackupFileName } from '@/services/backup';
import { AppError, getErrorMessage, isAppError, toAppError } from '@/utils/errors';
import { formatFileSize } from '@/utils/format';
import { logger } from '@/utils/logger';

/**
 * 存储管理：统计应用占用的空间，并提供可回收部分的清理。
 *
 * - 正文缓存与阅读数据都在 SQLite（`chapter_contents` 等表），统计与清理走数据库；
 * - 导入书原文件、封面、字体、备份在文档目录，TTS 音频在缓存目录；
 * - 网页缓存由 WebView 维护：iOS 的磁盘缓存目录可以直接删除，
 *   Android 的缓存位于应用私有数据目录，只能用 WebView 的 clearCache 接口清理。
 */

const BOOKS_DIRECTORY = 'books';
const COVERS_DIRECTORY = 'covers';
const FONTS_DIRECTORY = 'fonts';
const BACKUPS_DIRECTORY = 'backups';
const TTS_DIRECTORY = 'readflow-tts';
/** expo-sqlite 把数据库文件放在文档目录的 SQLite 子目录 */
const DATABASE_DIRECTORY = 'SQLite';
/** WebView 在 iOS 缓存目录下维护的磁盘缓存，Android 上不存在 */
const WEB_CACHE_DIRECTORIES = ['WebKit', 'com.apple.WebKit.Networking'];

export interface StorageFileGroup {
  key: 'bookFiles' | 'covers' | 'fonts' | 'tts' | 'sourceFiles' | 'backups';
  label: string;
  bytes: number;
  /** 分组内的文件数量 */
  count: number;
}

export interface StorageTableStat {
  name: string;
  label: string;
  rows: number;
}

export interface StorageOverview {
  /**
   * 正文缓存：可清理的在线书部分与不可清理的导入书部分分开统计。
   * RSS 书正文不可恢复（见 CLEARABLE_CONTENT_WHERE 的说明），既不参与清理也不计入这两项。
   */
  chapterCache: {
    chapters: number;
    books: number;
    bytes: number;
    /** 导入的 TXT / EPUB 正文，是用户数据，不参与清理 */
    localChapters: number;
    localBooks: number;
    localBytes: number;
  };
  database: {
    bytes: number;
    tables: StorageTableStat[];
  };
  files: StorageFileGroup[];
  /** 网页缓存体积；Android 上由系统维护，无法统计 */
  webCacheBytes: number;
  totalBytes: number;
}

/** 参与行数统计的表，顺序即页面展示顺序 */
const TABLE_STATS: readonly { name: string; label: string }[] = [
  { name: 'books', label: '书籍' },
  { name: 'chapters', label: '章节目录' },
  { name: 'chapter_contents', label: '正文缓存' },
  { name: 'bookmarks', label: '书签' },
  { name: 'chapter_highlights', label: '划线' },
  { name: 'reading_progress', label: '阅读进度' },
  { name: 'reading_history', label: '阅读历史' },
  { name: 'book_sources', label: '书源' },
  { name: 'source_debug_logs', label: '书源调试日志' },
  { name: 'app_settings', label: '设置与规则' },
];

/** 统计结果的缓存时长：目录体积要递归整棵树、正文体积要扫全表，进入页面时不宜每次都重算 */
const OVERVIEW_TTL_MS = 30 * 1000;

let overviewCache: { overview: StorageOverview; expiresAt: number } | null = null;

/** 清理或整理过数据后调用，让下一次统计重新测量 */
export function invalidateStorageOverview(): void {
  overviewCache = null;
}

function documentDirectory(name: string): Directory {
  return new Directory(Paths.document, name);
}

function cacheDirectory(name: string): Directory {
  return new Directory(Paths.cache, name);
}

function entryName(entry: File | Directory): string {
  return entry.uri.split('/').filter(Boolean).pop() ?? '';
}

/** 目录体积与文件数；目录不存在或无法读取时返回 0，不影响其他统计项 */
function measureDirectory(directory: Directory): { bytes: number; count: number } {
  try {
    if (!directory.exists) {
      return { bytes: 0, count: 0 };
    }

    const size = directory.size;

    return {
      bytes: typeof size === 'number' && Number.isFinite(size) ? size : 0,
      count: directory.list().length,
    };
  } catch {
    return { bytes: 0, count: 0 };
  }
}

/** 单批删除的条目数：批与批之间让出事件循环，避免长时间占住 JS 线程 */
const DELETE_BATCH_SIZE = 32;

/** 让出一次事件循环，让界面有机会处理渲染与输入 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * 删除目录下的全部内容，保留目录本身；返回删除掉的条目体积之和。
 *
 * 体积按条目累加（Directory.size 本身就是递归求和），不再删除前后各遍历一次目录树。
 * 批与批之间让出事件循环；单个条目若是目录仍是一次原生递归删除，中间无法打断。
 */
async function removeDirectoryContents(directory: Directory): Promise<number> {
  if (!directory.exists) {
    return 0;
  }

  let freed = 0;
  let pending = 0;

  for (const entry of directory.list()) {
    let size = 0;

    try {
      const measured = entry.size;
      size = typeof measured === 'number' && Number.isFinite(measured) ? measured : 0;
    } catch {
      // 条目体积读不到时按 0 计，不影响删除
    }

    try {
      entry.delete();
      // 先删除再累计：删失败的条目不计入已释放体积
      freed += size;
    } catch {
      // 单个文件被系统占用时跳过，下次还能继续清理
    }

    pending += 1;

    if (pending >= DELETE_BATCH_SIZE) {
      pending = 0;
      await yieldToEventLoop();
    }
  }

  return freed;
}

/** 当前数据库文件（含 -wal / -shm 附属文件）的总体积 */
function measureDatabaseBytes(): number {
  const directory = documentDirectory(DATABASE_DIRECTORY);

  try {
    if (!directory.exists) {
      return 0;
    }

    let bytes = 0;

    for (const entry of directory.list()) {
      if (!(entry instanceof File) || !entryName(entry).startsWith(DATABASE_NAME)) {
        continue;
      }

      bytes += entry.size ?? 0;
    }

    return bytes;
  } catch {
    return 0;
  }
}

function measureWebCacheBytes(): number {
  return WEB_CACHE_DIRECTORIES.reduce(
    (total, name) => total + measureDirectory(cacheDirectory(name)).bytes,
    0,
  );
}

export async function getStorageOverview(): Promise<StorageOverview> {
  const cached = overviewCache;

  if (cached && cached.expiresAt > Date.now()) {
    return cached.overview;
  }

  try {
    const databaseBytes = measureDatabaseBytes();
    const files: StorageFileGroup[] = [
      {
        key: 'bookFiles',
        label: '导入书籍',
        ...measureDirectory(documentDirectory(BOOKS_DIRECTORY)),
      },
      {
        key: 'covers',
        label: '书籍封面',
        ...measureDirectory(documentDirectory(COVERS_DIRECTORY)),
      },
      { key: 'fonts', label: '导入字体', ...measureDirectory(documentDirectory(FONTS_DIRECTORY)) },
      { key: 'tts', label: 'TTS 音频', ...measureDirectory(cacheDirectory(TTS_DIRECTORY)) },
      { key: 'sourceFiles', label: '书源文件缓存', ...measureFileBridgeCache() },
      {
        key: 'backups',
        label: '本地备份',
        ...measureDirectory(documentDirectory(BACKUPS_DIRECTORY)),
      },
    ];

    const tables: StorageTableStat[] = [];
    const db = await getDatabase();

    for (const table of TABLE_STATS) {
      const row = await db.getFirstAsync<{ count: number }>(
        `SELECT COUNT(*) AS count FROM ${table.name}`,
      );

      tables.push({ ...table, rows: row?.count ?? 0 });
    }

    // 正文体积直接读 byte_size（写入时按 UTF-8 字节计算），避免为统计把整表正文读出来。
    // 导入书的正文是用户数据（无法重新下载），单独统计，避免与可清理部分混在一起。
    // RSS 书正文不参与清理，也不计入「可清理」；这部分体积仍包含在数据库文件体积里。
    const cacheRow = await db.getFirstAsync<{
      chapters: number;
      books: number;
      bytes: number;
      localChapters: number;
      localBooks: number;
      localBytes: number;
    }>(
      `SELECT COALESCE(SUM(CASE WHEN books.format = 'online' AND chapter_contents.edited_by_user = 0
                               THEN 1 ELSE 0 END), 0) AS chapters,
              COUNT(DISTINCT CASE WHEN books.format = 'online' AND chapter_contents.edited_by_user = 0
                                  THEN books.id END) AS books,
              COALESCE(SUM(CASE WHEN books.format = 'online' AND chapter_contents.edited_by_user = 0
                                THEN COALESCE(chapter_contents.byte_size, 0) ELSE 0 END), 0) AS bytes,
              COALESCE(SUM(CASE WHEN books.format IN ('txt', 'epub') THEN 1 ELSE 0 END), 0) AS localChapters,
              COUNT(DISTINCT CASE WHEN books.format IN ('txt', 'epub') THEN books.id END) AS localBooks,
              COALESCE(SUM(CASE WHEN books.format IN ('txt', 'epub')
                                THEN COALESCE(chapter_contents.byte_size, 0) ELSE 0 END), 0) AS localBytes
         FROM chapter_contents
         JOIN chapters ON chapters.id = chapter_contents.chapter_id
         JOIN books ON books.id = chapters.book_id`,
    );

    const chapterCache = {
      chapters: cacheRow?.chapters ?? 0,
      books: cacheRow?.books ?? 0,
      bytes: cacheRow?.bytes ?? 0,
      localChapters: cacheRow?.localChapters ?? 0,
      localBooks: cacheRow?.localBooks ?? 0,
      localBytes: cacheRow?.localBytes ?? 0,
    };

    const webCacheBytes = measureWebCacheBytes();
    // 正文缓存本身就存在数据库文件里，所以不再单独累加，避免重复计算
    const totalBytes =
      databaseBytes + webCacheBytes + files.reduce((total, group) => total + group.bytes, 0);

    const overview: StorageOverview = {
      chapterCache,
      database: { bytes: databaseBytes, tables },
      files,
      webCacheBytes,
      totalBytes,
    };

    overviewCache = { overview, expiresAt: Date.now() + OVERVIEW_TTL_MS };

    return overview;
  } catch (error) {
    throw toAppError(error, 'STORAGE_OVERVIEW_FAILED', '统计存储占用失败');
  }
}

/**
 * 可清理的正文缓存：只有在线书的正文可以重新下载。
 *
 * RSS 文章正文来自订阅源 feed 或文章页，没有 ruleContent 的源在 feed 轮换掉旧文章后
 * 只能回落到摘要，而摘要不会写入缓存，因此 RSS 正文属于不可恢复数据，不参与清理。
 * 导入的 TXT / EPUB 正文是唯一副本（EPUB 也没有重建入口），同样必须保留。
 * 读者手动编辑过的在线书正文同样不可重新下载，清理时保留。
 *
 * 用 `= 'online'` 而不是排除法，未来新增的 format 默认不可清理。
 */
const CLEARABLE_CONTENT_WHERE = `chapter_id IN (
  SELECT chapters.id
    FROM chapters
    JOIN books ON books.id = chapters.book_id
   WHERE books.format = 'online'
)`;

const CLEARABLE_CHAPTER_WHERE = `book_id IN (
  SELECT id FROM books WHERE format = 'online'
)`;

/** 清空可重新下载的在线书章节正文（保留手改章节），返回删除的章节数；RSS 与导入书正文保留 */
export async function clearChapterCache(): Promise<number> {
  try {
    const db = await getDatabase();
    let removed = 0;

    await db.withTransactionAsync(async () => {
      const row = await db.getFirstAsync<{ count: number }>(
        `SELECT COUNT(*) AS count FROM chapter_contents
          WHERE ${CLEARABLE_CONTENT_WHERE} AND edited_by_user = 0`,
      );

      removed = row?.count ?? 0;

      await db.runAsync(
        `DELETE FROM chapter_contents WHERE ${CLEARABLE_CONTENT_WHERE} AND edited_by_user = 0`,
      );
      await db.runAsync(
        `UPDATE chapters
            SET is_cached = CASE WHEN EXISTS (
                  SELECT 1 FROM chapter_contents cc WHERE cc.chapter_id = chapters.id
                ) THEN 1 ELSE 0 END
          WHERE ${CLEARABLE_CHAPTER_WHERE}`,
      );
    });

    invalidateStorageOverview();

    return removed;
  } catch (error) {
    throw toAppError(error, 'STORAGE_CLEAR_FAILED', '清理正文缓存失败');
  }
}

/** 清空 HTTP TTS 的音频缓存，返回删除前后测量出的实际释放字节数 */
export function clearTtsCache(): number {
  const directory = cacheDirectory(TTS_DIRECTORY);
  const before = measureDirectory(directory).bytes;
  cleanupHttpTtsCache();
  const freed = Math.max(0, before - measureDirectory(directory).bytes);

  invalidateStorageOverview();

  return freed;
}

/** 只清书源脚本下载的文件与索引，部分失败后也重新统计剩余占用。 */
export function clearSourceFileCache() {
  try {
    return clearFileBridgeCache();
  } finally {
    invalidateStorageOverview();
  }
}

export interface ClearedBackupResult {
  removed: number;
  bytes: number;
  /** 因文件被占用等原因没能删掉的备份数量 */
  failed: number;
}

/**
 * 删除除最新一份以外的本地备份。
 * 只统计 backups/ 下应用自己生成的 `readflow-backup-*.zip`（与 listBackupFiles 同一套过滤与排序），
 * 避免目录里混入其它文件时误把最新备份删掉。
 */
export function clearOldBackups(): ClearedBackupResult {
  const directory = documentDirectory(BACKUPS_DIRECTORY);

  invalidateStorageOverview();

  if (!directory.exists) {
    return { removed: 0, bytes: 0, failed: 0 };
  }

  try {
    const files = directory
      .list()
      .filter((entry): entry is File => entry instanceof File && isBackupFileName(entry.name))
      .sort((left, right) => compareBackupFileNamesDesc(left.name, right.name));

    let removed = 0;
    let bytes = 0;
    let failed = 0;

    for (const file of files.slice(1)) {
      try {
        const size = file.size ?? 0;
        // 先删除再累计，删失败的文件不计入已释放体积
        file.delete();
        bytes += size;
        removed += 1;
      } catch {
        failed += 1;
      }
    }

    return { removed, bytes, failed };
  } catch {
    return { removed: 0, bytes: 0, failed: 0 };
  }
}

/**
 * 删除 iOS WebView 的磁盘缓存，返回按删除条目累计的释放字节数；
 * Android 需要配合 WebView 的 clearCache 调用。
 * 遍历与删除分批让出事件循环，调用方需 await 并在等待期间展示处理中状态。
 */
export async function clearWebCacheFiles(): Promise<number> {
  let freed = 0;

  for (const name of WEB_CACHE_DIRECTORIES) {
    const directory = cacheDirectory(name);

    try {
      if (directory.exists) {
        freed += await removeDirectoryContents(directory);
      }
    } catch {
      // 缓存文件被 WebView 占用时跳过，重启应用后会释放
    }
  }

  invalidateStorageOverview();

  return freed;
}

/** VACUUM 官方需要约两倍数据库大小的临时空间，再留一点余量 */
const VACUUM_SPACE_MARGIN_BYTES = 16 * 1024 * 1024;
/** 数据库很小时也要求的最小可用空间，避免在近乎写满的设备上硬跑 */
const VACUUM_MIN_SPACE_BYTES = 32 * 1024 * 1024;

/** SQLite 常见失败原因的中文说明，避免把原生英文错误直接抛给用户 */
const VACUUM_ERROR_MESSAGES: readonly { match: string; message: string }[] = [
  {
    match: 'disk is full',
    message: '可用空间不足，数据库整理未能完成。请释放设备存储后重试。',
  },
  { match: 'sqlite_full', message: '可用空间不足，数据库整理未能完成。请释放设备存储后重试。' },
  { match: 'cannot vacuum', message: '数据库正在使用中，请稍后再整理。' },
  { match: 'database is locked', message: '数据库正被其他操作占用，请稍后再整理。' },
  { match: 'sqlite_busy', message: '数据库正被其他操作占用，请稍后再整理。' },
  { match: 'disk i/o error', message: '读写存储时出错，请重启应用后重试。' },
  { match: 'readonly', message: '数据库当前不可写入，请重启应用后重试。' },
  { match: 'out of memory', message: '内存不足，无法完成数据库整理。' },
];

function describeVacuumError(error: unknown): string {
  const message = getErrorMessage(error).toLowerCase();

  for (const item of VACUUM_ERROR_MESSAGES) {
    if (message.includes(item.match)) {
      return item.message;
    }
  }

  return '数据库整理失败，请稍后重试。';
}

type AppDatabase = Awaited<ReturnType<typeof getDatabase>>;

/** 把 WAL 内容写回主库并截断：默认 checkpoint 不会截断文件，前后体积会虚高 */
async function checkpointWal(db: AppDatabase): Promise<void> {
  try {
    const row = await db.getFirstAsync<{ busy: number }>('PRAGMA wal_checkpoint(TRUNCATE);');

    if (row && row.busy !== 0) {
      logger.warn('WAL checkpoint 未完成，数据库体积可能仍然偏大');
    }
  } catch (error) {
    // checkpoint 失败不影响整理结果，只是体积数字可能偏大
    logger.warn('WAL checkpoint 失败', error);
  }
}

/** 整理数据库：回收删除数据后残留的页，返回整理前后的数据库体积 */
export async function vacuumDatabase(): Promise<{ before: number; after: number }> {
  try {
    const db = await getDatabase();

    // 先把 WAL 落盘，让整理前后的体积都基于主库文件的真实大小
    await checkpointWal(db);

    const before = measureDatabaseBytes();
    const required = Math.max(before * 2 + VACUUM_SPACE_MARGIN_BYTES, VACUUM_MIN_SPACE_BYTES);
    const available = Paths.availableDiskSpace;

    if (Number.isFinite(available) && available > 0 && available < required) {
      throw new AppError(
        'STORAGE_VACUUM_FAILED',
        `可用空间不足：整理数据库需要约 ${formatFileSize(required)} 临时空间，当前可用 ${formatFileSize(available)}。请先释放设备存储。`,
      );
    }

    await db.execAsync('VACUUM;');

    // VACUUM 的结果先写进 WAL，再截断一次体积才是整理后的真实值
    await checkpointWal(db);

    const after = measureDatabaseBytes();

    invalidateStorageOverview();

    return { before, after };
  } catch (error) {
    if (isAppError(error)) {
      throw error;
    }

    logger.warn('数据库整理失败', error);
    throw toAppError(error, 'STORAGE_VACUUM_FAILED', describeVacuumError(error));
  }
}
