import type { Migration } from './types';

/** 历史 img_url 既可能是插图也可能是段评，保留原值，等待标题规则重新识别。 */
export const chapterReviewImgMigration: Migration = {
  version: 15,
  name: 'chapter_review_img',
  statements: [],
  async apply(db) {
    const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(chapters)');
    if (!columns.some((column) => column.name === 'review_img')) {
      await db.execAsync('ALTER TABLE chapters ADD COLUMN review_img TEXT');
    }
  },
};
