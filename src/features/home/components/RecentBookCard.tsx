import { Pressable, StyleSheet } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { useAppTheme } from '@/theme';
import { formatPercent } from '@/utils/format';
import type { PreviewBook } from '@/features/preview/previewData';
import { BookCover } from '@/features/bookshelf/components/BookCover';

interface RecentBookCardProps {
  book: PreviewBook;
  onPress?: () => void;
}

/**
 * 首页横向滚动卡片。
 */
export function RecentBookCard({ book, onPress }: RecentBookCardProps) {
  const theme = useAppTheme();

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${book.title}，${book.author}`}
      style={({ pressed }) => [styles.container, { opacity: pressed ? 0.65 : 1 }]}
    >
      <BookCover
        title={book.title}
        toneIndex={book.toneIndex}
        width={92}
        height={130}
        borderRadius={theme.radius.sm}
      />

      <AppText variant="footnote" numberOfLines={1} style={{ marginTop: theme.spacing.sm }}>
        {book.title}
      </AppText>

      <AppText variant="caption2" color="tertiaryLabel" numberOfLines={1}>
        {book.progress > 0 ? formatPercent(book.progress) : book.author}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    width: 92,
  },
});
