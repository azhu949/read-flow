import type { LucideIcon } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/theme';
import { AppText } from './AppText';

export type ButtonVariant = 'primary' | 'secondary' | 'plain';

interface AppButtonProps {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  icon?: LucideIcon;
  disabled?: boolean;
}

export function AppButton({
  label,
  onPress,
  variant = 'primary',
  icon,
  disabled = false,
}: AppButtonProps) {
  const theme = useAppTheme();
  const Icon = icon;

  const backgroundColor =
    variant === 'primary'
      ? theme.colors.accent
      : variant === 'secondary'
        ? theme.colors.fill
        : 'transparent';

  const labelColor =
    variant === 'primary' ? 'onAccent' : variant === 'secondary' ? 'label' : 'accent';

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
          opacity: disabled ? 0.4 : pressed ? 0.75 : 1,
        },
      ]}
    >
      {Icon ? (
        <View style={{ marginRight: theme.spacing.sm }}>
          <Icon
            size={18}
            strokeWidth={2.2}
            color={variant === 'primary' ? theme.colors.onAccent : theme.colors.accent}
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
