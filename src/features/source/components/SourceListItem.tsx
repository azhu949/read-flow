import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { useAppTheme } from '@/theme';
import type { PreviewSource } from '@/features/preview/previewData';

interface SourceListItemProps {
  source: PreviewSource;
  showDivider?: boolean;
  onPress?: () => void;
}

export function SourceListItem({ source, showDivider = false, onPress }: SourceListItemProps) {
  const theme = useAppTheme();
  const statusColor = source.enabled ? theme.colors.success : theme.colors.tertiaryLabel;

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${source.name}，${source.enabled ? '已启用' : '已停用'}`}
      style={({ pressed }) => [
        styles.container,
        {
          paddingVertical: theme.spacing.md,
          borderBottomWidth: showDivider ? theme.layout.hairline : 0,
          borderBottomColor: theme.colors.separator,
          opacity: pressed ? 0.65 : 1,
        },
      ]}
    >
      <View style={styles.info}>
        <AppText variant="body" numberOfLines={1} style={styles.name}>
          {source.name}
        </AppText>

        <AppText variant="caption1" color="tertiaryLabel" numberOfLines={1}>
          {source.url} · {source.group}
        </AppText>
      </View>

      <View style={[styles.status, { backgroundColor: theme.colors.fill }]}>
        <View style={[styles.dot, { backgroundColor: statusColor }]} />
        <AppText variant="caption2" color="secondaryLabel">
          {source.enabled ? '已启用' : '已停用'}
        </AppText>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  info: {
    flex: 1,
    gap: 2,
  },
  name: {
    fontWeight: '600',
  },
  status: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    marginLeft: 12,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
});
