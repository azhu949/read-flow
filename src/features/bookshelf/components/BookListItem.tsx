import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { useAppTheme } from '@/theme';
import { formatPercent } from '@/utils/format';
import type { PreviewBook } from '@/features/preview/previewData';
import { BookCover } from './BookCover';

interface BookListItemProps {
  book: PreviewBook;
  showDivider?: boolean;
  onPress?: () => void;
}

export function BookListItem({ book, showDivider = false, onPress }: BookListItemProps) {
  const theme = useAppTheme();

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${book.title}，${book.author}`}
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
        toneIndex={book.toneIndex}
        width={56}
        height={80}
        borderRadius={theme.radius.xs}
      />

      <View style={[styles.content, { marginLeft: theme.spacing.md }]}>
        <AppText variant="body" numberOfLines={1} style={styles.title}>
          {book.title}
        </AppText>

        <AppText variant="footnote" color="secondaryLabel" numberOfLines={1}>
          {book.author}
        </AppText>

        <AppText
          variant="caption1"
          color="tertiaryLabel"
          numberOfLines={1}
          style={{ marginTop: 2 }}
        >
          {book.chapterTitle}
        </AppText>

        <View style={[styles.progressRow, { marginTop: theme.spacing.sm }]}>
          <View style={styles.progressBar}>
            <ProgressBar ratio={book.progress} height={3} />
          </View>

          <AppText variant="caption2" color="tertiaryLabel">
            {formatPercent(book.progress)}
          </AppText>
        </View>
      </View>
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
});
