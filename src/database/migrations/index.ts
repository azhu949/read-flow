import { initialSchemaMigration } from './001-initial-schema';
import { bookOriginUrlMigration } from './002-book-origin-url';
import type { Migration } from './types';

/**
 * 迁移注册表。新增迁移时按版本号追加到末尾，禁止修改已发布的迁移。
 */
export const MIGRATIONS: readonly Migration[] = [initialSchemaMigration, bookOriginUrlMigration];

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

    if (migration.statements.length === 0) {
      throw new Error(`迁移语句不能为空：${migration.name}`);
    }

    versions.add(migration.version);
  });
}

export type { Migration } from './types';
