import { AppError, toAppError } from '@/utils/errors';
import { logger } from '@/utils/logger';
import type { SqlDatabase } from '../sqlite';
import { SCHEMA_MIGRATIONS_TABLE } from '../schema/tables';
import { MIGRATIONS, getLatestSchemaVersion, validateMigrations, type Migration } from './index';

export interface MigrationResult {
  fromVersion: number;
  toVersion: number;
  appliedVersions: number[];
}

async function applyPragmas(db: SqlDatabase): Promise<void> {
  try {
    await db.execAsync('PRAGMA journal_mode = WAL;');
  } catch (error) {
    logger.warn('设置 WAL 模式失败，将使用默认日志模式', error);
  }

  await db.execAsync('PRAGMA foreign_keys = ON;');
}

export async function getAppliedVersion(db: SqlDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ version: number | null }>(
    'SELECT MAX(version) AS version FROM schema_migrations',
  );
  return row?.version ?? 0;
}

/**
 * 执行所有待应用的迁移。
 *
 * - 可重复执行：已应用的版本会跳过。
 * - 每条迁移在事务中执行，失败会回滚该条迁移。
 * - 数据库版本高于应用支持版本时拒绝启动，避免降级破坏数据。
 */
export async function runMigrations(
  db: SqlDatabase,
  migrations: readonly Migration[] = MIGRATIONS,
): Promise<MigrationResult> {
  validateMigrations(migrations);

  const latestVersion = getLatestSchemaVersion(migrations);

  await applyPragmas(db);
  await db.execAsync(SCHEMA_MIGRATIONS_TABLE);

  const fromVersion = await getAppliedVersion(db);

  if (fromVersion > latestVersion) {
    throw new AppError(
      'DATABASE_MIGRATION_FAILED',
      `数据库版本 ${fromVersion} 高于当前应用支持的版本 ${latestVersion}，请升级应用后再打开`,
    );
  }

  const pending = migrations
    .filter((migration) => migration.version > fromVersion)
    .sort((left, right) => left.version - right.version);

  const appliedVersions: number[] = [];

  for (const migration of pending) {
    try {
      await db.withTransactionAsync(async () => {
        for (const statement of migration.statements) {
          await db.execAsync(statement);
        }

        await db.runAsync(
          'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
          [migration.version, migration.name, Date.now()],
        );
      });

      appliedVersions.push(migration.version);
      logger.info(`数据库迁移已应用：${migration.version} - ${migration.name}`);
    } catch (error) {
      throw toAppError(error, 'DATABASE_MIGRATION_FAILED', `数据库迁移失败：${migration.name}`);
    }
  }

  return { fromVersion, toVersion: latestVersion, appliedVersions };
}
