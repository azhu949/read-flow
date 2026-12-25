import { createRepositories, getDatabase } from '@/database';
import type { BookSource } from '@/domain';

/**
 * 书源失效等级与自动禁用策略。
 *
 * 连续失败次数与自动停用标记存 app_settings（`source.health`），
 * 不新增表、不改数据库版本；最近一次错误仍写 book_sources 的
 * last_error / last_error_at（见 bookSources.recordSourceError）。
 *
 * 失效等级：
 * - healthy：没有最近错误
 * - warning：有最近错误，连续失败未达到阈值
 * - failed：连续失败达到阈值，或曾因连续失败被自动停用
 *
 * 自动禁用：书源启用中且连续失败达到 SOURCE_HEALTH_AUTO_DISABLE_THRESHOLD 次时，
 * 自动关闭 enabled 并保留错误信息与自动停用标记；不会创建、重命名或移动任何书源分组，
 * 因此用户自建的「失效」分组及其它分组始终保持不变。用户手动重新启用或删除书源时
 * 清除该记录。成功一次（测源或调试通过）会清空最近错误并把连续失败次数归零。
 */

export type SourceHealthLevel = 'healthy' | 'warning' | 'failed';

export interface SourceHealthRecord {
  consecutiveFailures: number;
  lastFailureAt: number | null;
  autoDisabled: boolean;
}

export type SourceHealthMap = Record<string, SourceHealthRecord>;

/** 连续失败达到该次数时自动停用书源 */
export const SOURCE_HEALTH_AUTO_DISABLE_THRESHOLD = 3;

export const SOURCE_HEALTH_SETTINGS_KEY = 'source.health';

const MAX_CONSECUTIVE_FAILURES = 999;

/** 健康记录只需要 app_settings 的读写能力，事务内的 settings 仓库也满足该接口 */
export interface SourceHealthSettingsStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

function clampFailures(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }

  return Math.min(MAX_CONSECUTIVE_FAILURES, Math.floor(value));
}

/**
 * 规范化单条健康记录。
 *
 * 既没有连续失败也没有自动停用标记的记录视为无效（返回 null），
 * 避免成功后仍残留无意义的条目。
 */
function normalizeRecord(value: unknown): SourceHealthRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const lastFailureAt = record.lastFailureAt;
  const normalized: SourceHealthRecord = {
    consecutiveFailures: clampFailures(record.consecutiveFailures),
    lastFailureAt:
      typeof lastFailureAt === 'number' && Number.isFinite(lastFailureAt) && lastFailureAt > 0
        ? lastFailureAt
        : null,
    autoDisabled: record.autoDisabled === true,
  };

  if (normalized.consecutiveFailures === 0 && !normalized.autoDisabled) {
    return null;
  }

  return normalized;
}

function parseSourceHealth(raw: string | null): SourceHealthMap {
  if (!raw) {
    return {};
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }

  const map: SourceHealthMap = {};

  Object.entries(parsed as Record<string, unknown>).forEach(([sourceId, value]) => {
    if (!sourceId) {
      return;
    }

    const record = normalizeRecord(value);

    if (record) {
      map[sourceId] = record;
    }
  });

  return map;
}

async function persistSourceHealth(
  settings: SourceHealthSettingsStore,
  map: SourceHealthMap,
): Promise<void> {
  if (Object.keys(map).length === 0) {
    await settings.remove(SOURCE_HEALTH_SETTINGS_KEY);
    return;
  }

  await settings.set(SOURCE_HEALTH_SETTINGS_KEY, JSON.stringify(map));
}

/** 在已持有 settings 仓库的调用方（事务或写队列）里读取健康记录 */
export async function readSourceHealth(
  settings: SourceHealthSettingsStore,
): Promise<SourceHealthMap> {
  return parseSourceHealth(await settings.get(SOURCE_HEALTH_SETTINGS_KEY));
}

/** 供界面读取全部书源的健康记录；读取失败按无记录处理 */
export async function loadSourceHealth(): Promise<SourceHealthMap> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);

    return await readSourceHealth(repositories.settings);
  } catch {
    return {};
  }
}

/**
 * 更新单个书源的健康记录。
 *
 * update 返回 null 表示删除记录；规范化后没有实际内容的记录同样会被删除。
 */
export async function updateSourceHealth(
  settings: SourceHealthSettingsStore,
  sourceId: string,
  update: (previous: SourceHealthRecord | undefined) => SourceHealthRecord | null,
): Promise<void> {
  const map = await readSourceHealth(settings);
  const next = normalizeRecord(update(map[sourceId]));

  if (next === null) {
    if (map[sourceId] !== undefined) {
      delete map[sourceId];
      await persistSourceHealth(settings, map);
    }

    return;
  }

  map[sourceId] = next;
  await persistSourceHealth(settings, map);
}

/** 清除指定书源的健康记录，用于用户手动重新启用或删除书源 */
export async function clearSourceHealth(
  settings: SourceHealthSettingsStore,
  sourceIds: readonly string[],
): Promise<void> {
  if (sourceIds.length === 0) {
    return;
  }

  const map = await readSourceHealth(settings);
  let changed = false;

  sourceIds.forEach((sourceId) => {
    if (map[sourceId] !== undefined) {
      delete map[sourceId];
      changed = true;
    }
  });

  if (changed) {
    await persistSourceHealth(settings, map);
  }
}

/** 按最近错误与连续失败次数计算失效等级 */
export function getSourceHealthLevel(
  source: Pick<BookSource, 'lastError'>,
  health: SourceHealthRecord | undefined,
): SourceHealthLevel {
  if (
    health?.autoDisabled ||
    (health?.consecutiveFailures ?? 0) >= SOURCE_HEALTH_AUTO_DISABLE_THRESHOLD
  ) {
    return 'failed';
  }

  if (!source.lastError) {
    return 'healthy';
  }

  return 'warning';
}

export function describeSourceHealthLevel(level: SourceHealthLevel): string {
  if (level === 'failed') {
    return '失效';
  }

  if (level === 'warning') {
    return '异常';
  }

  return '正常';
}
