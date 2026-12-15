import type { SqlDatabase } from '../sqlite';
import type { Migration } from './types';

/**
 * 修正 chapter_contents.byte_size 的口径。
 *
 * 早期写入使用 JS 的 content.length（UTF-16 码元数，中文约等于字符数），
 * 与现在「UTF-8 字节数」的口径不一致，会让存储统计低估约三倍。
 * 这里按统一口径回填一次已缓存的正文。
 *
 * 这是数据修复而不是表结构变更，因此不递增 client.ts 的 DEV_SCHEMA_VERSION：
 * 递增会换用新的数据库文件，等于丢弃用户已有的书架与正文。
 */

/**
 * 每块处理的行数。
 *
 * 整表放在一个事务里重写会让 WAL 涨到接近表体积，设备存储紧张时写入失败还会卡住启动；
 * 按 rowid 分块、每块单独提交后，WAL 峰值只与单块大小相关。
 */
const CHUNK_SIZE = 200;

const RECOMPUTE_BYTE_SIZE_SQL =
  'UPDATE chapter_contents SET byte_size = LENGTH(CAST(content AS BLOB))';

async function backfillByteSize(db: SqlDatabase): Promise<void> {
  const bounds = await db.getFirstAsync<{ minRowId: number | null; maxRowId: number | null }>(
    'SELECT MIN(rowid) AS minRowId, MAX(rowid) AS maxRowId FROM chapter_contents',
  );

  const minRowId = bounds?.minRowId;
  const maxRowId = bounds?.maxRowId;

  if (typeof minRowId !== 'number' || typeof maxRowId !== 'number') {
    // 空表：没有需要回填的正文
    return;
  }

  for (let lowerBound = minRowId - 1; lowerBound < maxRowId; lowerBound += CHUNK_SIZE) {
    const upperBound = lowerBound + CHUNK_SIZE;

    // 每块单独提交：中断时只丢最后一块；SQL 只依赖 content 重算，重跑结果一致
    await db.withTransactionAsync(async () => {
      await db.runAsync(`${RECOMPUTE_BYTE_SIZE_SQL} WHERE rowid > ? AND rowid <= ?`, [
        lowerBound,
        upperBound,
      ]);
    });
  }
}

export const chapterByteSizeMigration: Migration = {
  version: 2,
  name: 'fix_chapter_byte_size',
  statements: [],
  apply: backfillByteSize,
  bestEffort: true,
};
