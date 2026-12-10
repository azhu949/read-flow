import * as SQLite from 'expo-sqlite';

import { toAppError } from '@/utils/errors';
import { runMigrations, type MigrationResult } from './migrations/runner';
import { createExpoSqlDatabase, type SqlDatabase } from './sqlite';

export const DATABASE_NAME = 'readflow.db';

let databasePromise: Promise<SqlDatabase> | null = null;
let lastInitResult: DatabaseInitResult | null = null;

export interface DatabaseInitResult extends MigrationResult {
  databaseName: string;
  tables: string[];
}

export function getDatabase(): Promise<SqlDatabase> {
  if (!databasePromise) {
    databasePromise = SQLite.openDatabaseAsync(DATABASE_NAME).then(createExpoSqlDatabase);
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
