import { LibraryBig, SlidersHorizontal } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { Alert, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';

import { ActionSheet, type ActionSheetOption } from '@/components/ui/ActionSheet';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { BookGridItem } from '@/features/bookshelf/components/BookGridItem';
import { BookListItem } from '@/features/bookshelf/components/BookListItem';
import { previewBookshelfBooks, type PreviewBook } from '@/features/preview/previewData';
import {
  BOOKSHELF_SORT_LABELS,
  BOOKSHELF_SORT_ORDER,
  useBookshelfStore,
  type BookshelfSortKey,
  type BookshelfViewMode,
} from '@/stores/bookshelfStore';
import { useAppTheme } from '@/theme';

type GroupKey = 'all' | 'reading' | 'unread' | 'finished';

const GROUP_OPTIONS: readonly { value: GroupKey; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'reading', label: '在读' },
  { value: 'unread', label: '未读' },
  { value: 'finished', label: '已读完' },
];

const VIEW_OPTIONS: readonly { value: BookshelfViewMode; label: string }[] = [
  { value: 'grid', label: '网格' },
  { value: 'list', label: '列表' },
];

const SORT_OPTIONS: readonly ActionSheetOption<BookshelfSortKey>[] = BOOKSHELF_SORT_ORDER.map(
  (key) => ({ value: key, label: BOOKSHELF_SORT_LABELS[key] }),
);

function matchesGroup(book: PreviewBook, group: GroupKey): boolean {
  switch (group) {
    case 'reading':
      return book.progress > 0 && book.progress < 1;
    case 'unread':
      return book.progress <= 0;
    case 'finished':
      return book.progress >= 1;
    case 'all':
    default:
      return true;
  }
}

function sortBooks(books: readonly PreviewBook[], sortKey: BookshelfSortKey): PreviewBook[] {
  const list = [...books];

  switch (sortKey) {
    case 'title':
      return list.sort((left, right) => left.title.localeCompare(right.title, 'zh-Hans-CN'));
    case 'author':
      return list.sort((left, right) => left.author.localeCompare(right.author, 'zh-Hans-CN'));
    case 'addedAt':
    case 'lastReadAt':
    default:
      return list.sort((left, right) => right.updatedAt - left.updatedAt);
  }
}

export default function BookshelfScreen() {
  const theme = useAppTheme();
  const { width } = useWindowDimensions();

  const viewMode = useBookshelfStore((state) => state.viewMode);
  const sortKey = useBookshelfStore((state) => state.sortKey);
  const keyword = useBookshelfStore((state) => state.keyword);
  const setViewMode = useBookshelfStore((state) => state.setViewMode);
  const setSortKey = useBookshelfStore((state) => state.setSortKey);
  const setKeyword = useBookshelfStore((state) => state.setKeyword);

  const [group, setGroup] = useState<GroupKey>('all');
  const [searchOpen, setSearchOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);

  const contentWidth =
    Math.min(width, theme.layout.maxContentWidth) - theme.layout.screenPadding * 2;
  const gridGap = theme.spacing.md;
  const gridItemWidth = Math.floor((contentWidth - gridGap * 2) / 3);

  const books = useMemo(() => {
    const normalized = keyword.trim().toLowerCase();
    const filtered = previewBookshelfBooks.filter((book) => {
      const matchesKeyword =
        normalized.length === 0 ||
        book.title.toLowerCase().includes(normalized) ||
        book.author.toLowerCase().includes(normalized);

      return matchesKeyword && matchesGroup(book, group);
    });

    return sortBooks(filtered, sortKey);
  }, [group, keyword, sortKey]);

  const hasFilters = keyword.trim().length > 0 || group !== 'all';

  const clearFilters = () => {
    setKeyword('');
    setGroup('all');
  };

  return (
    <Screen>
      <View style={[styles.header, { paddingTop: theme.spacing.md }]}>
        <AppText variant="largeTitle">书架</AppText>

        <View style={styles.headerActions}>
          <IconButton
            icon={LibraryBig}
            label="搜索书架"
            active={searchOpen}
            onPress={() => {
              setSearchOpen((value) => !value);
              if (searchOpen) {
                setKeyword('');
              }
            }}
          />
          <IconButton
            icon={SlidersHorizontal}
            label="排序方式"
            active={sortOpen}
            onPress={() => setSortOpen(true)}
          />
        </View>
      </View>

      {searchOpen ? (
        <View style={{ marginTop: theme.spacing.md }}>
          <SearchInput
            value={keyword}
            placeholder="搜索书名或作者"
            autoFocus
            onChangeText={setKeyword}
          />
        </View>
      ) : null}

      <View style={{ marginTop: theme.spacing.md }}>
        <SegmentedControl options={VIEW_OPTIONS} value={viewMode} onChange={setViewMode} />
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.spacing.sm, paddingVertical: theme.spacing.md }}
        style={{ flexGrow: 0 }}
      >
        {GROUP_OPTIONS.map((option) => (
          <Chip
            key={option.value}
            label={option.label}
            selected={group === option.value}
            onPress={() => setGroup(option.value)}
          />
        ))}
      </ScrollView>

      <ScrollView
        showsVerticalScrollIndicator={false}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
      >
        <View style={[styles.summary, { marginBottom: theme.spacing.sm }]}>
          <AppText variant="footnote" color="secondaryLabel">
            共 {books.length} 本 · 按{BOOKSHELF_SORT_LABELS[sortKey]}排序
          </AppText>

          {hasFilters ? (
            <AppText variant="footnote" color="accent" onPress={clearFilters}>
              清除筛选
            </AppText>
          ) : null}
        </View>

        {books.length === 0 ? (
          <EmptyState
            icon={LibraryBig}
            title="没有符合条件的书籍"
            description={
              hasFilters ? '换个关键词或分组再试试' : '导入本地书籍或添加书源后，书籍会展示在这里'
            }
            actionLabel={hasFilters ? '清除筛选' : undefined}
            onActionPress={hasFilters ? clearFilters : undefined}
          />
        ) : viewMode === 'grid' ? (
          <View style={[styles.grid, { columnGap: gridGap, rowGap: theme.spacing.xl }]}>
            {books.map((book) => (
              <BookGridItem
                key={book.id}
                book={book}
                width={gridItemWidth}
                onPress={() =>
                  Alert.alert(book.title, '书籍详情与阅读器将在第二阶段接入，当前为界面预览。')
                }
              />
            ))}
          </View>
        ) : (
          <Card padded={false}>
            {books.map((book, index) => (
              <BookListItem
                key={book.id}
                book={book}
                showDivider={index < books.length - 1}
                onPress={() =>
                  Alert.alert(book.title, '书籍详情与阅读器将在第二阶段接入，当前为界面预览。')
                }
              />
            ))}
          </Card>
        )}
      </ScrollView>

      <ActionSheet<BookshelfSortKey>
        visible={sortOpen}
        title="书籍排序"
        options={SORT_OPTIONS}
        value={sortKey}
        onSelect={setSortKey}
        onClose={() => setSortOpen(false)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerActions: {
    flexDirection: 'row',
    gap: 8,
  },
  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
});
