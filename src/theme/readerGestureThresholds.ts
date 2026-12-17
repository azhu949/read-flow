/**
 * 阅读器横向滑动手势阈值设置。
 *
 * - 位移阈值：松手时横向位移需要超过屏宽的比例（0.18 即 18%）；
 * - 速度阈值：松手时的滑动速度需要超过屏宽/秒（1.3 即每秒 1.3 屏宽）。
 *
 * 两项都只影响分页模式的横向滑动翻页判定。
 */

export const SWIPE_DISTANCE_RATIO_DEFAULT = 0.18;
export const SWIPE_DISTANCE_RATIO_RANGE = { min: 0.05, max: 0.5, step: 0.01 } as const;

export const SWIPE_VELOCITY_DEFAULT = 1.3;
export const SWIPE_VELOCITY_RANGE = { min: 0.2, max: 3, step: 0.1 } as const;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function normalizeSwipeDistanceRatio(value: unknown): number {
  const raw =
    typeof value === 'number' && Number.isFinite(value) ? value : SWIPE_DISTANCE_RATIO_DEFAULT;
  const clamped = clamp(raw, SWIPE_DISTANCE_RATIO_RANGE.min, SWIPE_DISTANCE_RATIO_RANGE.max);

  return Math.round(clamped * 100) / 100;
}

export function normalizeSwipeVelocityThreshold(value: unknown): number {
  const raw = typeof value === 'number' && Number.isFinite(value) ? value : SWIPE_VELOCITY_DEFAULT;
  const clamped = clamp(raw, SWIPE_VELOCITY_RANGE.min, SWIPE_VELOCITY_RANGE.max);

  return Math.round(clamped * 10) / 10;
}
