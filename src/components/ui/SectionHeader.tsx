import { Pressable, StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/theme';
import { AppText } from './AppText';

interface SectionHeaderProps {
  title: string;
  /** 右侧操作文案，例如「查看全部」 */
  actionLabel?: string;
  onActionPress?: () => void;
}

export function SectionHeader({ title, actionLabel, onActionPress }: SectionHeaderProps) {
  const theme = useAppTheme();

  return (
    <View style={[styles.container, { marginBottom: theme.spacing.md }]}>
      <AppText variant="title3" numberOfLines={1} style={styles.title}>
        {title}
      </AppText>

      {actionLabel && onActionPress ? (
        <Pressable
          onPress={onActionPress}
          hitSlop={theme.spacing.sm}
          style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
        >
          <AppText variant="subheadline" color="accent">
            {actionLabel}
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    flex: 1,
  },
});
