import { Button, HStack, Host, ScrollView, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  disabled as disabledModifier,
  font,
  foregroundStyle,
  frame,
  opacity,
  padding,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { useAppTheme } from '@/theme';

/** 标签高度，按 iOS 胶囊筛选标签取值 */
const TAB_HEIGHT = 34;

export interface PillTab {
  key: string;
  label: string;
  selected: boolean;
}

interface PillTabsProps {
  tabs: readonly PillTab[];
  onSelect: (key: string) => void;
  /** 整组禁用：筛选写入与动作脚本执行期间锁定，避免连续点击重复触发 */
  disabled?: boolean;
  /** 横向滚动区域贴到页面两侧边缘，首尾再按页面边距留白 */
  bleed?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * 横向胶囊标签（SwiftUI 原生横向 ScrollView + Button）：
 * 选中项填充强调色，其余为浅灰填充。
 * 书城的发现书源/分类与搜索结果筛选共用。
 */
export function PillTabs({
  tabs,
  onSelect,
  disabled = false,
  bleed = false,
  style,
}: PillTabsProps) {
  const theme = useAppTheme();

  return (
    <Host
      colorScheme={theme.scheme}
      seedColor={theme.colors.accent}
      style={[styles.host, bleed ? { marginHorizontal: -theme.layout.screenPadding } : null, style]}
    >
      <ScrollView axes="horizontal" showsIndicators={false}>
        <HStack
          spacing={theme.spacing.sm}
          alignment="center"
          modifiers={bleed ? [padding({ horizontal: theme.layout.screenPadding })] : undefined}
        >
          {tabs.map((tab) => (
            <Button
              key={tab.key}
              onPress={() => onSelect(tab.key)}
              modifiers={[
                buttonStyle('plain'),
                accessibilityLabel(tab.label),
                ...(disabled ? [disabledModifier(true)] : []),
              ]}
            >
              <Text
                modifiers={[
                  font({
                    size: theme.typography.subheadline.fontSize,
                    weight: 'medium',
                  }),
                  foregroundStyle(tab.selected ? theme.colors.onAccent : theme.colors.label),
                  padding({ horizontal: theme.spacing.lg }),
                  frame({ height: TAB_HEIGHT }),
                  background(
                    tab.selected ? theme.colors.accent : theme.colors.fill,
                    shapes.capsule(),
                  ),
                  contentShape(shapes.capsule()),
                  ...(disabled ? [opacity(0.55)] : []),
                ]}
              >
                {tab.label}
              </Text>
            </Button>
          ))}
        </HStack>
      </ScrollView>
    </Host>
  );
}

const styles = StyleSheet.create({
  host: {
    // 显式高度交由 SwiftUI 横向 ScrollView 填满；不限制宽度会撑出大片空白
    alignSelf: 'stretch',
    height: TAB_HEIGHT,
  },
});
