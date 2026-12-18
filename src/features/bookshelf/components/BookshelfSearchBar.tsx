import { SymbolView } from 'expo-symbols';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { useAppTheme } from '@/theme';

/** 输入框高度，与 iOS 系统搜索栏一致 */
const FIELD_HEIGHT = 36;

interface BookshelfSearchBarProps {
  value: string;
  onChangeText: (text: string) => void;
  /** 点「取消」收起搜索栏，由调用方一并清空关键词 */
  onCancel: () => void;
  /** 输入框占位文字，默认按书架搜索 */
  placeholder?: string;
  /** 读屏名称，默认与占位文字一致 */
  accessibilityLabel?: string;
}

/**
 * 书架内的 iOS 风格搜索栏：圆角填充输入框，右侧「取消」。
 * 清除按钮用系统输入框自带的，样式与行为都和系统一致。
 */
export function BookshelfSearchBar({
  value,
  onChangeText,
  onCancel,
  placeholder = '搜索书名或作者',
  accessibilityLabel = '搜索书架',
}: BookshelfSearchBarProps) {
  const theme = useAppTheme();

  return (
    <View style={[styles.row, { gap: theme.spacing.md }]}>
      <View
        style={[
          styles.field,
          {
            gap: 6,
            paddingHorizontal: theme.spacing.sm,
            borderRadius: theme.radius.sm,
            backgroundColor: theme.colors.fill,
          },
        ]}
      >
        <SymbolView name="magnifyingglass" size={16} tintColor={theme.colors.secondaryLabel} />

        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={theme.colors.tertiaryLabel}
          selectionColor={theme.colors.accent}
          keyboardAppearance={theme.scheme}
          returnKeyType="search"
          clearButtonMode="while-editing"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          accessibilityLabel={accessibilityLabel}
          style={[
            styles.input,
            { color: theme.colors.label, fontSize: theme.typography.body.fontSize },
          ]}
        />
      </View>

      <Pressable
        onPress={onCancel}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="取消搜索"
      >
        {({ pressed }) => (
          <AppText variant="body" color="accent" style={{ opacity: pressed ? 0.5 : 1 }}>
            取消
          </AppText>
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  field: {
    flex: 1,
    height: FIELD_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
  },
  input: {
    flex: 1,
    height: FIELD_HEIGHT,
    paddingVertical: 0,
  },
});
