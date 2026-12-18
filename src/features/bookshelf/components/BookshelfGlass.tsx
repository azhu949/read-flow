import type { ReactNode } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

import { ReaderGlass } from '@/features/reader/components/ReaderGlass';
import { useAppTheme, withReaderColorAlpha } from '@/theme';

/** 回退毛玻璃上叠一层卡片底色，让 iOS 26 以下的玻璃贴近页面配色 */
const FALLBACK_VEIL_ALPHA = 0.4;

interface BookshelfGlassProps {
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}

/**
 * 书架页的玻璃底板，右上角操作胶囊与批量操作工具栏共用。
 * 复用阅读页的 ReaderGlass：iOS 26 及以上是系统液态玻璃，更早的系统回退为毛玻璃；深浅跟随 App 外观。
 */
export function BookshelfGlass({ style, children }: BookshelfGlassProps) {
  const theme = useAppTheme();

  return (
    <ReaderGlass
      dark={theme.scheme === 'dark'}
      veil={withReaderColorAlpha(theme.colors.surface, FALLBACK_VEIL_ALPHA)}
      borderColor={theme.colors.separator}
      style={style}
    >
      {children}
    </ReaderGlass>
  );
}
