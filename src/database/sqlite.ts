/**
 * SQLite 访问抽象。
 *
 * 迁移与仓库只依赖 SqlDatabase 接口，不直接依赖 expo-sqlite，
 * 这样迁移逻辑可以在纯 Node 环境下用内存假实现做单元测试。
 */

import type { SQLiteBindValue, SQLiteDatabase } from 'expo-sqlite';

export type SqlParams = SQLiteBindValue[];

export interface SqlRunResult {
  lastInsertRowId: number;
  changes: number;
}

export interface SqlDatabase {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params?: SqlParams): Promise<SqlRunResult>;
  getFirstAsync<T>(sql: string, params?: SqlParams): Promise<T | null>;
  getAllAsync<T>(sql: string, params?: SqlParams): Promise<T[]>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
  closeAsync(): Promise<void>;
}

export function createExpoSqlDatabase(db: SQLiteDatabase): SqlDatabase {
  return {
    execAsync: (sql) => db.execAsync(sql),

    runAsync: async (sql, params = []) => {
      const result = await db.runAsync(sql, params);
      return { lastInsertRowId: result.lastInsertRowId, changes: result.changes };
    },

    getFirstAsync: <T>(sql: string, params: SqlParams = []) => db.getFirstAsync<T>(sql, params),

    getAllAsync: <T>(sql: string, params: SqlParams = []) => db.getAllAsync<T>(sql, params),

    withTransactionAsync: (task) => db.withTransactionAsync(task),

    closeAsync: () => db.closeAsync(),
  };
}
