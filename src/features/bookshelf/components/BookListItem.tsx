import { Check } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { ProgressBar } from '@/components/ui/ProgressBar';
import type { BookWithProgress } from '@/domain';
import { useAppTheme } from '@/theme';
import { formatPercent } from '@/utils/format';
import { coverToneIndex } from '../utils/coverTone';
import { BookCover } from './BookCover';

interface BookListItemProps {
  book: BookWithProgress;
  showDivider?: boolean;
  onPress?: () => void;
  /** 长按入口，用于打开书籍详情 */
  onLongPress?: () => void;
  /** 批量选择模式：行尾展示选中标记 */
  selectionMode?: boolean;
  selected?: boolean;
}

export function BookListItem({
  book,
  showDivider = false,
  onPress,
  onLongPress,
  selectionMode = false,
  selected = false,
}: BookListItemProps) {
  const theme = useAppTheme();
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
      style={({ pressed }) => [
        styles.container,
        {
          paddingVertical: theme.spacing.md,
          borderBottomWidth: showDivider ? theme.layout.hairline : 0,
          borderBottomColor: theme.colors.separator,
          opacity: pressed ? 0.65 : 1,
        },
      ]}
    >
      <BookCover
        title={book.title}
        coverUrl={book.coverUrl}
        toneIndex={toneIndex}
        width={56}
        height={80}
        borderRadius={theme.radius.xs}
      />

      <View style={[styles.content, { marginLeft: theme.spacing.md }]}>
        <AppText variant="body" numberOfLines={1} style={styles.title}>
          {book.title}
        </AppText>

        <AppText variant="footnote" color="secondaryLabel" numberOfLines={1}>
          {book.author ?? '未知作者'}
        </AppText>

        <AppText
          variant="caption1"
          color="tertiaryLabel"
          numberOfLines={1}
          style={{ marginTop: 2 }}
        >
          {book.latestChapterTitle ?? '尚未开始阅读'}
        </AppText>

        <View style={[styles.progressRow, { marginTop: theme.spacing.sm }]}>
          <View style={styles.progressBar}>
            <ProgressBar ratio={book.percent} height={3} />
          </View>

          <AppText variant="caption2" color="tertiaryLabel">
            {formatPercent(book.percent)}
          </AppText>
        </View>
      </View>

      {selectionMode ? (
        <View
          style={[
            styles.check,
            {
              marginLeft: theme.spacing.md,
              marginRight: theme.spacing.md,
              backgroundColor: selected ? theme.colors.accent : 'transparent',
              borderColor: selected ? theme.colors.accent : theme.colors.separator,
            },
          ]}
        >
          {selected ? <Check size={14} color={theme.colors.onAccent} strokeWidth={3} /> : null}
        </View>
      ) : book.newChapterCount > 0 ? (
        <View
          style={[
            styles.updateBadge,
            {
              marginLeft: theme.spacing.md,
              marginRight: theme.spacing.md,
              backgroundColor: theme.colors.accent,
            },
          ]}
        >
          <AppText variant="caption2" color="onAccent">
            +{book.newChapterCount}
          </AppText>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  content: {
    flex: 1,
  },
  title: {
    fontWeight: '600',
    marginBottom: 2,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  progressBar: {
    flex: 1,
  },
  check: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  updateBadge: {
    minWidth: 22,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
