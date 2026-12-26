import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { SourceWebPage, type SourceWebPageRequest } from '@/components/ui/SourceWebPage';
import type {
  LegadoBrowserPageOptions,
  LegadoBrowserRequest,
  LegadoBrowserResult,
} from '@/engine/legado-js/types';
import type { ExploreEntry } from '@/engine/source/legadoExplore';
import { hasRuleBookUrl, type SourceSearchBook } from '@/engine/source/legadoSearch';
import { SourceEmptyState } from '@/features/source/components/SourceEmptyState';
import { ExploreControls } from '@/features/bookstore/components/ExploreControls';
import { buildExploreFilterBar, exploreEntryLabel } from '@/features/bookstore/exploreFilterBar';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import { loadBookSource } from '@/services/bookSources';
import { changeExploreEntry, loadExploreBooks, loadExploreState } from '@/services/sourceExplore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const SYMBOL_PATTERN = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/gu;

function plainLabel(value: string): string {
  return value.replace(SYMBOL_PATTERN, '').replace(/\s+/g, ' ').trim() || value;
}

interface BookListView {
  title: string;
  books: SourceSearchBook[];
}

export default function SourceExploreScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const sourceId = typeof params.id === 'string' ? params.id : '';

  const [sourceName, setSourceName] = useState('');
  const [entries, setEntries] = useState<ExploreEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [infoMap, setInfoMap] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const bar = useMemo(() => buildExploreFilterBar(entries, infoMap), [entries, infoMap]);
  const [webPage, setWebPage] = useState<
    | (SourceWebPageRequest & {
        resolve: ((result: LegadoBrowserResult) => void) | null;
      })
    | null
  >(null);
  const [bookList, setBookList] = useState<BookListView | null>(null);

  const load = useCallback(async () => {
    if (!sourceId) {
      setError('缺少书源参数');
      setLoading(false);
      return;
    }

    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setPending(false);
    setError(null);

    try {
      const [{ source }, state] = await Promise.all([
        loadBookSource(sourceId),
        loadExploreState(sourceId, { signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      setSourceName(source.name);
      setEntries(state.entries);
      setInfoMap(state.infoMap);
    } catch (loadError) {
      if (controller.signal.aborted) return;
      setError(getErrorMessage(loadError));
      setEntries([]);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [sourceId]);

  useFocusEffect(
    useCallback(() => {
      void load();
      return () => requestRef.current?.abort();
    }, [load]),
  );

  const goBack = () => {
    if (bookList) {
      setBookList(null);
      return;
    }

    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  };

  const openBooks = useCallback(
    async (entry: ExploreEntry) => {
      if (!sourceId || !entry.url) {
        return;
      }

      setLoading(true);
      setError(null);
      const signal = requestRef.current?.signal;

      try {
        const { books } = await loadExploreBooks(sourceId, entry, signal);
        if (!signal?.aborted) setBookList({ title: plainLabel(exploreEntryLabel(entry)), books });
      } catch (bookError) {
        if (!signal?.aborted) setError(getErrorMessage(bookError));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [sourceId],
  );

  const openBrowser = useCallback(
    (request: LegadoBrowserRequest) =>
      new Promise<LegadoBrowserResult>((resolve) => {
        setWebPage({
          url: request.url,
          title: request.title,
          html: request.html,
          resolve,
        });
      }),
    [],
  );

  const openUrl = useCallback(
    (url: string, title?: string, html?: string, options?: LegadoBrowserPageOptions) => {
      const target = url.trim();

      // 书源的 startBrowser 与设置页保持一致，统一在应用内打开
      if (target.startsWith('data:') || /^https?:\/\//i.test(target) || Boolean(html?.trim())) {
        setWebPage({ url: target, title: title || '书源页面', html, ...options, resolve: null });
        return;
      }

      void Linking.openURL(target).catch(() => {
        setError(`无法打开链接：${target}`);
      });
    },
    [],
  );

  const changeEntry = async (entry: ExploreEntry, value?: string) => {
    const signal = requestRef.current?.signal;
    if (!sourceId || signal?.aborted || pending) return '';
    setPending(true);
    setError(null);
    try {
      const next = await changeExploreEntry(sourceId, entries, entry, value, {
        signal,
        onOpenUrl: openUrl,
        openBrowser,
        reloadAfterAction: true,
      });
      if (signal?.aborted) return '';
      setEntries(next.entries);
      setInfoMap(next.infoMap);
      return next.output;
    } finally {
      if (!signal?.aborted) setPending(false);
    }
  };

  const openPreview = (book: SourceSearchBook) => {
    if (!hasRuleBookUrl(book)) {
      return;
    }

    router.push({
      pathname: '/source/preview',
      params: { sourceId, bookUrl: book.bookUrl, title: book.name, bookType: book.type },
    });
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <SourceNavButton symbol="chevron.left" label="返回" onPress={goBack} />
        <SourceNavButton
          symbol="arrow.clockwise"
          label="刷新发现页"
          disabled={pending || loading}
          onPress={() => void load()}
        />
      </View>

      <AppText variant="title2" style={{ marginTop: theme.spacing.md }}>
        {bookList ? bookList.title : `${sourceName || '书源'} · 发现`}
      </AppText>

      {loading ? (
        <View style={{ marginTop: theme.spacing.xl, alignItems: 'center' }}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText
            variant="footnote"
            color="secondaryLabel"
            style={{ marginTop: theme.spacing.sm }}
          >
            正在通过书源脚本加载
          </AppText>
        </View>
      ) : null}

      {error ? (
        <Card style={{ marginTop: theme.spacing.md }}>
          <AppText variant="subheadline" color="danger">
            加载失败
          </AppText>
          <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: 6 }}>
            {error}
          </AppText>
        </Card>
      ) : null}

      {!loading &&
      !error &&
      !bookList &&
      !bar.categories.length &&
      !bar.buttons.length &&
      !bar.filters.length ? (
        <SourceEmptyState
          symbol="safari"
          title="该书源没有发现页"
          description="书源没有可用的发现分类或首页模块，可以通过搜索查找书籍"
        />
      ) : null}

      {!loading && !bookList && entries.length > 0 ? (
        <View style={{ marginTop: theme.spacing.lg }}>
          <ExploreControls
            key={sourceId}
            bar={bar}
            onSelectEntry={(entry) => void openBooks(entry)}
            onApplyFilter={changeEntry}
            onEntryAction={changeEntry}
            disabled={pending}
          />
        </View>
      ) : null}

      {!loading && bookList ? (
        <View style={{ marginTop: theme.spacing.lg }}>
          {bookList.books.length === 0 ? (
            <SourceEmptyState
              symbol="books.vertical"
              title="没有解析到书籍"
              description="该分类下暂时没有内容"
            />
          ) : (
            <Card padded={false}>
              {bookList.books.map((book, index) => (
                <Pressable
                  key={`${book.name}-${index}`}
                  onPress={() => openPreview(book)}
                  disabled={!hasRuleBookUrl(book)}
                  accessibilityRole="button"
                  accessibilityLabel={`查看 ${book.name}`}
                  style={({ pressed }) => [
                    styles.bookRow,
                    {
                      backgroundColor: pressed ? theme.colors.fill : 'transparent',
                      borderBottomColor: theme.colors.separator,
                      borderBottomWidth:
                        index < bookList.books.length - 1 ? StyleSheet.hairlineWidth : 0,
                      opacity: hasRuleBookUrl(book) ? 1 : 0.6,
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
                      {[book.author, book.latestChapter]
                        .concat(book.updateTime ? [`更新 ${book.updateTime}`] : [])
                        .filter((value) => Boolean(value))
                        .join(' · ') || '无附加信息'}
                    </AppText>
                  </View>
                </Pressable>
              ))}
            </Card>
          )}
        </View>
      ) : null}

      <SourceWebPage
        page={webPage}
        capture={webPage?.resolve != null}
        onClose={(html, meta) => {
          webPage?.resolve?.({ html, cookie: meta?.cookie, url: meta?.url });
          setWebPage(null);
        }}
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
  bookRow: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
  },
  bookText: {
    flex: 1,
  },
});
