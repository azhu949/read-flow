import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import type { BookSource } from '@/domain';
import { hasRuleBookUrl, type SourceSearchBook } from '@/engine/source/legadoSearch';
import { BookstoreSearchField } from '@/features/bookstore/components/BookstoreSearchField';
import { SearchResultRow } from '@/features/bookstore/components/SearchResultRow';
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { SourceEmptyState } from '@/features/source/components/SourceEmptyState';
import { SourceGlassIconButton } from '@/features/source/components/SourceGlassIconButton';
import { loadBookSource } from '@/services/bookSources';
import { searchAcrossSources } from '@/services/sourceSearch';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import { rankSearchBooks } from '@/utils/searchRanking';

/**
 * 书源内搜索。
 *
 * 只使用指定书源执行搜索，按关联度排序后展示结果并进入详情预览；
 * 不受书源「允许搜索」开关影响（该开关只决定是否参与书城的多书源搜索）。
 */
export default function SourceSearchScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string; keyword?: string }>();
  const sourceId = typeof params.id === 'string' ? params.id : '';
  const initialKeyword = typeof params.keyword === 'string' ? params.keyword.trim() : '';

  const [source, setSource] = useState<BookSource | null>(null);
  const [loadingSource, setLoadingSource] = useState(sourceId.length > 0);
  const [loadError, setLoadError] = useState<string | null>(sourceId ? null : '缺少书源参数');
  const [reloadToken, setReloadToken] = useState(0);

  const [keyword, setKeyword] = useState(initialKeyword);
  const [searchedKeyword, setSearchedKeyword] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchedBooks, setSearchedBooks] = useState<SourceSearchBook[] | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [searchError, setSearchError] = useState<string | null>(null);
  const autoSearchRef = useRef(false);

  useEffect(() => {
    if (!sourceId) {
      return;
    }

    let active = true;

    loadBookSource(sourceId)
      .then(({ source: loaded }) => {
        if (!active) {
          return;
        }

        setSource(loaded);
        setLoadError(null);
        setLoadingSource(false);
      })
      .catch((loadSourceError) => {
        if (!active) {
          return;
        }

        setSource(null);
        setLoadError(getErrorMessage(loadSourceError));
        setLoadingSource(false);
      });

    return () => {
      active = false;
    };
  }, [reloadToken, sourceId]);

  const retryLoad = () => {
    if (!sourceId) {
      return;
    }

    setLoadingSource(true);
    setLoadError(null);
    setReloadToken((token) => token + 1);
  };

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  };

  const runSearch = useCallback(
    async (overrideKeyword?: string) => {
      const value = (overrideKeyword ?? keyword).trim();

      if (!value || !source || searching) {
        return;
      }

      setKeyword(value);
      setSearchedKeyword(value);
      setSearching(true);
      setSearchError(null);
      setSearchedBooks(null);
      setElapsedMs(0);

      try {
        const result = await searchAcrossSources(value, undefined, {
          sources: [source],
          maxSources: 1,
          ignoreEnabledSearch: true,
        });
        const group = result.groups[0];

        if (!group) {
          setSearchError('书源没有返回搜索结果');
          return;
        }

        setElapsedMs(group.elapsedMs);

        if (group.error) {
          setSearchError(group.error);
          return;
        }

        setSearchedBooks(group.books);
      } catch (runError) {
        setSearchError(getErrorMessage(runError));
      } finally {
        setSearching(false);
      }
    },
    [keyword, searching, source],
  );

  // 图片点击脚本的 searchBook 动作跳转进来时，书源就绪后自动搜索一次
  useEffect(() => {
    if (autoSearchRef.current || !source || !initialKeyword) {
      return;
    }

    autoSearchRef.current = true;
    void runSearch(initialKeyword);
  }, [initialKeyword, runSearch, source]);

  const visibleBooks = useMemo(() => {
    if (!searchedBooks) {
      return [];
    }

    return rankSearchBooks(searchedBooks, searchedKeyword).map(({ book }) => book);
  }, [searchedBooks, searchedKeyword]);

  const openPreview = (book: SourceSearchBook) => {
    if (!hasRuleBookUrl(book)) {
      return;
    }

    router.push({
      pathname: '/source/preview',
      params: { sourceId, bookUrl: book.bookUrl, title: book.name, bookType: book.type },
    });
  };

  const keywordEmpty = keyword.trim().length === 0;

  return (
    <Screen>
      <View style={[styles.headerRow, { paddingTop: theme.spacing.md }]}>
        <SourceGlassIconButton symbol="chevron.left" label="返回" onPress={goBack} />
      </View>

      {loadingSource ? (
        <View style={[styles.center, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.secondaryLabel} />
          <AppText
            variant="footnote"
            color="secondaryLabel"
            style={{ marginTop: theme.spacing.sm }}
          >
            正在读取书源
          </AppText>
        </View>
      ) : loadError || !source ? (
        <SourceEmptyState
          symbol="exclamationmark.triangle"
          title="无法在该书源搜索"
          description={loadError ?? '书源不存在或已被删除'}
          actionLabel={sourceId ? '重试' : undefined}
          onAction={sourceId ? retryLoad : undefined}
        />
      ) : (
        <>
          <AppText variant="largeTitle" numberOfLines={2} style={{ marginTop: theme.spacing.md }}>
            {source.name}
          </AppText>

          <AppText
            variant="footnote"
            color="tertiaryLabel"
            style={{ marginTop: theme.spacing.sm, marginHorizontal: theme.spacing.xs }}
          >
            只在当前书源内按书名或作者搜索
          </AppText>

          <View style={{ marginTop: theme.spacing.lg }}>
            <BookstoreSearchField
              value={keyword}
              placeholder="输入书名或作者"
              onChangeText={setKeyword}
              onSubmit={() => void runSearch()}
              accessibilityLabel="搜索书名或作者"
            />

            <View style={{ marginTop: theme.spacing.md }}>
              <SourceActionButton
                label={searching ? '正在搜索' : '搜索'}
                symbol="magnifyingglass"
                busy={searching}
                disabled={searching || keywordEmpty}
                fullWidth
                onPress={() => void runSearch()}
              />
            </View>
          </View>

          {searching ? (
            <View style={[styles.center, { paddingVertical: theme.spacing.xl }]}>
              <ActivityIndicator color={theme.colors.secondaryLabel} />
              <AppText
                variant="footnote"
                color="secondaryLabel"
                style={{ marginTop: theme.spacing.sm }}
              >
                正在通过该书源搜索
              </AppText>
            </View>
          ) : null}

          {searchError ? (
            <Card style={{ marginTop: theme.spacing.md }}>
              <AppText variant="subheadline" color="danger">
                搜索失败
              </AppText>

              <AppText
                variant="footnote"
                color="secondaryLabel"
                style={{ marginTop: theme.spacing.xs }}
              >
                {searchError}
              </AppText>
            </Card>
          ) : null}

          {searchedBooks !== null ? (
            searchedBooks.length === 0 ? (
              <SourceEmptyState
                symbol="magnifyingglass"
                title="没有找到相关书籍"
                description="换个关键词试试，或到「测试搜索」检查书源规则"
              />
            ) : (
              <>
                <View
                  style={[
                    styles.sectionHeader,
                    {
                      marginTop: theme.spacing.lg,
                      marginBottom: theme.spacing.md,
                      marginHorizontal: theme.spacing.xs,
                    },
                  ]}
                >
                  <View style={[styles.sectionTitle, { gap: theme.spacing.sm }]}>
                    <AppText variant="title3">搜索结果</AppText>
                    <AppText variant="footnote" color="secondaryLabel">
                      找到 {searchedBooks.length} 条{elapsedMs > 0 ? ` · ${elapsedMs} ms` : ''}
                    </AppText>
                  </View>
                </View>

                <Card padded={false} style={{ flex: 1 }}>
                  <FlatList
                    data={visibleBooks}
                    keyExtractor={(item, index) => `${item.bookUrl ?? item.name}-${index}`}
                    showsVerticalScrollIndicator={false}
                    keyboardShouldPersistTaps="handled"
                    contentContainerStyle={{ paddingBottom: theme.spacing.lg }}
                    renderItem={({ item, index }) => (
                      <SearchResultRow
                        book={item}
                        meta={
                          [
                            item.author,
                            item.latestChapter,
                            item.updateTime ? `更新 ${item.updateTime}` : null,
                          ]
                            .filter((value) => Boolean(value))
                            .join(' · ') || '无附加信息'
                        }
                        onPress={() => openPreview(item)}
                        showDivider={index < visibleBooks.length - 1}
                      />
                    )}
                  />
                </Card>
              </>
            )
          ) : null}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexShrink: 1,
  },
  center: {
    alignItems: 'center',
  },
});
