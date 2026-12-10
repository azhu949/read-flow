import { create } from 'zustand';

/**
 * 主题模式状态。system 表示跟随 iOS 系统外观。
 * Phase 1 仅保存在内存中，后续阶段会写入 app_settings 表做持久化。
 */

export type ThemeMode = 'system' | 'light' | 'dark';

export const THEME_MODE_ORDER: readonly ThemeMode[] = ['system', 'light', 'dark'];

export const THEME_MODE_LABELS: Record<ThemeMode, string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
};

export interface ThemeState {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  cycleMode: () => void;
}

export const useThemeStore = create<ThemeState>((set) => ({
  mode: 'system',

  setMode: (mode) => set({ mode }),

  cycleMode: () =>
    set((state) => {
      const index = THEME_MODE_ORDER.indexOf(state.mode);
      const next = THEME_MODE_ORDER[(index + 1) % THEME_MODE_ORDER.length];
      return { mode: next };
    }),
}));
