/**
 * 第一阶段基础表结构。
 *
 * 约定：
 * - 主键统一为 TEXT（本地 ID 生成器产出）。
 * - 时间统一为毫秒时间戳 INTEGER。
 * - 布尔值统一存 0 / 1。
 * - 所有建表语句使用 IF NOT EXISTS，保证初始化可重复执行。
 * - 预留 extra / raw_config 等字段，避免后续加列时破坏已有数据。
 */

const bookSourceGroups = `
CREATE TABLE IF NOT EXISTS book_source_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);`;

const bookSources = `
CREATE TABLE IF NOT EXISTS book_sources (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  group_id TEXT REFERENCES book_source_groups(id) ON DELETE SET NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  enabled_search INTEGER NOT NULL DEFAULT 1,
  enabled_explore INTEGER NOT NULL DEFAULT 1,
  weight INTEGER NOT NULL DEFAULT 0,
  raw_config TEXT NOT NULL,
  last_error TEXT,
  last_error_at INTEGER,
  last_update_time INTEGER,
  respond_time INTEGER,
  book_source_comment TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);`;

const bookSourceGroupsIndex = `
CREATE INDEX IF NOT EXISTS idx_book_sources_group ON book_sources(group_id);`;

const bookGroups = `
CREATE TABLE IF NOT EXISTS book_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);`;

const books = `
CREATE TABLE IF NOT EXISTS books (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  author TEXT,
  cover_url TEXT,
  intro TEXT,
  source_id TEXT REFERENCES book_sources(id) ON DELETE SET NULL,
  group_id TEXT REFERENCES book_groups(id) ON DELETE SET NULL,
  local_path TEXT,
  origin_url TEXT,
  source_type INTEGER,
  kind TEXT,
  toc_url TEXT,
  format TEXT NOT NULL DEFAULT 'online',
  status TEXT NOT NULL DEFAULT 'unread',
  total_chapters INTEGER NOT NULL DEFAULT 0,
  latest_chapter_title TEXT,
  new_chapter_count INTEGER NOT NULL DEFAULT 0,
  word_count INTEGER,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_read_at INTEGER,
  extra TEXT
);`;

const booksIndexes = `
CREATE INDEX IF NOT EXISTS idx_books_source ON books(source_id);
CREATE INDEX IF NOT EXISTS idx_books_group ON books(group_id);
CREATE INDEX IF NOT EXISTS idx_books_last_read ON books(last_read_at DESC);`;

const chapters = `
CREATE TABLE IF NOT EXISTS chapters (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_index INTEGER NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  img_url TEXT,
  review_img TEXT,
  toc_level INTEGER NOT NULL DEFAULT 0,
  toc_headings TEXT,
  variables TEXT,
  resource_url TEXT,
  start_pos INTEGER,
  end_pos INTEGER,
  lyric TEXT,
  danmaku TEXT,
  volume TEXT,
  chapter_updated_at TEXT,
  is_cached INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(book_id, chapter_index)
);`;

const chaptersIndex = `
CREATE INDEX IF NOT EXISTS idx_chapters_book ON chapters(book_id, chapter_index);`;

const chapterContents = `
CREATE TABLE IF NOT EXISTS chapter_contents (
  chapter_id TEXT PRIMARY KEY NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  byte_size INTEGER,
  cached_at INTEGER NOT NULL,
  edited_by_user INTEGER NOT NULL DEFAULT 0,
  theme_fingerprint TEXT
);`;

const readingProgress = `
CREATE TABLE IF NOT EXISTS reading_progress (
  book_id TEXT PRIMARY KEY NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id TEXT,
  chapter_index INTEGER NOT NULL DEFAULT 0,
  paragraph_index INTEGER NOT NULL DEFAULT 0,
  character_offset INTEGER NOT NULL DEFAULT 0,
  percent REAL NOT NULL DEFAULT 0,
  scroll_ratio REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);`;

const readingHistory = `
CREATE TABLE IF NOT EXISTS reading_history (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id TEXT,
  chapter_title TEXT,
  read_at INTEGER NOT NULL,
  duration_seconds INTEGER NOT NULL DEFAULT 0
);`;

const readingHistoryIndex = `
CREATE INDEX IF NOT EXISTS idx_reading_history_read_at ON reading_history(read_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_reading_history_book ON reading_history(book_id);`;

const bookmarks = `
CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id TEXT,
  chapter_index INTEGER NOT NULL DEFAULT 0,
  paragraph_index INTEGER NOT NULL DEFAULT 0,
  character_offset INTEGER NOT NULL DEFAULT 0,
  excerpt TEXT,
  note TEXT,
  style TEXT NOT NULL DEFAULT 'yellow',
  created_at INTEGER NOT NULL
);`;

const bookmarksIndex = `
CREATE INDEX IF NOT EXISTS idx_bookmarks_book ON bookmarks(book_id, chapter_index);`;

/**
 * 正文划线高亮。
 *
 * 位置以「段落下标 + 段内字符区间」记录，段评与本章说不会进入 para-text，
 * 所以字符偏移只对应正文本身。chapter_id 不做外键：重抓目录替换章节时
 * 不应连带清空读者的划线记录。
 */
const chapterHighlights = `
CREATE TABLE IF NOT EXISTS chapter_highlights (
  id TEXT PRIMARY KEY NOT NULL,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL,
  chapter_index INTEGER NOT NULL DEFAULT 0,
  block_index INTEGER NOT NULL,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  text TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'yellow',
  style TEXT NOT NULL DEFAULT 'background',
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);`;

const chapterHighlightsIndex = `
CREATE INDEX IF NOT EXISTS idx_chapter_highlights_chapter ON chapter_highlights(chapter_id, block_index);
CREATE INDEX IF NOT EXISTS idx_chapter_highlights_book ON chapter_highlights(book_id, chapter_index);`;

const readerSettings = `
CREATE TABLE IF NOT EXISTS reader_settings (
  id TEXT PRIMARY KEY NOT NULL,
  mode TEXT NOT NULL DEFAULT 'scroll',
  font_size REAL NOT NULL DEFAULT 18,
  line_height REAL NOT NULL DEFAULT 1.6,
  paragraph_spacing REAL NOT NULL DEFAULT 0.6,
  padding_horizontal REAL NOT NULL DEFAULT 20,
  padding_vertical REAL NOT NULL DEFAULT 16,
  theme TEXT NOT NULL DEFAULT 'paper',
  updated_at INTEGER NOT NULL
);`;

const appSettings = `
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);`;

const sourceDebugLogs = `
CREATE TABLE IF NOT EXISTS source_debug_logs (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL
);`;

const sourceDebugLogsIndex = `
CREATE INDEX IF NOT EXISTS idx_source_debug_logs_source ON source_debug_logs(source_id, created_at DESC);`;

export const CREATE_TABLE_STATEMENTS: readonly string[] = [
  bookSourceGroups,
  bookSources,
  bookSourceGroupsIndex,
  bookGroups,
  books,
  booksIndexes,
  chapters,
  chaptersIndex,
  chapterContents,
  readingProgress,
  readingHistory,
  readingHistoryIndex,
  bookmarks,
  bookmarksIndex,
  chapterHighlights,
  chapterHighlightsIndex,
  readerSettings,
  appSettings,
  sourceDebugLogs,
  sourceDebugLogsIndex,
];

/** 迁移系统自身的版本表 */
export const SCHEMA_MIGRATIONS_TABLE = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);`;
