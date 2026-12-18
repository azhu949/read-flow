import { SymbolView } from 'expo-symbols';
import type { ComponentProps } from 'react';
import { StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { useAppTheme } from '@/theme';

/** SF Symbols 名称（iOS 原生图标） */
type SymbolName = Extract<ComponentProps<typeof SymbolView>['name'], string>;

const SYMBOL_SIZE = 52;

interface SourceEmptyStateProps {
  symbol: SymbolName;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
}

/**
 * 书源页面的空状态与加载失败状态：灰色大图标、标题、说明，
 * 操作按钮使用 SwiftUI 原生胶囊按钮。
 */
export function SourceEmptyState({
  symbol,
  title,
  description,
  actionLabel,
  onAction,
}: SourceEmptyStateProps) {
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

      {description ? (
        <AppText
          variant="subheadline"
          color="secondaryLabel"
          style={[styles.centered, { marginTop: theme.spacing.xs }]}
        >
          {description}
        </AppText>
      ) : null}

      {actionLabel && onAction ? (
        <View style={{ marginTop: theme.spacing.xl }}>
          <SourceActionButton label={actionLabel} onPress={onAction} />
        </View>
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
});
