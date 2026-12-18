import { Button, HStack, Host, Image, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  font,
  foregroundStyle,
  padding,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';

import { useAppTheme } from '@/theme';

/** SF Symbols 名称（iOS 原生图标） */
type SymbolName = NonNullable<ComponentProps<typeof Image>['systemName']>;

interface SourceChoiceChipProps {
  label: string;
  selected?: boolean;
  onPress: () => void;
  /** 可选的前置图标 */
  symbol?: SymbolName;
  accessibilityLabel?: string;
}

/**
 * 胶囊选择标签（SwiftUI 原生 Button）：选中态填充浅主色并使用主色文字，
 * 用于书源代码选项与书城筛选。
 */
export function SourceChoiceChip({
  label,
  selected = false,
  onPress,
  symbol,
  accessibilityLabel: labelForAccessibility,
}: SourceChoiceChipProps) {
  const theme = useAppTheme();
  const contentColor = selected ? theme.colors.accent : theme.colors.secondaryLabel;

  return (
    <Host matchContents colorScheme={theme.scheme} seedColor={theme.colors.accent}>
      <Button
        onPress={onPress}
        modifiers={[buttonStyle('plain'), accessibilityLabel(labelForAccessibility ?? label)]}
      >
        <HStack
          spacing={4}
          alignment="center"
          modifiers={[
            padding({ horizontal: theme.spacing.md, vertical: theme.spacing.sm - 2 }),
            background(selected ? theme.colors.accentSoft : theme.colors.fill, shapes.capsule()),
            contentShape(shapes.capsule()),
          ]}
        >
          {symbol ? (
            <Image
              systemName={symbol}
              color={contentColor}
              modifiers={[font({ size: 12, weight: 'semibold' })]}
            />
          ) : null}

          <Text
            modifiers={[
              font({
                size: theme.typography.footnote.fontSize,
                weight: selected ? 'semibold' : 'regular',
              }),
              foregroundStyle(contentColor),
            ]}
          >
            {label}
          </Text>
        </HStack>
      </Button>
    </Host>
  );
}
