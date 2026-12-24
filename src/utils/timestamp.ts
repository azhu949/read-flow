/**
 * 书源时间戳的归一与校验。
 *
 * Legado 导出的 lastUpdateTime 可能是 0、负数或秒级时间戳，
 * 这里统一归一为毫秒；无法落到合理区间时返回 null，避免展示成 1970 年。
 */

/** 早于 2000-01-01 的毫秒时间戳视为非法，Legado 书源不会早于该时间 */
const MIN_VALID_EPOCH_MS = Date.UTC(2000, 0, 1);

/** 允许的时钟偏移：晚于当前时间一天视为非法 */
const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;

/** 小于该值的正数按秒级时间戳处理（1e11 毫秒约为 1973-03-03） */
const SECOND_TIMESTAMP_LIMIT = 1e11;

/** 是否为合理的毫秒时间戳：有限数、不早于 2000 年、不晚于当前时间一天 */
function isValidEpochMs(value: number, now: number): boolean {
  return Number.isFinite(value) && value >= MIN_VALID_EPOCH_MS && value <= now + MAX_FUTURE_SKEW_MS;
}

/**
 * 归一 lastUpdateTime 为毫秒时间戳：
 * - 非数字、非有限数、小于等于 0 返回 null
 * - 小于 1e11 的正数按秒级处理，乘以 1000
 * - 归一后不在合理区间返回 null
 *
 * 保留的结果都不小于 2000-01-01 的毫秒值，二次调用不会再乘 1000。
 */
export function normalizeLastUpdateTimeMs(
  value: number | null | undefined,
  now: number = Date.now(),
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }

  const milliseconds =
    value < SECOND_TIMESTAMP_LIMIT ? Math.trunc(value * 1000) : Math.trunc(value);

  return isValidEpochMs(milliseconds, now) ? milliseconds : null;
}

/** Legado 书源 respondTime 默认值：未测源占位（3 分钟） */
const LEGADO_RESPOND_TIME_SENTINEL_MS = 3 * 60 * 1000;

/** 合理响应时间上限（10 分钟）：超过视为异常数据 */
const RESPOND_TIME_MAX_MS = 10 * 60 * 1000;

/**
 * 归一 respondTime 为毫秒响应耗时：
 * - 非数字、非有限数、小于等于 0 返回 null
 * - Legado 未测源默认占位（180000 ms）返回 null
 * - 超过上限返回 null
 */
export function normalizeRespondTime(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }

  const milliseconds = Math.trunc(value);

  if (
    milliseconds <= 0 ||
    milliseconds === LEGADO_RESPOND_TIME_SENTINEL_MS ||
    milliseconds > RESPOND_TIME_MAX_MS
  ) {
    return null;
  }

  return milliseconds;
}
