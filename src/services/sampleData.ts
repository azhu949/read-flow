import { createRepositories, getDatabase } from '@/database';

/**
 * 清理早期开发态写入的示例数据。
 *
 * 示例书籍由已删除的 devSeed 服务写入，id 固定为 sample-book-N，
 * 分组为 sample-group-*。这里按前缀清理书籍及其关联数据，
 * 并通过 app_settings 记录标记，之后启动不再重复查询。
 */

const SAMPLE_BOOK_PREFIX = 'sample-book-';
const SAMPLE_GROUP_PREFIX = 'sample-group-';
const CLEANUP_FLAG_KEY = 'legacy-sample-data-cleaned';

export async function removeLegacySampleData(): Promise<number> {
  const db = await getDatabase();
  const repositories = createRepositories(db);
  const flag = await repositories.settings.get(CLEANUP_FLAG_KEY);

  if (flag === 'done') {
    return 0;
  }

  const bookPattern = `${SAMPLE_BOOK_PREFIX}%`;
  const groupPattern = `${SAMPLE_GROUP_PREFIX}%`;
  const books = await db.getAllAsync<{ id: string }>('SELECT id FROM books WHERE id LIKE ?', [
    bookPattern,
  ]);

  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'DELETE FROM chapter_contents WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id LIKE ?)',
      [bookPattern],
    );
    await db.runAsync('DELETE FROM chapters WHERE book_id LIKE ?', [bookPattern]);
    await db.runAsync('DELETE FROM reading_progress WHERE book_id LIKE ?', [bookPattern]);
    await db.runAsync('DELETE FROM bookmarks WHERE book_id LIKE ?', [bookPattern]);
    await db.runAsync('DELETE FROM reading_history WHERE book_id LIKE ?', [bookPattern]);
    await db.runAsync('DELETE FROM books WHERE id LIKE ?', [bookPattern]);
    await db.runAsync('DELETE FROM book_groups WHERE id LIKE ?', [groupPattern]);
  });

  await repositories.settings.set(CLEANUP_FLAG_KEY, 'done');

  return books.length;
}
