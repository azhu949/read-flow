import { createRepositories, getDatabase } from '@/database';
import { invalidateStorageOverview } from '@/services/storage';
import { logger } from '@/utils/logger';

/**
 * 在线书正文缓存容量上限与自动清理。
 *
 * 只统计可重新下载的在线书正文（`books.format = 'online'` 且未手改），
 * 导入书与 RSS 正文不参与。设置存 app_settings 的 `preferences.storage`，
 * 与其它偏好一样随本地备份导出，不新增表也不升数据库版本。
 */

export interface ChapterCacheLimitOption {
  label: string;
  /** 0 表示不限，即关闭自动清理 */
  bytes: number;
}

const MB = 1024 * 1024;

export const CHAPTER_CACHE_LIMIT_OPTIONS: readonly ChapterCacheLimitOption[] = [
  { label: '不限', bytes: 0 },
  { label: '128 MB', bytes: 128 * MB },
  { label: '256 MB', bytes: 256 * MB },
  { label: '512 MB', bytes: 512 * MB },
  { label: '1 GB', bytes: 1024 * MB },
  { label: '2 GB', bytes: 2048 * MB },
  { label: '4 GB', bytes: 4096 * MB },
];

/**
 * 从未保存过设置时的默认上限。
 *
 * 默认「不限」等于没有兜底：图片书每章正文内联解密图后可达数 MB，
 * 不设上限时库体积只增不减。这里给一个对文字书足够宽裕、
 * 对漫画又能及时回收的容量；用户显式选「不限」时仍然尊重该选择。
 */
export const DEFAULT_CHAPTER_CACHE_LIMIT_BYTES = 512 * MB;

const STORAGE_SETTINGS_KEY = 'preferences.storage';
const ALLOWED_LIMIT_BYTES = new Set(CHAPTER_CACHE_LIMIT_OPTIONS.map((option) => option.bytes));

function normalizeChapterCacheLimit(bytes: number): number {
  return ALLOWED_LIMIT_BYTES.has(bytes) ? bytes : DEFAULT_CHAPTER_CACHE_LIMIT_BYTES;
}

/** 读取保存的上限；没有保存过或内容非法时回落到默认值，显式保存的「不限」原样保留 */
function parseChapterCacheLimit(raw: string | null): number {
  if (!raw) {
    return DEFAULT_CHAPTER_CACHE_LIMIT_BYTES;
  }

  try {
    const value: unknown = JSON.parse(raw);

    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return DEFAULT_CHAPTER_CACHE_LIMIT_BYTES;
    }

    const record = value as Record<string, unknown>;

    return typeof record.chapterCacheLimitBytes === 'number'
      ? normalizeChapterCacheLimit(record.chapterCacheLimitBytes)
      : DEFAULT_CHAPTER_CACHE_LIMIT_BYTES;
  } catch {
    return DEFAULT_CHAPTER_CACHE_LIMIT_BYTES;
  }
}

let cachedLimitBytes: number | null = null;
let loadPromise: Promise<number> | null = null;

/** 读取正文缓存上限；读一次后常驻内存，设置页保存时原地更新 */
export async function loadChapterCacheLimit(): Promise<number> {
  if (cachedLimitBytes !== null) {
    return cachedLimitBytes;
  }

  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const db = await getDatabase();
        const repositories = createRepositories(db);
        const limit = parseChapterCacheLimit(await repositories.settings.get(STORAGE_SETTINGS_KEY));
        cachedLimitBytes = limit;

        return limit;
      } catch {
        // 读不到设置时按默认上限处理，与从未保存过保持一致
        return DEFAULT_CHAPTER_CACHE_LIMIT_BYTES;
      } finally {
        loadPromise = null;
      }
    })();
  }

  return loadPromise;
}

/** 保存上限并立即生效；失败时抛出，由设置页提示用户 */
export async function saveChapterCacheLimit(bytes: number): Promise<number> {
  const normalized = normalizeChapterCacheLimit(bytes);
  const db = await getDatabase();
  const repositories = createRepositories(db);

  await repositories.settings.set(
    STORAGE_SETTINGS_KEY,
    JSON.stringify({ chapterCacheLimitBytes: normalized }),
  );
  cachedLimitBytes = normalized;

  return normalized;
}

/** 恢复备份后丢弃内存副本，下次读取重新使用备份里的设置 */
export function clearCachedChapterCacheLimit(): void {
  cachedLimitBytes = null;
  loadPromise = null;
}

let suspensionCount = 0;

/** 整书离线任务期间暂缓自动清理；返回释放函数，重复调用安全 */
export function suspendChapterCacheLimit(): () => void {
  suspensionCount += 1;
  let released = false;

  return () => {
    if (released) {
      return;
    }

    released = true;
    suspensionCount = Math.max(0, suspensionCount - 1);
  };
}

export interface ChapterCacheCleanupResult {
  removedChapters: number;
  freedBytes: number;
}

let enforceQueue: Promise<unknown> = Promise.resolve();

const DELETE_BATCH_SIZE = 200;
const CLEANUP_DEBOUNCE_MS = 1500;

let cleanupTimer: ReturnType<typeof setTimeout> | null = null;
const pendingProtectChapterIds = new Set<string>();

const CLEARABLE_CONTENT_FROM = `chapter_contents cc
  JOIN chapters c ON c.id = cc.chapter_id
  JOIN books b ON b.id = c.book_id`;

/**
 * 检查在线书正文缓存是否超出上限，超出时按 cached_at 最旧删除可清理章节，
 * 直到总量回到上限以内。调用串行执行，失败只记录告警、不影响读写流程。
 *
 * 手改章节、导入书与 RSS 不在清理范围；当前阅读章节（显式传入或最近阅读的
 * 在线书进度章节）会被保留。
 */
export function enforceChapterCacheLimit(
  options: { protectChapterIds?: readonly string[] } = {},
): Promise<ChapterCacheCleanupResult | null> {
  const task = enforceQueue.then(() => runEnforce(options));

  enforceQueue = task.then(
    () => undefined,
    () => undefined,
  );

  return task;
}

/** 后台防抖触发自动清理，合并短时间内的多次写入，不阻塞调用方 */
export function scheduleChapterCacheLimitCleanup(
  options: {
    protectChapterIds?: readonly string[];
  } = {},
): void {
  options.protectChapterIds?.forEach((id) => pendingProtectChapterIds.add(id));

  if (cleanupTimer !== null) {
    clearTimeout(cleanupTimer);
  }

  cleanupTimer = setTimeout(() => {
    cleanupTimer = null;
    const protectChapterIds = Array.from(pendingProtectChapterIds);
    pendingProtectChapterIds.clear();
    void enforceChapterCacheLimit({ protectChapterIds }).catch(() => undefined);
  }, CLEANUP_DEBOUNCE_MS);
}

async function runEnforce(options: {
  protectChapterIds?: readonly string[];
}): Promise<ChapterCacheCleanupResult | null> {
  if (suspensionCount > 0) {
    return null;
  }

  const limitBytes = await loadChapterCacheLimit();

  if (limitBytes <= 0) {
    return null;
  }

  try {
    const db = await getDatabase();
    let removedChapters = 0;
    let freedBytes = 0;

    await db.withExclusiveTransactionAsync(async (tx) => {
      const totalRow = await tx.getFirstAsync<{ bytes: number }>(
        `SELECT COALESCE(SUM(COALESCE(cc.byte_size, 0)), 0) AS bytes
           FROM ${CLEARABLE_CONTENT_FROM}
          WHERE b.format = 'online' AND cc.edited_by_user = 0`,
      );
      const totalBytes = totalRow?.bytes ?? 0;

      if (totalBytes <= limitBytes) {
        return;
      }

      const protectedIds = new Set(options.protectChapterIds ?? []);
      const currentRow = await tx.getFirstAsync<{ chapter_id: string | null }>(
        `SELECT rp.chapter_id AS chapter_id
           FROM reading_progress rp
           JOIN books b ON b.id = rp.book_id
          WHERE b.format = 'online' AND rp.chapter_id IS NOT NULL
          ORDER BY COALESCE(b.last_read_at, 0) DESC, rp.updated_at DESC
          LIMIT 1`,
      );

      if (currentRow?.chapter_id) {
        protectedIds.add(currentRow.chapter_id);
      }

      const candidates = await tx.getAllAsync<{ chapter_id: string; byte_size: number }>(
        `SELECT cc.chapter_id AS chapter_id, COALESCE(cc.byte_size, 0) AS byte_size
           FROM ${CLEARABLE_CONTENT_FROM}
          WHERE b.format = 'online' AND cc.edited_by_user = 0
          ORDER BY cc.cached_at ASC, cc.chapter_id ASC`,
      );

      const excess = totalBytes - limitBytes;
      const selected: string[] = [];
      let selectedBytes = 0;

      for (const candidate of candidates) {
        if (selectedBytes >= excess) {
          break;
        }

        if (protectedIds.has(candidate.chapter_id)) {
          continue;
        }

        selected.push(candidate.chapter_id);
        selectedBytes += candidate.byte_size;
      }

      if (selected.length === 0) {
        return;
      }

      for (let offset = 0; offset < selected.length; offset += DELETE_BATCH_SIZE) {
        const batch = selected.slice(offset, offset + DELETE_BATCH_SIZE);
        const placeholders = batch.map(() => '?').join(', ');

        await tx.runAsync(
          `DELETE FROM chapter_contents WHERE chapter_id IN (${placeholders})`,
          batch,
        );
        await tx.runAsync(`UPDATE chapters SET is_cached = 0 WHERE id IN (${placeholders})`, batch);
      }

      removedChapters = selected.length;
      freedBytes = selectedBytes;
    });

    if (removedChapters === 0) {
      return null;
    }

    invalidateStorageOverview();

    return { removedChapters, freedBytes };
  } catch (error) {
    logger.warn('自动清理正文缓存失败', error);
    return null;
  }
}
