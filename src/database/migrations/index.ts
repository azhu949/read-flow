import { bookmarkStyleMigration } from './bookmark-style';
import { bookKindTocMigration } from './book-kind-toc';
import { bookSourceMetaMigration } from './book-source-meta';
import { bookSourceTypeMigration } from './book-source-type';
import { chapterByteSizeMigration } from './data-byte-size';
import { chapterContentEditMigration } from './chapter-content-edit';
import { chapterContentThemeMigration } from './chapter-content-theme';
import { chapterExtrasMigration } from './chapter-extras';
import { chapterImgUrlMigration } from './chapter-img-url';
import { chapterResourceFieldsMigration } from './chapter-resource-fields';
import { chapterReviewImgMigration } from './chapter-review-img';
import { chapterTocLevelMigration } from './chapter-toc-level';
import { highlightStyleNoteMigration } from './highlight-style-note';
import { initialSchemaMigration } from './initial-schema';
import { readingHistoryUniqueMigration } from './reading-history-unique';
import { readingScrollRatioMigration } from './reading-scroll-ratio';
import type { Migration } from './types';

/**
 * 迁移注册表。
 *
 * 初始建表包含最新列。已有安装按版本追加迁移，补列前需检查新库是否已包含该列。
 */
export const MIGRATIONS: readonly Migration[] = [
  initialSchemaMigration,
  chapterByteSizeMigration,
  readingHistoryUniqueMigration,
  bookmarkStyleMigration,
  highlightStyleNoteMigration,
  readingScrollRatioMigration,
  chapterContentEditMigration,
  chapterImgUrlMigration,
  chapterExtrasMigration,
  bookSourceTypeMigration,
  chapterResourceFieldsMigration,
  bookSourceMetaMigration,
  bookKindTocMigration,
  chapterContentThemeMigration,
  chapterReviewImgMigration,
  chapterTocLevelMigration,
];

export function getLatestSchemaVersion(migrations: readonly Migration[] = MIGRATIONS): number {
  return migrations.reduce((latest, migration) => Math.max(latest, migration.version), 0);
}

export const LATEST_SCHEMA_VERSION = getLatestSchemaVersion();

/**
 * 校验迁移列表的合法性：版本号必须为正整数、从 1 开始连续、严格递增且不重复。
 */
export function validateMigrations(migrations: readonly Migration[] = MIGRATIONS): void {
  if (migrations.length === 0) {
    throw new Error('迁移列表不能为空');
  }

  const versions = new Set<number>();

  migrations.forEach((migration, index) => {
    if (!Number.isInteger(migration.version) || migration.version <= 0) {
      throw new Error(`迁移版本号必须为正整数：${migration.name}`);
    }

    if (versions.has(migration.version)) {
      throw new Error(`迁移版本号重复：${migration.version}`);
    }

    if (migration.version !== index + 1) {
      throw new Error(`迁移版本号必须从 1 开始连续递增，当前为：${migration.version}`);
    }

    if (migration.name.trim().length === 0) {
      throw new Error(`迁移名称不能为空：${migration.version}`);
    }

    if (migration.statements.length === 0 && !migration.apply) {
      throw new Error(`迁移语句不能为空：${migration.name}`);
    }

    versions.add(migration.version);
  });
}

export type { Migration } from './types';
