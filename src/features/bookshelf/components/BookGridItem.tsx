import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { BookWithProgress } from '@/domain';
import { useAppTheme } from '@/theme';
import { formatPercent } from '@/utils/format';
import { coverToneIndex } from '../utils/coverTone';
import { BookCover } from './BookCover';
import { BookSelectionMark } from './BookSelectionMark';

/** 更新角标与勾选标记离封面边缘的距离 */
const OVERLAY_INSET = 6;

interface BookGridItemProps {
  book: BookWithProgress;
  width: number;
  /**
   * 点按。普通模式下由外层长按菜单的链接注入（打开阅读页），不必再传；
   * 批量选择模式下传入，用于切换选中。
   */
  onPress?: () => void;
  /** 批量选择模式：封面右下角显示勾选标记 */
  selectionMode?: boolean;
  selected?: boolean;
}

export function BookGridItem({
  book,
  width,
  onPress,
  selectionMode = false,
  selected = false,
}: BookGridItemProps) {
  const theme = useAppTheme();
  const [pressed, setPressed] = useState(false);
  const coverHeight = Math.round(width * 1.42);
  const toneIndex = coverToneIndex(book.id, theme.coverTones.length);
  // 打开过就算开始阅读，哪怕进度四舍五入后还是 0%
  const started = book.lastReadAt !== null || book.percent > 0;
  const percentText = formatPercent(book.percent);

  return (
    <Pressable
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${book.title}，${book.author ?? '未知作者'}${started ? `，已读 ${percentText}` : ''}`}
      accessibilityHint={selectionMode ? '点击选择或取消选择' : '长按显示更多操作'}
      accessibilityState={selectionMode ? { selected } : undefined}
      // 不能写成函数式 style：外层长按菜单的链接用 Slot 合并 props 时会把函数展开成空对象，宽度会丢
      style={{ width, opacity: pressed ? 0.7 : 1 }}
    >
      <View>
        <BookCover
          title={book.title}
          author={book.author ?? undefined}
          coverUrl={book.coverUrl}
          toneIndex={toneIndex}
          width={width}
          height={coverHeight}
          borderRadius={theme.radius.xs}
        />

        {selectionMode ? (
          <View style={styles.mark}>
            <BookSelectionMark selected={selected} />
          </View>
        ) : book.newChapterCount > 0 ? (
          <View
            style={[
              styles.updateBadge,
              { backgroundColor: theme.colors.accent, borderRadius: theme.radius.pill },
            ]}
          >
            <AppText variant="caption2" color="onAccent" style={styles.badgeLabel}>
              +{book.newChapterCount}
            </AppText>
          </View>
        ) : null}
      </View>

      <AppText variant="subheadline" numberOfLines={1} style={{ marginTop: theme.spacing.sm }}>
        {book.title}
      </AppText>

      <View style={[styles.meta, { gap: theme.spacing.xs }]}>
        <AppText variant="caption1" color="secondaryLabel" numberOfLines={1} style={styles.author}>
          {book.author ?? '未知作者'}
        </AppText>

        {started ? (
          <AppText variant="caption1" color="tertiaryLabel">
            {percentText}
          </AppText>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  mark: {
    position: 'absolute',
    right: OVERLAY_INSET,
    bottom: OVERLAY_INSET,
  },
  updateBadge: {
    position: 'absolute',
    top: OVERLAY_INSET,
    right: OVERLAY_INSET,
    minWidth: 22,
    paddingHorizontal: 6,
    paddingVertical: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeLabel: {
    fontWeight: '600',
  },
  meta: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
  },
  author: {
    flex: 1,
  },
});
