import { useLocalSearchParams, useRouter } from 'expo-router';
import { BookOpen, ChevronLeft, Search } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import type { BookSource } from '@/domain';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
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
  const params = useLocalSearchParams<{ id: string }>();
  const sourceId = typeof params.id === 'string' ? params.id : '';

  const [source, setSource] = useState<BookSource | null>(null);
  const [loadingSource, setLoadingSource] = useState(sourceId.length > 0);
  const [loadError, setLoadError] = useState<string | null>(sourceId ? null : '缺少书源参数');
  const [reloadToken, setReloadToken] = useState(0);

  const [keyword, setKeyword] = useState('');
  const [searchedKeyword, setSearchedKeyword] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchedBooks, setSearchedBooks] = useState<SourceSearchBook[] | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [searchError, setSearchError] = useState<string | null>(null);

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

  const runSearch = useCallback(async () => {
    const value = keyword.trim();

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
  }, [keyword, searching, source]);

  const visibleBooks = useMemo(() => {
    if (!searchedBooks) {
      return [];
    }

    return rankSearchBooks(searchedBooks, searchedKeyword).map(({ book }) => book);
  }, [searchedBooks, searchedKeyword]);

  const openPreview = (book: SourceSearchBook) => {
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
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        <AppText variant="headline">书源搜索</AppText>
        <View style={styles.headerSpacer} />
      </View>

      {loadingSource ? (
        <View style={[styles.center, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText
            variant="footnote"
            color="secondaryLabel"
            style={{ marginTop: theme.spacing.sm }}
          >
            正在读取书源
          </AppText>
        </View>
      ) : loadError || !source ? (
        <EmptyState
          icon={BookOpen}
          title="无法在该书源搜索"
          description={loadError ?? '书源不存在或已被删除'}
          actionLabel={sourceId ? '重试' : undefined}
          onActionPress={sourceId ? retryLoad : undefined}
        />
      ) : (
        <>
          <AppText variant="title2" numberOfLines={2} style={{ marginTop: theme.spacing.md }}>
            {source.name}
          </AppText>

          <AppText
            variant="footnote"
            color="secondaryLabel"
            style={{ marginTop: theme.spacing.xs }}
          >
            只在当前书源内按书名或作者搜索
          </AppText>

          <Card style={{ marginTop: theme.spacing.lg }}>
            <SearchInput
              value={keyword}
              placeholder="输入书名或作者"
              onChangeText={setKeyword}
              onSubmit={() => void runSearch()}
            />

            <View style={{ marginTop: theme.spacing.md }}>
              <AppButton
                label={searching ? '正在搜索' : '搜索'}
                icon={Search}
                onPress={() => void runSearch()}
                disabled={searching || keyword.trim().length === 0}
                fullWidth
              />
            </View>
          </Card>

          {searching ? (
            <View style={[styles.center, { paddingVertical: theme.spacing.xl }]}>
              <ActivityIndicator color={theme.colors.accent} />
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

              <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: 6 }}>
                {searchError}
              </AppText>
            </Card>
          ) : null}

          {searchedBooks !== null ? (
            searchedBooks.length === 0 ? (
              <EmptyState
                icon={Search}
                title="没有找到相关书籍"
                description="换个关键词试试，或到「测试搜索」检查书源规则"
              />
            ) : (
              <FlatList
                data={visibleBooks}
                keyExtractor={(item, index) => `${item.bookUrl ?? item.name}-${index}`}
                style={{ flex: 1, marginTop: theme.spacing.md }}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                ListHeaderComponent={
                  <AppText
                    variant="caption1"
                    color="secondaryLabel"
                    style={{ paddingVertical: theme.spacing.sm }}
                  >
                    找到 {searchedBooks.length} 条结果
                    {elapsedMs > 0 ? ` · ${elapsedMs} ms` : ''}
                  </AppText>
                }
                renderItem={({ item }) => (
                  <Pressable
                    onPress={() => openPreview(item)}
                    disabled={!item.bookUrl}
                    accessibilityRole="button"
                    accessibilityLabel={`查看 ${item.name}`}
                    style={({ pressed }) => [
                      styles.bookRow,
                      {
                        backgroundColor: pressed ? theme.colors.fill : 'transparent',
                        borderBottomColor: theme.colors.separator,
                        opacity: item.bookUrl ? 1 : 0.6,
                      },
                    ]}
                  >
                    <View style={styles.bookText}>
                      <AppText variant="body" numberOfLines={1}>
                        {item.name}
                      </AppText>

                      <AppText
                        variant="caption1"
                        color="secondaryLabel"
                        numberOfLines={1}
                        style={{ marginTop: 2 }}
                      >
                        {[item.author, item.latestChapter]
                          .filter((value) => Boolean(value))
                          .join(' · ') || '无附加信息'}
                      </AppText>
                    </View>
                  </Pressable>
                )}
              />
            )
          ) : null}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerSpacer: {
    width: 44,
  },
  center: {
    alignItems: 'center',
  },
  bookRow: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  bookText: {
    flex: 1,
  },
});
