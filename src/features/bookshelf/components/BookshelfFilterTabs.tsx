import { Pressable, ScrollView, StyleSheet } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { useAppTheme } from '@/theme';

/** 标签高度，按 iOS 胶囊筛选标签取值 */
const TAB_HEIGHT = 34;

export interface BookshelfFilterTab {
  key: string;
  label: string;
  selected: boolean;
}

interface BookshelfFilterTabsProps {
  tabs: readonly BookshelfFilterTab[];
  onSelect: (key: string) => void;
}

/**
 * 书架顶部的横向胶囊标签：选中项填充强调色，其余为浅灰填充。
 * 横向滚动区域贴到页面两侧边缘，首尾再按页面边距留白。
 */
export function BookshelfFilterTabs({ tabs, onSelect }: BookshelfFilterTabsProps) {
  const theme = useAppTheme();

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -theme.layout.screenPadding }}
      contentContainerStyle={[
        styles.content,
        { gap: theme.spacing.sm, paddingHorizontal: theme.layout.screenPadding },
      ]}
    >
      {tabs.map((tab) => (
        <Pressable
          key={tab.key}
          onPress={() => onSelect(tab.key)}
          accessibilityRole="button"
          accessibilityState={{ selected: tab.selected }}
          style={({ pressed }) => [
            styles.tab,
            {
              paddingHorizontal: theme.spacing.lg,
              borderRadius: theme.radius.pill,
              backgroundColor: tab.selected ? theme.colors.accent : theme.colors.fill,
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          <AppText
            variant="subheadline"
            color={tab.selected ? 'onAccent' : 'label'}
            style={styles.label}
          >
            {tab.label}
          </AppText>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    alignItems: 'center',
  },
  tab: {
    height: TAB_HEIGHT,
    justifyContent: 'center',
  },
  label: {
    fontWeight: '500',
  },
});
