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
import {
  MIN_BEST_MATCH_SCORE,
  rankSearchBooks,
  searchBookDedupKey,
  type RankedSearchBook,
} from '@/utils/searchRanking';

/** 每个书源分组默认展示的条数，超出后折叠为「展开全部」。 */
const BOOKS_PER_SOURCE = 20;
/** 「最佳匹配」里最多展示的书目数。 */
const BEST_MATCH_LIMIT = 10;

type BookstoreMode = 'search' | 'explore';

const MODE_OPTIONS: readonly SegmentOption<BookstoreMode>[] = [
  { value: 'search', label: '搜索' },
  { value: 'explore', label: '发现' },
];

interface BestMatch {
  book: SourceSearchBook;
  group: SourceSearchGroup;
  score: number;
}

type ResultRow =
  | { kind: 'bestHeader'; key: string; count: number }
  | ({ kind: 'best'; key: string } & BestMatch)
  | { kind: 'group'; key: string; group: SourceSearchGroup }
  | { kind: 'book'; key: string; group: SourceSearchGroup; book: SourceSearchBook }
  | { kind: 'more'; key: string; group: SourceSearchGroup; expanded: boolean; hidden: number };

/** 书籍行的副标题：作者、最新章节，必要时追加来源书源。 */
function buildBookMeta(book: SourceSearchBook, extra?: string): string {
  return [book.author, book.latestChapter, extra].filter((value) => Boolean(value)).join(' · ');
}

interface SearchResultBookProps {
  book: SourceSearchBook;
  meta: string;
  onPress: () => void;
}

/** 搜索结果里的单本书目行，分组列表与「最佳匹配」共用。 */
function SearchResultBook({ book, meta, onPress }: SearchResultBookProps) {
  const theme = useAppTheme();

  return (
    <Pressable
      onPress={onPress}
      disabled={!book.bookUrl}
      accessibilityRole="button"
      accessibilityLabel={`查看 ${book.name}`}
      style={({ pressed }) => [
        styles.bookRow,
        {
          backgroundColor: pressed ? theme.colors.fill : theme.colors.surface,
          borderBottomColor: theme.colors.separator,
          opacity: book.bookUrl ? 1 : 0.6,
        },
      ]}
    >
      <View style={styles.bookText}>
        <AppText variant="body" numberOfLines={1}>
          {book.name}
        </AppText>

        <AppText
          variant="caption1"
          color="secondaryLabel"
          numberOfLines={1}
          style={{ marginTop: 2 }}
        >
          {meta || '无附加信息'}
        </AppText>
      </View>

      <ChevronRight size={16} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
    </Pressable>
  );
}

export default function BookstoreScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<BookstoreMode>('search');
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<MultiSourceSearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 本次结果对应的关键词，输入框后续编辑不影响已出结果的排序。 */
  const [searchedKeyword, setSearchedKeyword] = useState('');
  /** 已展开全部结果的书源 id。 */
  const [expandedSources, setExpandedSources] = useState<Record<string, boolean>>({});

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
      setSearchedKeyword(keyword);
      setExpandedSources({});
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

  /**
   * 关联度分析：各书源内部按书源缓存排序结果，并汇总跨书源的「最佳匹配」。
   * 只在结果或关键词变化时重算，展开/收起某个书源不会重复打分。
   */
  const analysis = useMemo(() => {
    if (!result) {
      return null;
    }

    const rankedBySource = new Map<string, RankedSearchBook[]>();
    const seenKeys = new Set<string>();
    const best: BestMatch[] = [];

    result.groups.forEach((group) => {
      const ranked = rankSearchBooks(group.books, searchedKeyword);

      rankedBySource.set(group.sourceId, ranked);

      ranked.forEach(({ book, score }) => {
        if (score < MIN_BEST_MATCH_SCORE) {
          return;
        }

        const dedupKey = searchBookDedupKey(book);

        if (seenKeys.has(dedupKey)) {
          return;
        }

        seenKeys.add(dedupKey);
        best.push({ book, group, score });
      });
    });

    best.sort((left, right) => right.score - left.score);

    return { rankedBySource, best };
  }, [result, searchedKeyword]);

  const rows = useMemo<ResultRow[]>(() => {
    if (!result || !analysis) {
      return [];
    }

    const list: ResultRow[] = [];

    if (analysis.best.length > 0) {
      list.push({ kind: 'bestHeader', key: 'best-header', count: analysis.best.length });

      analysis.best.slice(0, BEST_MATCH_LIMIT).forEach((match, index) => {
        list.push({ kind: 'best', key: `best-${index}`, ...match });
      });
    }

    result.groups.forEach((group) => {
      if (group.books.length === 0) {
        return;
      }

      const ranked = analysis.rankedBySource.get(group.sourceId) ?? [];
      const expanded = expandedSources[group.sourceId] === true;
      const visible = expanded ? ranked : ranked.slice(0, BOOKS_PER_SOURCE);

      list.push({ kind: 'group', key: `group-${group.sourceId}`, group });

      visible.forEach(({ book }, index) => {
        list.push({ kind: 'book', key: `book-${group.sourceId}-${index}`, group, book });
      });

      if (ranked.length > BOOKS_PER_SOURCE) {
        list.push({
          kind: 'more',
          key: `more-${group.sourceId}`,
          group,
          expanded,
          hidden: ranked.length - BOOKS_PER_SOURCE,
        });
      }
    });

    return list;
  }, [result, analysis, expandedSources]);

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
                if (item.kind === 'bestHeader') {
                  return (
                    <View style={[styles.groupHeader, { marginTop: theme.spacing.md }]}>
                      <AppText
                        variant="body"
                        color="accent"
                        style={styles.groupTitle}
                        numberOfLines={1}
                      >
                        最佳匹配
                      </AppText>

                      <AppText variant="caption1" color="tertiaryLabel">
                        {item.count > BEST_MATCH_LIMIT
                          ? `共 ${item.count} 部相关作品 · 显示前 ${BEST_MATCH_LIMIT} 部`
                          : `共 ${item.count} 部相关作品`}
                      </AppText>
                    </View>
                  );
                }

                if (item.kind === 'best') {
                  return (
                    <SearchResultBook
                      book={item.book}
                      meta={buildBookMeta(item.book, item.group.sourceName)}
                      onPress={() => openPreview(item.book, item.group.sourceId)}
                    />
                  );
                }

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

                if (item.kind === 'more') {
                  return (
                    <Pressable
                      onPress={() => {
                        setExpandedSources((prev) => {
                          const next = { ...prev };

                          if (next[item.group.sourceId]) {
                            delete next[item.group.sourceId];
                          } else {
                            next[item.group.sourceId] = true;
                          }

                          return next;
                        });
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={item.expanded ? '收起该来源结果' : '展开该来源全部结果'}
                      style={({ pressed }) => [
                        styles.moreRow,
                        { backgroundColor: pressed ? theme.colors.fill : 'transparent' },
                      ]}
                    >
                      <AppText variant="footnote" color="accent">
                        {item.expanded
                          ? '收起'
                          : `展开全部（另有 ${item.hidden} 条，共 ${item.group.books.length} 条）`}
                      </AppText>
                    </Pressable>
                  );
                }

                return (
                  <SearchResultBook
                    book={item.book}
                    meta={buildBookMeta(item.book)}
                    onPress={() => openPreview(item.book, item.group.sourceId)}
                  />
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
  moreRow: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
});
