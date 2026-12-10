import type { SqlDatabase } from '../sqlite';
import { createBookRepository } from './booksRepository';
import { createBookSourceRepository } from './bookSourcesRepository';
import { createReadingProgressRepository } from './readingProgressRepository';
import { createSettingsRepository } from './settingsRepository';
import type { Repositories } from './types';

export * from './types';
export * from './mappers';
export { createBookRepository } from './booksRepository';
export { createBookSourceRepository } from './bookSourcesRepository';
export { createSettingsRepository } from './settingsRepository';
export { createReadingProgressRepository } from './readingProgressRepository';

/**
 * 基于同一个数据库连接创建全部仓库实例。
 */
export function createRepositories(db: SqlDatabase): Repositories {
  return {
    books: createBookRepository(db),
    sources: createBookSourceRepository(db),
    settings: createSettingsRepository(db),
    progress: createReadingProgressRepository(db),
  };
}
