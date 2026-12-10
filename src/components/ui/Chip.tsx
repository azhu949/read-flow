import { Pressable, StyleSheet } from 'react-native';

import { useAppTheme } from '@/theme';
import { AppText } from './AppText';

interface ChipProps {
  label: string;
  selected?: boolean;
  onPress?: () => void;
}

/**
 * 用于分组、分类、搜索历史的胶囊标签。
 */
export function Chip({ label, selected = false, onPress }: ChipProps) {
  const theme = useAppTheme();

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityState={{ selected }}
      style={({ pressed }) => [
        styles.container,
        {
          backgroundColor: selected ? theme.colors.accentSoft : theme.colors.fill,
          borderRadius: theme.radius.pill,
          paddingHorizontal: theme.spacing.md,
          paddingVertical: theme.spacing.sm - 2,
          opacity: pressed ? 0.65 : 1,
        },
      ]}
    >
      <AppText variant="footnote" color={selected ? 'accent' : 'secondaryLabel'}>
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    alignSelf: 'flex-start',
  },
});
