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
import { SymbolView } from 'expo-symbols';
import type { ComponentProps } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text as NativeText, View } from 'react-native';

import { useAppTheme } from '@/theme';

/** SF Symbols 名称（iOS 原生图标） */
type SymbolName = ComponentProps<typeof Image>['systemName'];

/** 占满父容器宽度时给 frame 的上限，远大于屏宽即可 */
const ITEM_MAX_WIDTH = 10000;

interface SourceActionButtonProps {
  label: string;
  onPress: () => void;
  /**
   * 长按回调。传入后按钮改用 React Native 的 Pressable 渲染：
   * SwiftUI 的 Button 只有 onPress，没有长按手势。
   */
  onLongPress?: () => void;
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
 * 传入 onLongPress 时改用下方同样视觉的 Pressable 实现。
 */
export function SourceActionButton({ onLongPress, ...rest }: SourceActionButtonProps) {
  if (onLongPress) {
    return <LongPressSourceActionButton {...rest} onLongPress={onLongPress} />;
  }

  return <SwiftUIActionButton {...rest} />;
}

function SwiftUIActionButton({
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

/**
 * 支持长按的按钮：React Native 的 Pressable + 系统图标。
 *
 * 视觉与 SwiftUI 版本保持一致（胶囊背景、图标与文字的字号字重、禁用透明度）；
 * Pressable 的长按与单击互斥：按住达到长按阈值后只触发 onLongPress，抬起不再触发 onPress。
 */
function LongPressSourceActionButton({
  label,
  onPress,
  onLongPress,
  symbol,
  variant = 'primary',
  size = 'regular',
  disabled = false,
  busy = false,
  fullWidth = false,
  flex = false,
  accessibilityLabel: labelForAccessibility,
}: SourceActionButtonProps & { onLongPress: () => void }) {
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
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={labelForAccessibility ?? label}
      accessibilityState={{ disabled: inactive, busy: Boolean(busy) }}
      style={[styles.host, fullWidth ? styles.stretch : flex ? styles.flex : null]}
    >
      {({ pressed }) => (
        <View
          style={[
            styles.capsule,
            {
              minHeight: buttonHeight,
              borderRadius: buttonHeight / 2,
              paddingHorizontal: compact ? theme.spacing.md : theme.spacing.lg,
              columnGap: theme.spacing.sm,
              backgroundColor: primary ? theme.colors.accent : theme.colors.fill,
              justifyContent: expand ? 'center' : 'flex-start',
              opacity: disabled ? 0.4 : pressed ? 0.7 : 1,
            },
          ]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={iconColor} />
          ) : symbol ? (
            <SymbolView
              name={symbol as NonNullable<SymbolName>}
              size={compact ? 14 : 17}
              weight="semibold"
              tintColor={iconColor}
            />
          ) : null}

          <NativeText style={[styles.label, { fontSize, color: labelColor }]}>{label}</NativeText>
        </View>
      )}
    </Pressable>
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
  capsule: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  label: {
    fontWeight: '600',
  },
});
