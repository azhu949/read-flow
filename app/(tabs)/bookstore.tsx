import { useRouter } from 'expo-router';
import { ChevronRight, Clock3, Filter, Search, X } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { FormField } from '@/components/ui/FormField';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { SegmentedControl, type SegmentOption } from '@/components/ui/SegmentedControl';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
import { ExplorePane } from '@/features/bookstore/ExplorePane';
import {
  loadSearchCache,
  mergeCachedSearchGroups,
  saveSearchResults,
} from '@/services/searchCache';
import { loadSearchHistory, saveSearchHistory } from '@/services/searchHistory';
import {
  searchAcrossSources,
  searchSourcePage,
  type MultiSourceSearchResult,
  type SourceSearchGroup,
} from '@/services/sourceSearch';
import { useAppStore } from '@/stores/appStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import {
  MIN_BEST_MATCH_SCORE,
  normalizeSearchText,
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

function buildSearchResult(groups: SourceSearchGroup[]): MultiSourceSearchResult {
  return {
    groups,
    totalBooks: groups.reduce((total, group) => total + group.books.length, 0),
    searchedSources: groups.length,
    failedSources: groups.filter((group) => group.error !== null).length,
    canceled: false,
  };
}

function searchBookKey(book: SourceSearchBook): string {
  return book.bookUrl ? `url:${book.bookUrl}` : `name:${book.name}|${book.author ?? ''}`;
}

/** 把新一页的结果追加到已有列表，按详情地址（缺失时按书名 + 作者）去重。 */
function mergeSearchBooks(
  existing: readonly SourceSearchBook[],
  incoming: readonly SourceSearchBook[],
): { books: SourceSearchBook[]; added: number } {
  if (incoming.length === 0) {
    return { books: [...existing], added: 0 };
  }

  const keys = new Set(existing.map(searchBookKey));
  const books = [...existing];
  let added = 0;

  incoming.forEach((book) => {
    const key = searchBookKey(book);

    if (keys.has(key)) {
      return;
    }

    keys.add(key);
    books.push(book);
    added += 1;
  });

  return { books, added };
}

interface BestMatchCandidate {
  book: SourceSearchBook;
  group: SourceSearchGroup;
}

interface BestMatch {
  book: SourceSearchBook;
  group: SourceSearchGroup;
  score: number;
  /** 同一本书在各书源的全部候选，首项为匹配度最高的来源 */
  candidates: BestMatchCandidate[];
}

type ResultRow =
  | { kind: 'bestHeader'; key: string; count: number }
  | ({ kind: 'best'; key: string } & BestMatch)
  | { kind: 'group'; key: string; group: SourceSearchGroup }
  | { kind: 'book'; key: string; group: SourceSearchGroup; book: SourceSearchBook }
  | { kind: 'more'; key: string; group: SourceSearchGroup; expanded: boolean; hidden: number }
  | {
      kind: 'loadMore';
      key: string;
      group: SourceSearchGroup;
      nextPage: number;
      loading: boolean;
      error: string | null;
      ended: boolean;
    };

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
  /** 当前展示的是命中的搜索缓存，后台仍在刷新 */
  const [resultFromCache, setResultFromCache] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 本次结果对应的关键词，输入框后续编辑不影响已出结果的排序。 */
  const [searchedKeyword, setSearchedKeyword] = useState('');
  /** 已展开全部结果的书源 id。 */
  const [expandedSources, setExpandedSources] = useState<Record<string, boolean>>({});
  /** 正在选择书源的合并书籍；null 表示未打开选择面板 */
  const [sourcePicker, setSourcePicker] = useState<BestMatch | null>(null);
  /** 结果筛选：书名关键词、作者关键词与选中的书源 id，空表示不限制 */
  const [filterOpen, setFilterOpen] = useState(false);
  const [titleFilter, setTitleFilter] = useState('');
  const [authorFilter, setAuthorFilter] = useState('');
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  /** 各书源已加载到的页码与「加载更多」状态 */
  const [sourcePages, setSourcePages] = useState<Record<string, number>>({});
  const [loadingMoreSources, setLoadingMoreSources] = useState<Record<string, boolean>>({});
  const [endedSources, setEndedSources] = useState<Record<string, boolean>>({});
  const [loadMoreErrors, setLoadMoreErrors] = useState<Record<string, string>>({});
  /** 每次新搜索递增，用于忽略旧搜索期间发出的加载更多响应 */
  const searchTokenRef = useRef(0);

  const searchHistory = useAppStore((state) => state.searchHistory);
  const setSearchHistory = useAppStore((state) => state.setSearchHistory);
  const addSearchHistory = useAppStore((state) => state.addSearchHistory);
  const removeSearchHistory = useAppStore((state) => state.removeSearchHistory);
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
      setSourcePicker(null);
      setFilterOpen(false);
      setTitleFilter('');
      setAuthorFilter('');
      setSelectedSourceIds([]);
      searchTokenRef.current += 1;
      setSourcePages({});
      setLoadingMoreSources({});
      setEndedSources({});
      setLoadMoreErrors({});
      setSearching(true);
      setResult(null);
      setResultFromCache(false);
      setError(null);
      setProgress({ done: 0, total: 0 });

      try {
        const cachedGroups = await loadSearchCache(keyword);
        let activeSourceIds: readonly string[] | null = null;

        const data = await searchAcrossSources(
          keyword,
          (done, total) => {
            setProgress({ done, total });
          },
          {
            onSourcesResolved: (sourceIds) => {
              activeSourceIds = sourceIds;

              if (cachedGroups.length === 0) {
                return;
              }

              const allowedIds = new Set(sourceIds);
              const visibleCached = cachedGroups.filter((group) => allowedIds.has(group.sourceId));

              if (visibleCached.length > 0) {
                setResult(buildSearchResult(visibleCached));
                setResultFromCache(true);
              }
            },
            onUpdate: (partial) => {
              setResult(
                buildSearchResult(
                  mergeCachedSearchGroups(
                    cachedGroups,
                    partial.groups,
                    activeSourceIds ?? undefined,
                  ),
                ),
              );
            },
          },
        );

        setResult(
          buildSearchResult(
            mergeCachedSearchGroups(cachedGroups, data.groups, activeSourceIds ?? undefined),
          ),
        );
        setResultFromCache(false);
        void saveSearchResults(keyword, data.groups, {
          activeSourceIds: activeSourceIds ?? undefined,
        });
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

  const handleRemoveHistory = useCallback(
    (keyword: string) => {
      removeSearchHistory(keyword);
      void saveSearchHistory(useAppStore.getState().searchHistory);
    },
    [removeSearchHistory],
  );

  const handleSubmit = (value: string) => {
    if (searching) {
      return;
    }

    void runSearch(value);
  };

  const filteredGroups = useMemo<SourceSearchGroup[]>(() => {
    if (!result) {
      return [];
    }

    const titleNeedle = normalizeSearchText(titleFilter);
    const authorNeedle = normalizeSearchText(authorFilter);
    const allowedSources = selectedSourceIds.length > 0 ? new Set(selectedSourceIds) : null;

    return result.groups
      .filter((group) => !allowedSources || allowedSources.has(group.sourceId))
      .map((group) => {
        if (!titleNeedle && !authorNeedle) {
          return group;
        }

        const books = group.books.filter((book) => {
          if (titleNeedle && !normalizeSearchText(book.name).includes(titleNeedle)) {
            return false;
          }

          if (authorNeedle && !normalizeSearchText(book.author).includes(authorNeedle)) {
            return false;
          }

          return true;
        });

        return { ...group, books };
      });
  }, [authorFilter, result, selectedSourceIds, titleFilter]);

  const filteredTotalBooks = useMemo(
    () => filteredGroups.reduce((total, group) => total + group.books.length, 0),
    [filteredGroups],
  );

  const filterSourceOptions = useMemo(
    () => (result ? result.groups.filter((group) => group.books.length > 0) : []),
    [result],
  );

  const activeFilterCount =
    (titleFilter.trim().length > 0 ? 1 : 0) +
    (authorFilter.trim().length > 0 ? 1 : 0) +
    (selectedSourceIds.length > 0 ? 1 : 0);
  const filtersActive = activeFilterCount > 0;

  /**
   * 关联度分析：各书源内部按关联度排序结果，并按书名 + 作者把同书结果聚合为
   * 「最佳匹配」的多书源候选。只在结果、筛选条件或关键词变化时重算。
   */
  const analysis = useMemo(() => {
    if (!result) {
      return null;
    }

    const rankedBySource = new Map<string, RankedSearchBook[]>();
    const matchesByKey = new Map<string, BestMatch>();
    const seenCandidatesByKey = new Map<string, Set<string>>();

    filteredGroups.forEach((group) => {
      const ranked = rankSearchBooks(group.books, searchedKeyword);

      rankedBySource.set(group.sourceId, ranked);

      ranked.forEach(({ book, score }) => {
        if (score < MIN_BEST_MATCH_SCORE) {
          return;
        }

        const dedupKey = searchBookDedupKey(book);
        const candidateKey = `${group.sourceId}|${book.bookUrl ?? book.name}`;
        let seenCandidates = seenCandidatesByKey.get(dedupKey);

        if (!seenCandidates) {
          seenCandidates = new Set<string>();
          seenCandidatesByKey.set(dedupKey, seenCandidates);
        }

        if (seenCandidates.has(candidateKey)) {
          return;
        }

        seenCandidates.add(candidateKey);

        let match = matchesByKey.get(dedupKey);

        if (!match) {
          match = { book, group, score, candidates: [] };
          matchesByKey.set(dedupKey, match);
        }

        match.candidates.push({ book, group });
      });
    });

    const best = Array.from(matchesByKey.values()).sort((left, right) => right.score - left.score);

    return { rankedBySource, best };
  }, [filteredGroups, result, searchedKeyword]);

  const rows = useMemo<ResultRow[]>(() => {
    if (!analysis) {
      return [];
    }

    const list: ResultRow[] = [];

    if (analysis.best.length > 0) {
      list.push({ kind: 'bestHeader', key: 'best-header', count: analysis.best.length });

      analysis.best.slice(0, BEST_MATCH_LIMIT).forEach((match, index) => {
        list.push({ kind: 'best', key: `best-${index}`, ...match });
      });
    }

    filteredGroups.forEach((group) => {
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

      if (!searching && (expanded || ranked.length <= BOOKS_PER_SOURCE)) {
        list.push({
          kind: 'loadMore',
          key: `load-more-${group.sourceId}`,
          group,
          nextPage: (sourcePages[group.sourceId] ?? 1) + 1,
          loading: loadingMoreSources[group.sourceId] === true,
          error: loadMoreErrors[group.sourceId] ?? null,
          ended: endedSources[group.sourceId] === true,
        });
      }
    });

    return list;
  }, [
    analysis,
    endedSources,
    expandedSources,
    filteredGroups,
    loadMoreErrors,
    loadingMoreSources,
    searching,
    sourcePages,
  ]);

  const openPreview = (book: SourceSearchBook, sourceId: string) => {
    if (!book.bookUrl) {
      return;
    }

    router.push({
      pathname: '/source/preview',
      params: { sourceId, bookUrl: book.bookUrl, title: book.name },
    });
  };

  const handleBestMatchPress = (match: BestMatch) => {
    if (match.candidates.length <= 1) {
      const candidate = match.candidates[0];

      if (candidate) {
        openPreview(candidate.book, candidate.group.sourceId);
      }

      return;
    }

    setSourcePicker(match);
  };

  const chooseCandidate = (candidate: BestMatchCandidate) => {
    setSourcePicker(null);
    openPreview(candidate.book, candidate.group.sourceId);
  };

  const toggleSourceFilter = (sourceId: string) => {
    setSelectedSourceIds((previous) =>
      previous.includes(sourceId)
        ? previous.filter((id) => id !== sourceId)
        : [...previous, sourceId],
    );
  };

  const clearFilters = () => {
    setTitleFilter('');
    setAuthorFilter('');
    setSelectedSourceIds([]);
  };

  const loadMoreForSource = useCallback(
    async (group: SourceSearchGroup) => {
      const sourceId = group.sourceId;
      const keyword = searchedKeyword;
      const currentGroup = result?.groups.find((item) => item.sourceId === sourceId);

      if (!keyword || !currentGroup || loadingMoreSources[sourceId] || endedSources[sourceId]) {
        return;
      }

      const token = searchTokenRef.current;
      const page = (sourcePages[sourceId] ?? 1) + 1;

      setLoadingMoreSources((previous) => ({ ...previous, [sourceId]: true }));
      setLoadMoreErrors((previous) => {
        const next = { ...previous };
        delete next[sourceId];
        return next;
      });

      try {
        const pageResult = await searchSourcePage(sourceId, keyword, page);

        if (token !== searchTokenRef.current) {
          return;
        }

        if (pageResult.error) {
          setLoadMoreErrors((previous) => ({
            ...previous,
            [sourceId]: pageResult.error ?? '加载失败',
          }));
          return;
        }

        const merged = mergeSearchBooks(currentGroup.books, pageResult.books);

        if (merged.added === 0) {
          setEndedSources((previous) => ({ ...previous, [sourceId]: true }));
          return;
        }

        setSourcePages((previous) => ({ ...previous, [sourceId]: page }));
        setResult((previous) => {
          if (!previous) {
            return previous;
          }

          return buildSearchResult(
            previous.groups.map((item) =>
              item.sourceId === sourceId
                ? {
                    ...item,
                    books: merged.books,
                    elapsedMs: item.elapsedMs + pageResult.elapsedMs,
                  }
                : item,
            ),
          );
        });
      } catch (error) {
        if (token === searchTokenRef.current) {
          setLoadMoreErrors((previous) => ({
            ...previous,
            [sourceId]: getErrorMessage(error),
          }));
        }
      } finally {
        if (token === searchTokenRef.current) {
          setLoadingMoreSources((previous) => {
            const next = { ...previous };
            delete next[sourceId];
            return next;
          });
        }
      }
    },
    [endedSources, loadingMoreSources, result, searchedKeyword, sourcePages],
  );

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
                  ? `${resultFromCache ? '后台刷新' : '已搜索'} ${progress.done} / ${progress.total} 个书源`
                  : resultFromCache
                    ? '来自缓存，正在后台刷新'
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

        {result && (result.totalBooks > 0 || !searching) ? (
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
            <View style={{ flex: 1 }}>
              <View style={[styles.filterBar, { marginTop: theme.spacing.sm }]}>
                {filtersActive ? (
                  <AppText variant="caption1" color="accent" style={{ flex: 1 }}>
                    筛选后 {filteredTotalBooks} / {result.totalBooks} 条
                  </AppText>
                ) : (
                  <View style={{ flex: 1 }} />
                )}

                <Pressable
                  onPress={() => setFilterOpen((open) => !open)}
                  accessibilityRole="button"
                  accessibilityLabel={filterOpen ? '收起筛选面板' : '展开筛选面板'}
                  style={({ pressed }) => [
                    styles.filterButton,
                    {
                      backgroundColor: filtersActive ? theme.colors.accentSoft : theme.colors.fill,
                      borderRadius: theme.radius.pill,
                      opacity: pressed ? 0.65 : 1,
                    },
                  ]}
                >
                  <Filter
                    size={14}
                    strokeWidth={2.2}
                    color={filtersActive ? theme.colors.accent : theme.colors.secondaryLabel}
                  />
                  <AppText variant="footnote" color={filtersActive ? 'accent' : 'secondaryLabel'}>
                    {filtersActive ? `筛选 ${activeFilterCount}` : '筛选'}
                  </AppText>
                </Pressable>
              </View>

              {filterOpen ? (
                <Card style={{ marginTop: theme.spacing.sm }}>
                  <View style={{ gap: theme.spacing.sm }}>
                    <FormField
                      label="书名包含"
                      value={titleFilter}
                      onChangeText={setTitleFilter}
                      placeholder="输入书名关键词"
                    />
                    <FormField
                      label="作者包含"
                      value={authorFilter}
                      onChangeText={setAuthorFilter}
                      placeholder="输入作者关键词"
                    />
                  </View>

                  <View style={{ marginTop: theme.spacing.md }}>
                    <AppText variant="footnote" color="secondaryLabel">
                      书源
                    </AppText>

                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      style={{ marginTop: theme.spacing.xs }}
                      contentContainerStyle={{ gap: theme.spacing.sm }}
                    >
                      <Chip
                        label="全部"
                        selected={selectedSourceIds.length === 0}
                        onPress={() => setSelectedSourceIds([])}
                      />

                      {filterSourceOptions.map((group) => (
                        <Chip
                          key={group.sourceId}
                          label={group.sourceName}
                          selected={selectedSourceIds.includes(group.sourceId)}
                          onPress={() => toggleSourceFilter(group.sourceId)}
                        />
                      ))}
                    </ScrollView>
                  </View>

                  {filtersActive ? (
                    <Pressable
                      onPress={clearFilters}
                      accessibilityRole="button"
                      accessibilityLabel="清除筛选条件"
                      style={({ pressed }) => [
                        styles.clearFilterButton,
                        { opacity: pressed ? 0.65 : 1 },
                      ]}
                    >
                      <AppText variant="footnote" color="accent">
                        清除筛选
                      </AppText>
                    </Pressable>
                  ) : null}
                </Card>
              ) : null}

              {filteredTotalBooks === 0 && filtersActive ? (
                <EmptyState
                  icon={Search}
                  title="没有符合筛选条件的书籍"
                  description="调整书名、作者或书源筛选后再试"
                  actionLabel="清除筛选"
                  onActionPress={clearFilters}
                />
              ) : (
                <FlatList
                  data={rows}
                  keyExtractor={(item) => item.key}
                  style={{ flex: 1, marginTop: theme.spacing.sm }}
                  // 底部留白交给系统，按悬浮 Tab 栏的高度自动补上
                  contentInsetAdjustmentBehavior="automatic"
                  showsVerticalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  ListHeaderComponent={
                    <AppText
                      variant="caption1"
                      color="secondaryLabel"
                      style={{ paddingVertical: theme.spacing.sm }}
                    >
                      {resultFromCache
                        ? searching
                          ? `来自缓存 · 后台刷新中 · 已有 ${result.searchedSources} 个书源 · ${result.totalBooks} 条结果`
                          : `来自缓存 · 已搜索 ${result.searchedSources} 个书源 · ${result.totalBooks} 条结果`
                        : searching
                          ? `已返回 ${result.searchedSources} 个书源 · ${result.totalBooks} 条结果`
                          : `已搜索 ${result.searchedSources} 个书源 · ${result.totalBooks} 条结果`}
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
                          meta={buildBookMeta(item.book, `${item.candidates.length} 个来源`)}
                          onPress={() => handleBestMatchPress(item)}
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
                          accessibilityLabel={
                            item.expanded ? '收起该来源结果' : '展开该来源全部结果'
                          }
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

                    if (item.kind === 'loadMore') {
                      if (item.ended) {
                        return (
                          <View style={[styles.moreRow, { paddingVertical: 12 }]}>
                            <AppText variant="footnote" color="tertiaryLabel">
                              已加载全部结果
                            </AppText>
                          </View>
                        );
                      }

                      return (
                        <Pressable
                          onPress={() => void loadMoreForSource(item.group)}
                          disabled={item.loading}
                          accessibilityRole="button"
                          accessibilityLabel={
                            item.loading
                              ? `正在加载第 ${item.nextPage} 页`
                              : `加载 ${item.group.sourceName} 第 ${item.nextPage} 页`
                          }
                          style={({ pressed }) => [
                            styles.moreRow,
                            {
                              backgroundColor: pressed ? theme.colors.fill : 'transparent',
                              opacity: item.loading ? 0.7 : 1,
                            },
                          ]}
                        >
                          {item.loading ? (
                            <View style={styles.rowCenter}>
                              <ActivityIndicator size="small" color={theme.colors.accent} />
                              <AppText
                                variant="footnote"
                                color="secondaryLabel"
                                style={{ marginLeft: 8 }}
                              >
                                正在加载第 {item.nextPage} 页
                              </AppText>
                            </View>
                          ) : (
                            <AppText variant="footnote" color="accent">
                              {item.error
                                ? `加载失败，重试第 ${item.nextPage} 页`
                                : `加载更多（第 ${item.nextPage} 页）`}
                            </AppText>
                          )}

                          {!item.loading && item.error ? (
                            <AppText
                              variant="caption1"
                              color="danger"
                              numberOfLines={1}
                              style={{ marginTop: 2 }}
                            >
                              {item.error}
                            </AppText>
                          ) : null}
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
              )}
            </View>
          )
        ) : (
          <ScrollView
            style={{ flex: 1 }}
            contentInsetAdjustmentBehavior="automatic"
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
                    <View
                      key={keyword}
                      style={[
                        styles.historyItem,
                        {
                          backgroundColor: theme.colors.fill,
                          borderRadius: theme.radius.pill,
                        },
                      ]}
                    >
                      <Pressable
                        onPress={() => {
                          if (!searching) {
                            void runSearch(keyword);
                          }
                        }}
                        disabled={searching}
                        accessibilityRole="button"
                        accessibilityLabel={`搜索 ${keyword}`}
                        style={{
                          flexShrink: 1,
                          paddingVertical: theme.spacing.sm - 2,
                          paddingLeft: theme.spacing.md,
                        }}
                      >
                        <AppText variant="footnote" color="secondaryLabel" numberOfLines={1}>
                          {keyword}
                        </AppText>
                      </Pressable>

                      <Pressable
                        onPress={() => handleRemoveHistory(keyword)}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={`删除搜索历史 ${keyword}`}
                        style={{
                          paddingVertical: theme.spacing.sm - 2,
                          paddingLeft: theme.spacing.xs,
                          paddingRight: theme.spacing.md,
                        }}
                      >
                        <X size={12} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
                      </Pressable>
                    </View>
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

      <Modal
        visible={sourcePicker !== null}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setSourcePicker(null)}
      >
        <View style={[styles.pickerOverlay, { backgroundColor: theme.colors.overlay }]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setSourcePicker(null)}
            accessibilityLabel="关闭书源选择"
          />

          <View
            style={[
              styles.pickerSheet,
              { backgroundColor: theme.colors.surface, borderRadius: theme.radius.xl },
            ]}
          >
            <View style={[styles.pickerHeader, { borderBottomColor: theme.colors.separator }]}>
              <AppText variant="body" numberOfLines={1} style={{ fontWeight: '600' }}>
                {sourcePicker?.book.name ?? ''}
              </AppText>

              <AppText variant="caption1" color="secondaryLabel" style={{ marginTop: 4 }}>
                选择书源查看详情（共 {sourcePicker?.candidates.length ?? 0} 个来源）
              </AppText>
            </View>

            <ScrollView style={styles.pickerList} showsVerticalScrollIndicator={false}>
              {sourcePicker?.candidates.map((candidate, index) => (
                <Pressable
                  key={`${candidate.group.sourceId}-${index}`}
                  onPress={() => chooseCandidate(candidate)}
                  disabled={!candidate.book.bookUrl}
                  accessibilityRole="button"
                  accessibilityLabel={`使用 ${candidate.group.sourceName} 查看 ${candidate.book.name}`}
                  style={({ pressed }) => [
                    styles.candidateRow,
                    {
                      backgroundColor: pressed ? theme.colors.fill : 'transparent',
                      borderTopWidth: index === 0 ? 0 : StyleSheet.hairlineWidth,
                      borderTopColor: theme.colors.separator,
                      opacity: candidate.book.bookUrl ? 1 : 0.6,
                    },
                  ]}
                >
                  <View style={styles.bookText}>
                    <AppText variant="body" numberOfLines={1}>
                      {candidate.group.sourceName}
                    </AppText>

                    <AppText
                      variant="caption1"
                      color="secondaryLabel"
                      numberOfLines={1}
                      style={{ marginTop: 2 }}
                    >
                      {buildBookMeta(candidate.book) || '无附加信息'}
                    </AppText>
                  </View>

                  <ChevronRight size={16} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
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
  historyItem: {
    flexDirection: 'row',
    alignItems: 'center',
    maxWidth: '100%',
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
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  filterButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  clearFilterButton: {
    alignSelf: 'flex-start',
    marginTop: 12,
    paddingVertical: 4,
  },
  pickerOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    padding: 16,
  },
  pickerSheet: {
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    overflow: 'hidden',
  },
  pickerHeader: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pickerList: {
    maxHeight: 420,
  },
  candidateRow: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 20,
  },
});
