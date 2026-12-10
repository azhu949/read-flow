import { BookOpen } from 'lucide-react-native';
import { StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { ProgressBar } from '@/components/ui/ProgressBar';
import type { BookWithProgress } from '@/domain';
import { useAppTheme } from '@/theme';
import { formatPercent } from '@/utils/format';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';

interface ContinueReadingCardProps {
  book: BookWithProgress;
  onPress: () => void;
}

/**
 * 首页「继续阅读」主卡片。
 */
export function ContinueReadingCard({ book, onPress }: ContinueReadingCardProps) {
  const theme = useAppTheme();
  const toneIndex = coverToneIndex(book.id, theme.coverTones.length);

  return (
    <Card style={{ gap: theme.spacing.md }}>
      <View style={styles.row}>
        <BookCover
          title={book.title}
          toneIndex={toneIndex}
          width={64}
          height={90}
          borderRadius={theme.radius.xs}
        />

        <View style={[styles.info, { marginLeft: theme.spacing.md }]}>
          <AppText variant="title3" numberOfLines={1}>
            {book.title}
          </AppText>

          <AppText variant="footnote" color="secondaryLabel" numberOfLines={1}>
            {book.author ?? '未知作者'}
          </AppText>

          <AppText
            variant="subheadline"
            color="secondaryLabel"
            numberOfLines={1}
            style={styles.chapter}
          >
            {book.latestChapterTitle ?? '尚未开始阅读'}
          </AppText>

          <View style={[styles.progressRow, { marginTop: theme.spacing.sm }]}>
            <View style={styles.progressBar}>
              <ProgressBar ratio={book.percent} />
            </View>

            <AppText variant="caption1" color="tertiaryLabel">
              {formatPercent(book.percent)}
            </AppText>
          </View>
        </View>
      </View>

      <View
        style={[
          styles.actionRow,
          {
            borderTopWidth: theme.layout.hairline,
            borderTopColor: theme.colors.separator,
            paddingTop: theme.spacing.md,
          },
        ]}
      >
        <AppText variant="footnote" color="secondaryLabel" style={styles.actionHint}>
          第 {Math.max(1, book.progressChapterIndex + 1)} 章 · 共 {book.totalChapters} 章
        </AppText>

        <View style={styles.continueEntry}>
          <BookOpen size={16} color={theme.colors.accent} strokeWidth={2.1} />
          <AppText variant="subheadline" color="accent">
            继续阅读
          </AppText>
        </View>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
  },
  info: {
    flex: 1,
    justifyContent: 'center',
  },
  chapter: {
    marginTop: 2,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  progressBar: {
    flex: 1,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  actionHint: {
    flex: 1,
  },
  continueEntry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
});
