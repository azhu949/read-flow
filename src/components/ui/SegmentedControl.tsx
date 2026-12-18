import { Host, Picker, Text } from '@expo/ui/swift-ui';
import { font, frame, pickerStyle, tag } from '@expo/ui/swift-ui/modifiers';
import { StyleSheet } from 'react-native';

import { useAppTheme } from '@/theme';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedControlProps<T extends string> {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
}

/**
 * iOS 分段控件。
 *
 * 使用 SwiftUI 原生 Picker 的 segmented 样式，交互与外观跟随系统。
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
}: SegmentedControlProps<T>) {
  const theme = useAppTheme();

  return (
    <Host
      matchContents={{ vertical: true }}
      colorScheme={theme.scheme}
      seedColor={theme.colors.accent}
      style={styles.host}
    >
      <Picker
        selection={value}
        onSelectionChange={(selection) => {
          if (typeof selection === 'string' && selection !== value) {
            onChange(selection as T);
          }
        }}
        modifiers={[pickerStyle('segmented'), frame({ maxWidth: Infinity })]}
      >
        {options.map((option) => (
          <Text key={option.value} modifiers={[tag(option.value), font({ textStyle: 'footnote' })]}>
            {option.label}
          </Text>
        ))}
      </Picker>
    </Host>
  );
}

const styles = StyleSheet.create({
  host: {
    width: '100%',
  },
});
