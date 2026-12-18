import { Button, HStack, Host, Image, ProgressView, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  controlSize,
  disabled as disabledModifier,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  opacity,
  padding,
  progressViewStyle,
  shapes,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';
import { StyleSheet } from 'react-native';

import { useAppTheme } from '@/theme';

type SymbolName = NonNullable<ComponentProps<typeof Image>['systemName']>;

/** 占满父容器宽度时给 frame 的上限，远大于屏宽即可 */
const STRETCH_MAX_WIDTH = 10000;

type TextButtonColor = 'accent' | 'secondary' | 'tertiary' | 'danger' | 'label';
type TextButtonSize = 'footnote' | 'subheadline' | 'body';
type TextButtonWeight = 'regular' | 'medium' | 'semibold';

interface TextButtonProps {
  label: string;
  onPress: () => void;
  symbol?: SymbolName;
  color?: TextButtonColor;
  size?: TextButtonSize;
  weight?: TextButtonWeight;
  disabled?: boolean;
  busy?: boolean;
  /** 卡片底部整行可点的操作行：最小高度 44pt、内容居中、横向铺满 */
  fullWidth?: boolean;
  /** 第二行说明（例如加载失败原因），仅在 fullWidth 时展示在标签下方 */
  detail?: string;
  accessibilityLabel?: string;
}

/**
 * 文字操作按钮（SwiftUI 原生 Button）：用于「取消」「清空」「加载更多」这类
 * 没有填充底色的轻量操作，可带前置图标或加载指示器。
 */
export function TextButton({
  label,
  onPress,
  symbol,
  color = 'accent',
  size = 'subheadline',
  weight = 'regular',
  disabled = false,
  busy = false,
  fullWidth = false,
  detail,
  accessibilityLabel: labelForAccessibility,
}: TextButtonProps) {
  const theme = useAppTheme();
  const labelColor =
    color === 'accent'
      ? theme.colors.accent
      : color === 'secondary'
        ? theme.colors.secondaryLabel
        : color === 'tertiary'
          ? theme.colors.tertiaryLabel
          : color === 'danger'
            ? theme.colors.danger
            : theme.colors.label;
  const fontSize = theme.typography[size].fontSize;
  const inactive = disabled || busy;

  return (
    <Host
      matchContents={fullWidth ? { vertical: true } : true}
      colorScheme={theme.scheme}
      seedColor={theme.colors.accent}
      style={fullWidth ? styles.stretch : styles.inline}
    >
      <Button
        onPress={onPress}
        modifiers={[
          buttonStyle('plain'),
          disabledModifier(inactive),
          ...(disabled ? [opacity(0.4)] : []),
          accessibilityLabel(labelForAccessibility ?? label),
        ]}
      >
        <VStack
          alignment="center"
          spacing={2}
          modifiers={
            fullWidth
              ? [frame({ maxWidth: STRETCH_MAX_WIDTH }), contentShape(shapes.rectangle())]
              : []
          }
        >
          <HStack
            spacing={6}
            alignment="center"
            modifiers={[
              padding(
                fullWidth
                  ? { horizontal: theme.spacing.lg, vertical: theme.spacing.md }
                  : { horizontal: theme.spacing.xs, vertical: theme.spacing.sm },
              ),
              ...(fullWidth ? [frame({ minHeight: 44, maxWidth: STRETCH_MAX_WIDTH })] : []),
              contentShape(shapes.rectangle()),
            ]}
          >
            {busy ? (
              <ProgressView
                modifiers={[progressViewStyle('circular'), controlSize('small'), tint(labelColor)]}
              />
            ) : symbol ? (
              <Image
                systemName={symbol}
                color={labelColor}
                modifiers={[font({ size: fontSize, weight: weight })]}
              />
            ) : null}

            <Text
              modifiers={[
                font({ size: fontSize, weight }),
                foregroundStyle(labelColor),
                lineLimit(1),
              ]}
            >
              {label}
            </Text>
          </HStack>

          {fullWidth && detail ? (
            <Text
              modifiers={[
                font({ size: theme.typography.footnote.fontSize, weight: 'regular' }),
                foregroundStyle(theme.colors.danger),
                lineLimit(1),
                padding({ horizontal: theme.spacing.lg, bottom: theme.spacing.sm }),
              ]}
            >
              {detail}
            </Text>
          ) : null}
        </VStack>
      </Button>
    </Host>
  );
}

const styles = StyleSheet.create({
  inline: {
    alignSelf: 'flex-start',
  },
  stretch: {
    alignSelf: 'stretch',
  },
});
