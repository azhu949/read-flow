import { useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, TextInput, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import {
  tokenizeRuleText,
  type RuleSyntaxMode,
  type RuleTokenKind,
} from '@/features/source/ruleSyntax';
import { useAppTheme, type AppTheme } from '@/theme';

const CODE_FONT = Platform.select({ ios: 'Menlo', default: 'monospace' }) ?? 'monospace';

interface RuleCodeFieldProps {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  mode: RuleSyntaxMode;
  placeholder?: string;
  hint?: string;
  error?: string | null;
  /** 输入框最小高度，短字段可传较小值 */
  minHeight?: number;
  onEndEditing?: () => void;
}

function tokenColor(kind: RuleTokenKind, colors: AppTheme['colors']): string {
  switch (kind) {
    case 'keyword':
    case 'property':
      return colors.accent;
    case 'template':
    case 'number':
      return colors.warning;
    case 'string':
      return colors.success;
    case 'comment':
      return colors.tertiaryLabel;
    case 'error':
      return colors.danger;
    default:
      return colors.label;
  }
}

/**
 * 带语法高亮的规则输入框。
 *
 * React Native 的 TextInput 不支持局部着色，这里用「透明文字输入框 + 下层彩色文本」
 * 叠加实现：两层共用等宽字体、字号、行高与内边距，输入内容换行时高度同步增长，
 * 关闭输入框内部滚动，避免两层滚动位置不一致。
 */
export function RuleCodeField({
  label,
  value,
  onChangeText,
  mode,
  placeholder,
  hint,
  error,
  minHeight = 64,
  onEndEditing,
}: RuleCodeFieldProps) {
  const theme = useAppTheme();
  const [textHeight, setTextHeight] = useState(0);

  const tokens = useMemo(() => tokenizeRuleText(value, mode), [value, mode]);
  const inputHeight = Math.max(minHeight, textHeight > 0 ? textHeight + 2 : minHeight);

  return (
    <View>
      <AppText variant="footnote" color="secondaryLabel">
        {label}
      </AppText>

      <View
        style={[
          styles.wrapper,
          {
            backgroundColor: theme.colors.fill,
            borderRadius: theme.radius.sm,
            borderColor: theme.colors.danger,
            borderWidth: error ? 1 : 0,
            marginTop: theme.spacing.xs,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.sm,
          },
        ]}
      >
        <View style={{ height: inputHeight }}>
          <Text
            pointerEvents="none"
            onLayout={(event) => {
              const next = Math.ceil(event.nativeEvent.layout.height);
              setTextHeight((previous) => (previous === next ? previous : next));
            }}
            style={[styles.code, styles.overlay, { color: theme.colors.label }]}
          >
            {value.length === 0 ? (
              <Text style={{ color: theme.colors.tertiaryLabel }}>{placeholder}</Text>
            ) : (
              tokens.map((token, index) => (
                <Text
                  key={`${index}-${token.kind}`}
                  style={{ color: tokenColor(token.kind, theme.colors) }}
                >
                  {token.text}
                </Text>
              ))
            )}
          </Text>

          <TextInput
            value={value}
            onChangeText={onChangeText}
            onEndEditing={onEndEditing}
            multiline
            scrollEnabled={false}
            autoCapitalize="none"
            autoCorrect={false}
            textAlignVertical="top"
            selectionColor={theme.colors.accent}
            cursorColor={theme.colors.accent}
            underlineColorAndroid="transparent"
            accessibilityLabel={label}
            style={[
              styles.code,
              {
                height: inputHeight,
                color: 'transparent',
              },
            ]}
          />
        </View>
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
  wrapper: {
    overflow: 'hidden',
  },
  code: {
    fontFamily: CODE_FONT,
    fontSize: 13,
    lineHeight: 20,
    padding: 0,
    margin: 0,
  },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
});
