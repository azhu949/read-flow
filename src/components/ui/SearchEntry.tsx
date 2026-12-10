import { Search } from 'lucide-react-native';
import { Pressable, StyleSheet } from 'react-native';

import { useAppTheme } from '@/theme';
import { AppText } from './AppText';

interface SearchEntryProps {
  placeholder: string;
  onPress: () => void;
}

/**
 * 搜索入口（只负责跳转），视觉上模拟 iOS 搜索框。
 */
export function SearchEntry({ placeholder, onPress }: SearchEntryProps) {
  const theme = useAppTheme();

  return (
    <Pressable
      accessibilityRole="search"
      accessibilityLabel={placeholder}
      onPress={onPress}
      style={({ pressed }) => [
        styles.container,
        {
          backgroundColor: theme.colors.fill,
          borderRadius: theme.radius.sm,
          paddingHorizontal: theme.spacing.md,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <Search size={18} color={theme.colors.tertiaryLabel} strokeWidth={2} />
      <AppText variant="callout" color="tertiaryLabel" numberOfLines={1} style={styles.placeholder}>
        {placeholder}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 38,
    gap: 6,
  },
  placeholder: {
    flex: 1,
  },
});
