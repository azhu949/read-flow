import { Button, Host, Image } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  disabled as disabledModifier,
  font,
  frame,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';

import { useAppTheme } from '@/theme';

/** SF Symbols 名称（iOS 原生图标） */
export type SourceNavSymbol = NonNullable<ComponentProps<typeof Image>['systemName']>;

interface SourceNavButtonProps {
  symbol: SourceNavSymbol;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}

/**
 * 书源页面顶部导航栏的图标按钮：44pt 可点区域，SwiftUI 原生 Button。
 */
export function SourceNavButton({
  symbol,
  label,
  onPress,
  disabled = false,
}: SourceNavButtonProps) {
  const theme = useAppTheme();

  return (
    <Host matchContents colorScheme={theme.scheme} seedColor={theme.colors.accent}>
      <Button
        onPress={onPress}
        modifiers={[buttonStyle('plain'), disabledModifier(disabled), accessibilityLabel(label)]}
      >
        <Image
          systemName={symbol}
          color={theme.colors.label}
          modifiers={[
            font({ size: 20, weight: 'medium' }),
            frame({ width: 44, height: 44 }),
            contentShape(shapes.circle()),
          ]}
        />
      </Button>
    </Host>
  );
}
