import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';

import { useThemeStore } from '@/stores/themeStore';
import { createTheme, type AppTheme } from './createTheme';
import type { ColorSchemeName } from './colors';

const AppThemeContext = createContext<AppTheme | null>(null);

interface AppThemeProviderProps {
  children: ReactNode;
}

/**
 * 全局主题 Provider。
 * 主题来源优先级：用户手动选择 > 系统外观。
 */
export function AppThemeProvider({ children }: AppThemeProviderProps) {
  const systemScheme = useColorScheme();
  const mode = useThemeStore((state) => state.mode);

  const scheme: ColorSchemeName =
    mode === 'system' ? (systemScheme === 'dark' ? 'dark' : 'light') : mode;

  const theme = useMemo(() => createTheme(scheme), [scheme]);

  return <AppThemeContext.Provider value={theme}>{children}</AppThemeContext.Provider>;
}

export function useAppTheme(): AppTheme {
  const theme = useContext(AppThemeContext);

  if (!theme) {
    throw new Error('useAppTheme 必须在 AppThemeProvider 内部使用');
  }

  return theme;
}
