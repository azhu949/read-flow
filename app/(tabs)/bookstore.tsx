import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Keyboard, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { FormField } from '@/components/ui/FormField';
import { Screen } from '@/components/ui/Screen';
import { Spinner } from '@/components/ui/Spinner';
import { TextButton } from '@/components/ui/TextButton';
import { hasRuleBookUrl, type SourceSearchBook } from '@/engine/source/legadoSearch';
import { BookshelfGlass } from '@/features/bookshelf/components/BookshelfGlass';
import {
  BookstoreModeSwitch,
  type BookstoreMode,
} from '@/features/bookstore/components/BookstoreModeSwitch';
import { BookstoreSearchField } from '@/features/bookstore/components/BookstoreSearchField';
import { PillTabs } from '@/features/bookstore/components/PillTabs';
import { SearchHistoryRow } from '@/features/bookstore/components/SearchHistoryRow';
import { SearchResultRow } from '@/features/bookstore/components/SearchResultRow';
import {
  SourcePickerSheet,
  type SourcePickerItem,
} from '@/features/bookstore/components/SourcePickerSheet';
import { ExplorePane } from '@/features/bookstore/ExplorePane';
import { SourceChoiceChip } from '@/features/source/components/SourceChoiceChip';
import { SourceEmptyState } from '@/features/source/components/SourceEmptyState';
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
  BUCKET_PRIORITY,
  MIN_BEST_MATCH_SCORE,
  mergeSearchItems,
  normalizeSearchText,
  rankSearchBooks,
  scoreBookMatch,
  type RankedSearchBook,
  type SearchItemSource,
  type SearchMergeBucket,
  type SearchResultItem,
} from '@/utils/searchRanking';

/** 每个书源分组默认展示的条数，超出后折叠为「展开全部」。 */
const BOOKS_PER_SOURCE = 20;
/** 「最佳匹配」里最多展示的书目数。 */
const BEST_MATCH_LIMIT = 10;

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
  return hasRuleBookUrl(book) ? `url:${book.bookUrl}` : `name:${book.name}|${book.author ?? ''}`;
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
  /** 所属合并桶：equal / tags / contains / other */
  bucket: SearchMergeBucket;
  /** 同一本书在各书源的全部候选，首项为匹配度最高的来源 */
  candidates: BestMatchCandidate[];
  /** 去重后的来源列表（mergeSearchItems 的 origins） */
  origins: SearchItemSource[];
}

interface BestSection {
  kind: 'best';
  key: string;
  totalCount: number;
  matches: BestMatch[];
}

interface SourceSection {
  kind: 'source';
  key: string;
  group: SourceSearchGroup;
  /** 已按展开状态截取后的可见条目 */
  visible: RankedSearchBook[];
  hiddenCount: number;
  expanded: boolean;
  showLoadMore: boolean;
  nextPage: number;
  loadingMore: boolean;
  loadMoreError: string | null;
  ended: boolean;
}

type ResultSection = BestSection | SourceSection;

/** 书籍行的副标题：作者、最新章节，必要时追加来源书源。 */
function buildBookMeta(book: SourceSearchBook, extra?: string): string {
  return [
    book.author,
    book.latestChapter,
    book.updateTime ? `更新 ${book.updateTime}` : null,
    extra,
  ]
    .filter((value) => Boolean(value))
    .join(' · ');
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
      const token = searchTokenRef.current;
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

        if (token !== searchTokenRef.current) {
          return;
        }

        let activeSourceIds: readonly string[] | null = null;

        const data = await searchAcrossSources(
          keyword,
          (done, total) => {
            if (token === searchTokenRef.current) {
              setProgress({ done, total });
            }
          },
          {
            onSourcesResolved: (sourceIds) => {
              if (token !== searchTokenRef.current) {
                return;
              }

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
              if (token !== searchTokenRef.current) {
                return;
              }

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

        if (token !== searchTokenRef.current) {
          return;
        }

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
        if (token === searchTokenRef.current) {
          setError(getErrorMessage(searchError));
        }
      } finally {
        if (token === searchTokenRef.current) {
          setSearching(false);
          setProgress(null);
        }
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

  /** 点「取消」：让进行中的搜索失效，清空关键词与结果，回到搜索历史。 */
  const handleCancelSearch = useCallback(() => {
    searchTokenRef.current += 1;
    Keyboard.dismiss();
    setQuery('');
    setSearchedKeyword('');
    setSearching(false);
    setProgress(null);
    setResult(null);
    setResultFromCache(false);
    setError(null);
    setExpandedSources({});
    setSourcePicker(null);
    setFilterOpen(false);
    setTitleFilter('');
    setAuthorFilter('');
    setSelectedSourceIds([]);
    setSourcePages({});
    setLoadingMoreSources({});
    setEndedSources({});
    setLoadMoreErrors({});
  }, []);

  const canCancelSearch = searching || result !== null || error !== null || query.trim().length > 0;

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

  const sourceFilterTabs = useMemo(
    () => [
      { key: '__all__', label: '全部', selected: selectedSourceIds.length === 0 },
      ...filterSourceOptions.map((group) => ({
        key: group.sourceId,
        label: group.sourceName,
        selected: selectedSourceIds.includes(group.sourceId),
      })),
    ],
    [filterSourceOptions, selectedSourceIds],
  );

  const activeFilterCount =
    (titleFilter.trim().length > 0 ? 1 : 0) +
    (authorFilter.trim().length > 0 ? 1 : 0) +
    (selectedSourceIds.length > 0 ? 1 : 0);
  const filtersActive = activeFilterCount > 0;

  /**
   * 关联度分析：各书源内部按关联度排序结果，再用 mergeSearchItems 的四桶算法
   * 做跨书源合并（equal / tags / contains 优先，桶内按来源数降序），
   * 同名同作者合并 origins 作为「最佳匹配」的多书源候选；「最佳匹配」在截断前
   * 再按桶优先级、关联度降序、来源数降序排序，保留相关性语义。
   * 只在结果、筛选条件或关键词变化时重算。
   */
  const analysis = useMemo(() => {
    if (!result) {
      return null;
    }

    const rankedBySource = new Map<string, RankedSearchBook[]>();
    const groupById = new Map<string, SourceSearchGroup>();
    const mergeInput: SearchResultItem[] = [];

    filteredGroups.forEach((group) => {
      const ranked = rankSearchBooks(group.books, searchedKeyword);

      rankedBySource.set(group.sourceId, ranked);
      groupById.set(group.sourceId, group);

      const source: SearchItemSource = {
        sourceId: group.sourceId,
        sourceName: group.sourceName,
        sourceUrl: group.sourceUrl,
      };

      ranked.forEach(({ book }) => {
        mergeInput.push({ book, source });
      });
    });

    const merged = mergeSearchItems(mergeInput, searchedKeyword, {
      precision: false,
      // 书城结果来自不同站点，书名/作者常有书名号与空白差异，沿用过滤使用的归一化
      normalizeText: normalizeSearchText,
    });

    const best: BestMatch[] = [];

    merged.forEach((item) => {
      const score = scoreBookMatch(item.book, searchedKeyword);

      if (score < MIN_BEST_MATCH_SCORE) {
        return;
      }

      const candidates: BestMatchCandidate[] = [];

      item.candidates.forEach((candidate) => {
        const group = groupById.get(candidate.source.sourceId);

        if (group) {
          candidates.push({ book: candidate.book, group });
        }
      });

      const primary = candidates[0];

      if (!primary) {
        return;
      }

      best.push({
        book: item.book,
        group: primary.group,
        score,
        bucket: item.bucket,
        candidates,
        origins: item.origins,
      });
    });

    best.sort(
      (left, right) =>
        BUCKET_PRIORITY[left.bucket] - BUCKET_PRIORITY[right.bucket] ||
        right.score - left.score ||
        right.origins.length - left.origins.length,
    );

    return { rankedBySource, best };
  }, [filteredGroups, result, searchedKeyword]);

  const sections = useMemo<ResultSection[]>(() => {
    if (!analysis) {
      return [];
    }

    const list: ResultSection[] = [];

    if (analysis.best.length > 0) {
      list.push({
        kind: 'best',
        key: 'best',
        totalCount: analysis.best.length,
        matches: analysis.best.slice(0, BEST_MATCH_LIMIT),
      });
    }

    filteredGroups.forEach((group) => {
      if (group.books.length === 0) {
        return;
      }

      const ranked = analysis.rankedBySource.get(group.sourceId) ?? [];
      const expanded = expandedSources[group.sourceId] === true;
      const visible = expanded ? ranked : ranked.slice(0, BOOKS_PER_SOURCE);

      list.push({
        kind: 'source',
        key: `group-${group.sourceId}`,
        group,
        visible,
        hiddenCount: ranked.length > BOOKS_PER_SOURCE ? ranked.length - BOOKS_PER_SOURCE : 0,
        expanded,
        showLoadMore: !searching && (expanded || ranked.length <= BOOKS_PER_SOURCE),
        nextPage: (sourcePages[group.sourceId] ?? 1) + 1,
        loadingMore: loadingMoreSources[group.sourceId] === true,
        loadMoreError: loadMoreErrors[group.sourceId] ?? null,
        ended: endedSources[group.sourceId] === true,
      });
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
    if (!hasRuleBookUrl(book)) {
      return;
    }

    router.push({
      pathname: '/source/preview',
      params: { sourceId, bookUrl: book.bookUrl, title: book.name, bookType: book.type },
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

  const handleSourceFilterTab = (key: string) => {
    if (key === '__all__') {
      setSelectedSourceIds([]);
      return;
    }

    toggleSourceFilter(key);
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

  const sourcePickerItems: SourcePickerItem[] =
    sourcePicker?.candidates.map((candidate, index) => ({
      key: `${candidate.group.sourceId}-${index}`,
      title: candidate.group.sourceName,
      meta: buildBookMeta(candidate.book) || '无附加信息',
      disabled: !hasRuleBookUrl(candidate.book),
      accessibilityLabel: `使用 ${candidate.group.sourceName} 查看 ${candidate.book.name}`,
      onPress: () => chooseCandidate(candidate),
    })) ?? [];

  const toggleExpanded = (sourceId: string) => {
    setExpandedSources((prev) => {
      const next = { ...prev };

      if (next[sourceId]) {
        delete next[sourceId];
      } else {
        next[sourceId] = true;
      }

      return next;
    });
  };

  return (
    <Screen>
      <View style={[styles.header, { paddingTop: theme.spacing.md }]}>
        <AppText variant="largeTitle" numberOfLines={1} style={styles.title}>
          书城
        </AppText>

        <BookshelfGlass style={styles.modeCapsule}>
          <BookstoreModeSwitch mode={mode} onChange={setMode} />
        </BookshelfGlass>
      </View>

      <View style={[styles.pane, mode !== 'search' ? styles.hidden : null]}>
        <View style={[styles.searchRow, { marginTop: theme.spacing.md, gap: theme.spacing.md }]}>
          <View style={styles.searchField}>
            <BookstoreSearchField
              value={query}
              placeholder="搜索书名、作者"
              onChangeText={setQuery}
              onSubmit={handleSubmit}
              accessibilityLabel="搜索书城"
            />
          </View>

          {canCancelSearch ? (
            <TextButton
              label="取消"
              size="body"
              onPress={handleCancelSearch}
              accessibilityLabel="取消搜索"
            />
          ) : null}
        </View>

        {searching ? (
          <View style={[styles.progressRow, { marginTop: theme.spacing.md }]}>
            <Spinner size="small" />

            <AppText variant="footnote" color="secondaryLabel">
              {progress && progress.total > 0
                ? `${resultFromCache ? '后台刷新' : '已搜索'} ${progress.done} / ${progress.total} 个书源`
                : resultFromCache
                  ? '来自缓存，正在后台刷新'
                  : '正在准备搜索'}
            </AppText>
          </View>
        ) : null}

        {error ? (
          <Card style={{ marginTop: theme.spacing.md }}>
            <AppText variant="subheadline" color="danger">
              搜索失败
            </AppText>

            <AppText
              variant="footnote"
              color="secondaryLabel"
              style={{ marginTop: theme.spacing.xs }}
            >
              {error}
            </AppText>
          </Card>
        ) : null}

        {result && (result.totalBooks > 0 || !searching) ? (
          result.totalBooks === 0 ? (
            <SourceEmptyState
              symbol="magnifyingglass"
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

                <SourceChoiceChip
                  symbol="line.3.horizontal.decrease"
                  label={filtersActive ? `筛选 ${activeFilterCount}` : '筛选'}
                  selected={filtersActive}
                  onPress={() => setFilterOpen((open) => !open)}
                  accessibilityLabel={filterOpen ? '收起筛选面板' : '展开筛选面板'}
                />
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

                    <View style={{ marginTop: theme.spacing.xs }}>
                      <PillTabs tabs={sourceFilterTabs} onSelect={handleSourceFilterTab} />
                    </View>
                  </View>

                  {filtersActive ? (
                    <View style={{ marginTop: theme.spacing.md }}>
                      <TextButton
                        label="清除筛选"
                        size="footnote"
                        onPress={clearFilters}
                        accessibilityLabel="清除筛选条件"
                      />
                    </View>
                  ) : null}
                </Card>
              ) : null}

              {filteredTotalBooks === 0 && filtersActive ? (
                <SourceEmptyState
                  symbol="magnifyingglass"
                  title="没有符合筛选条件的书籍"
                  description="调整书名、作者或书源筛选后再试"
                  actionLabel="清除筛选"
                  onAction={clearFilters}
                />
              ) : (
                <FlatList
                  data={sections}
                  keyExtractor={(item) => item.key}
                  style={{ flex: 1, marginTop: theme.spacing.sm }}
                  // 底部留白交给系统，按悬浮 Tab 栏的高度自动补上
                  contentInsetAdjustmentBehavior="automatic"
                  showsVerticalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
                  ListHeaderComponent={
                    <AppText
                      variant="caption1"
                      color="secondaryLabel"
                      style={{ paddingVertical: theme.spacing.sm, marginLeft: theme.spacing.xs }}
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
                    if (item.kind === 'best') {
                      return (
                        <View style={{ marginTop: theme.spacing.md }}>
                          <View
                            style={[
                              styles.sectionHeader,
                              {
                                marginBottom: theme.spacing.sm,
                                marginHorizontal: theme.spacing.xs,
                              },
                            ]}
                          >
                            <AppText variant="title3" numberOfLines={1} style={styles.sectionTitle}>
                              最佳匹配
                            </AppText>

                            <AppText variant="footnote" color="secondaryLabel">
                              {item.totalCount > BEST_MATCH_LIMIT
                                ? `共 ${item.totalCount} 部相关作品 · 显示前 ${BEST_MATCH_LIMIT} 部`
                                : `共 ${item.totalCount} 部相关作品`}
                            </AppText>
                          </View>

                          <Card padded={false}>
                            {item.matches.map((match, index) => (
                              <SearchResultRow
                                key={`best-${index}`}
                                book={match.book}
                                canOpen={match.candidates.some((candidate) =>
                                  hasRuleBookUrl(candidate.book),
                                )}
                                meta={buildBookMeta(match.book, `${match.origins.length} 个来源`)}
                                onPress={() => handleBestMatchPress(match)}
                                showDivider={index < item.matches.length - 1}
                              />
                            ))}
                          </Card>
                        </View>
                      );
                    }

                    return (
                      <View style={{ marginTop: theme.spacing.xl }}>
                        <View
                          style={[
                            styles.sectionHeader,
                            { marginBottom: theme.spacing.sm, marginHorizontal: theme.spacing.xs },
                          ]}
                        >
                          <AppText variant="headline" numberOfLines={1} style={styles.sectionTitle}>
                            {item.group.sourceName}
                          </AppText>

                          <AppText variant="footnote" color="secondaryLabel">
                            {item.group.books.length} 条 · {item.group.elapsedMs} ms
                          </AppText>
                        </View>

                        <Card padded={false}>
                          {item.visible.map(({ book }, index) => (
                            <SearchResultRow
                              key={`${item.group.sourceId}-${index}`}
                              book={book}
                              meta={buildBookMeta(book)}
                              onPress={() => openPreview(book, item.group.sourceId)}
                              showDivider={
                                index < item.visible.length - 1 ||
                                item.hiddenCount > 0 ||
                                item.showLoadMore
                              }
                            />
                          ))}

                          {item.hiddenCount > 0 ? (
                            <View
                              style={{
                                borderBottomWidth: item.showLoadMore ? theme.layout.hairline : 0,
                                borderBottomColor: theme.colors.separator,
                              }}
                            >
                              <TextButton
                                fullWidth
                                label={
                                  item.expanded
                                    ? '收起'
                                    : `展开全部（另有 ${item.hiddenCount} 条，共 ${item.group.books.length} 条）`
                                }
                                onPress={() => toggleExpanded(item.group.sourceId)}
                                accessibilityLabel={
                                  item.expanded ? '收起该来源结果' : '展开该来源全部结果'
                                }
                              />
                            </View>
                          ) : null}

                          {item.showLoadMore ? (
                            item.ended ? (
                              <View style={styles.listActionRow}>
                                <AppText variant="footnote" color="tertiaryLabel">
                                  已加载全部结果
                                </AppText>
                              </View>
                            ) : (
                              <TextButton
                                fullWidth
                                busy={item.loadingMore}
                                size={item.loadingMore ? 'footnote' : 'subheadline'}
                                color={item.loadingMore ? 'secondary' : 'accent'}
                                label={
                                  item.loadingMore
                                    ? `正在加载第 ${item.nextPage} 页`
                                    : item.loadMoreError
                                      ? `加载失败，重试第 ${item.nextPage} 页`
                                      : `加载更多（第 ${item.nextPage} 页）`
                                }
                                detail={
                                  !item.loadingMore && item.loadMoreError
                                    ? item.loadMoreError
                                    : undefined
                                }
                                onPress={() => void loadMoreForSource(item.group)}
                                accessibilityLabel={
                                  item.loadingMore
                                    ? `正在加载第 ${item.nextPage} 页`
                                    : `加载 ${item.group.sourceName} 第 ${item.nextPage} 页`
                                }
                              />
                            )
                          ) : null}
                        </Card>
                      </View>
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
              <View
                style={[
                  styles.sectionHeader,
                  { marginBottom: theme.spacing.md, marginHorizontal: theme.spacing.xs },
                ]}
              >
                <View style={[styles.sectionTitleRow, { gap: theme.spacing.sm }]}>
                  <AppText variant="title3">搜索历史</AppText>

                  {searchHistory.length > 0 ? (
                    <AppText variant="footnote" color="secondaryLabel">
                      {searchHistory.length} 条
                    </AppText>
                  ) : null}
                </View>

                {searchHistory.length > 0 ? (
                  <TextButton
                    label="清空"
                    onPress={handleClearHistory}
                    accessibilityLabel="清空搜索历史"
                  />
                ) : null}
              </View>

              {searchHistory.length > 0 ? (
                <Card padded={false}>
                  {searchHistory.map((keyword, index) => (
                    <SearchHistoryRow
                      key={keyword}
                      keyword={keyword}
                      disabled={searching}
                      showDivider={index < searchHistory.length - 1}
                      onPress={() => {
                        if (!searching) {
                          void runSearch(keyword);
                        }
                      }}
                      onRemove={() => handleRemoveHistory(keyword)}
                    />
                  ))}
                </Card>
              ) : (
                <SourceEmptyState
                  symbol="clock"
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

      {sourcePicker ? (
        <SourcePickerSheet
          title={sourcePicker.book.name}
          subtitle={`选择书源查看详情（共 ${sourcePicker.candidates.length} 个来源）`}
          items={sourcePickerItems}
          onClose={() => setSourcePicker(null)}
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    flexShrink: 1,
  },
  modeCapsule: {
    height: 44,
    borderRadius: 22,
    justifyContent: 'center',
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexShrink: 1,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  searchField: {
    flex: 1,
  },
  pane: {
    flex: 1,
  },
  hidden: {
    display: 'none',
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
  },
  sectionTitle: {
    flex: 1,
  },
  listActionRow: {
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
});
