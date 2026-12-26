import { Directory, File, Paths } from 'expo-file-system';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

import {
  createRepositories,
  getDatabase,
  mapBookmarkRow,
  mapChapterHighlightRow,
  mapReadingProgressRow,
  type BookmarkRow,
  type ChapterHighlightRow,
  type ReadingProgressRow,
  type Repositories,
  type SqlDatabase,
} from '@/database';
import {
  normalizeHighlightColor,
  normalizeHighlightStyle,
  normalizeScrollRatio,
  type Book,
  type Bookmark,
  type ChapterHighlight,
  type ReadingProgress,
} from '@/domain';
import { fallbackBookType, validateLegadoBookType } from '@/engine/source/legadoConfig';
import {
  LEGADO_FILE_NAMES,
  LEGACY_HIGHLIGHT_TAG_RULE_FILE_NAME,
  buildBookGroupsJson,
  buildBookmarksJson,
  buildBookshelfJson,
  buildDictRulesJson,
  buildHighlightTagRulesJson,
  buildReadRecordsJson,
  buildReadflowJson,
  buildReplaceRulesJson,
  buildRssSourcesJson,
  buildRssStarsJson,
  buildTxtTocRulesJson,
  isBackupSettingKey,
  parseBookGroupsJson,
  parseBookmarksJson,
  parseBookshelfJson,
  parseDictRulesJson,
  parseReadRecordsJson,
  parseReadflowJson,
  parseReplaceRulesJson,
  parseRssStarsJson,
  parseTxtTocRulesJson,
  legadoBookUrl,
  resolveLegacyGroupName,
  type LegacyBookmarkItem,
  type LegacyReadRecordItem,
  type ReadflowBackupBook,
  type ReadflowBackupEditedChapter,
} from '@/features/backup/legado';
import { buildLegadoExport, importLegadoSources } from '@/services/bookSources';
import { parseLegadoSources } from '@/features/sources/legado/importer';
import { normalizeDictRules, saveDictRules } from '@/services/dictRules';
import { normalizeHighlightTagRules, saveHighlightTagRules } from '@/services/highlightTagRules';
import {
  loadRssFavorites,
  normalizeFavoriteBody,
  replaceRssFavorites,
  type RssFavoriteArticle,
} from '@/services/rssFavorites';
import { loadRssSources, normalizeRssSources, saveRssSources } from '@/services/rssSources';
import {
  loadReplaceRules,
  normalizeReplaceRules,
  saveReplaceRules,
  type ReplaceRule,
} from '@/services/replaceRules';
import { loadTxtTocRules, normalizeTxtTocRules, saveTxtTocRules } from '@/services/txtTocRules';
import { AppError, getErrorMessage } from '@/utils/errors';
import { createId } from '@/utils/id';

/**
 * 本地备份与恢复。
 *
 * 备份包是 Legado 兼容的 zip：bookshelf.json / bookSource.json / replaceRule.json
 * 等文件可以直接交给安卓端恢复；readflow.json 额外保存本应用的阅读设置与划线。
 *
 * 恢复策略：先自动导出一份当前数据（由页面调用 createBackupFile），再按文件
 * 覆盖对应模块。备份里没有的模块保持原样；本地导入的 TXT / EPUB 书籍不进备份，
 * 恢复时也不删除，避免把用户文档目录里的原文件与书架条目清空。
 */

const BOOK_LIMIT = 10_000;
const BACKUP_DIRECTORY = 'backups';
const MAX_LOCAL_BACKUPS = 10;
const BACKUP_FILE_PREFIX = 'readflow-backup-';
export const MAX_BACKUP_ZIP_BYTES = 64 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 64;
const MAX_JSON_FILE_BYTES = 32 * 1024 * 1024;
const MAX_JSON_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_JSON_TEXT_CHARS = 32 * 1024 * 1024;
/** 手改章节正文导出上限：条数与累计字节（按 JSON 转义后估算），超出部分跳过并提示 */
const MAX_EXPORTED_EDITED_CHAPTERS = 500;
const MAX_EXPORTED_EDITED_CHAPTER_BYTES = 8 * 1024 * 1024;
const ALLOWED_JSON_FILE_NAMES = new Set(
  [...Object.values(LEGADO_FILE_NAMES), LEGACY_HIGHLIGHT_TAG_RULE_FILE_NAME].map((name) =>
    name.toLowerCase(),
  ),
);
const REPLACE_DISABLED_BOOKS_KEY = 'replace.disabledBooks';
const RESTORE_RSS_SETTING_KEYS = new Set(['rss.sources', 'rss.favorites', 'rss.favoriteBodies']);
/** 这些规则有独立文件并已单独归一化恢复，readflow.json 中的原始值不得再写回 */
const RESTORE_SEPARATE_RULE_KEYS = new Set([
  'replace.rules',
  'txt.tocRules',
  'dict.rules',
  'reader.highlightTagRules',
]);

export interface BackupSummary {
  books: number;
  localBooks: number;
  sources: number;
  bookmarks: number;
  readRecords: number;
  replaceRules: number;
  txtTocRules: number;
  dictRules: number;
  highlightTagRules: number;
  rssSources: number;
  rssFavorites: number;
  highlights: number;
  settings: number;
}

export interface BackupFileResult {
  uri: string;
  fileName: string;
  size: number;
  createdAt: number;
  summary: BackupSummary;
  warnings: string[];
}

export interface LocalBackupFile {
  uri: string;
  fileName: string;
  /** 文件不存在或无法读取时为 null */
  size: number | null;
}

export interface RestoreResult {
  booksCreated: number;
  booksUpdated: number;
  localBooksSkipped: number;
  sources: number;
  groups: number;
  bookmarks: number;
  readRecords: number;
  replaceRules: number;
  txtTocRules: number;
  dictRules: number;
  highlightTagRules: number;
  rssSources: number;
  rssFavorites: number;
  highlights: number;
  settings: number;
  skipped: number;
  warnings: string[];
}

interface ReadingHistoryRow {
  book_id: string;
  chapter_title: string | null;
  read_at: number;
  duration_seconds: number;
}

interface ChapterTitleRow {
  book_id: string;
  chapter_index: number;
  title: string;
}

interface ChapterRow {
  id: string;
  book_id: string;
  chapter_index: number;
  title: string;
  url: string | null;
  img_url: string | null;
  variables: string | null;
  resource_url: string | null;
  start_pos: number | null;
  end_pos: number | null;
  lyric: string | null;
  danmaku: string | null;
  volume: string | null;
  chapter_updated_at: string | null;
  is_cached: number;
  created_at: number;
  updated_at: number;
}

interface ChapterContentRow {
  chapter_id: string;
  content: string;
  byte_size: number | null;
  cached_at: number;
  edited_by_user: number;
}

function emptyRestoreResult(): RestoreResult {
  return {
    booksCreated: 0,
    booksUpdated: 0,
    localBooksSkipped: 0,
    sources: 0,
    groups: 0,
    bookmarks: 0,
    readRecords: 0,
    replaceRules: 0,
    txtTocRules: 0,
    dictRules: 0,
    highlightTagRules: 0,
    rssSources: 0,
    rssFavorites: 0,
    highlights: 0,
    settings: 0,
    skipped: 0,
    warnings: [],
  };
}

function formatStamp(date: Date): string {
  const pad = (value: number, length = 2) => `${value}`.padStart(length, '0');

  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
    '-',
    // 精确到毫秒：同一秒内连续备份（如恢复前的安全备份）不会互相覆盖
    pad(date.getMilliseconds(), 3),
  ].join('');
}

/** 读取备份包中的 JSON 文件，键统一为小写文件名，兼容 zip 内的子目录 */
function extractJsonFiles(bytes: Uint8Array): Map<string, string> {
  if (bytes.byteLength > MAX_BACKUP_ZIP_BYTES) {
    throw new AppError('VALIDATION_FAILED', '备份文件过大');
  }

  let entryCount = 0;
  let declaredTotalBytes = 0;
  const entries = unzipSync(bytes, {
    filter: (file) => {
      const name = file.name.split('/').pop()?.toLowerCase() ?? '';

      // 只解压本应用能识别的备份文件，避免无关条目占用内存与条目配额
      if (!ALLOWED_JSON_FILE_NAMES.has(name)) {
        return false;
      }

      entryCount += 1;

      if (entryCount > MAX_ZIP_ENTRIES) {
        throw new AppError('VALIDATION_FAILED', '备份文件条目数量超出限制');
      }

      if (
        !Number.isFinite(file.originalSize) ||
        file.originalSize < 0 ||
        file.originalSize > MAX_JSON_FILE_BYTES
      ) {
        throw new AppError('VALIDATION_FAILED', `备份文件 ${name} 解压后过大`);
      }

      declaredTotalBytes += file.originalSize;

      if (declaredTotalBytes > MAX_JSON_TOTAL_BYTES) {
        throw new AppError('VALIDATION_FAILED', '备份文件解压后总大小超出限制');
      }

      return file.originalSize > 0;
    },
  });
  const files = new Map<string, string>();

  Object.entries(entries).forEach(([path, data]) => {
    const name = path.split('/').pop()?.toLowerCase() ?? '';

    if (!ALLOWED_JSON_FILE_NAMES.has(name) || data.length === 0) {
      return;
    }

    if (data.length > MAX_JSON_FILE_BYTES) {
      throw new AppError('VALIDATION_FAILED', `备份文件 ${name} 解压后过大`);
    }

    let text: string;

    try {
      text = strFromU8(data).replace(/^\uFEFF/, '');
    } catch {
      // 非 UTF-8 内容（例如加密备份）跳过，由调用方统计为未识别
      return;
    }

    if (text.length > MAX_JSON_TEXT_CHARS) {
      throw new AppError('VALIDATION_FAILED', `备份文件 ${name} 文本过长`);
    }

    files.set(name, text);
  });

  return files;
}

function pickFile(files: Map<string, string>, names: readonly string[]): string | null {
  for (const name of names) {
    const value = files.get(name.toLowerCase());

    if (value !== undefined) {
      return value;
    }
  }

  return null;
}

function readJsonArray(text: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(text);

    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** 区分「文件损坏」与「规则为空」：前者返回 null，调用方不得用它清空现有规则 */
function readJsonArrayStrict(text: string): unknown[] | null {
  try {
    const parsed: unknown = JSON.parse(text);

    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* 导出                                                                        */
/* -------------------------------------------------------------------------- */

/** 收集全部数据并生成 Legado 兼容 zip 的字节内容 */
export async function buildBackupArchive(): Promise<{
  bytes: Uint8Array;
  summary: BackupSummary;
  createdAt: number;
  warnings: string[];
}> {
  const db = await getDatabase();
  const repositories = createRepositories(db);

  const [books, groups, sources, progressRows, bookmarkRows, highlightRows, historyRows] =
    await Promise.all([
      repositories.books.list({ limit: BOOK_LIMIT }),
      repositories.groups.list(),
      repositories.sources.list({ limit: BOOK_LIMIT }),
      db.getAllAsync<ReadingProgressRow>('SELECT * FROM reading_progress'),
      db.getAllAsync<BookmarkRow>('SELECT * FROM bookmarks'),
      db.getAllAsync<ChapterHighlightRow>('SELECT * FROM chapter_highlights'),
      db.getAllAsync<ReadingHistoryRow>(
        'SELECT book_id, chapter_title, read_at, duration_seconds FROM reading_history',
      ),
    ]);

  // 只取进度与书签真正用到的章节标题：整表章节可能有几十万行，全量载入会占用大量内存
  const chapterRows = await db.getAllAsync<ChapterTitleRow>(
    `SELECT c.book_id, c.chapter_index, c.title
       FROM chapters c
       JOIN reading_progress p
         ON p.book_id = c.book_id AND p.chapter_index = c.chapter_index
     UNION
     SELECT c.book_id, c.chapter_index, c.title
       FROM chapters c
       JOIN bookmarks b
         ON b.book_id = c.book_id AND b.chapter_index = c.chapter_index`,
  );
  const editedChapterRows = await db.getAllAsync<{
    book_id: string;
    chapter_index: number;
    title: string;
    content: string;
    cached_at: number;
  }>(
    `SELECT c.book_id, c.chapter_index, c.title, cc.content, cc.cached_at
       FROM chapter_contents cc
       JOIN chapters c ON c.id = cc.chapter_id
      WHERE cc.edited_by_user = 1
      ORDER BY c.book_id ASC, c.chapter_index ASC`,
  );

  let replaceRules: Awaited<ReturnType<typeof loadReplaceRules>> = [];
  let txtTocRules: Awaited<ReturnType<typeof loadTxtTocRules>> = [];
  let rssSources: Awaited<ReturnType<typeof loadRssSources>> = [];
  let rssFavorites: RssFavoriteArticle[] = [];

  try {
    replaceRules = await loadReplaceRules();
  } catch {
    replaceRules = [];
  }

  try {
    txtTocRules = await loadTxtTocRules();
  } catch {
    txtTocRules = [];
  }

  try {
    rssSources = await loadRssSources();
  } catch {
    rssSources = [];
  }

  try {
    rssFavorites = await loadRssFavorites();
  } catch {
    rssFavorites = [];
  }

  // 规则文件直接读数据库，避免规则被损坏时导出失败
  const [dictRules, highlightTagRules] = await Promise.all([
    repositories.settings.get('dict.rules').then((raw) => {
      if (!raw) {
        return [];
      }

      try {
        return normalizeDictRules(JSON.parse(raw));
      } catch {
        return [];
      }
    }),
    repositories.settings.get('reader.highlightTagRules').then((raw) => {
      if (!raw) {
        return [];
      }

      try {
        return normalizeHighlightTagRules(JSON.parse(raw));
      } catch {
        return [];
      }
    }),
  ]);

  const settingsRows = await repositories.settings.getAll();
  const settings: Record<string, string> = {};

  settingsRows.forEach((row) => {
    // RSS 订阅源与收藏已由独立文件导出，readflow.json 不再重复写入大字段
    if (isBackupSettingKey(row.key) && !RESTORE_RSS_SETTING_KEYS.has(row.key)) {
      settings[row.key] = row.value;
    }
  });

  const bookById = new Map(books.map((book) => [book.id, book]));
  const editedChapters: ReadflowBackupEditedChapter[] = [];
  const warnings: string[] = [];
  let skippedEditedChapters = 0;
  let editedChapterBytes = 0;

  for (const row of editedChapterRows) {
    const book = bookById.get(row.book_id);

    if (!book || book.format !== 'online') {
      continue;
    }

    const contentBytes = strToU8(JSON.stringify(row.content)).byteLength;

    if (
      editedChapters.length >= MAX_EXPORTED_EDITED_CHAPTERS ||
      editedChapterBytes + contentBytes > MAX_EXPORTED_EDITED_CHAPTER_BYTES
    ) {
      skippedEditedChapters += 1;
      continue;
    }

    editedChapterBytes += contentBytes;
    editedChapters.push({
      bookUrl: legadoBookUrl(book),
      chapterIndex: row.chapter_index,
      chapterTitle: row.title,
      content: row.content,
      cachedAt: row.cached_at,
    });
  }

  if (skippedEditedChapters > 0) {
    warnings.push(
      `有 ${skippedEditedChapters} 章手动编辑的正文超出备份上限，未写入本次备份；这些章节在换机恢复时不会自动还原`,
    );
  }
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const progressByBook = new Map<string, ReadingProgress>(
    progressRows.map((row) => [row.book_id, mapReadingProgressRow(row)]),
  );
  const chapterTitles = new Map<string, Map<number, string>>();

  chapterRows.forEach((row) => {
    const titles = chapterTitles.get(row.book_id) ?? new Map<number, string>();
    titles.set(row.chapter_index, row.title);
    chapterTitles.set(row.book_id, titles);
  });

  const shelfItems = books.map((book) => {
    const progress = progressByBook.get(book.id) ?? null;
    const source = book.sourceId ? (sourceById.get(book.sourceId) ?? null) : null;
    const group = book.groupId ? (groupById.get(book.groupId) ?? null) : null;

    return {
      book:
        book.format === 'online' && !validateLegadoBookType(book.sourceType)
          ? { ...book, sourceType: fallbackBookType(source?.rawConfig) }
          : book,
      progress,
      chapterTitle:
        progress === null ? null : (chapterTitles.get(book.id)?.get(progress.chapterIndex) ?? null),
      sourceUrl: source?.url ?? null,
      sourceName: source?.name ?? null,
      groupName: group?.name ?? null,
    };
  });

  const bookmarks: Bookmark[] = bookmarkRows.map(mapBookmarkRow);
  const bookmarkItems = bookmarks
    .flatMap((bookmark) => {
      const book = bookById.get(bookmark.bookId);

      if (!book) {
        return [];
      }

      return [
        {
          bookmark,
          bookTitle: book.title,
          bookAuthor: book.author,
          bookUrl: legadoBookUrl(book),
          chapterTitle: chapterTitles.get(book.id)?.get(bookmark.chapterIndex) ?? bookmark.excerpt,
        },
      ];
    })
    .slice(0, 20_000);

  const highlights: ChapterHighlight[] = highlightRows.map(mapChapterHighlightRow);
  const highlightItems = highlights
    .flatMap((highlight) => {
      const book = bookById.get(highlight.bookId);

      return book ? [{ highlight, bookUrl: legadoBookUrl(book) }] : [];
    })
    .slice(0, 20_000);

  const readRecordMap = new Map<string, { bookTitle: string; bookAuthor: string | null }>();
  const readRecords = new Map<string, { readMillis: number; lastRead: number }>();

  historyRows.forEach((row) => {
    const book = bookById.get(row.book_id);

    if (!book) {
      return;
    }

    readRecordMap.set(row.book_id, { bookTitle: book.title, bookAuthor: book.author });

    const current = readRecords.get(row.book_id) ?? { readMillis: 0, lastRead: 0 };
    readRecords.set(row.book_id, {
      readMillis: current.readMillis + row.duration_seconds * 1000,
      lastRead: Math.max(current.lastRead, row.read_at),
    });
  });

  const readRecordItems = Array.from(readRecords.entries()).flatMap(([bookId, record]) => {
    const info = readRecordMap.get(bookId);

    return info ? [{ bookTitle: info.bookTitle, bookAuthor: info.bookAuthor, ...record }] : [];
  });

  const sourceExport = await buildLegadoExport();
  const createdAt = Date.now();
  const readflowBooks: ReadflowBackupBook[] = shelfItems.map(({ book }) => ({
    bookUrl: legadoBookUrl(book),
    format: book.format,
    sourceType: book.sourceType,
    status: book.status,
    favorite: book.isFavorite,
    paragraphIndex: progressByBook.get(book.id)?.paragraphIndex ?? null,
    scrollRatio: progressByBook.get(book.id)?.scrollRatio ?? null,
    createdAt: book.createdAt,
  }));
  const rssUrlById = new Map(rssSources.map((source) => [source.id, source.sourceUrl]));
  const rssFavoritesForExport = rssFavorites.map((favorite) => ({
    ...favorite,
    sourceId: rssUrlById.get(favorite.sourceId) ?? favorite.sourceId,
  }));

  const payloads: Record<string, string> = {
    [LEGADO_FILE_NAMES.bookshelf]: buildBookshelfJson(shelfItems, groups),
    [LEGADO_FILE_NAMES.bookGroups]: buildBookGroupsJson(groups),
    [LEGADO_FILE_NAMES.bookmarks]: buildBookmarksJson(bookmarkItems),
    [LEGADO_FILE_NAMES.readRecords]: buildReadRecordsJson(readRecordItems),
    [LEGADO_FILE_NAMES.bookSources]: sourceExport.json,
    [LEGADO_FILE_NAMES.replaceRules]: buildReplaceRulesJson(replaceRules),
    [LEGADO_FILE_NAMES.txtTocRules]: buildTxtTocRulesJson(txtTocRules),
    [LEGADO_FILE_NAMES.dictRules]: buildDictRulesJson(dictRules),
    [LEGADO_FILE_NAMES.rssSources]: buildRssSourcesJson(rssSources),
    [LEGADO_FILE_NAMES.rssStars]: buildRssStarsJson(rssFavoritesForExport),
    [LEGADO_FILE_NAMES.highlightTagRules]: buildHighlightTagRulesJson(highlightTagRules),
    [LEGADO_FILE_NAMES.readflow]: buildReadflowJson(
      settings,
      readflowBooks,
      highlightItems,
      createdAt,
      editedChapters,
    ),
  };

  const payloadEntries = Object.entries(payloads);

  if (payloadEntries.length > MAX_ZIP_ENTRIES) {
    throw new AppError('VALIDATION_FAILED', '备份文件条目数量超出限制');
  }

  const entries: Record<string, Uint8Array> = {};
  let totalBytes = 0;

  payloadEntries.forEach(([name, text]) => {
    const data = strToU8(text);

    if (data.byteLength > MAX_JSON_FILE_BYTES || text.length > MAX_JSON_TEXT_CHARS) {
      throw new AppError('VALIDATION_FAILED', `备份文件 ${name} 过大，请精简数据后重试`);
    }

    totalBytes += data.byteLength;

    if (totalBytes > MAX_JSON_TOTAL_BYTES) {
      throw new AppError('VALIDATION_FAILED', '备份文件总大小超出限制，请精简数据后重试');
    }

    entries[name] = data;
  });

  const summary: BackupSummary = {
    books: books.length,
    localBooks: books.filter((book) => book.format === 'txt' || book.format === 'epub').length,
    sources: sourceExport.count,
    bookmarks: bookmarkItems.length,
    readRecords: readRecordItems.length,
    replaceRules: replaceRules.length,
    txtTocRules: txtTocRules.length,
    dictRules: dictRules.length,
    highlightTagRules: highlightTagRules.length,
    rssSources: rssSources.length,
    rssFavorites: rssFavorites.length,
    highlights: highlightItems.length,
    settings: Object.keys(settings).length,
  };

  const bytes = zipSync(entries, { level: 6 });

  if (bytes.byteLength > MAX_BACKUP_ZIP_BYTES) {
    throw new AppError('VALIDATION_FAILED', '备份文件过大');
  }

  return { bytes, summary, createdAt, warnings };
}

/** 生成备份并写入应用文档目录的 backups/，返回可分享的文件地址 */
export async function createBackupFile(
  options: { preserveUri?: string } = {},
): Promise<BackupFileResult> {
  const { bytes, summary, createdAt, warnings } = await buildBackupArchive();
  const directory = new Directory(Paths.document, BACKUP_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });

  const fileName = `${BACKUP_FILE_PREFIX}${formatStamp(new Date(createdAt))}.zip`;
  const file = new File(directory, fileName);

  file.create({ overwrite: true });
  await file.write(bytes);

  await pruneLocalBackups(options.preserveUri);

  return { uri: file.uri, fileName, size: bytes.byteLength, createdAt, summary, warnings };
}

/** 备份文件名是否属于本应用生成的备份包 */
export function isBackupFileName(fileName: string): boolean {
  return fileName.startsWith(BACKUP_FILE_PREFIX) && fileName.endsWith('.zip');
}

/** 文件名带定长时间戳，按名称倒序即为最新在前 */
export function compareBackupFileNamesDesc(left: string, right: string): number {
  return right.localeCompare(left);
}

/** 列出应用文档目录 backups/ 下的本地备份，按生成时间从新到旧排列 */
export async function listBackupFiles(): Promise<LocalBackupFile[]> {
  const directory = new Directory(Paths.document, BACKUP_DIRECTORY);

  if (!directory.exists) {
    return [];
  }

  const files: LocalBackupFile[] = [];

  for (const entry of directory.list()) {
    if (!(entry instanceof File)) {
      continue;
    }

    if (!isBackupFileName(entry.name)) {
      continue;
    }

    files.push({
      uri: entry.uri,
      fileName: entry.name,
      size: Number.isFinite(entry.size) ? entry.size : null,
    });
  }

  // 文件名里带按字典序可排的时间戳，直接按文件名倒序即为最新在前
  return files.sort((left, right) => compareBackupFileNamesDesc(left.fileName, right.fileName));
}

/** 删除本地备份文件；文件已不存在时视为成功 */
export async function deleteBackupFile(uri: string): Promise<void> {
  const file = new File(uri);

  if (!file.exists) {
    return;
  }

  file.delete();
}

/** 本地备份只保留最近 MAX_LOCAL_BACKUPS 份，清理失败不影响本次备份 */
async function pruneLocalBackups(preserveUri?: string): Promise<void> {
  try {
    const files = await listBackupFiles();

    for (const stale of files.slice(MAX_LOCAL_BACKUPS)) {
      if (stale.uri === preserveUri) {
        continue;
      }

      await deleteBackupFile(stale.uri);
    }
  } catch {
    // 清理旧备份失败时忽略，新备份已经写入成功
  }
}

/** 读取本地备份文件，交给 restoreBackupBytes */
export async function readBackupFile(uri: string): Promise<Uint8Array> {
  const file = new File(uri);

  if (!file.exists) {
    throw new AppError('NOT_FOUND', '找不到备份文件，请重新选择');
  }

  if (Number.isFinite(file.size) && file.size > MAX_BACKUP_ZIP_BYTES) {
    throw new AppError('VALIDATION_FAILED', '备份文件过大');
  }

  return new Uint8Array(await file.arrayBuffer());
}

/* -------------------------------------------------------------------------- */
/* 恢复                                                                        */
/* -------------------------------------------------------------------------- */

function matchBook(
  item: { bookName: string; bookAuthor: string; bookUrl: string },
  byUrl: Map<string, Book>,
  books: readonly Book[],
  options: { allowLocalBooks?: boolean } = {},
): Book | null {
  const byIdentity = byUrl.get(item.bookUrl);

  if (byIdentity) {
    return byIdentity;
  }

  const byName = books.find(
    (book) =>
      book.title === item.bookName &&
      (book.author ?? '') === (item.bookAuthor || '') &&
      (options.allowLocalBooks || (book.format !== 'txt' && book.format !== 'epub')),
  );

  return byName ?? null;
}

/** 读取备份中的书源地址集合；解析失败时直接抛错，调用方不得先删除现有书源 */
function readBackupSourceUrls(raw: string): Set<string> {
  const { drafts, skipped } = parseLegadoSources(raw);

  if (drafts.length === 0) {
    if (skipped === 0) {
      return new Set();
    }

    throw new AppError('VALIDATION_FAILED', '书源文件里没有可导入的书源');
  }

  return new Set(drafts.map((draft) => draft.url));
}

async function restoreSources(
  db: SqlDatabase,
  repositories: Repositories,
  raw: string,
  result: RestoreResult,
): Promise<void> {
  const before = await repositories.books.list({ limit: BOOK_LIMIT });
  const existingSources = await repositories.sources.list({ limit: BOOK_LIMIT });
  const urlBySourceId = new Map(existingSources.map((source) => [source.id, source.url]));
  const sourceUrlByBook = new Map<string, string>();

  before.forEach((book) => {
    const url = book.sourceId ? urlBySourceId.get(book.sourceId) : null;

    if (url) {
      sourceUrlByBook.set(book.id, url);
    }
  });

  // 先解析备份里的书源地址，文件不可用时直接抛错，不会先删掉现有书源
  const keepUrls = readBackupSourceUrls(raw);

  // 先导入再清理过期书源：导入失败时现有书源保持不变；合法空数组表示清空全部书源
  if (keepUrls.size > 0) {
    const imported = await importLegadoSources(raw);
    result.sources = imported.imported + imported.updated;
  }

  const staleIds = existingSources
    .filter((source) => !keepUrls.has(source.url))
    .map((source) => source.id);

  await db.withTransactionAsync(async () => {
    for (let index = 0; index < staleIds.length; index += 200) {
      const chunk = staleIds.slice(index, index + 200);

      await db.runAsync(
        `UPDATE books SET source_id = NULL WHERE source_id IN (${chunk.map(() => '?').join(', ')})`,
        chunk,
      );
      await db.runAsync(
        `DELETE FROM book_sources WHERE id IN (${chunk.map(() => '?').join(', ')})`,
        chunk,
      );
    }

    // 对不再存在的来源显式置空，避免留下悬挂的 source_id
    await db.runAsync(
      `UPDATE books SET source_id = NULL
        WHERE source_id IS NOT NULL
          AND source_id NOT IN (SELECT id FROM book_sources)`,
    );

    // 保留仍被书源引用的分组，避免恢复后旧分组与新分组混在一起
    await db.runAsync(
      `DELETE FROM book_source_groups
        WHERE id NOT IN (SELECT DISTINCT group_id FROM book_sources WHERE group_id IS NOT NULL)`,
    );
  });

  const nextSources = await repositories.sources.list({ limit: BOOK_LIMIT });
  const idByUrl = new Map(nextSources.map((source) => [source.url, source.id]));

  for (const [bookId, url] of sourceUrlByBook) {
    const sourceId = idByUrl.get(url) ?? null;

    await db.runAsync('UPDATE books SET source_id = ? WHERE id = ?', [sourceId, bookId]);
  }
}

async function restoreBookGroups(
  repositories: Repositories,
  db: SqlDatabase,
  raw: string,
  result: RestoreResult,
): Promise<Map<string, string>> {
  const parsedGroups = readJsonArrayStrict(raw);

  if (parsedGroups === null) {
    throw new AppError('VALIDATION_FAILED', '分组文件不是有效的 JSON 数组');
  }

  const legacyGroups = parseBookGroupsJson(raw).sort((left, right) => left.order - right.order);

  if (parsedGroups.length === 0) {
    await db.withTransactionAsync(async () => {
      await db.runAsync(
        `DELETE FROM book_groups
          WHERE id NOT IN (
            SELECT DISTINCT group_id FROM books
             WHERE group_id IS NOT NULL AND format IN ('txt', 'epub')
          )`,
      );
      await db.runAsync(
        "UPDATE books SET group_id = NULL WHERE group_id IS NOT NULL AND format NOT IN ('txt', 'epub')",
      );
    });
    result.groups = 0;

    return new Map();
  }

  if (legacyGroups.length === 0) {
    result.warnings.push('分组文件里没有可恢复的分组，已跳过');
    return new Map();
  }

  const existingBooks = await repositories.books.list({ limit: BOOK_LIMIT });
  const existingGroups = await repositories.groups.list();
  const groupNameById = new Map(existingGroups.map((group) => [group.id, group.name]));
  const groupNameByBook = new Map<string, string>();
  const localGroupNames = new Set<string>();

  existingBooks.forEach((book) => {
    const name = book.groupId ? groupNameById.get(book.groupId) : null;

    if (name) {
      groupNameByBook.set(book.id, name);

      if (book.format === 'txt' || book.format === 'epub') {
        localGroupNames.add(name);
      }
    }
  });

  const groupIdByName = new Map<string, string>();
  const now = Date.now();

  // 删除与重建放在同一事务里：中途失败时保留原有分组，避免全部书籍变成未分组
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM book_groups');

    for (const [index, group] of legacyGroups.entries()) {
      const id = createId('group');

      await repositories.groups.save({
        id,
        name: group.name,
        sortOrder: index,
        createdAt: now,
        updatedAt: now,
      });
      groupIdByName.set(group.name, id);
    }

    // 备份里没有的本地书分组名补建分组行，避免本地书分组被清空
    let nextOrder = legacyGroups.length;

    for (const name of localGroupNames) {
      if (groupIdByName.has(name)) {
        continue;
      }

      const id = createId('group');

      await repositories.groups.save({
        id,
        name,
        sortOrder: nextOrder,
        createdAt: now,
        updatedAt: now,
      });
      groupIdByName.set(name, id);
      nextOrder += 1;
    }

    for (const [bookId, name] of groupNameByBook) {
      const groupId = groupIdByName.get(name) ?? null;

      await db.runAsync('UPDATE books SET group_id = ? WHERE id = ?', [groupId, bookId]);
    }
  });

  result.groups = legacyGroups.length;

  return groupIdByName;
}

function normalizeBookStatus(value: string | null | undefined): Book['status'] {
  switch (value) {
    case 'reading':
    case 'finished':
    case 'abandoned':
    case 'unread':
      return value;
    default:
      return 'unread';
  }
}

function normalizeChapterTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim();
}

async function restoreShelf(
  db: SqlDatabase,
  repositories: Repositories,
  raw: string,
  groupNamesById: Map<number, string>,
  groupIdByName: Map<string, string>,
  bookMetaByUrl: Map<string, ReadflowBackupBook>,
  replaceHighlights: boolean,
  result: RestoreResult,
): Promise<Book[]> {
  const rawItems = parseBookshelfJson(raw);

  // 文件损坏时不能先删除现有书架，否则在线书会被清空
  if (rawItems.length === 0) {
    throw new AppError('VALIDATION_FAILED', '书架文件里没有可恢复的书籍，已跳过');
  }

  const items: typeof rawItems = [];
  const seenKeys = new Set<string>();
  let duplicateCount = 0;

  for (const item of rawItems) {
    const declaredFormat = item.isLocal ? null : (bookMetaByUrl.get(item.bookUrl)?.format ?? null);
    const key = item.isLocal
      ? `local|${item.bookUrl}`
      : declaredFormat === 'rss'
        ? `rss|${item.bookUrl}`
        : `online|${item.origin}|${item.bookUrl}`;

    if (seenKeys.has(key)) {
      duplicateCount += 1;
      continue;
    }

    seenKeys.add(key);
    items.push(item);
  }

  if (duplicateCount > 0) {
    result.warnings.push(`书架备份里有 ${duplicateCount} 条重复书籍，已忽略重复项`);
  }

  const existingBooks = await repositories.books.list({ limit: BOOK_LIMIT });
  const existingSources = await repositories.sources.list({ limit: BOOK_LIMIT });
  const sourceIdByUrl = new Map(existingSources.map((source) => [source.url, source.id]));
  const configBySource = new Map(existingSources.map((source) => [source.id, source.rawConfig]));
  const existingIdBySourceAndUrl = new Map<string, string>();
  const existingIdByRssOrigin = new Map<string, string>();
  const existingOnlineIdsByUrl = new Map<string, string[]>();
  const existingById = new Map<string, Book>();

  existingBooks.forEach((book) => {
    if (book.format === 'txt' || book.format === 'epub') {
      return;
    }

    existingById.set(book.id, book);

    if (book.format === 'rss') {
      if (book.originUrl) {
        existingIdByRssOrigin.set(book.originUrl, book.id);
      }

      return;
    }

    if (!book.originUrl) {
      return;
    }

    if (book.sourceId) {
      existingIdBySourceAndUrl.set(`${book.sourceId}|${book.originUrl}`, book.id);
    }

    const ids = existingOnlineIdsByUrl.get(book.originUrl) ?? [];
    ids.push(book.id);
    existingOnlineIdsByUrl.set(book.originUrl, ids);
  });

  interface ShelfItemMatch {
    existingId: string | null;
    sourceId: string | null;
    format: Book['format'];
  }

  const usedExistingIds = new Set<string>();
  const itemMatches: ShelfItemMatch[] = items.map((item) => {
    if (item.isLocal) {
      return { existingId: null, sourceId: null, format: 'txt' };
    }

    const meta = bookMetaByUrl.get(item.bookUrl) ?? null;
    const declaredFormat = meta?.format ?? null;
    const format: Book['format'] =
      declaredFormat === 'rss' || declaredFormat === 'online' ? declaredFormat : 'online';
    const sourceId = item.origin ? (sourceIdByUrl.get(item.origin) ?? null) : null;
    let existingId: string | null = null;

    if (format === 'rss') {
      existingId = existingIdByRssOrigin.get(item.bookUrl) ?? null;
    } else {
      if (sourceId) {
        existingId = existingIdBySourceAndUrl.get(`${sourceId}|${item.bookUrl}`) ?? null;
      }

      if (!existingId) {
        const candidates = existingOnlineIdsByUrl.get(item.bookUrl) ?? [];

        if (candidates.length === 1) {
          existingId = candidates[0];
        }
      }
    }

    if (existingId && usedExistingIds.has(existingId)) {
      existingId = null;
    }

    if (existingId) {
      usedExistingIds.add(existingId);
    }

    return { existingId, sourceId, format };
  });

  // 备份不包含 RSS 章节正文与目录；匹配到的已有 RSS 书沿用原 id 重建，
  // 章节先暂存、重建书籍后回插，避免恢复后 RSS 书变成 0 章。
  const matchedRssBookIds = new Set<string>();

  items.forEach((item, index) => {
    const match = itemMatches[index];

    if (!item.isLocal && match.format === 'rss' && match.existingId) {
      matchedRssBookIds.add(match.existingId);
    }
  });

  const preservedRssBookIds = existingBooks
    .filter((book) => book.format === 'rss' && matchedRssBookIds.has(book.id))
    .map((book) => book.id);
  // 匹配到的在线书沿用原 id 重建，先暂存其手改正文，避免恢复备份时把手改内容直接删除
  const matchedOnlineBookIds = new Set<string>();

  items.forEach((item, index) => {
    const match = itemMatches[index];

    if (!item.isLocal && match.format === 'online' && match.existingId) {
      matchedOnlineBookIds.add(match.existingId);
    }
  });

  const preservedOnlineBookIds = existingBooks
    .filter((book) => book.format === 'online' && matchedOnlineBookIds.has(book.id))
    .map((book) => book.id);

  // 备份里没有可恢复的非本地书时不能执行删除，否则会把现有在线书与 RSS 书清空
  if (!items.some((item) => !item.isLocal)) {
    result.localBooksSkipped += items.length;
    result.warnings.push('书架备份里只有本地书籍，已跳过在线书与 RSS 书的覆盖');
    return existingBooks;
  }

  const restoredBooks: Book[] = [];
  const now = Date.now();
  /** 事务成功后再合并计数：回滚时不会报告已经写入的数量 */
  let created = 0;
  let updated = 0;
  let localSkipped = 0;
  let unresolvedGroups = 0;
  let droppedOnlineEditedCount = 0;
  const hasGroupMapping = groupNamesById.size > 0 && groupIdByName.size > 0;

  // 覆盖在线书与 RSS 书；本地导入的书保留文件与书架条目。
  // 删除与重建放在同一事务里：中途失败会回滚，不会只剩半套书架。
  await db.withTransactionAsync(async () => {
    const nonLocalWhere = "book_id IN (SELECT id FROM books WHERE format NOT IN ('txt', 'epub'))";
    const preservedRssPlaceholders = preservedRssBookIds.map(() => '?').join(', ');
    const preservedRssChapters =
      preservedRssBookIds.length > 0
        ? await db.getAllAsync<ChapterRow>(
            `SELECT * FROM chapters
             WHERE book_id IN (${preservedRssPlaceholders})
             ORDER BY book_id ASC, chapter_index ASC`,
            preservedRssBookIds,
          )
        : [];
    const preservedRssContents =
      preservedRssBookIds.length > 0
        ? await db.getAllAsync<ChapterContentRow>(
            `SELECT * FROM chapter_contents
             WHERE chapter_id IN (
               SELECT id FROM chapters WHERE book_id IN (${preservedRssPlaceholders})
             )`,
            preservedRssBookIds,
          )
        : [];
    const preservedOnlinePlaceholders = preservedOnlineBookIds.map(() => '?').join(', ');
    const preservedOnlineChapters =
      preservedOnlineBookIds.length > 0
        ? await db.getAllAsync<ChapterRow>(
            `SELECT c.* FROM chapters c
              WHERE c.book_id IN (${preservedOnlinePlaceholders})
                AND EXISTS (
                  SELECT 1 FROM chapter_contents cc
                   WHERE cc.chapter_id = c.id AND cc.edited_by_user = 1
                )
              ORDER BY c.book_id ASC, c.chapter_index ASC`,
            preservedOnlineBookIds,
          )
        : [];
    const preservedOnlineContents =
      preservedOnlineBookIds.length > 0
        ? await db.getAllAsync<ChapterContentRow>(
            `SELECT cc.* FROM chapter_contents cc
               JOIN chapters c ON c.id = cc.chapter_id
              WHERE c.book_id IN (${preservedOnlinePlaceholders})
                AND cc.edited_by_user = 1`,
            preservedOnlineBookIds,
          )
        : [];
    const droppedOnlineBookIds = existingBooks
      .filter((book) => book.format === 'online' && !matchedOnlineBookIds.has(book.id))
      .map((book) => book.id);

    if (droppedOnlineBookIds.length > 0) {
      const droppedRow = await db.getFirstAsync<{ count: number }>(
        `SELECT COUNT(*) AS count FROM chapter_contents cc
           JOIN chapters c ON c.id = cc.chapter_id
          WHERE cc.edited_by_user = 1
            AND c.book_id IN (${droppedOnlineBookIds.map(() => '?').join(', ')})`,
        droppedOnlineBookIds,
      );

      droppedOnlineEditedCount = droppedRow?.count ?? 0;
    }
    // 未提供划线数据的备份（例如安卓 Legado 备份）不能清空已有划线；
    // 删书会触发 ON DELETE CASCADE，所以先把要保留的划线暂存，重建书籍后回插。
    const stashedHighlights = replaceHighlights
      ? []
      : await db.getAllAsync<ChapterHighlightRow>(
          `SELECT * FROM chapter_highlights WHERE ${nonLocalWhere}`,
        );
    await db.runAsync(
      `DELETE FROM chapter_contents WHERE chapter_id IN (SELECT id FROM chapters WHERE ${nonLocalWhere})`,
    );
    await db.runAsync(`DELETE FROM chapters WHERE ${nonLocalWhere}`);
    await db.runAsync(`DELETE FROM reading_progress WHERE ${nonLocalWhere}`);
    await db.runAsync(`DELETE FROM reading_history WHERE ${nonLocalWhere}`);
    await db.runAsync(`DELETE FROM bookmarks WHERE ${nonLocalWhere}`);

    if (replaceHighlights) {
      await db.runAsync(`DELETE FROM chapter_highlights WHERE ${nonLocalWhere}`);
    }

    await db.runAsync("DELETE FROM books WHERE format NOT IN ('txt', 'epub')");

    for (const [index, item] of items.entries()) {
      if (item.isLocal) {
        localSkipped += 1;
        continue;
      }

      const match = itemMatches[index];
      const sourceId = match.sourceId;
      const existingId = match.existingId;
      const existingBook = existingId ? (existingById.get(existingId) ?? null) : null;
      const groupName = hasGroupMapping
        ? resolveLegacyGroupName(item.groupId, groupNamesById)
        : null;
      let groupId: string | null = null;

      if (item.groupId > 0) {
        if (groupName) {
          groupId = groupIdByName.get(groupName) ?? null;
        } else if (!hasGroupMapping) {
          // 分组表未被重建时，已有书籍保留原分组；新书无法推断时降级为未分组
          groupId = existingBook?.groupId ?? null;
          unresolvedGroups += 1;
        } else {
          unresolvedGroups += 1;
        }
      }

      const meta = bookMetaByUrl.get(item.bookUrl) ?? null;
      const declaredFormat = meta?.format ?? null;
      const format: Book['format'] =
        declaredFormat === 'rss' || declaredFormat === 'online' ? declaredFormat : 'online';
      // 旧版 ReadFlow 把所有在线书写成 8 / null / 空串；纯 Legado 的显式 8 仍是有效类型。
      const legacyDefault =
        meta?.format === 'online' &&
        !meta.sourceType &&
        item.sourceType === 8 &&
        !item.kind &&
        !item.tocUrl;
      const sourceType =
        format === 'online'
          ? ((legacyDefault ? null : item.sourceType) ??
            meta?.sourceType ??
            validateLegadoBookType(existingBook?.sourceType) ??
            fallbackBookType(sourceId ? configBySource.get(sourceId) : null))
          : null;
      const book: Book = {
        id: existingId ?? createId('book'),
        title: item.name,
        author: item.author || null,
        coverUrl: item.coverUrl,
        intro: item.intro,
        sourceId: format === 'rss' ? null : sourceId,
        sourceType,
        kind: item.kind ?? existingBook?.kind ?? null,
        tocUrl: item.tocUrl ?? existingBook?.tocUrl ?? null,
        groupId,
        localPath: null,
        originUrl: item.bookUrl,
        format,
        status: meta?.status
          ? normalizeBookStatus(meta.status)
          : (existingBook?.status ?? 'unread'),
        totalChapters: item.totalChapterNum,
        latestChapterTitle: item.latestChapterTitle,
        newChapterCount: 0,
        wordCount: item.wordCount,
        isFavorite: meta?.favorite ?? existingBook?.isFavorite ?? false,
        createdAt: meta?.createdAt ?? existingBook?.createdAt ?? now,
        updatedAt: item.durChapterTime || now,
        lastReadAt: item.durChapterTime || null,
      };

      await repositories.books.save(book);
      restoredBooks.push(book);

      if (existingId) {
        updated += 1;
      } else {
        created += 1;
      }

      const paragraphIndex = meta?.paragraphIndex ?? 0;
      const scrollRatio = normalizeScrollRatio(meta?.scrollRatio);

      if (
        item.totalChapterNum > 0 &&
        (item.durChapterIndex > 0 ||
          item.durChapterPos > 0 ||
          paragraphIndex > 0 ||
          scrollRatio > 0 ||
          item.durChapterTime > 0)
      ) {
        const chapterIndex = Math.min(item.durChapterIndex, item.totalChapterNum - 1);

        await repositories.progress.save({
          bookId: book.id,
          chapterId: `${book.id}-c${chapterIndex + 1}`,
          chapterIndex,
          paragraphIndex,
          characterOffset: item.durChapterPos,
          percent: Math.min(1, (chapterIndex + 1) / item.totalChapterNum),
          scrollRatio,
          updatedAt: item.durChapterTime || now,
        });
      }
    }

    for (const row of preservedRssChapters) {
      await db.runAsync(
        `INSERT OR IGNORE INTO chapters (
          id, book_id, chapter_index, title, url, img_url, variables, resource_url, start_pos, end_pos,
          lyric, danmaku, volume, chapter_updated_at, is_cached, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.book_id,
          row.chapter_index,
          row.title,
          row.url,
          row.img_url ?? null,
          row.variables ?? null,
          row.resource_url ?? null,
          row.start_pos ?? null,
          row.end_pos ?? null,
          row.lyric ?? null,
          row.danmaku ?? null,
          row.volume,
          row.chapter_updated_at,
          row.is_cached,
          row.created_at,
          row.updated_at,
        ],
      );
    }

    for (const row of preservedRssContents) {
      await db.runAsync(
        `INSERT OR IGNORE INTO chapter_contents
           (chapter_id, content, byte_size, cached_at, edited_by_user)
         VALUES (?, ?, LENGTH(CAST(? AS BLOB)), ?, ?)`,
        [row.chapter_id, row.content, row.content, row.cached_at, row.edited_by_user ?? 0],
      );
    }

    for (const row of preservedOnlineChapters) {
      await db.runAsync(
        `INSERT OR IGNORE INTO chapters (
          id, book_id, chapter_index, title, url, img_url, variables, resource_url, start_pos, end_pos,
          lyric, danmaku, volume, chapter_updated_at, is_cached, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.book_id,
          row.chapter_index,
          row.title,
          row.url,
          row.img_url ?? null,
          row.variables ?? null,
          row.resource_url ?? null,
          row.start_pos ?? null,
          row.end_pos ?? null,
          row.lyric ?? null,
          row.danmaku ?? null,
          row.volume,
          row.chapter_updated_at,
          row.is_cached,
          row.created_at,
          row.updated_at,
        ],
      );
    }

    for (const row of preservedOnlineContents) {
      await db.runAsync(
        `INSERT OR IGNORE INTO chapter_contents
           (chapter_id, content, byte_size, cached_at, edited_by_user)
         VALUES (?, ?, LENGTH(CAST(? AS BLOB)), ?, ?)`,
        [row.chapter_id, row.content, row.content, row.cached_at, row.edited_by_user ?? 0],
      );
    }

    if (stashedHighlights.length > 0) {
      const restoredIds = new Set(restoredBooks.map((book) => book.id));

      for (const row of stashedHighlights) {
        if (!restoredIds.has(row.book_id)) {
          continue;
        }

        await db.runAsync(
          `INSERT OR IGNORE INTO chapter_highlights (
            id, book_id, chapter_id, chapter_index, block_index, start_offset, end_offset,
            text, color, style, note, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            row.id,
            row.book_id,
            row.chapter_id,
            row.chapter_index,
            row.block_index,
            row.start_offset,
            row.end_offset,
            row.text,
            row.color,
            row.style ?? 'background',
            row.note,
            row.created_at,
            row.updated_at,
          ],
        );
      }
    }
  });

  result.booksCreated += created;
  result.booksUpdated += updated;
  result.localBooksSkipped += localSkipped;

  if (unresolvedGroups > 0) {
    result.warnings.push(
      hasGroupMapping
        ? `有 ${unresolvedGroups} 本书无法匹配备份里的分组，已跳过分组赋值`
        : '备份缺少可用的分组信息，已有书籍保留原分组，新书籍暂不分组',
    );
  }

  if (droppedOnlineEditedCount > 0) {
    result.warnings.push(
      `有 ${droppedOnlineEditedCount} 章手动编辑的正文随未在备份中的在线书一并移除`,
    );
  }

  const restoredRssBooks = restoredBooks.filter((book) => book.format === 'rss');

  if (restoredRssBooks.length > 0) {
    const rows = await db.getAllAsync<{ book_id: string; count: number }>(
      `SELECT book_id, COUNT(*) AS count FROM chapters
       WHERE book_id IN (${restoredRssBooks.map(() => '?').join(', ')})
       GROUP BY book_id`,
      restoredRssBooks.map((book) => book.id),
    );
    const chapterCountByBook = new Map(rows.map((row) => [row.book_id, row.count]));
    const emptyRssCount = restoredRssBooks.filter(
      (book) => (chapterCountByBook.get(book.id) ?? 0) === 0,
    ).length;

    if (emptyRssCount > 0) {
      result.warnings.push(`有 ${emptyRssCount} 本 RSS 书还没有章节，请到书籍详情页同步订阅源目录`);
    }
  }

  return restoredBooks;
}

async function restoreBookmarks(
  db: SqlDatabase,
  repositories: Repositories,
  raw: string,
  books: readonly Book[],
  result: RestoreResult,
): Promise<void> {
  const parsed = readJsonArrayStrict(raw);

  if (parsed === null) {
    throw new AppError('VALIDATION_FAILED', '书签文件不是有效的 JSON 数组');
  }

  if (parsed.length === 0) {
    await db.withTransactionAsync(async () => {
      await db.runAsync(
        "DELETE FROM bookmarks WHERE book_id IN (SELECT id FROM books WHERE format NOT IN ('txt', 'epub'))",
      );
    });

    return;
  }

  const items = parseBookmarksJson(raw);

  if (items.length === 0) {
    result.warnings.push('书签文件里没有有效的书签，已跳过');
    return;
  }

  const byUrl = new Map<string, Book>();

  books.forEach((book) => {
    byUrl.set(legadoBookUrl(book), book);
  });

  const grouped = new Map<string, { target: Book; items: LegacyBookmarkItem[] }>();

  for (const item of items) {
    const target = matchBook(item, byUrl, books);

    if (!target) {
      result.skipped += 1;
      continue;
    }

    const group = grouped.get(target.id) ?? { target, items: [] };
    group.items.push(item);
    grouped.set(target.id, group);
  }

  let restored = 0;

  await db.withTransactionAsync(async () => {
    for (const [bookId, group] of grouped) {
      // 覆盖这本书的书签：重复恢复同一备份不会累加
      await db.runAsync('DELETE FROM bookmarks WHERE book_id = ?', [bookId]);

      for (const item of group.items) {
        const bookmark: Bookmark = {
          id: createId('bookmark'),
          bookId,
          chapterId: `${bookId}-c${item.chapterIndex + 1}`,
          chapterIndex: item.chapterIndex,
          paragraphIndex: 0,
          characterOffset: item.chapterPos,
          excerpt: item.bookText || null,
          note: item.content || null,
          style: item.style,
          createdAt: item.time,
        };

        await repositories.bookmarks.save(bookmark);
        restored += 1;
      }
    }
  });

  result.bookmarks += restored;
}

async function restoreReadRecords(
  db: SqlDatabase,
  raw: string,
  books: readonly Book[],
  result: RestoreResult,
): Promise<void> {
  const parsed = readJsonArrayStrict(raw);

  if (parsed === null) {
    throw new AppError('VALIDATION_FAILED', '阅读记录文件不是有效的 JSON 数组');
  }

  if (parsed.length === 0) {
    await db.withTransactionAsync(async () => {
      await db.runAsync(
        "DELETE FROM reading_history WHERE book_id IN (SELECT id FROM books WHERE format NOT IN ('txt', 'epub'))",
      );
    });

    return;
  }

  const items = parseReadRecordsJson(raw);

  if (items.length === 0) {
    result.warnings.push('阅读记录文件里没有有效的阅读记录，已跳过');
    return;
  }

  const byUrl = new Map<string, Book>();

  books.forEach((book) => {
    byUrl.set(legadoBookUrl(book), book);
  });

  const grouped = new Map<string, LegacyReadRecordItem[]>();

  for (const item of items) {
    const target = matchBook(
      { bookName: item.bookName, bookAuthor: item.bookAuthor, bookUrl: '' },
      byUrl,
      books,
      { allowLocalBooks: true },
    );

    if (!target) {
      result.skipped += 1;
      continue;
    }

    const records = grouped.get(target.id) ?? [];
    records.push(item);
    grouped.set(target.id, records);
  }

  let restored = 0;

  await db.withTransactionAsync(async () => {
    for (const [bookId, records] of grouped) {
      // 覆盖这本书的阅读记录，重复恢复不会叠加计时；同书多条记录按导出汇总口径合并
      await db.runAsync('DELETE FROM reading_history WHERE book_id = ?', [bookId]);

      const durationSeconds = records.reduce(
        (total, item) => total + Math.max(0, Math.round(item.readTime / 1000)),
        0,
      );
      const lastRead =
        records.reduce((latest, item) => Math.max(latest, item.lastRead || 0), 0) || Date.now();

      await db.runAsync(
        `INSERT INTO reading_history (id, book_id, chapter_id, chapter_title, read_at, duration_seconds)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [createId('history'), bookId, null, null, lastRead, durationSeconds],
      );
      restored += 1;
    }
  });

  result.readRecords += restored;
}

function mergeFavoriteBodies(
  favoritesText: string,
  bodiesText: string | undefined,
): RssFavoriteArticle[] {
  const favorites = readJsonArray(favoritesText);
  const bodies = new Map<string, string>();

  if (bodiesText) {
    try {
      const parsed: unknown = JSON.parse(bodiesText);

      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        Object.entries(parsed as Record<string, unknown>).forEach(([link, body]) => {
          if (typeof body === 'string') {
            bodies.set(link, body);
          }
        });
      }
    } catch {
      // 正文表损坏时只恢复收藏元数据
    }
  }

  return favorites.flatMap((item): RssFavoriteArticle[] => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return [];
    }

    const record = item as Record<string, unknown>;
    const link = typeof record.link === 'string' ? record.link.trim() : '';
    const title = typeof record.title === 'string' ? record.title.trim() : '';

    if (!link || !title) {
      return [];
    }

    return [
      {
        link,
        title,
        sourceId: typeof record.sourceId === 'string' ? record.sourceId : '',
        sourceName: typeof record.sourceName === 'string' ? record.sourceName : '',
        pubDate: typeof record.pubDate === 'string' ? record.pubDate : null,
        summary: typeof record.summary === 'string' ? record.summary : null,
        body: normalizeFavoriteBody(bodies.get(link) ?? record.body),
        image: typeof record.image === 'string' ? record.image : null,
        savedAt:
          typeof record.savedAt === 'number' && Number.isFinite(record.savedAt)
            ? record.savedAt
            : Date.now(),
      },
    ];
  });
}

async function restoreHighlights(
  db: SqlDatabase,
  books: readonly Book[],
  payload: NonNullable<ReturnType<typeof parseReadflowJson>>,
  replaceHighlights: boolean,
  result: RestoreResult,
): Promise<void> {
  const bookIdByUrl = new Map<string, string>();

  books.forEach((book) => {
    bookIdByUrl.set(legadoBookUrl(book), book.id);
  });

  let restored = 0;
  let skipped = 0;

  await db.withTransactionAsync(async () => {
    if (replaceHighlights) {
      await db.runAsync('DELETE FROM chapter_highlights');
    }

    for (const item of payload.highlights) {
      const bookId = bookIdByUrl.get(item.bookUrl);

      if (!bookId) {
        skipped += 1;
        continue;
      }

      const color = normalizeHighlightColor(item.color);
      const style = normalizeHighlightStyle(item.style);
      const note =
        typeof item.note === 'string' && item.note.trim().length > 0 ? item.note.trim() : null;

      await db.runAsync(
        `DELETE FROM chapter_highlights
         WHERE book_id = ? AND chapter_index = ? AND block_index = ? AND start_offset = ? AND end_offset = ?`,
        [bookId, item.chapterIndex, item.blockIndex, item.startOffset, item.endOffset],
      );
      await db.runAsync(
        `INSERT INTO chapter_highlights (
          id, book_id, chapter_id, chapter_index, block_index, start_offset, end_offset,
          text, color, style, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          createId('highlight'),
          bookId,
          `${bookId}-c${item.chapterIndex + 1}`,
          item.chapterIndex,
          item.blockIndex,
          item.startOffset,
          item.endOffset,
          item.text,
          color,
          style,
          note,
          item.createdAt,
          item.updatedAt,
        ],
      );
      restored += 1;
    }
  });

  result.highlights += restored;
  result.skipped += skipped;
}

/** 恢复备份中保存的在线书手改正文：章节标题一致时才写回，避免错绑 */
async function restoreEditedChapters(
  db: SqlDatabase,
  books: readonly Book[],
  payload: NonNullable<ReturnType<typeof parseReadflowJson>>,
  result: RestoreResult,
): Promise<void> {
  if (payload.editedChapters.length === 0) {
    return;
  }

  const bookByUrl = new Map<string, Book>();

  books.forEach((book) => {
    bookByUrl.set(legadoBookUrl(book), book);
  });

  let skipped = 0;

  await db.withTransactionAsync(async () => {
    for (const item of payload.editedChapters) {
      const book = bookByUrl.get(item.bookUrl);

      if (!book) {
        skipped += 1;
        continue;
      }

      const chapter = await db.getFirstAsync<{ id: string; title: string }>(
        'SELECT id, title FROM chapters WHERE book_id = ? AND chapter_index = ?',
        [book.id, item.chapterIndex],
      );

      if (
        !chapter ||
        normalizeChapterTitle(item.chapterTitle) !== normalizeChapterTitle(chapter.title)
      ) {
        skipped += 1;
        continue;
      }

      await db.runAsync(
        `INSERT INTO chapter_contents (chapter_id, content, byte_size, cached_at, edited_by_user)
         VALUES (?, ?, LENGTH(CAST(? AS BLOB)), ?, 1)
         ON CONFLICT(chapter_id) DO UPDATE SET
           content = excluded.content,
           byte_size = excluded.byte_size,
           cached_at = excluded.cached_at,
           edited_by_user = 1,
           theme_fingerprint = NULL`,
        [chapter.id, item.content, item.content, item.cachedAt],
      );
      await db.runAsync('UPDATE chapters SET is_cached = 1 WHERE id = ?', [chapter.id]);
    }
  });

  if (skipped > 0) {
    result.warnings.push(`有 ${skipped} 章手动编辑的正文因章节目录不匹配未恢复`);
  }
}

/** 恢复替换规则时会生成新 ID，按顺序映射旧 ID 并重写按书停用映射 */
function remapReplaceDisabledBooks(
  rawDisabled: string,
  rawOldRules: string | undefined,
  newRules: readonly ReplaceRule[],
): { value: string; dropped: number } {
  const parsedDisabled: unknown = JSON.parse(rawDisabled);

  if (!parsedDisabled || typeof parsedDisabled !== 'object' || Array.isArray(parsedDisabled)) {
    throw new AppError('VALIDATION_FAILED', '按书停用映射不是有效的 JSON 对象');
  }

  const oldRules = rawOldRules ? readJsonArrayStrict(rawOldRules) : null;
  const oldRuleIds = (oldRules ?? [])
    .flatMap((item, index): { id: string; pattern: string; order: number }[] => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return [];
      }

      const record = item as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id : '';
      const pattern = typeof record.pattern === 'string' ? record.pattern : '';

      if (!id || !pattern) {
        return [];
      }

      return [
        {
          id,
          pattern,
          order:
            typeof record.order === 'number' && Number.isFinite(record.order)
              ? record.order
              : index,
        },
      ];
    })
    .sort((left, right) => left.order - right.order);

  const validNewIds = new Set(newRules.map((rule) => rule.id));
  const idMap = new Map<string, string>();

  oldRuleIds.forEach((oldRule, index) => {
    const newRule = newRules[index];

    if (newRule && newRule.pattern === oldRule.pattern) {
      idMap.set(oldRule.id, newRule.id);
    }
  });

  const remapped: Record<string, string[]> = {};
  let dropped = 0;

  Object.entries(parsedDisabled as Record<string, unknown>).forEach(([bookId, ids]) => {
    if (!Array.isArray(ids)) {
      return;
    }

    const mapped = ids.flatMap((id): string[] => {
      if (typeof id !== 'string' || id.length === 0) {
        return [];
      }

      const next = validNewIds.has(id) ? id : idMap.get(id);

      if (!next || !validNewIds.has(next)) {
        dropped += 1;
        return [];
      }

      return [next];
    });
    const unique = Array.from(new Set(mapped));

    if (unique.length > 0) {
      remapped[bookId] = unique;
    }
  });

  return { value: JSON.stringify(remapped), dropped };
}

/**
 * 从备份 zip 恢复数据。
 *
 * 各模块独立处理：某个文件解析失败只记录 warning，不影响其它模块。
 * 调用方必须先创建安全备份，并在成功后提示用户重启或重新进入页面刷新缓存。
 */
export async function restoreBackupBytes(bytes: Uint8Array): Promise<RestoreResult> {
  const files = extractJsonFiles(bytes);

  if (files.size === 0) {
    throw new AppError('VALIDATION_FAILED', '备份文件里没有可识别的 JSON 数据');
  }

  const db = await getDatabase();
  const repositories = createRepositories(db);
  const result = emptyRestoreResult();
  const readflowRaw = pickFile(files, [LEGADO_FILE_NAMES.readflow]);
  const readflow = readflowRaw ? parseReadflowJson(readflowRaw) : null;
  const replaceHighlights = readflow?.hasHighlights === true;
  const bookMetaByUrl = new Map<string, ReadflowBackupBook>();

  readflow?.books.forEach((item) => {
    bookMetaByUrl.set(item.bookUrl, item);
  });

  const sourceRaw = pickFile(files, [LEGADO_FILE_NAMES.bookSources]);

  if (sourceRaw) {
    try {
      await restoreSources(db, repositories, sourceRaw, result);
    } catch (error) {
      result.warnings.push(`书源恢复失败：${getErrorMessage(error)}`);
    }
  }

  const groupRaw = pickFile(files, [LEGADO_FILE_NAMES.bookGroups]);
  const groupNamesById = new Map<number, string>();
  let groupIdByName = new Map<string, string>();

  if (groupRaw) {
    try {
      parseBookGroupsJson(groupRaw)
        .sort((left, right) => left.order - right.order)
        .forEach((group) => {
          groupNamesById.set(group.legacyId, group.name);
        });
      groupIdByName = await restoreBookGroups(repositories, db, groupRaw, result);
    } catch (error) {
      result.warnings.push(`书架分组恢复失败：${getErrorMessage(error)}`);
    }
  }

  const shelfRaw = pickFile(files, [LEGADO_FILE_NAMES.bookshelf]);
  let restoredBooks = await repositories.books.list({ limit: BOOK_LIMIT });

  if (shelfRaw) {
    try {
      restoredBooks = await restoreShelf(
        db,
        repositories,
        shelfRaw,
        groupNamesById,
        groupIdByName,
        bookMetaByUrl,
        replaceHighlights,
        result,
      );
    } catch (error) {
      result.warnings.push(`书架恢复失败：${getErrorMessage(error)}`);
    }
  }

  // 书签、阅读记录与划线也可能属于本地书，后续匹配使用完整书架
  restoredBooks = await repositories.books.list({ limit: BOOK_LIMIT });

  const bookmarkRaw = pickFile(files, [LEGADO_FILE_NAMES.bookmarks]);

  if (bookmarkRaw) {
    try {
      await restoreBookmarks(db, repositories, bookmarkRaw, restoredBooks, result);
    } catch (error) {
      result.warnings.push(`书签恢复失败：${getErrorMessage(error)}`);
    }
  }

  const readRecordRaw = pickFile(files, [LEGADO_FILE_NAMES.readRecords]);

  if (readRecordRaw) {
    try {
      await restoreReadRecords(db, readRecordRaw, restoredBooks, result);
    } catch (error) {
      result.warnings.push(`阅读记录恢复失败：${getErrorMessage(error)}`);
    }
  }

  let restoredReplaceRules: ReplaceRule[] | null = null;
  const replaceRaw = pickFile(files, [LEGADO_FILE_NAMES.replaceRules]);

  if (replaceRaw) {
    try {
      const parsed = readJsonArrayStrict(replaceRaw);

      if (parsed === null) {
        throw new AppError('VALIDATION_FAILED', '替换规则文件不是有效的 JSON 数组');
      }

      const rules = normalizeReplaceRules(
        parseReplaceRulesJson(JSON.stringify(parsed)).map((rule) => ({
          ...rule,
          id: createId('replace'),
        })),
      );

      await saveReplaceRules(rules, { throwOnError: true });
      restoredReplaceRules = rules;
      result.replaceRules = rules.length;
    } catch (error) {
      result.warnings.push(`替换规则恢复失败：${getErrorMessage(error)}`);
    }
  }

  const txtTocRaw = pickFile(files, [LEGADO_FILE_NAMES.txtTocRules]);

  if (txtTocRaw) {
    try {
      const parsed = readJsonArrayStrict(txtTocRaw);

      if (parsed === null) {
        throw new AppError('VALIDATION_FAILED', 'TXT 目录规则文件不是有效的 JSON 数组');
      }

      const rules = normalizeTxtTocRules(parseTxtTocRulesJson(JSON.stringify(parsed)));

      await saveTxtTocRules(rules, { throwOnError: true });
      result.txtTocRules = rules.length;
    } catch (error) {
      result.warnings.push(`TXT 目录规则恢复失败：${getErrorMessage(error)}`);
    }
  }

  const dictRaw = pickFile(files, [LEGADO_FILE_NAMES.dictRules]);

  if (dictRaw) {
    try {
      const parsed = readJsonArrayStrict(dictRaw);

      if (parsed === null) {
        throw new AppError('VALIDATION_FAILED', '词典规则文件不是有效的 JSON 数组');
      }

      const rules = normalizeDictRules(parseDictRulesJson(JSON.stringify(parsed)));

      await saveDictRules(rules, { throwOnError: true });
      result.dictRules = rules.length;
    } catch (error) {
      result.warnings.push(`词典规则恢复失败：${getErrorMessage(error)}`);
    }
  }

  const tagRaw = pickFile(files, [LEGADO_FILE_NAMES.highlightTagRules]);
  const legacyTagRaw = tagRaw ? null : pickFile(files, [LEGACY_HIGHLIGHT_TAG_RULE_FILE_NAME]);
  const tagContent = tagRaw ?? legacyTagRaw;

  if (tagContent) {
    try {
      const parsed = readJsonArrayStrict(tagContent);

      if (parsed === null) {
        throw new AppError(
          'VALIDATION_FAILED',
          tagRaw
            ? '高亮标签规则文件不是有效的 JSON 数组'
            : '备份里的 highlightTagRule.json 不是有效的 JSON 数组',
        );
      }

      if (parsed.length === 0) {
        await saveHighlightTagRules([], { throwOnError: true });
        result.highlightTagRules = 0;
      } else {
        const rules = normalizeHighlightTagRules(parsed);

        if (rules.length > 0) {
          await saveHighlightTagRules(rules, { throwOnError: true });
          result.highlightTagRules = rules.length;
        } else {
          // 文件为非空数组但没有任何可识别的本应用规则，按格式不兼容处理，保留本地规则
          result.warnings.push('备份里的高亮标签规则文件不是本应用格式，已跳过');
        }
      }
    } catch (error) {
      result.warnings.push(`高亮标签规则恢复失败：${getErrorMessage(error)}`);
    }
  }

  const rssSourcesRaw = pickFile(files, [LEGADO_FILE_NAMES.rssSources]);

  if (rssSourcesRaw) {
    try {
      const parsedSources = readJsonArrayStrict(rssSourcesRaw);

      if (parsedSources === null) {
        throw new AppError('VALIDATION_FAILED', '订阅源文件不是有效的 JSON 数组');
      }

      const sources = normalizeRssSources(
        parsedSources.map((item, index) => {
          const record =
            item && typeof item === 'object' && !Array.isArray(item)
              ? (item as Record<string, unknown>)
              : {};

          return { ...record, order: record.customOrder ?? record.order ?? index };
        }),
      );

      await saveRssSources(sources);
      result.rssSources = sources.length;
    } catch (error) {
      result.warnings.push(`订阅源恢复失败：${getErrorMessage(error)}`);
    }
  }

  const rssStarRaw = pickFile(files, [LEGADO_FILE_NAMES.rssStars]);

  if (rssStarRaw) {
    try {
      const parsedStars = readJsonArrayStrict(rssStarRaw);

      if (parsedStars === null) {
        throw new AppError('VALIDATION_FAILED', '文章收藏文件不是有效的 JSON 数组');
      }

      const entries = parseRssStarsJson(rssStarRaw);
      const sources = await loadRssSources();
      const idByUrl = new Map(sources.map((source) => [source.sourceUrl, source.id]));
      const nameByUrl = new Map(sources.map((source) => [source.sourceUrl, source.sourceName]));
      const favorites = entries.map((favorite) => ({
        ...favorite,
        sourceId: idByUrl.get(favorite.sourceId) ?? favorite.sourceId,
        sourceName: nameByUrl.get(favorite.sourceId) ?? favorite.sourceName,
      }));

      await replaceRssFavorites(favorites);
      result.rssFavorites = favorites.length;
    } catch (error) {
      result.warnings.push(`文章收藏恢复失败：${getErrorMessage(error)}`);
    }
  }

  if (readflow) {
    // 自己的备份优先：先写普通设置，再处理带内存缓存的 RSS 数据
    for (const [key, value] of Object.entries(readflow.settings)) {
      if (
        RESTORE_RSS_SETTING_KEYS.has(key) ||
        RESTORE_SEPARATE_RULE_KEYS.has(key) ||
        key === REPLACE_DISABLED_BOOKS_KEY
      ) {
        continue;
      }

      await repositories.settings.set(key, value);
      result.settings += 1;
    }

    const disabledValue = readflow.settings[REPLACE_DISABLED_BOOKS_KEY];

    if (disabledValue !== undefined) {
      if (restoredReplaceRules === null) {
        result.warnings.push('替换规则未恢复，已跳过按书停用映射');
      } else {
        try {
          const remapped = remapReplaceDisabledBooks(
            disabledValue,
            readflow.settings['replace.rules'],
            restoredReplaceRules,
          );

          await repositories.settings.set(REPLACE_DISABLED_BOOKS_KEY, remapped.value);
          result.settings += 1;

          if (remapped.dropped > 0) {
            result.warnings.push(
              `有 ${remapped.dropped} 条按书停用记录引用了不存在的替换规则，已清理`,
            );
          }
        } catch (error) {
          result.warnings.push(`按书停用映射恢复失败：${getErrorMessage(error)}`);
        }
      }
    }

    const rssSourcesValue = rssSourcesRaw ? undefined : readflow.settings['rss.sources'];

    if (rssSourcesValue !== undefined) {
      try {
        const parsedSources = readJsonArrayStrict(rssSourcesValue);

        if (parsedSources === null) {
          throw new AppError('VALIDATION_FAILED', '订阅源数据不是有效的 JSON 数组');
        }

        const sources = normalizeRssSources(parsedSources);

        await saveRssSources(sources);
        result.rssSources = sources.length;
      } catch (error) {
        result.warnings.push(`订阅源缓存刷新失败：${getErrorMessage(error)}`);
      }
    }

    const favoritesValue = rssStarRaw ? undefined : readflow.settings['rss.favorites'];

    if (favoritesValue !== undefined) {
      try {
        const parsedFavorites = readJsonArrayStrict(favoritesValue);

        if (parsedFavorites === null) {
          throw new AppError('VALIDATION_FAILED', '收藏数据不是有效的 JSON 数组');
        }

        const favorites = mergeFavoriteBodies(
          favoritesValue,
          readflow.settings['rss.favoriteBodies'],
        );

        await replaceRssFavorites(favorites);
        result.rssFavorites = favorites.length;
      } catch (error) {
        result.warnings.push(`收藏缓存刷新失败：${getErrorMessage(error)}`);
      }
    }

    try {
      await restoreHighlights(db, restoredBooks, readflow, replaceHighlights, result);
    } catch (error) {
      result.warnings.push(`划线恢复失败：${getErrorMessage(error)}`);
    }

    try {
      await restoreEditedChapters(db, restoredBooks, readflow, result);
    } catch (error) {
      result.warnings.push(`手动编辑正文恢复失败：${getErrorMessage(error)}`);
    }
  }

  return result;
}
