import type { LucideIcon } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/theme';
import { AppText } from './AppText';

export type ButtonVariant = 'primary' | 'secondary' | 'plain' | 'danger';

interface AppButtonProps {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  icon?: LucideIcon;
  disabled?: boolean;
  /** 占满父容器宽度，用于表单主操作与网格按钮 */
  fullWidth?: boolean;
}

export function AppButton({
  label,
  onPress,
  variant = 'primary',
  icon,
  disabled = false,
  fullWidth = false,
}: AppButtonProps) {
  const theme = useAppTheme();
  const Icon = icon;

  const filled = variant === 'primary' || variant === 'danger';

  const backgroundColor = filled
    ? variant === 'danger'
      ? theme.colors.danger
      : theme.colors.accent
    : variant === 'secondary'
      ? theme.colors.fill
      : 'transparent';

  const labelColor = filled ? 'onAccent' : variant === 'secondary' ? 'label' : 'accent';

  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.container,
        {
          backgroundColor,
          borderRadius: theme.radius.sm,
          paddingHorizontal: theme.spacing.lg,
          paddingVertical: variant === 'plain' ? theme.spacing.xs : theme.spacing.md - 2,
          alignSelf: fullWidth ? 'stretch' : 'flex-start',
          opacity: disabled ? 0.4 : pressed ? 0.75 : 1,
        },
      ]}
    >
      {Icon ? (
        <View style={{ marginRight: theme.spacing.sm }}>
          <Icon
            size={18}
            strokeWidth={2.2}
            color={filled ? theme.colors.onAccent : theme.colors.accent}
          />
        </View>
      ) : null}

      <AppText variant="button" color={labelColor}>
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
});
