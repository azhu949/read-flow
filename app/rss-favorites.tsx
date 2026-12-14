import { useFocusEffect, useRouter } from 'expo-router';
import { ChevronLeft, Star, StarOff } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import {
  loadRssFavorites,
  removeRssFavorite,
  type RssFavoriteArticle,
} from '@/services/rssFavorites';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * RSS 收藏列表。
 *
 * 收藏保存文章快照，源被删除后仍能打开正文；
 * 取消收藏后立即从列表移除。
 */

export default function RssFavoritesScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [favorites, setFavorites] = useState<RssFavoriteArticle[]>([]);
  /** 首次读取完成前不要先渲染「还没有收藏文章」 */
  const [loading, setLoading] = useState(true);

  useFocusEffect(
    useCallback(() => {
      let canceled = false;

      void loadRssFavorites()
        .then((items) => {
          if (!canceled) {
            setFavorites(items);
          }
        })
        .catch((unknownError) => {
          if (!canceled) {
            Alert.alert('收藏读取失败', getErrorMessage(unknownError));
          }
        })
        .finally(() => {
          if (!canceled) {
            setLoading(false);
          }
        });

      return () => {
        canceled = true;
      };
    }, []),
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/rss');
  };

  const handleRemove = (link: string, title: string) => {
    Alert.alert(
      '取消收藏',
      `确定取消收藏「${title}」？\n\n收藏正文是源删除后的唯一副本，取消后无法恢复。`,
      [
        { text: '保留', style: 'cancel' },
        {
          text: '取消收藏',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              try {
                await removeRssFavorite(link);
                setFavorites((current) => current.filter((item) => item.link !== link));
              } catch (unknownError) {
                Alert.alert('取消收藏失败', getErrorMessage(unknownError));
              }
            })();
          },
        },
      ],
    );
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
          RSS 收藏
        </AppText>

        <View style={styles.headerSide} />
      </View>

      <FlatList
        data={favorites}
        keyExtractor={(item) => item.link}
        contentContainerStyle={
          favorites.length === 0 ? styles.emptyContent : { paddingBottom: insets.bottom + 24 }
        }
        renderItem={({ item }) => (
          <View
            style={[
              styles.row,
              {
                borderBottomColor: theme.colors.separator,
                borderBottomWidth: theme.layout.hairline,
                paddingHorizontal: theme.layout.cardPadding,
                paddingVertical: theme.spacing.md,
              },
            ]}
          >
            <Pressable
              onPress={() =>
                router.push({
                  pathname: '/rss-article',
                  params: {
                    sourceId: item.sourceId,
                    link: item.link,
                    title: item.title,
                    pubDate: item.pubDate ?? '',
                  },
                })
              }
              accessibilityRole="button"
              accessibilityLabel={`阅读收藏文章 ${item.title}`}
              style={({ pressed }) => [styles.rowMain, { opacity: pressed ? 0.65 : 1 }]}
            >
              <AppText variant="body" numberOfLines={2}>
                {item.title}
              </AppText>

              <View style={styles.metaRow}>
                <AppText variant="caption1" color="secondaryLabel" numberOfLines={1}>
                  {[item.sourceName, item.pubDate].filter((text) => text).join(' · ')}
                </AppText>
              </View>
            </Pressable>

            <Pressable
              onPress={() => {
                handleRemove(item.link, item.title);
              }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`取消收藏 ${item.title}`}
            >
              <StarOff size={18} strokeWidth={2} color={theme.colors.tertiaryLabel} />
            </Pressable>
          </View>
        )}
        ListEmptyComponent={
          loading ? (
            <View style={styles.loading}>
              <ActivityIndicator color={theme.colors.accent} />
            </View>
          ) : (
            <EmptyState
              icon={Star}
              title="还没有收藏文章"
              description="阅读文章时点右上角的星标收藏，源被删除后仍可离线查看"
              actionLabel="去订阅页"
              onActionPress={() => router.replace('/rss')}
            />
          )
        }
      />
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
  headerSide: {
    width: 44,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowMain: {
    flex: 1,
    gap: 4,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  emptyContent: {
    flexGrow: 1,
  },
  loading: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
  },
});
