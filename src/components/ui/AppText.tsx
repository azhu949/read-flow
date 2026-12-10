import { Text, type TextProps } from 'react-native';

import { useAppTheme, type TypographyKey } from '@/theme';

export type TextColorRole =
  | 'label'
  | 'secondaryLabel'
  | 'tertiaryLabel'
  | 'accent'
  | 'onAccent'
  | 'danger'
  | 'warning'
  | 'success';

export interface AppTextProps extends TextProps {
  /** 字体层级 Token */
  variant?: TypographyKey;
  /** 语义颜色 Token */
  color?: TextColorRole;
}

/**
 * 统一文字组件。所有文案都通过它渲染，保证字体层级与颜色一致。
 */
export function AppText({
  variant = 'body',
  color = 'label',
  style,
  children,
  ...rest
}: AppTextProps) {
  const theme = useAppTheme();
  const preset = theme.typography[variant];

  return (
    <Text
      {...rest}
      style={[
        {
          fontSize: preset.fontSize,
          lineHeight: preset.lineHeight,
          fontWeight: preset.fontWeight,
          letterSpacing: preset.letterSpacing,
          color: theme.colors[color],
        },
        style,
      ]}
    >
      {children}
    </Text>
  );
}
