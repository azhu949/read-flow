import { useFocusEffect, useRouter } from 'expo-router';
import { ChevronLeft, RefreshCw, Rss, Settings2, Star } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import {
  fetchRssArticles,
  resolveRssSorts,
  truncateRssSummary,
  type RssArticle,
  type RssSort,
} from '@/services/rss';
import { loadRssReadLinks } from '@/services/rssFavorites';
import type { RssSource } from '@/services/rssSources';
import { convertRssSourceToBook, findRssBookId } from '@/services/rssToBook';
import { useRssSourcesStore } from '@/stores/rssSourcesStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * RSS 订阅主页。
 *
 * 顶部切换启用的订阅源，下方是文章列表；支持下拉刷新、
 * 按 ruleNextPage 加载更多，以及把整个源转为书籍（再次点击同步新文章）。
 */

export default function RssScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const sources = useRssSourcesStore((state) => state.sources);
  const sourcesLoaded = useRssSourcesStore((state) => state.loaded);
  const loadSources = useRssSourcesStore((state) => state.load);
  const loadError = useRssSourcesStore((state) => state.loadError);

  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [articles, setArticles] = useState<RssArticle[]>([]);
  /** 分类列表带源 id，切源后旧源的分类自然失效；无多分类时不显示分类行 */
  const [sortsState, setSortsState] = useState<{ sourceId: string; list: RssSort[] } | null>(null);
  const [sortSelection, setSortSelection] = useState<{ sourceId: string; index: number } | null>(
    null,
  );
  /** 当前文章列表属于哪个源，切换源时避免短暂显示上一个源的文章 */
  const [loadedSourceId, setLoadedSourceId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [readLinks, setReadLinks] = useState<Set<string>>(new Set());
  /** 订阅源是否已经转为书籍；sourceId 用于避免切源后沿用上一个源的按钮文案 */
  const [rssBook, setRssBook] = useState<{ sourceId: string; bookId: string | null } | null>(null);
  const [convertBusy, setConvertBusy] = useState(false);

  const pageRef = useRef(1);
  const nextPageRef = useRef<number | null>(null);
  const nextUrlRef = useRef<string | null>(null);
  const requestTokenRef = useRef(0);
  /** 用户选中的分类；为 null 时由抓取层使用第一个分类 */
  const selectedSortRef = useRef<RssSort | null>(null);
  /** articles 当前属于哪个源，用于切源时清空列表 */
  const articlesSourceRef = useRef<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      void loadSources();
      void loadRssReadLinks().then(setReadLinks);
    }, [loadSources]),
  );

  const enabledSources = useMemo(() => sources.filter((source) => source.enabled), [sources]);

  const activeSource = useMemo(
    () =>
      enabledSources.find((source) => source.id === activeSourceId) ?? enabledSources[0] ?? null,
    [activeSourceId, enabledSources],
  );

  const sorts = sortsState && sortsState.sourceId === activeSource?.id ? sortsState.list : [];
  const sortIndex =
    sortSelection && sortSelection.sourceId === activeSource?.id ? sortSelection.index : 0;

  /**
   * 最新一次渲染的源对象。
   *
   * store 每次启停/排序/编辑都会生成新的 sources 数组，activeSource 的对象引用
   * 随之变化；列表与书籍查询只依赖 id + 地址，避免在源管理页操作时后台重复请求。
   */
  const activeSourceRef = useRef<RssSource | null>(null);

  // 在 effect 里同步最新源对象（render 阶段不能写 ref）；声明顺序在下面两个
  // effect 之前，保证同一次提交里它们读到的是最新对象。
  useEffect(() => {
    activeSourceRef.current = activeSource;
  }, [activeSource]);

  const activeSourceKey = activeSource?.id ?? null;
  const activeSourceUrl = activeSource?.sourceUrl ?? null;

  // 切换源后旧请求返回前，不展示上一个源的文章与错误
  const visibleArticles = loadedSourceId === activeSource?.id ? articles : [];
  const visibleError = loadedSourceId === activeSource?.id ? error : null;
  const rssBookId = rssBook && rssBook.sourceId === activeSource?.id ? rssBook.bookId : null;

  const loadArticles = useCallback(
    async (source: RssSource, mode: 'refresh' | 'more', sort: RssSort | null) => {
      const token = requestTokenRef.current + 1;
      requestTokenRef.current = token;

      if (mode === 'refresh') {
        setLoadingMore(false);
        setRefreshing(true);
        setError(null);

        // 切换订阅源时先清空上一个源的文章，并让加载/错误状态归属新源；
        // 同一源下拉刷新时保留现有文章，刷新失败也仍可阅读。
        if (articlesSourceRef.current !== source.id) {
          articlesSourceRef.current = source.id;
          setArticles([]);
        }

        setLoadedSourceId(source.id);
      } else {
        setRefreshing(false);
        setLoadingMore(true);
      }

      try {
        const page = mode === 'refresh' ? 1 : (nextPageRef.current ?? pageRef.current + 1);
        const result = await fetchRssArticles(source, {
          page,
          nextUrl: mode === 'refresh' ? null : nextUrlRef.current,
          sortName: sort?.name,
          sortUrl: sort?.url,
        });

        if (token !== requestTokenRef.current) {
          return;
        }

        pageRef.current = page;
        nextPageRef.current = result.nextPage;
        nextUrlRef.current = result.nextUrl;
        setHasMore(result.nextUrl !== null || result.nextPage !== null);
        setLoadedSourceId(source.id);
        setArticles((current) => {
          if (mode === 'refresh') {
            return result.articles;
          }

          const seen = new Set(current.map((article) => article.link));

          return [...current, ...result.articles.filter((article) => !seen.has(article.link))];
        });
      } catch (unknownError) {
        if (token === requestTokenRef.current) {
          setError(getErrorMessage(unknownError));
        }
      } finally {
        // 只有最新请求才复位自己的指示器，避免旧请求关掉新请求的转圈
        if (token === requestTokenRef.current) {
          if (mode === 'refresh') {
            setRefreshing(false);
          } else {
            setLoadingMore(false);
          }
        }
      }
    },
    [],
  );

  useEffect(() => {
    const source = activeSourceRef.current;

    selectedSortRef.current = null;
    requestTokenRef.current += 1;
    pageRef.current = 1;
    nextPageRef.current = null;
    nextUrlRef.current = null;

    if (!source) {
      return undefined;
    }

    let canceled = false;

    void (async () => {
      let list: RssSort[] = [];

      // 分类脚本只在这里解析一次，结果供首次加载、刷新与加载更多复用
      try {
        list = await resolveRssSorts(source);
      } catch {
        list = [];
      }

      if (canceled) {
        return;
      }

      const safeList = list.length > 0 ? list : [{ name: '', url: source.sourceUrl }];
      const first = safeList[0] ?? { name: '', url: source.sourceUrl };

      setSortsState({ sourceId: source.id, list: safeList });
      selectedSortRef.current = first;
      setSortSelection({ sourceId: source.id, index: 0 });
      setHasMore(false);
      setError(null);

      void loadArticles(source, 'refresh', first);
    })();

    return () => {
      canceled = true;
    };
  }, [activeSourceKey, activeSourceUrl, loadArticles]);

  const selectSort = (index: number) => {
    const source = activeSourceRef.current;
    const sort = sorts[index];

    if (!source || !sort) {
      return;
    }

    selectedSortRef.current = sort;
    setSortSelection({ sourceId: source.id, index });
    pageRef.current = 1;
    nextPageRef.current = null;
    nextUrlRef.current = null;
    setHasMore(false);
    setArticles([]);

    void loadArticles(source, 'refresh', sort);
  };

  useEffect(() => {
    const source = activeSourceRef.current;

    if (!source) {
      return;
    }

    let canceled = false;

    void findRssBookId(source.sourceUrl).then((id) => {
      if (!canceled) {
        setRssBook({ sourceId: source.id, bookId: id });
      }
    });

    return () => {
      canceled = true;
    };
  }, [activeSourceKey, activeSourceUrl]);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  const openArticle = (article: RssArticle) => {
    if (!activeSource) {
      return;
    }

    router.push({
      pathname: '/rss-article',
      params: {
        sourceId: activeSource.id,
        link: article.link,
        title: article.title,
        pubDate: article.pubDate ?? '',
      },
    });
  };

  const handleConvert = async () => {
    if (!activeSource || convertBusy) {
      return;
    }

    // 列表还没加载出来时转书会拿着空数组建书，先让用户等列表就绪
    if (loadedSourceId !== activeSource.id) {
      Alert.alert('文章还没加载完', '请等列表加载完成后再转为书籍。');
      return;
    }

    // 当前源一篇都解析不到时不建书：0 章书在阅读器里只能一直转圈
    if (visibleArticles.length === 0) {
      Alert.alert('暂无可转文章', '当前订阅源没有解析到文章，请检查规则或下拉刷新后再试。');
      return;
    }

    const sourceId = activeSource.id;

    setConvertBusy(true);

    try {
      const sort = selectedSortRef.current;
      const result = await convertRssSourceToBook(
        activeSource,
        undefined,
        sort ? { sortName: sort.name, sortUrl: sort.url } : undefined,
      );

      setRssBook({ sourceId, bookId: result.bookId });
      Alert.alert(
        result.created ? '已转为书籍' : '已同步',
        `本次新增 ${result.added} 章，共 ${result.total} 章。`,
        [
          { text: '留在这里' },
          {
            text: '打开书籍',
            onPress: () => router.push({ pathname: '/book/[id]', params: { id: result.bookId } }),
          },
        ],
      );
    } catch (unknownError) {
      Alert.alert('转换失败', getErrorMessage(unknownError));
    } finally {
      setConvertBusy(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + 6,
            backgroundColor: theme.colors.surface,
            borderBottomColor: theme.colors.separator,
          },
        ]}
      >
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />

        <AppText variant="headline" style={styles.headerTitle}>
          RSS 订阅
        </AppText>

        <View style={styles.headerActions}>
          <IconButton icon={Star} label="收藏文章" onPress={() => router.push('/rss-favorites')} />
          <IconButton
            icon={Settings2}
            label="管理订阅源"
            onPress={() => router.push('/rss-sources')}
          />
        </View>
      </View>

      {enabledSources.length === 0 ? (
        !sourcesLoaded && !loadError ? (
          <View style={styles.emptyLoading}>
            <ActivityIndicator color={theme.colors.accent} />
          </View>
        ) : loadError ? (
          <EmptyState
            icon={Rss}
            title="订阅源读取失败"
            description={loadError}
            actionLabel="重试"
            onActionPress={() => {
              void loadSources();
            }}
          />
        ) : (
          <EmptyState
            icon={Rss}
            title="还没有启用的订阅源"
            description="添加 RSS/Atom 地址或导入 Legado 订阅源，就能在这里看文章"
            actionLabel="管理订阅源"
            onActionPress={() => router.push('/rss-sources')}
          />
        )
      ) : (
        <>
          <View
            style={{
              borderBottomWidth: theme.layout.hairline,
              borderBottomColor: theme.colors.separator,
            }}
          >
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingVertical: 10 }}
            >
              {enabledSources.map((source) => (
                <Chip
                  key={source.id}
                  label={source.sourceName || source.sourceUrl}
                  selected={activeSource?.id === source.id}
                  onPress={() => setActiveSourceId(source.id)}
                />
              ))}
            </ScrollView>

            {sorts.length > 1 || sorts.some((sort) => sort.name.trim().length > 0) ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.sortBar}
              >
                {sorts.map((sort, index) => (
                  <Chip
                    key={`${sort.name}-${sort.url}-${index}`}
                    label={sort.name.trim() || '默认'}
                    selected={sortIndex === index}
                    onPress={() => selectSort(index)}
                  />
                ))}
              </ScrollView>
            ) : null}
          </View>

          <FlatList
            data={visibleArticles}
            keyExtractor={(item) => item.link}
            contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => {
                  if (activeSource) {
                    void loadArticles(activeSource, 'refresh', selectedSortRef.current);
                  }
                }}
                tintColor={theme.colors.accent}
                colors={[theme.colors.accent]}
              />
            }
            ListHeaderComponent={
              <View>
                <View style={styles.sourceBar}>
                  <AppText
                    variant="caption1"
                    color="secondaryLabel"
                    numberOfLines={1}
                    style={styles.sourceBarText}
                  >
                    {activeSource?.sourceName ?? ''}
                  </AppText>

                  <Pressable
                    onPress={() => {
                      void handleConvert();
                    }}
                    disabled={convertBusy}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={rssBookId ? '同步新文章' : '转为书籍'}
                    style={styles.convertButton}
                  >
                    {convertBusy ? (
                      <ActivityIndicator size="small" color={theme.colors.accent} />
                    ) : (
                      <AppText variant="caption1" color="accent">
                        {rssBookId ? '同步新文章' : '转为书籍'}
                      </AppText>
                    )}
                  </Pressable>
                </View>

                {visibleError ? (
                  <View style={styles.errorRow}>
                    <AppText variant="caption1" style={{ color: theme.colors.danger }}>
                      {visibleError}
                    </AppText>
                    <Pressable
                      onPress={() => {
                        if (activeSource) {
                          void loadArticles(activeSource, 'refresh', selectedSortRef.current);
                        }
                      }}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="重试"
                    >
                      <RefreshCw size={16} color={theme.colors.secondaryLabel} />
                    </Pressable>
                  </View>
                ) : null}
              </View>
            }
            renderItem={({ item }) => {
              const read = readLinks.has(item.link);
              const summary = truncateRssSummary(item.summary, 120);

              return (
                <Pressable
                  onPress={() => openArticle(item)}
                  accessibilityRole="button"
                  accessibilityLabel={`阅读文章 ${item.title}`}
                  style={({ pressed }) => [
                    styles.articleRow,
                    {
                      borderBottomColor: theme.colors.separator,
                      borderBottomWidth: theme.layout.hairline,
                      opacity: pressed ? 0.65 : 1,
                      paddingHorizontal: theme.layout.cardPadding,
                      paddingVertical: theme.spacing.md,
                    },
                  ]}
                >
                  <AppText
                    variant="body"
                    numberOfLines={2}
                    color={read ? 'tertiaryLabel' : 'label'}
                  >
                    {item.title}
                  </AppText>

                  {summary ? (
                    <AppText
                      variant="caption1"
                      color="secondaryLabel"
                      numberOfLines={2}
                      style={{ marginTop: 4 }}
                    >
                      {summary}
                    </AppText>
                  ) : null}

                  <View style={styles.articleMeta}>
                    <AppText variant="caption2" color="tertiaryLabel" numberOfLines={1}>
                      {item.pubDate ?? ''}
                    </AppText>
                    {read ? (
                      <AppText variant="caption2" color="tertiaryLabel">
                        已读
                      </AppText>
                    ) : null}
                  </View>
                </Pressable>
              );
            }}
            ListEmptyComponent={
              refreshing || loadedSourceId !== activeSource?.id ? (
                <View style={styles.footer}>
                  <ActivityIndicator color={theme.colors.accent} />
                </View>
              ) : (
                <EmptyState
                  icon={Rss}
                  title={visibleError ? '加载失败' : '这个订阅源暂时没有文章'}
                  description={
                    visibleError ? '下拉刷新或点上方重试' : '稍后再来看看，或换一个订阅源'
                  }
                />
              )
            }
            ListFooterComponent={
              loadingMore ? (
                <View style={styles.footer}>
                  <ActivityIndicator color={theme.colors.accent} />
                </View>
              ) : refreshing ? undefined : hasMore && visibleArticles.length > 0 ? (
                <Pressable
                  onPress={() => {
                    if (activeSource) {
                      void loadArticles(activeSource, 'more', selectedSortRef.current);
                    }
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="加载更多文章"
                  style={styles.footer}
                >
                  <AppText variant="caption1" color="accent">
                    加载更多
                  </AppText>
                </Pressable>
              ) : visibleArticles.length > 0 ? (
                <View style={styles.footer}>
                  <AppText variant="caption2" color="tertiaryLabel">
                    没有更多文章了
                  </AppText>
                </View>
              ) : undefined
            }
          />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitle: {
    flex: 1,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  sortBar: {
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 2,
    paddingBottom: 10,
  },
  sourceBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 4,
  },
  sourceBarText: {
    flex: 1,
  },
  convertButton: {
    minWidth: 64,
    alignItems: 'flex-end',
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  articleRow: {
    gap: 2,
  },
  articleMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginTop: 6,
  },
  footer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 20,
  },
  emptyLoading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
