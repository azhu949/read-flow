import { SymbolView } from 'expo-symbols';
import { StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/theme';

/** 勾选标记的边长 */
export const BOOK_SELECTION_MARK_SIZE = 24;
/** 垫底圆比符号外圈略小，避免从圆环边缘露出来 */
const BACKDROP_SIZE = BOOK_SELECTION_MARK_SIZE - 4;

interface BookSelectionMarkProps {
  selected: boolean;
}

/**
 * 批量选择的勾选标记：选中为强调色实心对勾圆，未选为空心圆。
 * 底下垫一层卡片底色的圆，压在深浅不一的书封上都看得清。
 */
export function BookSelectionMark({ selected }: BookSelectionMarkProps) {
  const theme = useAppTheme();

  return (
    <View pointerEvents="none" style={styles.mark}>
      <View style={[styles.backdrop, { backgroundColor: theme.colors.surface }]} />
      <SymbolView
        name={selected ? 'checkmark.circle.fill' : 'circle'}
        size={BOOK_SELECTION_MARK_SIZE}
        tintColor={selected ? theme.colors.accent : theme.colors.tertiaryLabel}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  mark: {
    width: BOOK_SELECTION_MARK_SIZE,
    height: BOOK_SELECTION_MARK_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdrop: {
    position: 'absolute',
    width: BACKDROP_SIZE,
    height: BACKDROP_SIZE,
    borderRadius: BACKDROP_SIZE / 2,
  },
});
