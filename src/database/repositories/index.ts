import type { SqlDatabase } from '../sqlite';
import { createBookGroupRepository } from './bookGroupsRepository';
import { createBookmarkRepository } from './bookmarksRepository';
import { createBookRepository } from './booksRepository';
import { createBookSourceRepository } from './bookSourcesRepository';
import { createChapterHighlightRepository } from './chapterHighlightsRepository';
import { createChapterRepository } from './chaptersRepository';
import { createReadingHistoryRepository } from './readingHistoryRepository';
import { createReadingProgressRepository } from './readingProgressRepository';
import { createSettingsRepository } from './settingsRepository';
import { createSourceDebugLogRepository } from './sourceDebugLogsRepository';
import type { Repositories } from './types';

export * from './types';
export * from './mappers';
export { createBookRepository } from './booksRepository';
export { createBookGroupRepository } from './bookGroupsRepository';
export { createBookmarkRepository } from './bookmarksRepository';
export { createBookSourceRepository } from './bookSourcesRepository';
export { createChapterHighlightRepository } from './chapterHighlightsRepository';
export { createChapterRepository } from './chaptersRepository';
export { insertChapter, replaceChaptersInTransaction } from './chaptersRepository';
export { createSettingsRepository } from './settingsRepository';
export { createReadingProgressRepository } from './readingProgressRepository';
export { createReadingHistoryRepository } from './readingHistoryRepository';
export { createSourceDebugLogRepository } from './sourceDebugLogsRepository';

/**
 * 基于同一个数据库连接创建全部仓库实例。
 */
export function createRepositories(db: SqlDatabase): Repositories {
  return {
    books: createBookRepository(db),
    chapters: createChapterRepository(db),
    groups: createBookGroupRepository(db),
    sources: createBookSourceRepository(db),
    settings: createSettingsRepository(db),
    progress: createReadingProgressRepository(db),
    history: createReadingHistoryRepository(db),
    bookmarks: createBookmarkRepository(db),
    highlights: createChapterHighlightRepository(db),
    sourceLogs: createSourceDebugLogRepository(db),
  };
}
