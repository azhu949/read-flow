import type { Migration } from './types';

/**
 * 版本 2：在线书籍记录来源详情页地址。
 *
 * 用于加入书架去重，以及后续检查章节更新。
 */
export const bookOriginUrlMigration: Migration = {
  version: 2,
  name: 'add_book_origin_url',
  statements: ['ALTER TABLE books ADD COLUMN origin_url TEXT;'],
};
