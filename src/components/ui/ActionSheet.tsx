import { Button, ConfirmationDialog, Host, Spacer } from '@expo/ui/swift-ui';
import { frame } from '@expo/ui/swift-ui/modifiers';
import { StyleSheet } from 'react-native';

import { useAppTheme } from '@/theme';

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
 * iOS 风格底部操作面板：SwiftUI 原生 ConfirmationDialog，用于排序、分组、主题等轻量选择。
 */
export function ActionSheet<T extends string>({
  visible,
  title,
  options,
  onSelect,
  onClose,
}: ActionSheetProps<T>) {
  const theme = useAppTheme();

  return (
    <Host
      matchContents
      colorScheme={theme.scheme}
      seedColor={theme.colors.accent}
      style={styles.host}
    >
      <ConfirmationDialog
        title={title ?? ''}
        isPresented={visible}
        onIsPresentedChange={(presented) => {
          if (!presented) {
            onClose();
          }
        }}
      >
        <ConfirmationDialog.Trigger>
          <Spacer modifiers={[frame({ width: 0, height: 0 })]} />
        </ConfirmationDialog.Trigger>

        <ConfirmationDialog.Actions>
          {options.map((option) => (
            <Button
              key={option.value}
              label={option.label}
              role={option.destructive ? 'destructive' : 'default'}
              onPress={() => {
                onSelect(option.value);
                onClose();
              }}
            />
          ))}
        </ConfirmationDialog.Actions>
      </ConfirmationDialog>
    </Host>
  );
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    width: 0,
    height: 0,
  },
});
