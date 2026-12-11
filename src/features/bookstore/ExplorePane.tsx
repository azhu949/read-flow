import { useRouter } from 'expo-router';
import { Compass, RefreshCw } from 'lucide-react-native';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { useAppTheme } from '@/theme';

import { useExploreFeed } from './useExploreFeed';

const SYMBOL_PATTERN = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/gu;

/** 分类名称来自书源脚本，可能带装饰符号，展示前清洗成纯文本 */
function plainLabel(value: string): string {
  return value.replace(SYMBOL_PATTERN, '').replace(/\s+/g, ' ').trim() || value;
}

interface ExplorePaneProps {
  /** 书城切到发现页时才加载数据，避免停留在搜索页时发起网络请求 */
  active: boolean;
}

/**
 * 书城发现流。
 *
 * 顶部切换发现书源，书源内切换分类，下方以封面网格展示该分类的书籍。
 * 书籍详情复用搜索结果页的预览路由。
 */
export function ExplorePane({ active }: ExplorePaneProps) {
  const theme = useAppTheme();
  const router = useRouter();
  const feed = useExploreFeed(active);
  const { width } = useWindowDimensions();

  const contentWidth =
    Math.min(width, theme.layout.maxContentWidth) - theme.layout.screenPadding * 2;
  const columnGap = theme.spacing.md;
  const itemWidth = Math.max(88, Math.floor((contentWidth - columnGap * 2) / 3));
  const coverHeight = Math.round(itemWidth * 1.35);

  const busy =
    feed.sourceStatus === 'loading' ||
    feed.categoryStatus === 'loading' ||
    feed.booksStatus === 'loading';

  const openPreview = (book: SourceSearchBook) => {
    if (!feed.activeSourceId || !book.bookUrl) {
      return;
    }

    router.push({
      pathname: '/source/preview',
      params: { sourceId: feed.activeSourceId, bookUrl: book.bookUrl, title: book.name },
    });
  };

  const renderContent = () => {
    if (
      feed.sourceStatus === 'idle' ||
      (feed.sourceStatus === 'loading' && feed.sources.length === 0)
    ) {
      return <LoadingView label="正在读取发现书源" />;
    }

    if (feed.sourceStatus === 'error') {
      return (
        <EmptyState
          icon={Compass}
          title="发现书源加载失败"
          description={feed.sourceError ?? '请稍后重试'}
          actionLabel="重试"
          onActionPress={feed.refresh}
        />
      );
    }

    if (feed.sources.length === 0) {
      return (
        <EmptyState
          icon={Compass}
          title="暂无发现书源"
          description="书源需要启用发现能力并配置 exploreUrl，才能在书城发现内容"
          actionLabel="去书源页"
          onActionPress={() => router.push('/(tabs)/sources')}
        />
      );
    }

    if (feed.categoryStatus === 'idle' || feed.categoryStatus === 'loading') {
      return <LoadingView label="正在读取书源分类" />;
    }

    if (feed.categoryStatus === 'error') {
      return (
        <EmptyState
          icon={Compass}
          title="发现页加载失败"
          description={feed.categoryError ?? '书源脚本执行失败，可在书源页测试'}
          actionLabel="重试"
          onActionPress={feed.retryCategories}
        />
      );
    }

    if (feed.categoryStatus === 'success' && feed.entries.length === 0) {
      return (
        <EmptyState
          icon={Compass}
          title="该书源没有可用的发现分类"
          description="exploreUrl 没有返回带地址的分类，可以换一个书源试试"
        />
      );
    }

    if (feed.booksStatus === 'error') {
      return (
        <EmptyState
          icon={Compass}
          title="分类书籍加载失败"
          description={feed.booksError ?? '请稍后重试或换一个分类'}
          actionLabel="重试"
          onActionPress={feed.retryBooks}
        />
      );
    }

    if (feed.booksStatus === 'idle' || feed.booksStatus === 'loading') {
      return <LoadingView label="正在加载分类书籍" />;
    }

    if (feed.books.length === 0) {
      return (
        <EmptyState
          icon={Compass}
          title="该分类下暂无书籍"
          description="换一个分类，或刷新后再试"
        />
      );
    }

    return (
      <>
        <View style={[styles.listHeader, { marginTop: theme.spacing.sm }]}>
          <AppText
            variant="caption1"
            color="secondaryLabel"
            numberOfLines={1}
            style={styles.listTitle}
          >
            {plainLabel(feed.activeEntryTitle) || '发现'} · {feed.books.length} 本
          </AppText>
        </View>

        <FlatList
          data={feed.books}
          keyExtractor={(book, index) => `${book.bookUrl ?? book.name}-${index}`}
          numColumns={3}
          style={styles.grid}
          showsVerticalScrollIndicator={false}
          columnWrapperStyle={{ gap: columnGap }}
          contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
          renderItem={({ item, index }) => (
            <Pressable
              onPress={() => openPreview(item)}
              disabled={!item.bookUrl}
              accessibilityRole="button"
              accessibilityLabel={`查看 ${item.name}`}
              style={({ pressed }) => [
                styles.gridItem,
                {
                  width: itemWidth,
                  marginBottom: theme.spacing.lg,
                  opacity: pressed ? 0.7 : item.bookUrl ? 1 : 0.6,
                },
              ]}
            >
              <BookCover
                title={item.name}
                author={item.author ?? undefined}
                coverUrl={item.coverUrl}
                toneIndex={index}
                width={itemWidth}
                height={coverHeight}
              />

              <AppText variant="footnote" numberOfLines={2} style={{ marginTop: theme.spacing.sm }}>
                {item.name}
              </AppText>

              <AppText
                variant="caption2"
                color="secondaryLabel"
                numberOfLines={1}
                style={{ marginTop: 2 }}
              >
                {item.author ?? '佚名'}
              </AppText>
            </Pressable>
          )}
        />
      </>
    );
  };

  return (
    <View style={styles.root}>
      <View style={[styles.toolbar, { marginTop: theme.spacing.lg }]}>
        <AppText variant="subheadline" color="secondaryLabel">
          多书源发现
        </AppText>

        <IconButton
          icon={RefreshCw}
          label="刷新发现"
          size={32}
          active={busy}
          onPress={feed.refresh}
        />
      </View>

      {feed.sources.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.chipRow}
          contentContainerStyle={{ gap: theme.spacing.sm, paddingVertical: theme.spacing.xs }}
        >
          {feed.sources.map((source) => (
            <Chip
              key={source.id}
              label={source.name}
              selected={feed.activeSourceId === source.id}
              onPress={() => feed.selectSource(source.id)}
            />
          ))}
        </ScrollView>
      ) : null}

      {feed.entries.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.chipRow}
          contentContainerStyle={{ gap: theme.spacing.sm, paddingVertical: theme.spacing.xs }}
        >
          {feed.entries.map((entry, index) => (
            <Chip
              key={`${entry.url ?? entry.title}-${index}`}
              label={plainLabel(entry.title)}
              selected={feed.activeEntryUrl === entry.url}
              onPress={() => feed.selectEntry(entry)}
            />
          ))}
        </ScrollView>
      ) : null}

      <View style={styles.body}>{renderContent()}</View>
    </View>
  );
}

function LoadingView({ label }: { label: string }) {
  const theme = useAppTheme();

  return (
    <View
      style={{ paddingVertical: theme.spacing.xxxl, alignItems: 'center', gap: theme.spacing.sm }}
    >
      <ActivityIndicator color={theme.colors.accent} />
      <AppText variant="footnote" color="secondaryLabel">
        {label}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  chipRow: {
    flexGrow: 0,
  },
  body: {
    flex: 1,
    marginTop: 4,
  },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 6,
  },
  listTitle: {
    flex: 1,
  },
  grid: {
    flex: 1,
  },
  gridItem: {},
});
