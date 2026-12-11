import * as DocumentPicker from 'expo-document-picker';
import { useRouter } from 'expo-router';
import { LibraryBig, Search, SlidersHorizontal, Upload } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';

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
import { useBookshelfData } from '@/features/bookshelf/hooks/useBookshelfData';
import { importEpubFile } from '@/services/epubImport';
import { importTxtFile } from '@/services/txtImport';
import {
  BOOKSHELF_GROUP_ALL,
  BOOKSHELF_SORT_LABELS,
  BOOKSHELF_SORT_ORDER,
  useBookshelfStore,
  type BookshelfSortKey,
  type BookshelfViewMode,
} from '@/stores/bookshelfStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/** 虚拟分组：未归入任何自定义分组的书籍 */
const BOOKSHELF_GROUP_UNGROUPED = '__ungrouped__';

const VIEW_OPTIONS: readonly { value: BookshelfViewMode; label: string }[] = [
  { value: 'grid', label: '网格' },
  { value: 'list', label: '列表' },
];

const SORT_OPTIONS: readonly ActionSheetOption<BookshelfSortKey>[] = BOOKSHELF_SORT_ORDER.map(
  (key) => ({ value: key, label: BOOKSHELF_SORT_LABELS[key] }),
);

export default function BookshelfScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const { width } = useWindowDimensions();

  const viewMode = useBookshelfStore((state) => state.viewMode);
  const sortKey = useBookshelfStore((state) => state.sortKey);
  const activeGroupId = useBookshelfStore((state) => state.activeGroupId);
  const keyword = useBookshelfStore((state) => state.keyword);
  const favoriteOnly = useBookshelfStore((state) => state.favoriteOnly);
  const setViewMode = useBookshelfStore((state) => state.setViewMode);
  const setSortKey = useBookshelfStore((state) => state.setSortKey);
  const setActiveGroup = useBookshelfStore((state) => state.setActiveGroup);
  const setKeyword = useBookshelfStore((state) => state.setKeyword);
  const setFavoriteOnly = useBookshelfStore((state) => state.setFavoriteOnly);

  const [searchOpen, setSearchOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [importing, setImporting] = useState(false);

  const groupFilter =
    activeGroupId === BOOKSHELF_GROUP_ALL
      ? undefined
      : activeGroupId === BOOKSHELF_GROUP_UNGROUPED
        ? null
        : activeGroupId;

  const { status, books, groups, error, reload } = useBookshelfData({
    keyword,
    groupId: groupFilter,
    sortKey,
    favoriteOnly,
  });

  const groupOptions = useMemo(
    () => [
      { value: BOOKSHELF_GROUP_ALL, label: '全部' },
      { value: BOOKSHELF_GROUP_UNGROUPED, label: '未分组' },
      ...groups.map((group) => ({ value: group.id, label: group.name })),
    ],
    [groups],
  );

  const hasFilters =
    keyword.trim().length > 0 || activeGroupId !== BOOKSHELF_GROUP_ALL || favoriteOnly;
  const isInitialLoading = status === 'idle' || (status === 'loading' && books.length === 0);

  const clearFilters = () => {
    setKeyword('');
    setActiveGroup(BOOKSHELF_GROUP_ALL);
    setFavoriteOnly(false);
  };

  const handleImport = useCallback(async () => {
    if (importing) {
      return;
    }

    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled) {
        return;
      }

      const asset = result.assets[0];

      if (!asset) {
        return;
      }

      const lowerName = asset.name.toLowerCase();
      const isEpub = lowerName.endsWith('.epub');

      if (!isEpub && !lowerName.endsWith('.txt')) {
        Alert.alert('暂不支持该格式', '当前支持导入 TXT 与 EPUB 文件。');
        return;
      }

      setImporting(true);

      let message: string;

      if (isEpub) {
        const imported = await importEpubFile({
          uri: asset.uri,
          name: asset.name,
          size: asset.size,
        });

        message = `《${imported.title}》${imported.author ? ` · ${imported.author}` : ''}\n${imported.chapterCount} 章 · ${imported.characterCount} 字 · EPUB`;
      } else {
        const imported = await importTxtFile({
          uri: asset.uri,
          name: asset.name,
          size: asset.size,
        });

        message = `《${imported.title}》\n${imported.chapterCount} 章 · ${imported.characterCount} 字 · ${imported.encoding}`;
      }

      setKeyword('');
      setActiveGroup(BOOKSHELF_GROUP_ALL);
      setFavoriteOnly(false);
      await reload();

      Alert.alert('导入成功', message);
    } catch (error) {
      Alert.alert('导入失败', getErrorMessage(error));
    } finally {
      setImporting(false);
    }
  }, [importing, reload, setActiveGroup, setFavoriteOnly, setKeyword]);

  const contentWidth =
    Math.min(width, theme.layout.maxContentWidth) - theme.layout.screenPadding * 2;
  const gridGap = theme.spacing.md;
  const gridItemWidth = Math.floor((contentWidth - gridGap * 2) / 3);

  /** 点击直接阅读，长按进入书籍详情 */
  const openReader = (bookId: string) => {
    router.push({ pathname: '/reader/[id]', params: { id: bookId } });
  };

  const openDetail = (bookId: string) => {
    router.push({ pathname: '/book/[id]', params: { id: bookId } });
  };

  return (
    <Screen>
      <View style={[styles.header, { paddingTop: theme.spacing.md }]}>
        <AppText variant="largeTitle">书架</AppText>

        <View style={styles.headerActions}>
          <IconButton icon={Upload} label="导入 TXT" onPress={handleImport} />
          <IconButton
            icon={Search}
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

      {importing ? (
        <View
          style={[
            styles.importing,
            {
              backgroundColor: theme.colors.accentSoft,
              borderRadius: theme.radius.sm,
              paddingHorizontal: theme.spacing.md,
              paddingVertical: theme.spacing.sm,
              marginTop: theme.spacing.md,
            },
          ]}
        >
          <ActivityIndicator size="small" color={theme.colors.accent} />
          <AppText variant="footnote" color="accent">
            正在导入并解析章节
          </AppText>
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
        <Chip label="收藏" selected={favoriteOnly} onPress={() => setFavoriteOnly(!favoriteOnly)} />

        {groupOptions.map((option) => (
          <Chip
            key={option.value}
            label={option.label}
            selected={activeGroupId === option.value}
            onPress={() => setActiveGroup(option.value)}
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
            {favoriteOnly ? ' · 仅收藏' : ''}
          </AppText>

          {hasFilters ? (
            <AppText variant="footnote" color="accent" onPress={clearFilters}>
              清除筛选
            </AppText>
          ) : null}
        </View>

        {status === 'error' ? (
          <EmptyState
            icon={LibraryBig}
            title="书架加载失败"
            description={error ?? '请稍后重试'}
            actionLabel="重试"
            onActionPress={reload}
          />
        ) : isInitialLoading ? (
          <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
            <ActivityIndicator color={theme.colors.accent} />
            <AppText variant="footnote" color="secondaryLabel">
              正在读取书架
            </AppText>
          </View>
        ) : books.length === 0 ? (
          hasFilters ? (
            <EmptyState
              icon={LibraryBig}
              title="没有符合条件的书籍"
              description="换个关键词、分组，或关闭收藏筛选再试试"
              actionLabel="清除筛选"
              onActionPress={clearFilters}
            />
          ) : (
            <EmptyState
              icon={LibraryBig}
              title="书架还是空的"
              description="导入 TXT 文件后，书籍与章节目录会出现在这里"
              actionLabel="导入 TXT 文件"
              onActionPress={handleImport}
            />
          )
        ) : viewMode === 'grid' ? (
          <View style={[styles.grid, { columnGap: gridGap, rowGap: theme.spacing.xl }]}>
            {books.map((book) => (
              <BookGridItem
                key={book.id}
                book={book}
                width={gridItemWidth}
                onPress={() => openReader(book.id)}
                onLongPress={() => openDetail(book.id)}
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
                onPress={() => openReader(book.id)}
                onLongPress={() => openDetail(book.id)}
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
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  importing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});
