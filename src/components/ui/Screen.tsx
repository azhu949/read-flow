import type { PropsWithChildren } from 'react';
import { ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAppTheme } from '@/theme';

interface ScreenProps {
  /** 是否使用纵向滚动容器 */
  scroll?: boolean;
  /** 叠加在内容容器上的自定义样式 */
  contentStyle?: StyleProp<ViewStyle>;
  /** 是否展示顶部安全区留白 */
  topInset?: boolean;
}

/**
 * 页面容器：统一背景色、安全区留白、左右边距与最大内容宽度。
 */
export function Screen({
  children,
  scroll = false,
  contentStyle,
  topInset = true,
}: PropsWithChildren<ScreenProps>) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();

  const paddingTop = topInset ? insets.top + theme.spacing.xs : 0;
  const bodyStyle: StyleProp<ViewStyle> = [
    styles.body,
    { maxWidth: theme.layout.maxContentWidth, paddingHorizontal: theme.layout.screenPadding },
    contentStyle,
  ];

  if (scroll) {
    return (
      <View style={[styles.root, { backgroundColor: theme.colors.background }]}>
        <ScrollView
          contentContainerStyle={[
            styles.scrollContent,
            { paddingTop, paddingBottom: theme.spacing.huge },
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <View style={bodyStyle}>{children}</View>
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.background }]}>
      <View style={[bodyStyle, { flex: 1, paddingTop }]}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  scrollContent: {
    alignItems: 'center',
  },
  body: {
    width: '100%',
    alignSelf: 'center',
  },
});
