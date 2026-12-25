/**
 * SQLite 行（snake_case）与领域模型（camelCase）之间的映射。
 */

import {
  normalizeBookmarkStyle,
  normalizeHighlightColor,
  normalizeHighlightStyle,
  normalizeScrollRatio,
  type Book,
  type BookGroup,
  type Bookmark,
  type BookSource,
  type BookSourceGroup,
  type BookWithProgress,
  type ChapterHighlight,
  type ReadingProgress,
  type SourceDebugLog,
} from '@/domain';
import type { SqlParams } from '../sqlite';
import type { BookSourceOption } from './types';

export interface BookRow {
  id: string;
  title: string;
  author: string | null;
  cover_url: string | null;
  intro: string | null;
  source_id: string | null;
  group_id: string | null;
  local_path: string | null;
  origin_url: string | null;
  source_type: number | null;
  kind: string | null;
  toc_url: string | null;
  format: string;
  status: string;
  total_chapters: number;
  latest_chapter_title: string | null;
  new_chapter_count: number;
  word_count: number | null;
  is_favorite: number;
  created_at: number;
  updated_at: number;
  last_read_at: number | null;
}

export interface BookSourceRow {
  id: string;
  name: string;
  url: string;
  group_id: string | null;
  enabled: number;
  enabled_search: number;
  enabled_explore: number;
  weight: number;
  raw_config: string;
  last_error: string | null;
  last_error_at: number | null;
  last_update_time: number | null;
  respond_time: number | null;
  book_source_comment: string | null;
  created_at: number;
  updated_at: number;
}

export interface BookSourceOptionRow {
  id: string;
  name: string;
  url: string;
  enabled: number;
}

export interface BookSourceGroupRow {
  id: string;
  name: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export interface ReadingProgressRow {
  book_id: string;
  chapter_id: string | null;
  chapter_index: number;
  paragraph_index: number;
  character_offset: number;
  percent: number;
  scroll_ratio: number | null;
  updated_at: number;
}

const bookSelectColumns = `
  id, title, author, cover_url, intro, source_id, group_id, local_path, origin_url, source_type,
  kind, toc_url,
  format, status, total_chapters, latest_chapter_title, new_chapter_count, word_count, is_favorite,
  created_at, updated_at, last_read_at
`;

export const BOOK_COLUMNS = bookSelectColumns;

/** 联表查询使用的带别名列，字段名仍与 BookRow 保持一致 */
export const BOOK_COLUMNS_ALIASED = `
  b.id, b.title, b.author, b.cover_url, b.intro, b.source_id, b.group_id, b.local_path,
  b.origin_url, b.source_type, b.kind, b.toc_url, b.format, b.status, b.total_chapters,
  b.latest_chapter_title, b.new_chapter_count, b.word_count, b.is_favorite, b.created_at,
  b.updated_at, b.last_read_at
`;

export interface BookWithProgressRow extends BookRow {
  percent: number | null;
  progress_chapter_index: number | null;
}

export function mapBookRow(row: BookRow): Book {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    coverUrl: row.cover_url,
    intro: row.intro,
    sourceId: row.source_id,
    groupId: row.group_id,
    localPath: row.local_path,
    originUrl: row.origin_url,
    sourceType: row.source_type ?? null,
    kind: row.kind ?? null,
    tocUrl: row.toc_url ?? null,
    format: row.format as Book['format'],
    status: row.status as Book['status'],
    totalChapters: row.total_chapters,
    latestChapterTitle: row.latest_chapter_title,
    newChapterCount: row.new_chapter_count,
    wordCount: row.word_count,
    isFavorite: row.is_favorite === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastReadAt: row.last_read_at,
  };
}

export function mapBookToParams(book: Book): SqlParams {
  return [
    book.id,
    book.title,
    book.author,
    book.coverUrl,
    book.intro,
    book.sourceId,
    book.groupId,
    book.localPath,
    book.originUrl,
    book.sourceType ?? null,
    book.kind ?? null,
    book.tocUrl ?? null,
    book.format,
    book.status,
    book.totalChapters,
    book.latestChapterTitle,
    book.newChapterCount,
    book.wordCount,
    book.isFavorite ? 1 : 0,
    book.createdAt,
    book.updatedAt,
    book.lastReadAt,
  ];
}

export function mapBookWithProgressRow(row: BookWithProgressRow): BookWithProgress {
  return {
    ...mapBookRow(row),
    percent: row.percent ?? 0,
    progressChapterIndex: row.progress_chapter_index ?? 0,
  };
}

export function mapBookSourceRow(row: BookSourceRow): BookSource {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    groupId: row.group_id,
    enabled: row.enabled === 1,
    enabledSearch: row.enabled_search === 1,
    enabledExplore: row.enabled_explore === 1,
    weight: row.weight,
    lastUpdateTime: row.last_update_time ?? null,
    respondTime: row.respond_time ?? null,
    bookSourceComment: row.book_source_comment ?? null,
    rawConfig: row.raw_config,
    lastError: row.last_error,
    lastErrorAt: row.last_error_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapBookSourceOptionRow(row: BookSourceOptionRow): BookSourceOption {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    enabled: row.enabled === 1,
  };
}

export function mapBookSourceToParams(source: BookSource): SqlParams {
  return [
    source.id,
    source.name,
    source.url,
    source.groupId,
    source.enabled ? 1 : 0,
    source.enabledSearch ? 1 : 0,
    source.enabledExplore ? 1 : 0,
    source.weight,
    source.rawConfig,
    source.lastError,
    source.lastErrorAt,
    source.lastUpdateTime ?? null,
    source.respondTime ?? null,
    source.bookSourceComment ?? null,
    source.createdAt,
    source.updatedAt,
  ];
}

export function mapBookSourceGroupRow(row: BookSourceGroupRow): BookSourceGroup {
  return {
    id: row.id,
    name: row.name,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapReadingProgressRow(row: ReadingProgressRow): ReadingProgress {
  return {
    bookId: row.book_id,
    chapterId: row.chapter_id,
    chapterIndex: row.chapter_index,
    paragraphIndex: row.paragraph_index,
    characterOffset: row.character_offset,
    percent: row.percent,
    scrollRatio: normalizeScrollRatio(row.scroll_ratio),
    updatedAt: row.updated_at,
  };
}

export function mapReadingProgressToParams(progress: ReadingProgress): SqlParams {
  return [
    progress.bookId,
    progress.chapterId,
    progress.chapterIndex,
    progress.paragraphIndex,
    progress.characterOffset,
    progress.percent,
    progress.scrollRatio,
    progress.updatedAt,
  ];
}

export interface BookmarkRow {
  id: string;
  book_id: string;
  chapter_id: string | null;
  chapter_index: number;
  paragraph_index: number;
  character_offset: number;
  excerpt: string | null;
  note: string | null;
  style: string | null;
  created_at: number;
}

export function mapBookmarkRow(row: BookmarkRow): Bookmark {
  return {
    id: row.id,
    bookId: row.book_id,
    chapterId: row.chapter_id,
    chapterIndex: row.chapter_index,
    paragraphIndex: row.paragraph_index,
    characterOffset: row.character_offset,
    excerpt: row.excerpt,
    note: row.note,
    style: normalizeBookmarkStyle(row.style),
    createdAt: row.created_at,
  };
}

export function mapBookmarkToParams(bookmark: Bookmark): SqlParams {
  return [
    bookmark.id,
    bookmark.bookId,
    bookmark.chapterId,
    bookmark.chapterIndex,
    bookmark.paragraphIndex,
    bookmark.characterOffset,
    bookmark.excerpt,
    bookmark.note,
    bookmark.style,
    bookmark.createdAt,
  ];
}

export interface ChapterHighlightRow {
  id: string;
  book_id: string;
  chapter_id: string;
  chapter_index: number;
  block_index: number;
  start_offset: number;
  end_offset: number;
  text: string;
  color: string;
  style: string | null;
  note: string | null;
  created_at: number;
  updated_at: number;
}

export function mapChapterHighlightRow(row: ChapterHighlightRow): ChapterHighlight {
  return {
    id: row.id,
    bookId: row.book_id,
    chapterId: row.chapter_id,
    chapterIndex: row.chapter_index,
    blockIndex: row.block_index,
    startOffset: row.start_offset,
    endOffset: row.end_offset,
    text: row.text,
    color: normalizeHighlightColor(row.color),
    style: normalizeHighlightStyle(row.style),
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapChapterHighlightToParams(highlight: ChapterHighlight): SqlParams {
  return [
    highlight.id,
    highlight.bookId,
    highlight.chapterId,
    highlight.chapterIndex,
    highlight.blockIndex,
    highlight.startOffset,
    highlight.endOffset,
    highlight.text,
    highlight.color,
    highlight.style,
    highlight.note,
    highlight.createdAt,
    highlight.updatedAt,
  ];
}

export interface BookGroupRow {
  id: string;
  name: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export function mapBookGroupRow(row: BookGroupRow): BookGroup {
  return {
    id: row.id,
    name: row.name,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapBookGroupToParams(group: BookGroup): SqlParams {
  return [group.id, group.name, group.sortOrder, group.createdAt, group.updatedAt];
}

export interface SourceDebugLogRow {
  id: string;
  source_id: string | null;
  level: string;
  message: string;
  detail: string | null;
  created_at: number;
}

export function mapSourceDebugLogRow(row: SourceDebugLogRow): SourceDebugLog {
  return {
    id: row.id,
    sourceId: row.source_id,
    level: row.level as SourceDebugLog['level'],
    message: row.message,
    detail: row.detail,
    createdAt: row.created_at,
  };
}

export function mapSourceDebugLogToParams(log: SourceDebugLog): SqlParams {
  return [log.id, log.sourceId, log.level, log.message, log.detail, log.createdAt];
}
