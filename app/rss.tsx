import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, LogIn, Play, RefreshCw, Rss, Settings2, Star } from 'lucide-react-native';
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

import { RssArticleRow, rssArticleRows } from '@/components/ui/RssArticleRow';
import { RssWebView } from '@/components/ui/RssWebView';
import { sourceHasLogin } from '@/services/sourceLogin';
import { AppText } from '@/components/ui/AppText';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { SearchInput } from '@/components/ui/SearchInput';
import {
  fetchRssArticles,
  readRssWebSorts,
  resolveRssSorts,
  resolveRssStartPage,
  type RssStartPage,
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
  const params = useLocalSearchParams<{
    articlesFor?: string;
    articleSort?: string;
    articleSearch?: string;
  }>();
  const articlesFor = typeof params?.articlesFor === 'string' ? params.articlesFor : '';
  const articleSort = typeof params?.articleSort === 'string' ? params.articleSort : '';
  const initialSearchKey =
    typeof params?.articleSearch === 'string' ? params.articleSearch.trim() : '';
  const insets = useSafeAreaInsets();

  const sources = useRssSourcesStore((state) => state.sources);
  const sourcesLoaded = useRssSourcesStore((state) => state.loaded);
  const loadSources = useRssSourcesStore((state) => state.load);
  const loadError = useRssSourcesStore((state) => state.loadError);

  const [activeSourceId, setActiveSourceId] = useState<string | null>(articlesFor || null);
  const [start, setStart] = useState<{ source: RssSource; page: RssStartPage } | null>(null);
  const [reload, setReload] = useState(0);
  const [searchQuery, setSearchQuery] = useState(initialSearchKey);
  const [searchKey, setSearchKey] = useState(initialSearchKey);
  const returnFromLogin = useRef(false);
  const preloadOnScroll = useRef(false);
  const [articles, setArticles] = useState<RssArticle[]>([]);
  /** 搜索期间隐藏分类，退出搜索或切回订阅源时从新列表中找回原选择。 */
  const rememberedSorts = useRef(new Map<string, RssSort>());
  const [sortsState, setSortsState] = useState<{
    source: RssSource;
    list: RssSort[];
    selected: RssSort;
  } | null>(null);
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
  const requestAbortRef = useRef<AbortController | null>(null);
  /** articles 当前属于哪个源，用于切源时清空列表 */
  const articlesSourceRef = useRef<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      void loadSources();
      if (returnFromLogin.current) {
        returnFromLogin.current = false;
        setReload((count) => count + 1);
      }
      void loadRssReadLinks().then(setReadLinks);
    }, [loadSources]),
  );

  const enabledSources = useMemo(() => sources.filter((source) => source.enabled), [sources]);

  const activeSource = useMemo(
    () =>
      enabledSources.find((source) => source.id === activeSourceId) ??
      (articlesFor && activeSourceId === articlesFor ? null : (enabledSources[0] ?? null)),
    [activeSourceId, articlesFor, enabledSources],
  );

  const startPage = start?.source === activeSource ? start.page : null;
  const hasLogin =
    activeSource &&
    sourceHasLogin(
      activeSource.loginUrl,
      activeSource.loginUi,
      activeSource.loginUrl,
      activeSource.jsLib,
    );
  const activeSorts = !searchKey && sortsState?.source === activeSource ? sortsState : null;
  const sorts = activeSorts?.list ?? [];
  const selectedSort = activeSorts?.selected ?? null;

  const activeSourceKey = activeSource?.id ?? null;
  const activeSourceUrl = activeSource?.sourceUrl ?? null;

  // 切换源后旧请求返回前，不展示上一个源的文章与错误
  const visibleArticles = loadedSourceId === activeSource?.id ? articles : [];
  const rows = useMemo(
    () =>
      rssArticleRows(
        loadedSourceId === activeSource?.id ? articles : [],
        activeSource?.articleStyle ?? 0,
      ),
    [activeSource, articles, loadedSourceId],
  );
  const visibleError = loadedSourceId === activeSource?.id ? error : null;
  const rssBookId = rssBook && rssBook.sourceId === activeSource?.id ? rssBook.bookId : null;

  const loadArticles = useCallback(
    async (source: RssSource, mode: 'refresh' | 'more', sort: RssSort | null, query = '') => {
      const token = requestTokenRef.current + 1;
      requestTokenRef.current = token;
      requestAbortRef.current?.abort();
      const controller = new AbortController();
      requestAbortRef.current = controller;

      preloadOnScroll.current = false;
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
          searchKey: query,
          signal: controller.signal,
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
        if (token === requestTokenRef.current && !controller.signal.aborted) {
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
    const source = activeSource;

    requestTokenRef.current += 1;
    pageRef.current = 1;
    nextPageRef.current = null;
    nextUrlRef.current = null;

    if (!source) {
      return undefined;
    }

    let canceled = false;

    void (async () => {
      if (searchKey) {
        setStart(null);
        setSortsState(null);
        setHasMore(false);
        setError(null);
        void loadArticles(source, 'refresh', null, searchKey);
        return;
      }

      let list: RssSort[] = [];

      try {
        const fromWeb = articlesFor === source.id;
        if (fromWeb) list = readRssWebSorts(source, articleSort);
        const page = fromWeb ? null : await resolveRssStartPage(source);
        if (canceled) return;
        setStart(page ? { source, page } : null);
        if (page) {
          setSortsState(null);
          return;
        }
      } catch (err) {
        if (canceled) return;
        setStart(null);
        setSortsState(null);
        setLoadedSourceId(source.id);
        setArticles([]);
        setRefreshing(false);
        setHasMore(false);
        setError(getErrorMessage(err));
        return;
      }

      // 分类脚本只在这里解析一次，结果供首次加载、刷新与加载更多复用
      try {
        if (!list.length) list = await resolveRssSorts(source);
      } catch {
        list = [];
      }

      if (canceled) {
        return;
      }

      const safeList = list.length > 0 ? list : [{ name: '', url: source.sourceUrl }];
      const previous = rememberedSorts.current.get(source.id);
      const selected =
        safeList.find((sort) => sort.url === previous?.url && sort.name === previous.name) ??
        safeList[0];

      rememberedSorts.current.set(source.id, selected);
      setSortsState({ source, list: safeList, selected });
      setHasMore(false);
      setError(null);

      void loadArticles(source, 'refresh', selected);
    })();

    return () => {
      canceled = true;
      requestAbortRef.current?.abort();
    };
  }, [activeSource, articleSort, articlesFor, loadArticles, reload, searchKey]);

  const selectSort = (sort: RssSort) => {
    if (!activeSorts) {
      return;
    }

    const { source } = activeSorts;
    rememberedSorts.current.set(source.id, sort);
    setSearchKey('');
    setSearchQuery('');
    setSortsState({ ...activeSorts, selected: sort });
    pageRef.current = 1;
    nextPageRef.current = null;
    nextUrlRef.current = null;
    setHasMore(false);
    setArticles([]);

    void loadArticles(source, 'refresh', sort, '');
  };

  const submitSearch = (value: string) => {
    if (!activeSource?.searchUrl.trim()) {
      return;
    }

    const normalized = value.trim();
    setSearchQuery(value);

    if (normalized === searchKey) {
      // 关键字未变化时主 effect 不会重跑；非空关键字需要主动重载，避免列表一直停在加载占位。
      if (searchKey) {
        setReload((count) => count + 1);
      }
      return;
    }

    setArticles([]);
    setLoadedSourceId(null);
    setHasMore(false);
    setSearchKey(normalized);
  };

  const updateSearchQuery = (value: string) => {
    setSearchQuery(value);

    if (!value.trim() && searchKey) {
      setArticles([]);
      setLoadedSourceId(null);
      setHasMore(false);
      setSearchKey('');
    }
  };

  useEffect(() => {
    if (activeSourceKey === null || activeSourceUrl === null) {
      return;
    }

    let canceled = false;

    void findRssBookId(activeSourceUrl).then((id) => {
      if (!canceled) {
        setRssBook({ sourceId: activeSourceKey, bookId: id });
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

  const openArticle = (article: Pick<RssArticle, 'link' | 'title' | 'pubDate'>) => {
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
      const result = await convertRssSourceToBook(
        activeSource,
        undefined,
        selectedSort ? { sortName: selectedSort.name, sortUrl: selectedSort.url } : undefined,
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
          {activeSource && hasLogin ? (
            <IconButton
              icon={LogIn}
              label="登录当前订阅源"
              onPress={() => {
                returnFromLogin.current = true;
                router.push({
                  pathname: '/source/login/[id]',
                  params: { id: activeSource.id, kind: 'rss' },
                });
              }}
            />
          ) : null}
          <IconButton icon={Star} label="收藏文章" onPress={() => router.push('/rss-favorites')} />
          <IconButton
            icon={Settings2}
            label="管理订阅源"
            onPress={() => router.push('/rss-sources')}
          />
        </View>
      </View>

      {!activeSource ? (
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
            title={articlesFor ? '当前订阅源不可用' : '还没有启用的订阅源'}
            description={
              articlesFor
                ? '请检查订阅源是否已删除或停用'
                : '添加 RSS/Atom 地址或导入 Legado 订阅源，就能在这里看文章'
            }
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
                  onPress={() => {
                    setSearchKey('');
                    setSearchQuery('');
                    setActiveSourceId(source.id);
                  }}
                />
              ))}
            </ScrollView>

            {activeSource.searchUrl.trim() ? (
              <View style={styles.searchBarWrap}>
                <SearchInput
                  value={searchQuery}
                  placeholder="搜索订阅内容"
                  onChangeText={updateSearchQuery}
                  onSubmit={submitSearch}
                />
              </View>
            ) : null}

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
                    selected={selectedSort === sort}
                    onPress={() => selectSort(sort)}
                  />
                ))}
              </ScrollView>
            ) : null}
          </View>

          {activeSource && startPage?.kind === 'video' ? (
            <EmptyState
              icon={Play}
              title={activeSource.sourceName}
              actionLabel="播放视频"
              onActionPress={() =>
                openArticle({ link: startPage.url, title: activeSource.sourceName, pubDate: null })
              }
            />
          ) : activeSource && startPage && startPage.kind !== 'video' ? (
            <RssWebView key={activeSource.id + reload} source={activeSource} page={startPage} />
          ) : (
            <FlatList
              key={activeSource?.id}
              data={rows}
              keyExtractor={(item) => item[0].link}
              onScrollBeginDrag={() => {
                preloadOnScroll.current = true;
              }}
              onEndReachedThreshold={0.8}
              onEndReached={() => {
                if (
                  activeSource?.preload &&
                  preloadOnScroll.current &&
                  hasMore &&
                  !loadingMore &&
                  !refreshing &&
                  !visibleError &&
                  visibleArticles.length
                ) {
                  preloadOnScroll.current = false;
                  void loadArticles(activeSource, 'more', selectedSort, searchKey);
                }
              }}
              contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={() => {
                    if (!selectedSort) setReload((value) => value + 1);
                    else if (activeSource)
                      void loadArticles(activeSource, 'refresh', selectedSort, searchKey);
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
                          if (!selectedSort) setReload((value) => value + 1);
                          else if (activeSource)
                            void loadArticles(activeSource, 'refresh', selectedSort, searchKey);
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
              renderItem={({ item }) =>
                activeSource ? (
                  <RssArticleRow
                    items={item}
                    source={activeSource}
                    readLinks={readLinks}
                    onOpen={openArticle}
                  />
                ) : null
              }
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
                        void loadArticles(activeSource, 'more', selectedSort, searchKey);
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
          )}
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
  searchBarWrap: {
    paddingHorizontal: 16,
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
