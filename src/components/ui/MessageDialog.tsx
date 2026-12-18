import { BottomSheet, RNHostView } from '@expo/ui';
import { Button, HStack, Host, Image, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  font,
  foregroundStyle,
  frame,
  padding,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAppTheme } from '@/theme';
import { AppText } from './AppText';

interface MessageDialogProps {
  visible: boolean;
  title: string;
  message: string;
  tone?: 'default' | 'danger';
  onClose: () => void;
}

interface DialogButtonProps {
  label: string;
  onPress: () => void;
  variant: 'primary' | 'secondary';
  symbol?: 'checkmark';
}

/** 结果弹框内的原生操作按钮，圆角矩形容器与页面按钮保持一致 */
function DialogButton({ label, onPress, variant, symbol }: DialogButtonProps) {
  const theme = useAppTheme();
  const filled = variant === 'primary';

  return (
    <Host matchContents colorScheme={theme.scheme} seedColor={theme.colors.accent}>
      <Button onPress={onPress} modifiers={[buttonStyle('plain'), accessibilityLabel(label)]}>
        <HStack
          spacing={theme.spacing.sm}
          alignment="center"
          modifiers={[
            padding({ horizontal: theme.spacing.lg, vertical: theme.spacing.md - 2 }),
            background(
              filled ? theme.colors.accent : theme.colors.fill,
              shapes.roundedRectangle({ cornerRadius: theme.radius.sm }),
            ),
            contentShape(shapes.roundedRectangle({ cornerRadius: theme.radius.sm })),
          ]}
        >
          {symbol ? (
            <Image
              systemName={symbol}
              color={filled ? theme.colors.onAccent : theme.colors.label}
              modifiers={[font({ size: 15, weight: 'semibold' })]}
            />
          ) : null}

          <Text
            modifiers={[
              font({ size: theme.typography.button.fontSize, weight: 'semibold' }),
              foregroundStyle(filled ? theme.colors.onAccent : theme.colors.label),
            ]}
          >
            {label}
          </Text>
        </HStack>
      </Button>
    </Host>
  );
}

/**
 * 结果弹框。
 *
 * 书源脚本的提示可能很长，直接摊在页面上既占空间又无法复制，
 * 这里用原生 BottomSheet 承载，内容可选、可一键复制。
 */
export function MessageDialog({
  visible,
  title,
  message,
  tone = 'default',
  onClose,
}: MessageDialogProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await Clipboard.setStringAsync(message);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <BottomSheet
      isPresented={visible}
      onDismiss={onClose}
      containerColor={theme.colors.surface}
      contentPadding={{ top: 16, bottom: 0 }}
    >
      <RNHostView matchContents={{ vertical: true }}>
        <View
          style={{
            backgroundColor: theme.colors.surface,
            padding: theme.layout.cardPadding,
            paddingBottom: insets.bottom + theme.layout.cardPadding,
          }}
        >
          <View style={styles.header}>
            <AppText variant="headline" color={tone === 'danger' ? 'danger' : 'label'}>
              {title}
            </AppText>

            <Host matchContents colorScheme={theme.scheme} seedColor={theme.colors.accent}>
              <Button
                onPress={onClose}
                modifiers={[buttonStyle('plain'), accessibilityLabel('关闭')]}
              >
                <Image
                  systemName="xmark"
                  color={theme.colors.tertiaryLabel}
                  modifiers={[
                    font({ size: 15, weight: 'semibold' }),
                    frame({ width: 36, height: 36 }),
                    contentShape(shapes.circle()),
                  ]}
                />
              </Button>
            </Host>
          </View>

          <ScrollView
            style={{
              marginTop: theme.spacing.md,
              flexShrink: 1,
              maxHeight: Math.min(windowHeight * 0.5, 420),
            }}
            contentContainerStyle={{ paddingBottom: theme.spacing.sm }}
            showsVerticalScrollIndicator
          >
            <AppText selectable variant="footnote" color="secondaryLabel">
              {message || '没有返回内容'}
            </AppText>
          </ScrollView>

          <View style={[styles.actions, { marginTop: theme.spacing.md, gap: theme.spacing.sm }]}>
            <DialogButton
              label={copied ? '已复制' : '复制'}
              variant="secondary"
              symbol={copied ? 'checkmark' : undefined}
              onPress={() => void handleCopy()}
            />
            <DialogButton label="关闭" variant="primary" onPress={onClose} />
          </View>
        </View>
      </RNHostView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
});
