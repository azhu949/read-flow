import type { LucideIcon } from 'lucide-react-native';
import { StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/theme';
import { AppText } from './AppText';
import { AppButton } from './AppButton';

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description?: string;
  actionLabel?: string;
  onActionPress?: () => void;
}

/**
 * 统一空状态。图标 + 标题 + 说明 + 可选操作。
 */
export function EmptyState({
  icon,
  title,
  description,
  actionLabel,
  onActionPress,
}: EmptyStateProps) {
  const theme = useAppTheme();
  const Icon = icon;

  return (
    <View style={[styles.container, { paddingVertical: theme.spacing.huge }]}>
      <View
        style={[
          styles.iconWrapper,
          {
            backgroundColor: theme.colors.fill,
            borderRadius: theme.radius.pill,
            marginBottom: theme.spacing.lg,
          },
        ]}
      >
        <Icon size={26} color={theme.colors.tertiaryLabel} strokeWidth={1.6} />
      </View>

      <AppText variant="headline" style={styles.title}>
        {title}
      </AppText>

      {description ? (
        <AppText
          variant="subheadline"
          color="secondaryLabel"
          style={[styles.description, { marginTop: theme.spacing.xs }]}
        >
          {description}
        </AppText>
      ) : null}

      {actionLabel && onActionPress ? (
        <View style={{ marginTop: theme.spacing.lg }}>
          <AppButton label={actionLabel} variant="secondary" onPress={onActionPress} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  iconWrapper: {
    width: 56,
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    textAlign: 'center',
  },
  description: {
    textAlign: 'center',
    maxWidth: 300,
  },
});
