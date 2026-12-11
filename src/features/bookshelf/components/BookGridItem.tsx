import { Pressable, View } from 'react-native';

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
}

export function BookGridItem({ book, width, onPress, onLongPress }: BookGridItemProps) {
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
      accessibilityHint={onLongPress ? '长按查看书籍详情' : undefined}
      style={({ pressed }) => [{ width, opacity: pressed ? 0.7 : 1 }]}
    >
      <BookCover
        title={book.title}
        author={book.author ?? undefined}
        coverUrl={book.coverUrl}
        toneIndex={toneIndex}
        width={width}
        height={coverHeight}
      />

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
