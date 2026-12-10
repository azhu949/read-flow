import { coverTones, getColors, type ColorSchemeName, type ThemeColors } from './colors';
import { layout, spacing, type AppLayout } from './spacing';
import { radius } from './radius';
import { typography } from './typography';

export interface AppTheme {
  scheme: ColorSchemeName;
  colors: ThemeColors;
  spacing: typeof spacing;
  layout: AppLayout;
  radius: typeof radius;
  typography: typeof typography;
  coverTones: readonly string[];
}

/**
 * 由配色方案生成一份完整的主题对象。
 * 主题对象不可变，切换主题时整体替换。
 */
export function createTheme(scheme: ColorSchemeName): AppTheme {
  return {
    scheme,
    colors: getColors(scheme),
    spacing,
    layout,
    radius,
    typography,
    coverTones,
  };
}
