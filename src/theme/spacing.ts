/**
 * 间距 Token，采用 4pt 基准栅格。
 */

export const spacing = {
  none: 0,
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  huge: 44,
} as const;

export type SpacingKey = keyof typeof spacing;

export const layout = {
  /** 页面左右安全留白 */
  screenPadding: spacing.xl,
  /** 卡片内边距 */
  cardPadding: spacing.lg,
  /** 区块之间的间距 */
  sectionGap: spacing.xxl,
  /** 列表项之间的间距 */
  itemGap: spacing.md,
  /** 内容最大宽度，用于 iPad 与横屏 */
  maxContentWidth: 720,
  /** iOS 标准 Tab 栏高度（不含安全区） */
  tabBarHeight: 49,
  /** 1 物理像素分隔线 */
  hairline: 0.5,
  /** 最小可点击尺寸 */
  minTouchTarget: 44,
} as const;

export type AppLayout = typeof layout;
