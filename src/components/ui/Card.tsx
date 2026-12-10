import type { PropsWithChildren } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useAppTheme } from '@/theme';

interface CardProps {
  style?: StyleProp<ViewStyle>;
  /** 关闭内边距，用于整块列表 */
  padded?: boolean;
}

/**
 * 卡片容器：统一圆角、背景与轻微阴影。
 */
export function Card({ children, style, padded = true }: PropsWithChildren<CardProps>) {
  const theme = useAppTheme();

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface,
          borderRadius: theme.radius.card,
          padding: padded ? theme.layout.cardPadding : 0,
        },
        theme.scheme === 'light' ? styles.shadow : null,
        style,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: 'hidden',
  },
  shadow: {
    shadowColor: '#000000',
    shadowOpacity: 0.05,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
});
