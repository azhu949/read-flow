import { Check } from 'lucide-react-native';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAppTheme } from '@/theme';
import { AppText } from './AppText';

export interface ActionSheetOption<T extends string = string> {
  value: T;
  label: string;
  destructive?: boolean;
}

interface ActionSheetProps<T extends string> {
  visible: boolean;
  title?: string;
  options: readonly ActionSheetOption<T>[];
  value?: T;
  onSelect: (value: T) => void;
  onClose: () => void;
}

/**
 * iOS 风格底部操作面板，用于排序、分组、主题等轻量选择。
 */
export function ActionSheet<T extends string>({
  visible,
  title,
  options,
  value,
  onSelect,
  onClose,
}: ActionSheetProps<T>) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={[styles.overlay, { backgroundColor: theme.colors.overlay }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="关闭" />

        <View
          style={[
            styles.sheet,
            {
              paddingBottom: insets.bottom + theme.spacing.sm,
              paddingHorizontal: theme.spacing.md,
              gap: theme.spacing.sm,
            },
          ]}
        >
          <View
            style={[
              styles.group,
              {
                backgroundColor: theme.colors.surface,
                borderRadius: theme.radius.xl,
                overflow: 'hidden',
              },
            ]}
          >
            {title ? (
              <View
                style={{ paddingVertical: theme.spacing.md, paddingHorizontal: theme.spacing.lg }}
              >
                <AppText variant="footnote" color="secondaryLabel" style={styles.title}>
                  {title}
                </AppText>
              </View>
            ) : null}

            {options.map((option, index) => {
              const selected = option.value === value;

              return (
                <Pressable
                  key={option.value}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => {
                    onSelect(option.value);
                    onClose();
                  }}
                  style={({ pressed }) => [
                    styles.option,
                    {
                      paddingVertical: theme.spacing.lg,
                      paddingHorizontal: theme.spacing.lg,
                      borderTopWidth: index === 0 && !title ? 0 : theme.layout.hairline,
                      borderTopColor: theme.colors.separator,
                      backgroundColor: pressed ? theme.colors.fill : 'transparent',
                    },
                  ]}
                >
                  <AppText
                    variant="body"
                    color={option.destructive ? 'danger' : 'label'}
                    style={styles.optionLabel}
                  >
                    {option.label}
                  </AppText>

                  {selected ? (
                    <Check size={18} strokeWidth={2.4} color={theme.colors.accent} />
                  ) : null}
                </Pressable>
              );
            })}
          </View>

          <Pressable
            onPress={onClose}
            style={({ pressed }) => [
              styles.cancel,
              {
                backgroundColor: pressed ? theme.colors.fill : theme.colors.surface,
                borderRadius: theme.radius.xl,
              },
            ]}
          >
            <AppText variant="body" color="accent" style={styles.cancelLabel}>
              取消
            </AppText>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
  },
  group: {
    width: '100%',
  },
  title: {
    textAlign: 'center',
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionLabel: {
    textAlign: 'center',
  },
  cancel: {
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelLabel: {
    fontWeight: '600',
  },
});
