import { useRouter } from 'expo-router';
import { ChevronRight, Clock3, Search } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { SegmentedControl, type SegmentOption } from '@/components/ui/SegmentedControl';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
import { ExplorePane } from '@/features/bookstore/ExplorePane';
import { loadSearchHistory, saveSearchHistory } from '@/services/searchHistory';
import {
  searchAcrossSources,
  type MultiSourceSearchResult,
  type SourceSearchGroup,
} from '@/services/sourceSearch';
import { useAppStore } from '@/stores/appStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const BOOKS_PER_SOURCE = 20;

type BookstoreMode = 'search' | 'explore';

const MODE_OPTIONS: readonly SegmentOption<BookstoreMode>[] = [
  { value: 'search', label: '搜索' },
  { value: 'explore', label: '发现' },
];

type ResultRow =
  | { kind: 'group'; key: string; group: SourceSearchGroup }
  | { kind: 'book'; key: string; group: SourceSearchGroup; book: SourceSearchBook };

export default function BookstoreScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<BookstoreMode>('search');
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<MultiSourceSearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const searchHistory = useAppStore((state) => state.searchHistory);
  const setSearchHistory = useAppStore((state) => state.setSearchHistory);
  const addSearchHistory = useAppStore((state) => state.addSearchHistory);
  const clearSearchHistory = useAppStore((state) => state.clearSearchHistory);

  useEffect(() => {
    let active = true;

    void loadSearchHistory().then((history) => {
      if (active && history.length > 0) {
        setSearchHistory(history);
      }
    });

    return () => {
      active = false;
    };
  }, [setSearchHistory]);

  const runSearch = useCallback(
    async (value: string) => {
      const keyword = value.trim();

      if (!keyword) {
        return;
      }

      addSearchHistory(keyword);
      void saveSearchHistory(useAppStore.getState().searchHistory);
      setQuery(keyword);
      setSearching(true);
      setResult(null);
      setError(null);
      setProgress({ done: 0, total: 0 });

      try {
        const data = await searchAcrossSources(keyword, (done, total) => {
          setProgress({ done, total });
        });

        setResult(data);
      } catch (searchError) {
        setError(getErrorMessage(searchError));
      } finally {
        setSearching(false);
        setProgress(null);
      }
    },
    [addSearchHistory],
  );

  const handleClearHistory = useCallback(() => {
    clearSearchHistory();
    void saveSearchHistory([]);
  }, [clearSearchHistory]);

  const handleSubmit = (value: string) => {
    if (searching) {
      return;
    }

    void runSearch(value);
  };

  const rows = useMemo<ResultRow[]>(() => {
    if (!result) {
      return [];
    }

    const list: ResultRow[] = [];

    result.groups.forEach((group) => {
      if (group.books.length === 0) {
        return;
      }

      list.push({ kind: 'group', key: `group-${group.sourceId}`, group });
      group.books.slice(0, BOOKS_PER_SOURCE).forEach((book, index) => {
        list.push({ kind: 'book', key: `book-${group.sourceId}-${index}`, group, book });
      });
    });

    return list;
  }, [result]);

  const openPreview = (book: SourceSearchBook, sourceId: string) => {
    if (!book.bookUrl) {
      return;
    }

    router.push({
      pathname: '/source/preview',
      params: { sourceId, bookUrl: book.bookUrl, title: book.name },
    });
  };

  return (
    <Screen>
      <View style={{ paddingTop: theme.spacing.md }}>
        <AppText variant="largeTitle">书城</AppText>
      </View>

      <View style={{ marginTop: theme.spacing.lg }}>
        <SegmentedControl options={MODE_OPTIONS} value={mode} onChange={setMode} />
      </View>

      <View style={[styles.pane, mode !== 'search' ? styles.hidden : null]}>
        <View style={{ marginTop: theme.spacing.lg }}>
          <SearchInput
            value={query}
            placeholder="搜索书名、作者"
            onChangeText={setQuery}
            onSubmit={handleSubmit}
          />
        </View>

        {searching ? (
          <Card style={{ marginTop: theme.spacing.md }}>
            <View style={styles.rowCenter}>
              <ActivityIndicator size="small" color={theme.colors.accent} />

              <AppText variant="footnote" color="secondaryLabel" style={{ marginLeft: 8 }}>
                {progress && progress.total > 0
                  ? `已搜索 ${progress.done} / ${progress.total} 个书源`
                  : '正在准备搜索'}
              </AppText>
            </View>
          </Card>
        ) : null}

        {error ? (
          <Card style={{ marginTop: theme.spacing.md }}>
            <AppText variant="subheadline" color="danger">
              搜索失败
            </AppText>

            <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: 6 }}>
              {error}
            </AppText>
          </Card>
        ) : null}

        {result ? (
          result.totalBooks === 0 ? (
            <EmptyState
              icon={Search}
              title="没有找到相关书籍"
              description={
                result.failedSources > 0
                  ? `${result.failedSources} 个书源请求失败，可稍后重试或到书源页测试`
                  : `已搜索 ${result.searchedSources} 个书源，换个关键词试试`
              }
            />
          ) : (
            <FlatList
              data={rows}
              keyExtractor={(item) => item.key}
              style={{ flex: 1, marginTop: theme.spacing.sm }}
              showsVerticalScrollIndicator={false}
              ListHeaderComponent={
                <AppText
                  variant="caption1"
                  color="secondaryLabel"
                  style={{ paddingVertical: theme.spacing.sm }}
                >
                  已搜索 {result.searchedSources} 个书源 · {result.totalBooks} 条结果
                  {result.failedSources > 0 ? ` · ${result.failedSources} 个失败` : ''}
                </AppText>
              }
              renderItem={({ item }) => {
                if (item.kind === 'group') {
                  return (
                    <View style={[styles.groupHeader, { marginTop: theme.spacing.md }]}>
                      <AppText variant="body" style={styles.groupTitle} numberOfLines={1}>
                        {item.group.sourceName}
                      </AppText>

                      <AppText variant="caption1" color="tertiaryLabel">
                        {item.group.books.length} 条 · {item.group.elapsedMs} ms
                      </AppText>
                    </View>
                  );
                }

                return (
                  <Pressable
                    onPress={() => openPreview(item.book, item.group.sourceId)}
                    disabled={!item.book.bookUrl}
                    accessibilityRole="button"
                    accessibilityLabel={`查看 ${item.book.name}`}
                    style={({ pressed }) => [
                      styles.bookRow,
                      {
                        backgroundColor: pressed ? theme.colors.fill : theme.colors.surface,
                        borderBottomColor: theme.colors.separator,
                        opacity: item.book.bookUrl ? 1 : 0.6,
                      },
                    ]}
                  >
                    <View style={styles.bookText}>
                      <AppText variant="body" numberOfLines={1}>
                        {item.book.name}
                      </AppText>

                      <AppText
                        variant="caption1"
                        color="secondaryLabel"
                        numberOfLines={1}
                        style={{ marginTop: 2 }}
                      >
                        {[item.book.author, item.book.latestChapter]
                          .filter((value) => Boolean(value))
                          .join(' · ') || '无附加信息'}
                      </AppText>
                    </View>

                    <ChevronRight size={16} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
                  </Pressable>
                );
              }}
            />
          )
        ) : (
          <ScrollView
            style={{ flex: 1 }}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
          >
            <View style={{ marginTop: theme.layout.sectionGap }}>
              <SectionHeader
                title="搜索历史"
                actionLabel={searchHistory.length > 0 ? '清空' : undefined}
                onActionPress={searchHistory.length > 0 ? handleClearHistory : undefined}
              />

              {searchHistory.length > 0 ? (
                <View style={[styles.historyRow, { gap: theme.spacing.sm }]}>
                  {searchHistory.map((keyword) => (
                    <Chip
                      key={keyword}
                      label={keyword}
                      onPress={() => {
                        if (!searching) {
                          void runSearch(keyword);
                        }
                      }}
                    />
                  ))}
                </View>
              ) : (
                <EmptyState
                  icon={Clock3}
                  title="暂无搜索历史"
                  description="搜索过的关键词会保存在这里，方便再次查找"
                />
              )}
            </View>
          </ScrollView>
        )}
      </View>

      <View style={[styles.pane, mode !== 'explore' ? styles.hidden : null]}>
        <ExplorePane active={mode === 'explore'} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  pane: {
    flex: 1,
  },
  hidden: {
    display: 'none',
  },
  rowCenter: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  historyRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 4,
    paddingBottom: 6,
  },
  groupTitle: {
    flex: 1,
    fontWeight: '600',
  },
  bookRow: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  bookText: {
    flex: 1,
  },
});
