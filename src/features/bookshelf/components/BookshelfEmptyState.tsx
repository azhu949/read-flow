import { SymbolView } from 'expo-symbols';
import type { ComponentProps } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { useAppTheme } from '@/theme';

/** SF Symbols 名称（iOS 原生图标） */
type SymbolName = Extract<ComponentProps<typeof SymbolView>['name'], string>;

const SYMBOL_SIZE = 52;
const ACTION_HEIGHT = 36;

interface BookshelfEmptyStateProps {
  symbol: SymbolName;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}

/**
 * 书架的空状态与加载失败状态，版式参照 iOS 的 ContentUnavailableView：
 * 灰色大图标、标题、说明，下面一个胶囊按钮。
 */
export function BookshelfEmptyState({
  symbol,
  title,
  description,
  actionLabel,
  onAction,
}: BookshelfEmptyStateProps) {
  const theme = useAppTheme();

  return (
    <View
      style={[
        styles.container,
        { paddingVertical: theme.spacing.huge, paddingHorizontal: theme.spacing.xl },
      ]}
    >
      <SymbolView name={symbol} size={SYMBOL_SIZE} tintColor={theme.colors.tertiaryLabel} />

      <AppText variant="title3" style={[styles.centered, { marginTop: theme.spacing.lg }]}>
        {title}
      </AppText>

      <AppText
        variant="subheadline"
        color="secondaryLabel"
        style={[styles.centered, { marginTop: theme.spacing.xs }]}
      >
        {description}
      </AppText>

      {actionLabel && onAction ? (
        <Pressable
          onPress={onAction}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.action,
            {
              marginTop: theme.spacing.xl,
              paddingHorizontal: theme.spacing.xl,
              borderRadius: theme.radius.pill,
              backgroundColor: theme.colors.accent,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <AppText variant="subheadline" color="onAccent" style={styles.actionLabel}>
            {actionLabel}
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
  },
  centered: {
    textAlign: 'center',
  },
  action: {
    height: ACTION_HEIGHT,
    justifyContent: 'center',
  },
  actionLabel: {
    fontWeight: '600',
  },
});
