import { Pressable, StyleSheet } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { BookWithProgress } from '@/domain';
import { useAppTheme } from '@/theme';
import { formatPercent } from '@/utils/format';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { BookCover } from '@/features/bookshelf/components/BookCover';

interface RecentBookCardProps {
  book: BookWithProgress;
  onPress?: () => void;
}

/**
 * 首页横向滚动卡片。
 */
export function RecentBookCard({ book, onPress }: RecentBookCardProps) {
  const theme = useAppTheme();
  const toneIndex = coverToneIndex(book.id, theme.coverTones.length);

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${book.title}，${book.author ?? '未知作者'}`}
      style={({ pressed }) => [styles.container, { opacity: pressed ? 0.65 : 1 }]}
    >
      <BookCover
        title={book.title}
        toneIndex={toneIndex}
        width={92}
        height={130}
        borderRadius={theme.radius.sm}
      />

      <AppText variant="footnote" numberOfLines={1} style={{ marginTop: theme.spacing.sm }}>
        {book.title}
      </AppText>

      <AppText variant="caption2" color="tertiaryLabel" numberOfLines={1}>
        {book.percent > 0 ? formatPercent(book.percent) : (book.author ?? '未知作者')}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    width: 92,
  },
});
