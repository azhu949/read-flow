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

type SymbolName = NonNullable<ComponentProps<typeof Image>['systemName']>;

interface SourceIconButtonProps {
  symbol: SymbolName;
  label: string;
  onPress: () => void;
  tintColor?: string;
  /** 图标字号，默认 17 */
  size?: number;
  weight?: 'regular' | 'medium' | 'semibold' | 'bold';
  /** 点击区域边长，默认 44 */
  boxSize?: number;
  disabled?: boolean;
}

/**
 * 行内或顶部的纯图标按钮：SwiftUI 原生 Button + SF Symbol，默认 44pt 触控区域。
 */
export function SourceIconButton({
  symbol,
  label,
  onPress,
  tintColor,
  size = 17,
  weight = 'medium',
  boxSize = 44,
  disabled = false,
}: SourceIconButtonProps) {
  const theme = useAppTheme();

  return (
    <Host matchContents colorScheme={theme.scheme} seedColor={theme.colors.accent}>
      <Button
        onPress={onPress}
        modifiers={[buttonStyle('plain'), disabledModifier(disabled), accessibilityLabel(label)]}
      >
        <Image
          systemName={symbol}
          color={tintColor ?? theme.colors.label}
          modifiers={[
            font({ size, weight }),
            frame({ width: boxSize, height: boxSize }),
            contentShape(shapes.circle()),
          ]}
        />
      </Button>
    </Host>
  );
}
