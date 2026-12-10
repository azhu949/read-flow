import { Search, X } from 'lucide-react-native';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { useAppTheme } from '@/theme';

interface SearchInputProps {
  value: string;
  placeholder: string;
  onChangeText: (value: string) => void;
  onSubmit?: (value: string) => void;
  autoFocus?: boolean;
}

/**
 * 可输入的搜索框，用于书城页面。
 */
export function SearchInput({
  value,
  placeholder,
  onChangeText,
  onSubmit,
  autoFocus = false,
}: SearchInputProps) {
  const theme = useAppTheme();

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.fill,
          borderRadius: theme.radius.sm,
          paddingHorizontal: theme.spacing.md,
        },
      ]}
    >
      <Search size={18} color={theme.colors.tertiaryLabel} strokeWidth={2} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={() => onSubmit?.(value)}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.tertiaryLabel}
        autoFocus={autoFocus}
        returnKeyType="search"
        autoCorrect={false}
        autoCapitalize="none"
        style={[
          styles.input,
          {
            color: theme.colors.label,
            fontSize: theme.typography.callout.fontSize,
          },
        ]}
      />
      {value.length > 0 ? (
        <Pressable
          accessibilityLabel="清空搜索内容"
          hitSlop={theme.spacing.sm}
          onPress={() => onChangeText('')}
        >
          <X size={16} color={theme.colors.tertiaryLabel} strokeWidth={2.4} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 40,
    gap: 6,
  },
  input: {
    flex: 1,
    paddingVertical: 0,
  },
});
