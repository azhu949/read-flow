/**
 * 圆角 Token。卡片统一使用 radius.card。
 */

export const radius = {
  xs: 6,
  sm: 10,
  md: 14,
  lg: 18,
  xl: 22,
  sheet: 28,
  card: 18,
  pill: 999,
} as const;

export type RadiusKey = keyof typeof radius;
