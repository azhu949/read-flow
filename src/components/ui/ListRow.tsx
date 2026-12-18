import { ChevronRight, type LucideIcon } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/theme';
import { AppText } from './AppText';

interface ListRowProps {
  title: string;
  subtitle?: string;
  icon?: LucideIcon;
  /** 右侧附加文案，例如当前取值 */
  trailing?: string;
  /** 右侧自定义控件，例如开关；传入后不再显示右箭头 */
  accessory?: ReactNode;
  onPress?: () => void;
  destructive?: boolean;
  /** 是否展示底部分隔线，列表最后一项传 false */
  showDivider?: boolean;
}

/**
 * iOS 设置风格的列表行。
 */
export function ListRow({
  title,
  subtitle,
  icon,
  trailing,
  accessory,
  onPress,
  destructive = false,
  showDivider = false,
}: ListRowProps) {
  const theme = useAppTheme();
  const Icon = icon;
  const hasAccessory = accessory !== undefined && accessory !== null;

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      style={({ pressed }) => [
        styles.container,
        {
          // 开关比一行文字高，收窄上下留白，让带开关的行与普通行等高
          paddingVertical: hasAccessory ? theme.spacing.sm : theme.spacing.md,
          paddingHorizontal: theme.layout.cardPadding,
          borderBottomWidth: showDivider ? theme.layout.hairline : 0,
          borderBottomColor: theme.colors.separator,
          opacity: pressed ? 0.55 : 1,
        },
      ]}
    >
      {Icon ? (
        <View style={{ marginRight: theme.spacing.md }}>
          <Icon
            size={20}
            strokeWidth={1.9}
            color={destructive ? theme.colors.danger : theme.colors.accent}
          />
        </View>
      ) : null}

      <View style={styles.textWrapper}>
        <AppText variant="body" color={destructive ? 'danger' : 'label'} numberOfLines={1}>
          {title}
        </AppText>

        {subtitle ? (
          <AppText
            variant="footnote"
            color="secondaryLabel"
            numberOfLines={2}
            style={{ marginTop: 2 }}
          >
            {subtitle}
          </AppText>
        ) : null}
      </View>

      {trailing ? (
        <AppText variant="subheadline" color="secondaryLabel" style={styles.trailing}>
          {trailing}
        </AppText>
      ) : null}

      {hasAccessory ? accessory : null}

      {!hasAccessory && onPress ? (
        <ChevronRight size={18} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  textWrapper: {
    flex: 1,
  },
  trailing: {
    marginRight: 6,
  },
});
