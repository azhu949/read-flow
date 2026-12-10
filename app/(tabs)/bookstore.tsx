import { useRouter } from 'expo-router';
import { ChevronDown, ChevronRight, Clock3, Search } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
import { loadSearchHistory, saveSearchHistory } from '@/services/searchHistory';
import {
  aggregateSearchResults,
  searchAcrossSources,
  type AggregatedSearchBook,
  type AggregatedSearchEntry,
  type MultiSourceSearchResult,
  type SourceSearchGroup,
} from '@/services/sourceSearch';
import { useAppStore } from '@/stores/appStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const BOOKS_PER_SOURCE = 20;

type ResultMode = 'book' | 'source';

const RESULT_MODES = [
  { value: 'book' as const, label: '同名聚合' },
  { value: 'source' as const, label: '按书源' },
];

type ResultRow =
  | { kind: 'group'; key: string; group: SourceSearchGroup }
  | { kind: 'book'; key: string; group: SourceSearchGroup; book: SourceSearchBook }
  | { kind: 'aggregate'; key: string; book: AggregatedSearchBook; expanded: boolean }
  | { kind: 'entry'; key: string; entry: AggregatedSearchEntry; last: boolean };

export default function BookstoreScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<MultiSourceSearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<ResultMode>('book');
  const [expandedKeys, setExpandedKeys] = useState<string[]>([]);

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
      setExpandedKeys([]);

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

  const aggregates = useMemo(() => (result ? aggregateSearchResults(result.groups) : []), [result]);

  const rows = useMemo<ResultRow[]>(() => {
    if (!result) {
      return [];
    }

    const list: ResultRow[] = [];

    if (mode === 'book') {
      aggregates.forEach((book) => {
        const expanded = expandedKeys.includes(book.key);
        list.push({ kind: 'aggregate', key: `aggregate-${book.key}`, book, expanded });

        if (!expanded) {
          return;
        }

        book.entries.forEach((entry, index) => {
          list.push({
            kind: 'entry',
            key: `entry-${book.key}-${entry.sourceId}-${index}`,
            entry,
            last: index === book.entries.length - 1,
          });
        });
      });

      return list;
    }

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
  }, [aggregates, expandedKeys, mode, result]);

  const toggleAggregate = (key: string) => {
    setExpandedKeys((keys) =>
      keys.includes(key) ? keys.filter((item) => item !== key) : [...keys, key],
    );
  };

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
        <SearchInput
          value={query}
          placeholder="搜索书名、作者"
          onChangeText={setQuery}
          onSubmit={handleSubmit}
        />
      </View>

      {result && result.totalBooks > 0 ? (
        <View style={{ marginTop: theme.spacing.sm }}>
          <SegmentedControl options={RESULT_MODES} value={mode} onChange={setMode} />
        </View>
      ) : null}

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
                已搜索 {result.searchedSources} 个书源
                {mode === 'book'
                  ? ` · ${aggregates.length} 本书 · ${result.totalBooks} 条结果`
                  : ` · ${result.totalBooks} 条结果`}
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

              if (item.kind === 'aggregate') {
                const entries = item.book.entries;
                const single = entries[0] ?? null;
                const canExpand = entries.length > 1;

                return (
                  <Pressable
                    onPress={() => {
                      if (canExpand) {
                        toggleAggregate(item.book.key);
                        return;
                      }

                      if (single) {
                        openPreview(single.book, single.sourceId);
                      }
                    }}
                    disabled={!canExpand && !single?.book.bookUrl}
                    accessibilityRole="button"
                    accessibilityLabel={`查看 ${item.book.name}`}
                    style={({ pressed }) => [
                      styles.bookRow,
                      {
                        backgroundColor: pressed ? theme.colors.fill : theme.colors.surface,
                        borderBottomColor: theme.colors.separator,
                        opacity: canExpand || single?.book.bookUrl ? 1 : 0.6,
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
                        {[
                          item.book.author,
                          canExpand ? `${entries.length} 个书源` : single?.sourceName,
                        ]
                          .filter((value) => Boolean(value))
                          .join(' · ') || '无附加信息'}
                      </AppText>
                    </View>

                    {canExpand ? (
                      item.expanded ? (
                        <ChevronDown
                          size={16}
                          strokeWidth={2.2}
                          color={theme.colors.tertiaryLabel}
                        />
                      ) : (
                        <ChevronRight
                          size={16}
                          strokeWidth={2.2}
                          color={theme.colors.tertiaryLabel}
                        />
                      )
                    ) : (
                      <ChevronRight
                        size={16}
                        strokeWidth={2.2}
                        color={theme.colors.tertiaryLabel}
                      />
                    )}
                  </Pressable>
                );
              }

              if (item.kind === 'entry') {
                return (
                  <Pressable
                    onPress={() => openPreview(item.entry.book, item.entry.sourceId)}
                    disabled={!item.entry.book.bookUrl}
                    accessibilityRole="button"
                    accessibilityLabel={`在 ${item.entry.sourceName} 查看 ${item.entry.book.name}`}
                    style={({ pressed }) => [
                      styles.entryRow,
                      {
                        backgroundColor: pressed ? theme.colors.fill : theme.colors.surface,
                        borderBottomColor: theme.colors.separator,
                        borderBottomWidth: item.last ? 0 : StyleSheet.hairlineWidth,
                        opacity: item.entry.book.bookUrl ? 1 : 0.6,
                      },
                    ]}
                  >
                    <AppText variant="body" numberOfLines={1} style={styles.entrySource}>
                      {item.entry.sourceName}
                    </AppText>

                    <AppText
                      variant="caption1"
                      color="secondaryLabel"
                      numberOfLines={1}
                      style={styles.entryDetail}
                    >
                      {item.entry.book.latestChapter ??
                        (item.entry.book.bookUrl ? '暂无最新章节' : '缺少详情地址')}
                    </AppText>

                    <ChevronRight size={14} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
                  </Pressable>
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
    </Screen>
  );
}

const styles = StyleSheet.create({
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
  entryRow: {
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingLeft: 32,
    paddingRight: 16,
  },
  entrySource: {
    flexShrink: 0,
    maxWidth: 148,
  },
  entryDetail: {
    flex: 1,
    textAlign: 'right',
  },
});
