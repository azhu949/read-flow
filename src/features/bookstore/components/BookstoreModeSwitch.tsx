import { Button, HStack, Host, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  font,
  foregroundStyle,
  frame,
  padding,
  shapes,
} from '@expo/ui/swift-ui/modifiers';

import { useAppTheme } from '@/theme';

export type BookstoreMode = 'search' | 'explore';

interface BookstoreModeSwitchProps {
  mode: BookstoreMode;
  onChange: (mode: BookstoreMode) => void;
}

/**
 * 书城顶部「搜索 / 发现」切换胶囊（SwiftUI 原生 Button）：
 * 当前模式用强调色加粗，另一项为次要文字色，放在玻璃胶囊里。
 */
export function BookstoreModeSwitch({ mode, onChange }: BookstoreModeSwitchProps) {
  const theme = useAppTheme();
  const options: readonly { key: BookstoreMode; label: string }[] = [
    { key: 'search', label: '搜索' },
    { key: 'explore', label: '发现' },
  ];

  return (
    <Host matchContents colorScheme={theme.scheme} seedColor={theme.colors.accent}>
      <HStack
        spacing={theme.spacing.lg}
        alignment="center"
        modifiers={[padding({ horizontal: theme.spacing.lg }), frame({ height: 44 })]}
      >
        {options.map((option) => {
          const selected = mode === option.key;

          return (
            <Button
              key={option.key}
              onPress={() => onChange(option.key)}
              modifiers={[buttonStyle('plain'), accessibilityLabel(option.label)]}
            >
              <Text
                modifiers={[
                  font({
                    size: theme.typography.subheadline.fontSize,
                    weight: selected ? 'semibold' : 'medium',
                  }),
                  foregroundStyle(selected ? theme.colors.accent : theme.colors.secondaryLabel),
                  frame({ minHeight: 44 }),
                  contentShape(shapes.rectangle()),
                ]}
              >
                {option.label}
              </Text>
            </Button>
          );
        })}
      </HStack>
    </Host>
  );
}
