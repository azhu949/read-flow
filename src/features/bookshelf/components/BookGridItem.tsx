import { Pressable, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { useAppTheme } from '@/theme';
import type { PreviewBook } from '@/features/preview/previewData';
import { BookCover } from './BookCover';

interface BookGridItemProps {
  book: PreviewBook;
  width: number;
  onPress?: () => void;
}

export function BookGridItem({ book, width, onPress }: BookGridItemProps) {
  const theme = useAppTheme();
  const coverHeight = Math.round(width * 1.42);

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${book.title}，${book.author}`}
      style={({ pressed }) => [{ width, opacity: pressed ? 0.7 : 1 }]}
    >
      <BookCover
        title={book.title}
        author={book.author}
        toneIndex={book.toneIndex}
        width={width}
        height={coverHeight}
      />

      <AppText variant="subheadline" numberOfLines={1} style={{ marginTop: theme.spacing.sm }}>
        {book.title}
      </AppText>

      <AppText variant="caption1" color="secondaryLabel" numberOfLines={1}>
        {book.author}
      </AppText>

      {book.progress > 0 ? (
        <View style={{ marginTop: theme.spacing.xs }}>
          <ProgressBar ratio={book.progress} height={3} />
        </View>
      ) : null}
    </Pressable>
  );
}
