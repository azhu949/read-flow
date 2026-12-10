import { create } from 'zustand';

/**
 * 阅读器设置。字段与架构文档中的 ReaderConfig 保持一致，
 * Phase 1 只提供状态与取值约束，Phase 2 起接入阅读器渲染层。
 */

export type ReaderMode = 'scroll' | 'slide' | 'simulation' | 'cover';

export type ReaderThemeKey = 'paper' | 'sepia' | 'night' | 'green';

export const READER_MODE_LABELS: Record<ReaderMode, string> = {
  scroll: '上下滚动',
  slide: '普通翻页',
  simulation: '仿真翻页',
  cover: '覆盖翻页',
};

export const READER_THEME_LABELS: Record<ReaderThemeKey, string> = {
  paper: '纸张',
  sepia: '护眼',
  night: '夜间',
  green: '青绿',
};

export const READER_MODE_ORDER: readonly ReaderMode[] = ['scroll', 'slide', 'simulation', 'cover'];

export const READER_THEME_ORDER: readonly ReaderThemeKey[] = ['paper', 'sepia', 'night', 'green'];

export const FONT_SIZE_RANGE = { min: 12, max: 32 } as const;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export interface ReaderSettingsState {
  mode: ReaderMode;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  paddingHorizontal: number;
  theme: ReaderThemeKey;
  setMode: (mode: ReaderMode) => void;
  setFontSize: (size: number) => void;
  increaseFontSize: () => void;
  decreaseFontSize: () => void;
  setLineHeight: (value: number) => void;
  setTheme: (theme: ReaderThemeKey) => void;
  reset: () => void;
}

const defaultSettings = {
  mode: 'scroll' as ReaderMode,
  fontSize: 18,
  lineHeight: 1.6,
  paragraphSpacing: 0.6,
  paddingHorizontal: 20,
  theme: 'paper' as ReaderThemeKey,
};

export const useReaderSettingsStore = create<ReaderSettingsState>((set) => ({
  ...defaultSettings,

  setMode: (mode) => set({ mode }),

  setFontSize: (fontSize) =>
    set({ fontSize: clamp(Math.round(fontSize), FONT_SIZE_RANGE.min, FONT_SIZE_RANGE.max) }),

  increaseFontSize: () =>
    set((state) => ({
      fontSize: clamp(state.fontSize + 1, FONT_SIZE_RANGE.min, FONT_SIZE_RANGE.max),
    })),

  decreaseFontSize: () =>
    set((state) => ({
      fontSize: clamp(state.fontSize - 1, FONT_SIZE_RANGE.min, FONT_SIZE_RANGE.max),
    })),

  setLineHeight: (lineHeight) => set({ lineHeight: clamp(lineHeight, 1, 2.4) }),

  setTheme: (theme) => set({ theme }),

  reset: () => set({ ...defaultSettings }),
}));
