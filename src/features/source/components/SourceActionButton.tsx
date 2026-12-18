import { Button, HStack, Host, Image, ProgressView, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  controlSize,
  disabled as disabledModifier,
  font,
  foregroundStyle,
  frame,
  opacity,
  padding,
  progressViewStyle,
  shapes,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';
import { StyleSheet } from 'react-native';

import { useAppTheme } from '@/theme';

/** SF Symbols 名称（iOS 原生图标） */
type SymbolName = ComponentProps<typeof Image>['systemName'];

/** 占满父容器宽度时给 frame 的上限，远大于屏宽即可 */
const ITEM_MAX_WIDTH = 10000;

interface SourceActionButtonProps {
  label: string;
  onPress: () => void;
  symbol?: string;
  variant?: 'primary' | 'secondary';
  /** compact 用于进度条等紧凑位置，默认按 iOS 主操作高度 46 */
  size?: 'regular' | 'compact';
  disabled?: boolean;
  busy?: boolean;
  /** 占满父容器宽度 */
  fullWidth?: boolean;
  /** 在横向排列中平分宽度 */
  flex?: boolean;
  accessibilityLabel?: string;
}

/**
 * 书源相关页面的胶囊操作按钮（SwiftUI 原生 Button）：主操作填充强调色，次操作填充浅灰色。
 */
export function SourceActionButton({
  label,
  onPress,
  symbol,
  variant = 'primary',
  size = 'regular',
  disabled = false,
  busy = false,
  fullWidth = false,
  flex = false,
  accessibilityLabel: labelForAccessibility,
}: SourceActionButtonProps) {
  const theme = useAppTheme();
  const primary = variant === 'primary';
  const compact = size === 'compact';
  const labelColor = primary ? theme.colors.onAccent : theme.colors.label;
  const iconColor = primary ? theme.colors.onAccent : theme.colors.accent;
  const inactive = disabled || busy;
  const expand = fullWidth || flex;
  const fontSize = compact ? theme.typography.footnote.fontSize : theme.typography.button.fontSize;
  const buttonHeight = compact ? 32 : 46;

  return (
    <Host
      matchContents={expand ? { vertical: true } : true}
      colorScheme={theme.scheme}
      seedColor={theme.colors.accent}
      style={[styles.host, fullWidth ? styles.stretch : flex ? styles.flex : null]}
    >
      <Button
        onPress={onPress}
        modifiers={[
          buttonStyle('plain'),
          disabledModifier(inactive),
          accessibilityLabel(labelForAccessibility ?? label),
        ]}
      >
        <HStack
          spacing={theme.spacing.sm}
          modifiers={[
            padding({ horizontal: compact ? theme.spacing.md : theme.spacing.lg }),
            frame({
              minHeight: buttonHeight,
              ...(expand ? { maxWidth: ITEM_MAX_WIDTH } : {}),
            }),
            background(primary ? theme.colors.accent : theme.colors.fill, shapes.capsule()),
            contentShape(shapes.capsule()),
            ...(disabled ? [opacity(0.4)] : []),
          ]}
        >
          {busy ? (
            <ProgressView
              modifiers={[progressViewStyle('circular'), controlSize('small'), tint(iconColor)]}
            />
          ) : symbol ? (
            <Image
              systemName={symbol as SymbolName}
              color={iconColor}
              modifiers={[font({ size: compact ? 14 : 17, weight: 'semibold' })]}
            />
          ) : null}

          <Text
            modifiers={[font({ size: fontSize, weight: 'semibold' }), foregroundStyle(labelColor)]}
          >
            {label}
          </Text>
        </HStack>
      </Button>
    </Host>
  );
}

const styles = StyleSheet.create({
  host: {
    alignSelf: 'flex-start',
  },
  stretch: {
    alignSelf: 'stretch',
  },
  flex: {
    flex: 1,
  },
});
