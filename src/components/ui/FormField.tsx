import { Host, SecureField, Text, TextField, useNativeState } from '@expo/ui/swift-ui';
import {
  autocorrectionDisabled,
  font,
  foregroundStyle,
  frame,
  keyboardType as keyboardTypeModifier,
  padding,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { useEffect, useRef } from 'react';
import { StyleSheet, View, type TextInputProps } from 'react-native';

import { useAppTheme } from '@/theme';
import { AppText } from './AppText';

type SwiftKeyboardType =
  | 'default'
  | 'email-address'
  | 'numeric'
  | 'phone-pad'
  | 'ascii-capable'
  | 'numbers-and-punctuation'
  | 'url'
  | 'name-phone-pad'
  | 'decimal-pad'
  | 'twitter'
  | 'web-search'
  | 'ascii-capable-number-pad';

type SwiftAutocapitalization = 'never' | 'words' | 'sentences' | 'characters';

function toSwiftKeyboardType(keyboardType: TextInputProps['keyboardType']): SwiftKeyboardType {
  switch (keyboardType) {
    case 'email-address':
      return 'email-address';
    case 'numeric':
    case 'number-pad':
      return 'numeric';
    case 'phone-pad':
      return 'phone-pad';
    case 'url':
      return 'url';
    case 'decimal-pad':
      return 'decimal-pad';
    case 'twitter':
      return 'twitter';
    case 'web-search':
      return 'web-search';
    case 'ascii-capable':
      return 'ascii-capable';
    case 'numbers-and-punctuation':
      return 'numbers-and-punctuation';
    default:
      return 'default';
  }
}

function toSwiftAutocapitalization(
  autoCapitalize: TextInputProps['autoCapitalize'],
): SwiftAutocapitalization {
  switch (autoCapitalize) {
    case 'none':
      return 'never';
    case 'words':
      return 'words';
    case 'characters':
      return 'characters';
    default:
      return 'sentences';
  }
}

interface FormFieldProps {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  hint?: string;
  error?: string | null;
  keyboardType?: TextInputProps['keyboardType'];
  autoCapitalize?: TextInputProps['autoCapitalize'];
  autoCorrect?: boolean;
  multiline?: boolean;
  secureTextEntry?: boolean;
  /** 结束编辑时触发，设置项用它提交取值 */
  onEndEditing?: () => void;
}

/**
 * iOS 风格表单输入项：上方说明文字，下方填充色输入框（SwiftUI 原生 TextField / SecureField）。
 */
export function FormField({
  label,
  value,
  onChangeText,
  placeholder,
  hint,
  error,
  keyboardType = 'default',
  autoCapitalize = 'sentences',
  autoCorrect = false,
  multiline = false,
  secureTextEntry = false,
  onEndEditing,
}: FormFieldProps) {
  const theme = useAppTheme();
  const textState = useNativeState(value);
  /** 最近一次由输入框自己触发的值，回调到父组件后不再回写原生状态 */
  const lastTypedRef = useRef<string | null>(null);
  const wasFocusedRef = useRef(false);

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

  const handleFocusChange = (focused: boolean) => {
    if (wasFocusedRef.current && !focused) {
      onEndEditing?.();
    }

    wasFocusedRef.current = focused;
  };

  const sharedModifiers = [
    font({ size: 16 }),
    foregroundStyle(theme.colors.label),
    keyboardTypeModifier(toSwiftKeyboardType(keyboardType)),
    textInputAutocapitalization(toSwiftAutocapitalization(autoCapitalize)),
    autocorrectionDisabled(!autoCorrect),
    padding({ horizontal: theme.spacing.md, vertical: 10 }),
    frame({
      maxWidth: Infinity,
      ...(multiline ? { minHeight: 96 } : {}),
    }),
  ];

  const placeholderContent = placeholder ? (
    <Text modifiers={[font({ size: 16 }), foregroundStyle(theme.colors.tertiaryLabel)]}>
      {placeholder}
    </Text>
  ) : undefined;

  return (
    <View>
      <AppText variant="footnote" color="secondaryLabel">
        {label}
      </AppText>

      <View
        style={[
          styles.inputWrapper,
          {
            backgroundColor: theme.colors.fill,
            borderColor: theme.colors.danger,
            borderRadius: theme.radius.sm,
            borderWidth: error ? 1 : 0,
            marginTop: theme.spacing.xs,
          },
        ]}
      >
        <Host
          matchContents={{ vertical: true }}
          colorScheme={theme.scheme}
          seedColor={theme.colors.accent}
          style={styles.host}
        >
          {secureTextEntry ? (
            <SecureField
              text={textState}
              placeholder={placeholder}
              onTextChange={handleChange}
              onFocusChange={handleFocusChange}
              modifiers={sharedModifiers}
            >
              {placeholderContent ? (
                <SecureField.Placeholder>{placeholderContent}</SecureField.Placeholder>
              ) : null}
            </SecureField>
          ) : (
            <TextField
              text={textState}
              placeholder={placeholder}
              axis={multiline ? 'vertical' : 'horizontal'}
              onTextChange={handleChange}
              onFocusChange={handleFocusChange}
              modifiers={sharedModifiers}
            >
              {placeholderContent ? (
                <TextField.Placeholder>{placeholderContent}</TextField.Placeholder>
              ) : null}
            </TextField>
          )}
        </Host>
      </View>

      {error ? (
        <AppText variant="caption1" color="danger" style={{ marginTop: theme.spacing.xs }}>
          {error}
        </AppText>
      ) : null}

      {hint ? (
        <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.xs }}>
          {hint}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  inputWrapper: {
    justifyContent: 'center',
    overflow: 'hidden',
  },
  host: {
    width: '100%',
  },
});
