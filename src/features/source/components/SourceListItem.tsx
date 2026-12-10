import { Pressable, StyleSheet, Switch, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { BookSource } from '@/domain';
import { useAppTheme } from '@/theme';

interface SourceListItemProps {
  source: BookSource;
  groupName: string | null;
  showDivider?: boolean;
  onPress?: () => void;
  onToggle?: (enabled: boolean) => void;
}

function stripScheme(url: string): string {
  return url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
}

/**
 * 书源列表项。左侧显示名称与站点，右侧为启用开关。
 */
export function SourceListItem({
  source,
  groupName,
  showDivider = false,
  onPress,
  onToggle,
}: SourceListItemProps) {
  const theme = useAppTheme();
  const subtitle = `${stripScheme(source.url)} · ${groupName ?? '未分组'}`;

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole={onPress ? 'button' : undefined}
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
          {subtitle}
        </AppText>
      </View>

      <Switch
        value={source.enabled}
        onValueChange={onToggle}
        disabled={!onToggle}
        trackColor={{ false: theme.colors.fill, true: theme.colors.accent }}
        ios_backgroundColor={theme.colors.fill}
        accessibilityLabel={`${source.name} 启用开关`}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  info: {
    flex: 1,
    gap: 2,
  },
  name: {
    fontWeight: '600',
  },
});
