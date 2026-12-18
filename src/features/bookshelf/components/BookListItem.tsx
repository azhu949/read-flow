import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { BookWithProgress } from '@/domain';
import { useAppTheme } from '@/theme';
import { formatPercent } from '@/utils/format';
import { coverToneIndex } from '../utils/coverTone';
import { BookCover } from './BookCover';
import { BOOK_SELECTION_MARK_SIZE, BookSelectionMark } from './BookSelectionMark';

const COVER_WIDTH = 52;
const COVER_HEIGHT = 74;

interface BookListItemProps {
  book: BookWithProgress;
  /** 行底分隔线，从书名起始处开始；分组里最后一行不显示 */
  showDivider?: boolean;
  /**
   * 点按。普通模式下由外层长按菜单的链接注入（打开阅读页），不必再传；
   * 批量选择模式下传入，用于切换选中。
   */
  onPress?: () => void;
  /** 批量选择模式：行首显示勾选标记 */
  selectionMode?: boolean;
  selected?: boolean;
}

export function BookListItem({
  book,
  showDivider = false,
  onPress,
  selectionMode = false,
  selected = false,
}: BookListItemProps) {
  const theme = useAppTheme();
  const [pressed, setPressed] = useState(false);
  const toneIndex = coverToneIndex(book.id, theme.coverTones.length);
  // 打开过就算开始阅读，哪怕进度四舍五入后还是 0%
  const started = book.lastReadAt !== null || book.percent > 0;
  const progressText = started ? `已读 ${formatPercent(book.percent)}` : '未读';
  const detailText = book.latestChapterTitle
    ? `${progressText} · ${book.latestChapterTitle}`
    : progressText;
  // 分隔线与 iOS 列表一样从书名起始处开始，选择模式下行首多出勾选标记
  const markInset = selectionMode ? BOOK_SELECTION_MARK_SIZE + theme.spacing.md : 0;
  const dividerInset = theme.layout.cardPadding + markInset + COVER_WIDTH + theme.spacing.md;

  return (
    <Pressable
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${book.title}，${book.author ?? '未知作者'}，${progressText}`}
      accessibilityHint={selectionMode ? '点击选择或取消选择' : '长按显示更多操作'}
      accessibilityState={selectionMode ? { selected } : undefined}
      // 不能写成函数式 style：外层长按菜单的链接用 Slot 合并 props 时会把函数展开成空对象，行布局与底色会丢
      style={StyleSheet.flatten([
        styles.container,
        {
          paddingHorizontal: theme.layout.cardPadding,
          paddingVertical: theme.spacing.md,
          // 与所在卡片同色，按下时换成填充色；长按弹出菜单时被抬起的整行也带着这层底色
          backgroundColor: pressed ? theme.colors.fill : theme.colors.surface,
        },
      ])}
    >
      {selectionMode ? (
        <View style={{ marginRight: theme.spacing.md }}>
          <BookSelectionMark selected={selected} />
        </View>
      ) : null}

      <BookCover
        title={book.title}
        coverUrl={book.coverUrl}
        toneIndex={toneIndex}
        width={COVER_WIDTH}
        height={COVER_HEIGHT}
        borderRadius={theme.radius.xs}
      />

      <View style={[styles.content, { marginLeft: theme.spacing.md }]}>
        <AppText variant="headline" numberOfLines={1}>
          {book.title}
        </AppText>

        <AppText
          variant="subheadline"
          color="secondaryLabel"
          numberOfLines={1}
          style={styles.author}
        >
          {book.author ?? '未知作者'}
        </AppText>

        <AppText
          variant="footnote"
          color="tertiaryLabel"
          numberOfLines={1}
          style={{ marginTop: theme.spacing.xs }}
        >
          {detailText}
        </AppText>
      </View>

      {!selectionMode && book.newChapterCount > 0 ? (
        <View
          style={[
            styles.updateBadge,
            {
              marginLeft: theme.spacing.md,
              borderRadius: theme.radius.pill,
              backgroundColor: theme.colors.accent,
            },
          ]}
        >
          <AppText variant="caption2" color="onAccent" style={styles.badgeLabel}>
            +{book.newChapterCount}
          </AppText>
        </View>
      ) : null}

      {showDivider ? (
        <View
          pointerEvents="none"
          style={[
            styles.divider,
            {
              left: dividerInset,
              height: theme.layout.hairline,
              backgroundColor: theme.colors.separator,
            },
          ]}
        />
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
  author: {
    marginTop: 2,
  },
  updateBadge: {
    minWidth: 22,
    paddingHorizontal: 6,
    paddingVertical: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeLabel: {
    fontWeight: '600',
  },
  divider: {
    position: 'absolute',
    right: 0,
    bottom: 0,
  },
});
