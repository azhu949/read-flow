import {
  Button,
  HStack,
  Host,
  Image,
  TextField,
  useNativeState,
  type TextFieldRef,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  autocorrectionDisabled,
  background,
  buttonStyle,
  font,
  foregroundStyle,
  frame,
  onSubmit as onSubmitAction,
  padding,
  shapes,
  submitLabel,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { useEffect, useRef } from 'react';
import { StyleSheet } from 'react-native';

import { useAppTheme } from '@/theme';

/** 输入框高度，与 iOS 系统搜索栏一致 */
const FIELD_HEIGHT = 36;

interface BookstoreSearchFieldProps {
  value: string;
  placeholder: string;
  onChangeText: (value: string) => void;
  onSubmit?: (value: string) => void;
  autoFocus?: boolean;
  accessibilityLabel?: string;
}

/**
 * iOS 风格搜索框：SwiftUI 原生 TextField，填充色圆角底，SF Symbols 放大镜，
 * 有内容时显示系统样式的清除按钮，回车触发提交。
 */
export function BookstoreSearchField({
  value,
  placeholder,
  onChangeText,
  onSubmit,
  autoFocus = false,
  accessibilityLabel: label,
}: BookstoreSearchFieldProps) {
  const theme = useAppTheme();
  const textState = useNativeState(value);
  const fieldRef = useRef<TextFieldRef>(null);
  /** 最近一次由输入框自己触发的值，回调到父组件后不再回写原生状态 */
  const lastTypedRef = useRef<string | null>(null);

  useEffect(() => {
    if (lastTypedRef.current === value) {
      lastTypedRef.current = null;
      return;
    }

    if (textState.value !== value) {
      textState.set(value);
    }
  }, [textState, value]);

  const handleChange = (next: string) => {
    lastTypedRef.current = next;
    onChangeText(next);
  };

  const handleClear = () => {
    lastTypedRef.current = '';
    void fieldRef.current?.clear();
    onChangeText('');
  };

  const handleSubmit = () => {
    onSubmit?.(textState.get());
  };

  return (
    <Host
      matchContents={{ vertical: true }}
      colorScheme={theme.scheme}
      seedColor={theme.colors.accent}
      style={styles.host}
    >
      <HStack
        spacing={6}
        modifiers={[
          padding({ horizontal: theme.spacing.sm }),
          frame({ height: FIELD_HEIGHT }),
          frame({ maxWidth: Infinity }),
          background(theme.colors.fill, shapes.roundedRectangle({ cornerRadius: theme.radius.sm })),
        ]}
      >
        <Image
          systemName="magnifyingglass"
          color={theme.colors.secondaryLabel}
          modifiers={[font({ size: 15, weight: 'medium' })]}
        />

        <TextField
          ref={fieldRef}
          text={textState}
          placeholder={placeholder}
          autoFocus={autoFocus}
          onTextChange={handleChange}
          modifiers={[
            font({ size: theme.typography.body.fontSize }),
            foregroundStyle(theme.colors.label),
            frame({ maxWidth: Infinity }),
            autocorrectionDisabled(),
            textInputAutocapitalization('never'),
            submitLabel('search'),
            onSubmitAction(handleSubmit),
            accessibilityLabel(label ?? placeholder),
          ]}
        />

        {value.length > 0 ? (
          <Button
            onPress={handleClear}
            modifiers={[buttonStyle('plain'), accessibilityLabel('清除输入')]}
          >
            <Image
              systemName="xmark.circle.fill"
              color={theme.colors.tertiaryLabel}
              modifiers={[font({ size: 16 })]}
            />
          </Button>
        ) : null}
      </HStack>
    </Host>
  );
}

const styles = StyleSheet.create({
  host: {
    width: '100%',
  },
});
