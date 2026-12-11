import { CREATE_TABLE_STATEMENTS } from '../schema/tables';
import type { Migration } from './types';

/**
 * 初始表结构。
 *
 * 开发阶段只保留这一条迁移：表结构以 `schema/tables.ts` 为准，
 * 破坏性调整时递增 `client.ts` 里的 `DEV_SCHEMA_VERSION`，换用新的数据库文件，
 * 不保留历史迁移。发布前需要改回「只追加、不修改」的迁移方式，
 * 否则已经安装的用户升级时会丢失数据。
 */
export const initialSchemaMigration: Migration = {
  version: 1,
  name: 'initial_schema',
  statements: CREATE_TABLE_STATEMENTS,
};
