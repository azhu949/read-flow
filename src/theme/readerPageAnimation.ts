/**
 * 阅读器翻页动画时长设置。
 *
 * 单位为毫秒，0 表示无动画；默认 210ms 与旧版固定时长一致。
 */

export const PAGE_ANIMATION_DURATION_DEFAULT = 210;

export const PAGE_ANIMATION_DURATION_RANGE = { min: 0, max: 600, step: 10 } as const;

/** 规范化动画时长：非法值回退默认，并限制在可调范围内按步进取整 */
export function normalizePageAnimationDuration(value: unknown): number {
  const raw =
    typeof value === 'number' && Number.isFinite(value) ? value : PAGE_ANIMATION_DURATION_DEFAULT;
  const clamped = Math.min(
    PAGE_ANIMATION_DURATION_RANGE.max,
    Math.max(PAGE_ANIMATION_DURATION_RANGE.min, raw),
  );

  return (
    Math.round(clamped / PAGE_ANIMATION_DURATION_RANGE.step) * PAGE_ANIMATION_DURATION_RANGE.step
  );
}
