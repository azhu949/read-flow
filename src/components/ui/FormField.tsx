import { StyleSheet, TextInput, View, type TextInputProps } from 'react-native';

import { useAppTheme } from '@/theme';
import { AppText } from './AppText';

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
 * iOS 风格表单输入项：上方说明文字，下方填充色输入框。
 */
export function FormField({
  label,
  value,
  onChangeText,
  placeholder,
  hint,
  error,
  keyboardType,
  autoCapitalize = 'sentences',
  autoCorrect = false,
  multiline = false,
  secureTextEntry = false,
  onEndEditing,
}: FormFieldProps) {
  const theme = useAppTheme();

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
            paddingHorizontal: theme.spacing.md,
          },
        ]}
      >
        <TextInput
          value={value}
          onChangeText={onChangeText}
          onEndEditing={onEndEditing}
          placeholder={placeholder}
          placeholderTextColor={theme.colors.tertiaryLabel}
          keyboardType={keyboardType}
          autoCapitalize={autoCapitalize}
          autoCorrect={autoCorrect}
          multiline={multiline}
          secureTextEntry={secureTextEntry}
          style={[
            styles.input,
            {
              color: theme.colors.label,
              minHeight: multiline ? 96 : 0,
              textAlignVertical: multiline ? 'top' : 'center',
            },
          ]}
        />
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
  },
  input: {
    fontSize: 16,
    paddingVertical: 10,
  },
});
