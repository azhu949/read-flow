import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';

import { toAppError } from '@/utils/errors';
import { runMigrations, type MigrationResult } from './migrations/runner';
import { createExpoSqlDatabase, type SqlDatabase } from './sqlite';

/**
 * 开发期数据库结构版本。
 *
 * 表结构有破坏性变更时递增：会换用新的数据库文件，旧数据不再加载。
 * 发布前需要固定该值并改回逐版本追加的迁移方式，否则用户升级会丢失数据。
 */
const DEV_SCHEMA_VERSION = 4;

export const DATABASE_NAME = `readflow-v${DEV_SCHEMA_VERSION}.db`;

let databasePromise: Promise<SqlDatabase> | null = null;
let lastInitResult: DatabaseInitResult | null = null;

export interface DatabaseInitResult extends MigrationResult {
  databaseName: string;
  tables: string[];
}

export function getDatabase(): Promise<SqlDatabase> {
  if (!databasePromise) {
    databasePromise = SQLite.openDatabaseAsync(DATABASE_NAME).then((db) =>
      createExpoSqlDatabase(db, { supportsExclusiveTransaction: Platform.OS !== 'web' }),
    );
  }

  return databasePromise;
}

export async function listTables(db: SqlDatabase): Promise<string[]> {
  const rows = await db.getAllAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  );

  return rows.map((row) => row.name);
}

/**
 * 初始化数据库并执行迁移。可重复调用，已应用的迁移会被跳过。
 * 页面组件不得直接调用，只能通过 services / hooks 间接使用。
 */
export async function initializeDatabase(): Promise<DatabaseInitResult> {
  try {
    const db = await getDatabase();
    const migrationResult = await runMigrations(db);
    const tables = await listTables(db);

    lastInitResult = {
      ...migrationResult,
      databaseName: DATABASE_NAME,
      tables,
    };

    return lastInitResult;
  } catch (error) {
    throw toAppError(error, 'DATABASE_INIT_FAILED', '数据库初始化失败');
  }
}

export function getLastInitResult(): DatabaseInitResult | null {
  return lastInitResult;
}

export function isDatabaseInitialized(): boolean {
  return lastInitResult !== null;
}

export async function closeDatabase(): Promise<void> {
  if (!databasePromise) {
    return;
  }

  const db = await databasePromise;
  await db.closeAsync();
  databasePromise = null;
  lastInitResult = null;
}
