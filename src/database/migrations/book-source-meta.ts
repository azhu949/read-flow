import type { SqlDatabase } from '../sqlite';
import type { Migration } from './types';
import { normalizeLastUpdateTimeMs, normalizeRespondTime } from '@/utils/timestamp';

/** 书源元数据列：lastUpdateTime / respondTime / bookSourceComment；缺哪列补哪列 */
const BOOK_SOURCE_META_COLUMNS: readonly { name: string; type: string }[] = [
  { name: 'last_update_time', type: 'INTEGER' },
  { name: 'respond_time', type: 'INTEGER' },
  { name: 'book_source_comment', type: 'TEXT' },
];

interface BookSourceMetaRow {
  id: string;
  raw_config: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);

    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed);
    }
  }

  return null;
}

function readOptionalComment(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.trim().length > 0 ? value : null;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  return null;
}

/** 从 raw_config 解析三个元数据字段；不是合法 JSON 对象时返回 null 跳过 */
function parseRawConfigMeta(
  rawConfig: string | null,
): { lastUpdateTime: number | null; respondTime: number | null; comment: string | null } | null {
  if (!rawConfig) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(rawConfig);

    if (!isRecord(parsed)) {
      return null;
    }

    return {
      lastUpdateTime: normalizeLastUpdateTimeMs(readOptionalNumber(parsed.lastUpdateTime)),
      respondTime: normalizeRespondTime(readOptionalNumber(parsed.respondTime)),
      comment: readOptionalComment(parsed.bookSourceComment),
    };
  } catch {
    return null;
  }
}

/**
 * 把 raw_config 里的书源注释、更新时间与响应耗时回填到新列。
 *
 * 升级前的数据只存在 raw_config，列是 NULL；不回填时任一书源首次测源失败会把空列当手写注释
 * 来源并改写 raw_config，导致用户手写注释永久丢失。只补 NULL 列，已有列值保持不变。
 */
async function backfillBookSourceMetaColumns(db: SqlDatabase): Promise<void> {
  const rows = await db.getAllAsync<BookSourceMetaRow>(
    `SELECT id, raw_config FROM book_sources
      WHERE raw_config IS NOT NULL
        AND (last_update_time IS NULL OR respond_time IS NULL OR book_source_comment IS NULL)`,
  );

  if (rows.length === 0) {
    return;
  }

  await db.withTransactionAsync(async () => {
    for (const row of rows) {
      const meta = parseRawConfigMeta(row.raw_config);

      if (!meta) {
        continue;
      }

      if (meta.lastUpdateTime === null && meta.respondTime === null && meta.comment === null) {
        continue;
      }

      await db.runAsync(
        `UPDATE book_sources
            SET last_update_time = COALESCE(last_update_time, ?),
                respond_time = COALESCE(respond_time, ?),
                book_source_comment = COALESCE(book_source_comment, ?)
          WHERE id = ?`,
        [meta.lastUpdateTime, meta.respondTime, meta.comment, row.id],
      );
    }
  });
}

/**
 * 书源元数据字段（缺口 97）。
 *
 * 已有安装升级时保留书源数据，因此追加迁移；新库由 schema/tables.ts 建表时已带这三列，
 * 这里检查列存在后跳过，重复执行幂等。
 */
async function addBookSourceMetaColumns(db: SqlDatabase): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(book_sources)');
  const existing = new Set(columns.map((column) => column.name));

  for (const column of BOOK_SOURCE_META_COLUMNS) {
    if (!existing.has(column.name)) {
      await db.execAsync(`ALTER TABLE book_sources ADD COLUMN ${column.name} ${column.type}`);
    }
  }

  await backfillBookSourceMetaColumns(db);
}

export const bookSourceMetaMigration: Migration = {
  version: 12,
  name: 'book_source_meta',
  statements: [],
  apply: addBookSourceMetaColumns,
};
