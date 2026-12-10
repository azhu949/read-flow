/**
 * 字体层级 Token，取值参考 iOS Human Interface Guidelines 的 Dynamic Type 体系。
 * 只使用系统字体（SF Pro），不额外引入字体文件。
 */

import type { TextStyle } from 'react-native';

export interface TypographyPreset {
  fontSize: number;
  lineHeight: number;
  fontWeight: TextStyle['fontWeight'];
  letterSpacing: number;
}

export const typography = {
  largeTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700', letterSpacing: 0.37 },
  title1: { fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: 0.36 },
  title2: { fontSize: 22, lineHeight: 28, fontWeight: '600', letterSpacing: 0.35 },
  title3: { fontSize: 20, lineHeight: 25, fontWeight: '600', letterSpacing: 0.38 },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -0.24 },
  body: { fontSize: 17, lineHeight: 24, fontWeight: '400', letterSpacing: -0.24 },
  callout: { fontSize: 16, lineHeight: 21, fontWeight: '400', letterSpacing: -0.32 },
  subheadline: { fontSize: 15, lineHeight: 20, fontWeight: '400', letterSpacing: -0.24 },
  footnote: { fontSize: 13, lineHeight: 18, fontWeight: '400', letterSpacing: -0.08 },
  caption1: { fontSize: 12, lineHeight: 16, fontWeight: '400', letterSpacing: 0 },
  caption2: { fontSize: 11, lineHeight: 13, fontWeight: '400', letterSpacing: 0.07 },
  button: { fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -0.24 },
  tabLabel: { fontSize: 10, lineHeight: 12, fontWeight: '500', letterSpacing: 0 },
} as const satisfies Record<string, TypographyPreset>;

export type TypographyKey = keyof typeof typography;
