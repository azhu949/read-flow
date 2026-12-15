import { Check } from 'lucide-react-native';
import { Pressable, StyleSheet, Switch, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { BookSource } from '@/domain';
import { useAppTheme } from '@/theme';

interface SourceListItemProps {
  /** 只用到名称、地址与启用状态，轻量选择列表的书源投影也能直接传入 */
  source: Pick<BookSource, 'id' | 'name' | 'url' | 'enabled'>;
  groupName: string | null;
  showDivider?: boolean;
  onPress?: () => void;
  onToggle?: (enabled: boolean) => void;
  /** 选择模式下显示勾选框并隐藏启用开关 */
  selectable?: boolean;
  selected?: boolean;
}

function stripScheme(url: string): string {
  return url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
}

/**
 * 书源列表项。普通模式右侧为启用开关，选择模式左侧为勾选框。
 */
export function SourceListItem({
  source,
  groupName,
  showDivider = false,
  onPress,
  onToggle,
  selectable = false,
  selected = false,
}: SourceListItemProps) {
  const theme = useAppTheme();
  const subtitle = `${stripScheme(source.url)} · ${groupName ?? '未分组'}`;

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={`${source.name}，${source.enabled ? '已启用' : '已停用'}`}
      accessibilityState={selectable ? { selected } : undefined}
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
      {selectable ? (
        <View
          style={[
            styles.checkbox,
            {
              borderColor: selected ? theme.colors.accent : theme.colors.tertiaryLabel,
              backgroundColor: selected ? theme.colors.accent : 'transparent',
            },
          ]}
        >
          {selected ? <Check size={12} color={theme.colors.onAccent} strokeWidth={3} /> : null}
        </View>
      ) : null}

      <View style={styles.info}>
        <AppText variant="body" numberOfLines={1} style={styles.name}>
          {source.name}
        </AppText>

        <AppText variant="caption1" color="tertiaryLabel" numberOfLines={1}>
          {subtitle}
        </AppText>
      </View>

      {selectable ? null : (
        <Switch
          value={source.enabled}
          onValueChange={onToggle}
          disabled={!onToggle}
          trackColor={{ false: theme.colors.fill, true: theme.colors.accent }}
          ios_backgroundColor={theme.colors.fill}
          accessibilityLabel={`${source.name} 启用开关`}
        />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  info: {
    flex: 1,
    gap: 2,
  },
  name: {
    fontWeight: '600',
  },
});
