/**
 * 颜色 Token。
 *
 * 取值对齐 iOS 系统语义色（systemGroupedBackground / label / separator 等），
 * 页面与组件只能通过 useAppTheme() 读取，禁止硬编码色值。
 */

export type ColorSchemeName = 'light' | 'dark';

export interface ThemeColors {
  /** 页面基础背景，对应 systemGroupedBackground */
  background: string;
  /** 卡片与内容块背景，对应 secondarySystemGroupedBackground */
  surface: string;
  /** 更高一层的内容块背景 */
  surfaceElevated: string;
  /** 输入框、分段控件轨道等填充色 */
  fill: string;
  /** 分隔线，对应 separator */
  separator: string;
  /** 主文字，对应 label */
  label: string;
  /** 次要文字，对应 secondaryLabel */
  secondaryLabel: string;
  /** 三级文字与占位符，对应 tertiaryLabel */
  tertiaryLabel: string;
  /** 品牌主色，取 Apple Books 书卷橙 */
  accent: string;
  /** 主色的低饱和背景，用于选中态与标记 */
  accentSoft: string;
  /** 主色背景上的文字颜色 */
  onAccent: string;
  /** 进行中、成功状态 */
  success: string;
  /** 警告状态 */
  warning: string;
  /** 危险操作 */
  danger: string;
  /** 底部 Tab 栏背景 */
  tabBar: string;
  /** 弹层蒙层 */
  overlay: string;
  /** 阴影颜色 */
  shadow: string;
}

const lightColors: ThemeColors = {
  background: '#F2F2F7',
  surface: '#FFFFFF',
  surfaceElevated: '#FFFFFF',
  fill: '#ECECF0',
  separator: '#D9D9DE',
  label: '#1C1C1E',
  secondaryLabel: '#6C6C70',
  tertiaryLabel: '#A1A1A6',
  accent: '#E5523B',
  accentSoft: '#FBE7E2',
  onAccent: '#FFFFFF',
  success: '#2E9E5B',
  warning: '#B26A00',
  danger: '#D93A2B',
  tabBar: '#FBFBFD',
  overlay: 'rgba(0, 0, 0, 0.32)',
  shadow: 'rgba(0, 0, 0, 0.08)',
};

const darkColors: ThemeColors = {
  background: '#000000',
  surface: '#1C1C1E',
  surfaceElevated: '#2C2C2E',
  fill: '#2C2C2E',
  separator: '#38383A',
  label: '#F5F5F7',
  secondaryLabel: '#98989F',
  tertiaryLabel: '#6C6C70',
  accent: '#FF7A63',
  accentSoft: '#3A201B',
  onAccent: '#1C1C1E',
  success: '#3DD68C',
  warning: '#FFB340',
  danger: '#FF6961',
  tabBar: '#161618',
  overlay: 'rgba(0, 0, 0, 0.56)',
  shadow: 'rgba(0, 0, 0, 0.45)',
};

export const palettes: Record<ColorSchemeName, ThemeColors> = {
  light: lightColors,
  dark: darkColors,
};

export function getColors(scheme: ColorSchemeName): ThemeColors {
  return palettes[scheme];
}

/**
 * 书籍封面占位配色。没有真实封面时按索引取色，保证书架视觉不单调。
 * 这些色值与浅色/深色主题均保持足够的文字对比度。
 */
export const coverTones: readonly string[] = [
  '#C4553F',
  '#3F6E7A',
  '#4C6B4F',
  '#6B5580',
  '#8A6A3C',
  '#44607A',
];
