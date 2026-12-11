import { Check } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { ProgressBar } from '@/components/ui/ProgressBar';
import type { BookWithProgress } from '@/domain';
import { useAppTheme } from '@/theme';
import { coverToneIndex } from '../utils/coverTone';
import { BookCover } from './BookCover';

interface BookGridItemProps {
  book: BookWithProgress;
  width: number;
  onPress?: () => void;
  /** 长按入口，用于打开书籍详情 */
  onLongPress?: () => void;
  /** 批量选择模式：封面右上角展示选中标记 */
  selectionMode?: boolean;
  selected?: boolean;
}

export function BookGridItem({
  book,
  width,
  onPress,
  onLongPress,
  selectionMode = false,
  selected = false,
}: BookGridItemProps) {
  const theme = useAppTheme();
  const coverHeight = Math.round(width * 1.42);
  const toneIndex = coverToneIndex(book.id, theme.coverTones.length);

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={`${book.title}，${book.author ?? '未知作者'}`}
      accessibilityHint={
        selectionMode ? '点击选择或取消选择' : onLongPress ? '长按查看书籍详情' : undefined
      }
      accessibilityState={selectionMode ? { selected } : undefined}
      style={({ pressed }) => [{ width, opacity: pressed ? 0.7 : 1 }]}
    >
      <View>
        <BookCover
          title={book.title}
          author={book.author ?? undefined}
          coverUrl={book.coverUrl}
          toneIndex={toneIndex}
          width={width}
          height={coverHeight}
        />

        {selectionMode ? (
          <View
            style={[
              styles.check,
              {
                backgroundColor: selected ? theme.colors.accent : theme.colors.background,
                borderColor: selected ? theme.colors.accent : theme.colors.separator,
              },
            ]}
          >
            {selected ? <Check size={14} color={theme.colors.onAccent} strokeWidth={3} /> : null}
          </View>
        ) : book.newChapterCount > 0 ? (
          <View style={[styles.updateBadge, { backgroundColor: theme.colors.accent }]}>
            <AppText variant="caption2" color="onAccent">
              +{book.newChapterCount}
            </AppText>
          </View>
        ) : null}
      </View>

      <AppText variant="subheadline" numberOfLines={1} style={{ marginTop: theme.spacing.sm }}>
        {book.title}
      </AppText>

      <AppText variant="caption1" color="secondaryLabel" numberOfLines={1}>
        {book.author ?? '未知作者'}
      </AppText>

      {book.percent > 0 ? (
        <View style={{ marginTop: theme.spacing.xs }}>
          <ProgressBar ratio={book.percent} height={3} />
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  check: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  updateBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    minWidth: 22,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
