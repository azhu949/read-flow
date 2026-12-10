import { CREATE_TABLE_STATEMENTS } from '../schema/tables';
import type { Migration } from './types';

/**
 * 版本 1：基础表结构。
 */
export const initialSchemaMigration: Migration = {
  version: 1,
  name: 'initial_schema',
  statements: CREATE_TABLE_STATEMENTS,
};
