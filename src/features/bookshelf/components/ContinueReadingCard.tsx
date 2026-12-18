import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { ProgressBar } from '@/components/ui/ProgressBar';
import type { BookWithProgress } from '@/domain';
import { useAppTheme } from '@/theme';
import { formatPercent } from '@/utils/format';
import { coverToneIndex } from '../utils/coverTone';
import { BookCover } from './BookCover';

/** 封面比三列网格里的书封略大，突出最近在读的一本 */
const COVER_WIDTH = 104;
const COVER_HEIGHT = Math.round(COVER_WIDTH * 1.42);
const BUTTON_HEIGHT = 32;

interface ContinueReadingCardProps {
  book: BookWithProgress;
  /**
   * 点按打开阅读页。
   * 外层包了长按菜单时由菜单的链接注入，不必再传。
   */
  onPress?: () => void;
}

/**
 * 书架顶部的「继续阅读」卡片：大封面配书名、作者与阅读进度。
 * 整张卡片都可以点，「继续阅读」按钮只是视觉上的入口。
 */
export function ContinueReadingCard({ book, onPress }: ContinueReadingCardProps) {
  const theme = useAppTheme();
  const [pressed, setPressed] = useState(false);
  const toneIndex = coverToneIndex(book.id, theme.coverTones.length);
  const percentText = formatPercent(book.percent);
  // 目录还没拉下来时章节总数为 0，只显示百分比
  const chapterText =
    book.totalChapters > 0
      ? `第 ${Math.min(book.progressChapterIndex + 1, book.totalChapters)} / ${book.totalChapters} 章`
      : null;

  return (
    <Pressable
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`继续阅读《${book.title}》，已读 ${percentText}`}
      accessibilityHint="长按显示更多操作"
      // 不能写成函数式 style：外层长按菜单的链接用 Slot 合并 props 时会把函数展开成空对象，卡片布局与底色会丢
      style={StyleSheet.flatten([
        styles.card,
        {
          padding: theme.layout.cardPadding,
          borderRadius: theme.radius.card,
          backgroundColor: theme.colors.surface,
          opacity: pressed ? 0.85 : 1,
        },
      ])}
    >
      {/* 外层垫同尺寸底色只为投影，封面本身仍由 BookCover 负责圆角与兜底色块 */}
      <View
        style={[
          styles.cover,
          {
            borderRadius: theme.radius.xs,
            backgroundColor: theme.colors.surface,
            shadowColor: theme.colors.shadow,
          },
        ]}
      >
        <BookCover
          title={book.title}
          author={book.author ?? undefined}
          coverUrl={book.coverUrl}
          toneIndex={toneIndex}
          width={COVER_WIDTH}
          height={COVER_HEIGHT}
          borderRadius={theme.radius.xs}
        />
      </View>

      <View style={[styles.info, { marginLeft: theme.spacing.lg }]}>
        <AppText variant="footnote" color="secondaryLabel">
          最近阅读
        </AppText>

        <AppText variant="title3" numberOfLines={2} style={{ marginTop: theme.spacing.xxs }}>
          {book.title}
        </AppText>

        <AppText
          variant="subheadline"
          color="secondaryLabel"
          numberOfLines={1}
          style={{ marginTop: theme.spacing.xxs }}
        >
          {book.author ?? '未知作者'}
        </AppText>

        {/* 书名较短时把进度与按钮压到底部，与封面底边对齐 */}
        <View style={styles.spacer} />

        <View style={[styles.progressRow, { gap: theme.spacing.sm, marginTop: theme.spacing.md }]}>
          <View style={styles.progressBar}>
            <ProgressBar ratio={book.percent} height={4} />
          </View>

          <AppText variant="caption1" color="secondaryLabel">
            {percentText}
          </AppText>
        </View>

        {chapterText ? (
          <AppText
            variant="caption1"
            color="tertiaryLabel"
            style={{ marginTop: theme.spacing.xxs }}
          >
            {chapterText}
          </AppText>
        ) : null}

        <View
          style={[
            styles.button,
            {
              marginTop: theme.spacing.md,
              paddingHorizontal: theme.spacing.lg,
              borderRadius: theme.radius.pill,
              backgroundColor: theme.colors.accent,
            },
          ]}
        >
          <AppText variant="subheadline" color="onAccent" style={styles.buttonLabel}>
            继续阅读
          </AppText>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
  },
  cover: {
    width: COVER_WIDTH,
    height: COVER_HEIGHT,
    shadowOpacity: 1,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
  info: {
    flex: 1,
  },
  spacer: {
    flex: 1,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  progressBar: {
    flex: 1,
  },
  button: {
    alignSelf: 'flex-start',
    height: BUTTON_HEIGHT,
    justifyContent: 'center',
  },
  buttonLabel: {
    fontWeight: '600',
  },
});
