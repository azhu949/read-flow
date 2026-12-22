import { SymbolView } from 'expo-symbols';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { hasRuleBookUrl, type SourceSearchBook } from '@/engine/source/legadoSearch';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { useAppTheme } from '@/theme';

const COVER_WIDTH = 40;
const COVER_HEIGHT = 56;

interface SearchResultRowProps {
  book: SourceSearchBook;
  meta: string;
  onPress: () => void;
  /** 是否允许打开详情；默认按书源规则是否取到书址判断 */
  canOpen?: boolean;
  /** 分组卡片内最后一行传 false */
  showDivider?: boolean;
}

/**
 * 搜索结果里的书籍行：小封面、书名与附加信息，右侧箭头。
 * 放在 Card 内构成 iOS 分组列表，分隔线从文字起始处开始。
 */
export function SearchResultRow({
  book,
  meta,
  onPress,
  canOpen = hasRuleBookUrl(book),
  showDivider = false,
}: SearchResultRowProps) {
  const theme = useAppTheme();
  const toneIndex = coverToneIndex(book.bookUrl ?? book.name, theme.coverTones.length);
  const dividerInset = theme.layout.cardPadding + COVER_WIDTH + theme.spacing.md;

  return (
    <Pressable
      onPress={onPress}
      disabled={!canOpen}
      accessibilityRole="button"
      accessibilityLabel={`查看 ${book.name}`}
      style={({ pressed }) => [
        styles.row,
        {
          paddingHorizontal: theme.layout.cardPadding,
          paddingVertical: theme.spacing.md,
          backgroundColor: pressed ? theme.colors.fill : 'transparent',
          opacity: canOpen ? 1 : 0.6,
        },
      ]}
    >
      <BookCover
        title={book.name}
        author={book.author ?? undefined}
        coverUrl={book.coverUrl}
        toneIndex={toneIndex}
        width={COVER_WIDTH}
        height={COVER_HEIGHT}
        borderRadius={theme.radius.xs}
      />

      <View style={styles.text}>
        <AppText variant="body" numberOfLines={1}>
          {book.name}
        </AppText>

        <AppText
          variant="footnote"
          color="secondaryLabel"
          numberOfLines={1}
          style={{ marginTop: 2 }}
        >
          {meta || '无附加信息'}
        </AppText>
      </View>

      <SymbolView
        name="chevron.right"
        size={13}
        weight="semibold"
        tintColor={theme.colors.tertiaryLabel}
      />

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
  row: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  text: {
    flex: 1,
  },
  divider: {
    position: 'absolute',
    right: 0,
    bottom: 0,
  },
});
