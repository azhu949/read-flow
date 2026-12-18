import { useRouter } from 'expo-router';
import { ChevronRight, Compass, RefreshCw } from 'lucide-react-native';
import { useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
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
import type {
  ExploreAggregatedBook,
  ExploreAggregatedBookSource,
} from '@/services/exploreAggregate';
import { useAppTheme } from '@/theme';

import { useExploreAggregate } from './useExploreAggregate';
import { useExploreFeed } from './useExploreFeed';

const SYMBOL_PATTERN = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/gu;

/** 分类名称来自书源脚本，可能带装饰符号，展示前清洗成纯文本 */
function plainLabel(value: string): string {
  return value.replace(SYMBOL_PATTERN, '').replace(/\s+/g, ' ').trim() || value;
}

/** 聚合书籍的来源说明：来源数 + 前两个书源名 */
function sourceSummary(book: ExploreAggregatedBook): string {
  const names = book.sources.map((source) => source.sourceName);
  const preview = names.slice(0, 2).join('、');
  const suffix = names.length > 2 ? ' 等' : '';

  return `${book.sources.length} 个来源 · ${preview}${suffix}`;
}

interface ExplorePaneProps {
  /** 书城切到发现页时才加载数据，避免停留在搜索页时发起网络请求 */
  active: boolean;
}

/**
 * 书城发现流。
 *
 * 顶部切换发现书源或「聚合」入口：
 * - 单源视图：书源内切换分类，下方以封面网格展示该分类的书籍。
 * - 聚合视图：同名分类合并展示，标题含「排行 / 榜 / 热门 / 最新」的分类归入榜单入口；
 *   书籍按书名与作者合并并标注来源数与来源名，按来源数排序。
 * 书籍详情复用搜索结果页的预览路由。
 */
export function ExplorePane({ active }: ExplorePaneProps) {
  const theme = useAppTheme();
  const router = useRouter();
  const feed = useExploreFeed(active);
  const { width } = useWindowDimensions();

  const [view, setView] = useState<'source' | 'aggregate'>('source');
  const [sourcePicker, setSourcePicker] = useState<ExploreAggregatedBook | null>(null);

  const aggregate = useExploreAggregate(
    active && view === 'aggregate',
    feed.sources,
    feed.sourceStatus,
  );

  const contentWidth =
    Math.min(width, theme.layout.maxContentWidth) - theme.layout.screenPadding * 2;
  const columnGap = theme.spacing.md;
  const itemWidth = Math.max(88, Math.floor((contentWidth - columnGap * 2) / 3));
  const coverHeight = Math.round(itemWidth * 1.35);

  const busy =
    feed.sourceStatus === 'loading' ||
    (view === 'aggregate'
      ? aggregate.categoryStatus === 'loading' || aggregate.booksStatus === 'loading'
      : feed.categoryStatus === 'loading' || feed.booksStatus === 'loading');

  const handleRefresh = () => {
    if (view !== 'aggregate') {
      void feed.refresh();
      return;
    }

    void (async () => {
      const list = await feed.refresh({ reloadCategories: false });

      if (list) {
        aggregate.reload(list);
      }
    })();
  };

  const openPreview = (book: SourceSearchBook) => {
    if (!feed.activeSourceId || !book.bookUrl) {
      return;
    }

    router.push({
      pathname: '/source/preview',
      params: { sourceId: feed.activeSourceId, bookUrl: book.bookUrl, title: book.name },
    });
  };

  const openAggregatedSource = (source: ExploreAggregatedBookSource, title: string) => {
    if (!source.book.bookUrl) {
      return;
    }

    router.push({
      pathname: '/source/preview',
      params: { sourceId: source.sourceId, bookUrl: source.book.bookUrl, title },
    });
  };

  const openAggregatedBook = (item: ExploreAggregatedBook) => {
    const available = item.sources.filter((source) => Boolean(source.book.bookUrl));

    if (available.length === 0) {
      return;
    }

    if (available.length === 1 && available[0]) {
      openAggregatedSource(available[0], item.book.name);
      return;
    }

    setSourcePicker(item);
  };

  const chooseAggregatedSource = (source: ExploreAggregatedBookSource) => {
    if (!sourcePicker) {
      return;
    }

    const title = sourcePicker.book.name;
    setSourcePicker(null);
    openAggregatedSource(source, title);
  };

  const renderSourceContent = () => {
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
          // 书城是原生 Tab 页，底部留白交给系统按悬浮 Tab 栏的高度自动补上
          contentInsetAdjustmentBehavior="automatic"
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

  const renderAggregateContent = () => {
    if (aggregate.categoryStatus === 'idle' || aggregate.categoryStatus === 'loading') {
      return <LoadingView label="正在聚合各书源分类" />;
    }

    if (aggregate.categoryStatus === 'error') {
      return (
        <EmptyState
          icon={Compass}
          title="聚合分类加载失败"
          description={aggregate.categoryError ?? '请稍后重试'}
          actionLabel="重试"
          onActionPress={aggregate.retryCategories}
        />
      );
    }

    if (aggregate.categories.length === 0) {
      return (
        <EmptyState
          icon={Compass}
          title="没有可聚合的发现分类"
          description="启用发现能力的书源都没有返回带地址的分类"
        />
      );
    }

    if (aggregate.booksStatus === 'error') {
      return (
        <EmptyState
          icon={Compass}
          title="聚合书籍加载失败"
          description={aggregate.booksError ?? '请稍后重试或换一个聚合分类'}
          actionLabel="重试"
          onActionPress={aggregate.retryBooks}
        />
      );
    }

    if (aggregate.booksStatus === 'idle' || aggregate.booksStatus === 'loading') {
      return <LoadingView label="正在加载聚合书籍" />;
    }

    if (aggregate.books.length === 0) {
      return (
        <EmptyState
          icon={Compass}
          title="该分类下暂无书籍"
          description="换一个聚合分类，或刷新后再试"
        />
      );
    }

    const selection = aggregate.selection;
    const categoryTitle =
      selection?.kind === 'ranking'
        ? '榜单聚合'
        : selection?.kind === 'category'
          ? (() => {
              const category = aggregate.categories.find((item) => item.key === selection.key);
              return plainLabel(category?.title ?? '聚合分类');
            })()
          : '聚合';

    return (
      <>
        <View style={[styles.listHeader, { marginTop: theme.spacing.sm }]}>
          <AppText
            variant="caption1"
            color="secondaryLabel"
            numberOfLines={1}
            style={styles.listTitle}
          >
            {categoryTitle} · {aggregate.books.length} 本 · 按来源数排序
          </AppText>
        </View>

        <FlatList
          data={aggregate.books}
          keyExtractor={(item, index) => `${item.key}-${index}`}
          numColumns={3}
          style={styles.grid}
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          columnWrapperStyle={{ gap: columnGap }}
          contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
          renderItem={({ item, index }) => {
            const hasBookUrl = item.sources.some((source) => Boolean(source.book.bookUrl));

            return (
              <Pressable
                onPress={() => openAggregatedBook(item)}
                disabled={!hasBookUrl}
                accessibilityRole="button"
                accessibilityLabel={`查看 ${item.book.name}（${item.sources.length} 个来源）`}
                style={({ pressed }) => [
                  styles.gridItem,
                  {
                    width: itemWidth,
                    marginBottom: theme.spacing.lg,
                    opacity: pressed ? 0.7 : hasBookUrl ? 1 : 0.6,
                  },
                ]}
              >
                <BookCover
                  title={item.book.name}
                  author={item.book.author ?? undefined}
                  coverUrl={item.book.coverUrl}
                  toneIndex={index}
                  width={itemWidth}
                  height={coverHeight}
                />

                <AppText
                  variant="footnote"
                  numberOfLines={2}
                  style={{ marginTop: theme.spacing.sm }}
                >
                  {item.book.name}
                </AppText>

                <AppText
                  variant="caption2"
                  color="secondaryLabel"
                  numberOfLines={1}
                  style={{ marginTop: 2 }}
                >
                  {item.book.author ?? '佚名'}
                </AppText>

                <AppText
                  variant="caption2"
                  color="accent"
                  numberOfLines={1}
                  style={{ marginTop: 2 }}
                >
                  {sourceSummary(item)}
                </AppText>
              </Pressable>
            );
          }}
        />
      </>
    );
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
          onActionPress={() => void feed.refresh()}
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

    return view === 'aggregate' ? renderAggregateContent() : renderSourceContent();
  };

  const selection = aggregate.selection;
  const aggregateCategories =
    view === 'aggregate' ? aggregate.categories.filter((category) => !category.ranking) : [];

  return (
    <View style={styles.root}>
      <View style={[styles.toolbar, { marginTop: theme.spacing.lg }]}>
        <AppText variant="subheadline" color="secondaryLabel">
          {view === 'aggregate' ? '多源聚合发现' : '多书源发现'}
        </AppText>

        <IconButton
          icon={RefreshCw}
          label="刷新发现"
          size={32}
          active={busy}
          onPress={handleRefresh}
        />
      </View>

      {feed.sources.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.chipRow}
          contentContainerStyle={{ gap: theme.spacing.sm, paddingVertical: theme.spacing.xs }}
        >
          <Chip label="聚合" selected={view === 'aggregate'} onPress={() => setView('aggregate')} />
          {feed.sources.map((source) => (
            <Chip
              key={source.id}
              label={source.name}
              selected={view === 'source' && feed.activeSourceId === source.id}
              onPress={() => {
                setView('source');
                feed.selectSource(source.id);
              }}
            />
          ))}
        </ScrollView>
      ) : null}

      {view === 'aggregate' && aggregate.categories.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.chipRow}
          contentContainerStyle={{ gap: theme.spacing.sm, paddingVertical: theme.spacing.xs }}
        >
          {aggregate.hasRanking ? (
            <Chip
              label="榜单"
              selected={selection?.kind === 'ranking'}
              onPress={aggregate.selectRanking}
            />
          ) : null}
          {aggregateCategories.map((category) => (
            <Chip
              key={category.key}
              label={`${plainLabel(category.title)} · ${category.sourceIds.length} 源`}
              selected={selection?.kind === 'category' && selection.key === category.key}
              onPress={() => aggregate.selectCategory(category)}
            />
          ))}
        </ScrollView>
      ) : null}

      {view === 'source' && feed.entries.length > 0 ? (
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
                选择书源查看详情（共 {sourcePicker?.sources.length ?? 0} 个来源）
              </AppText>
            </View>

            <ScrollView style={styles.pickerList} showsVerticalScrollIndicator={false}>
              {sourcePicker?.sources.map((source, index) => (
                <Pressable
                  key={`${source.sourceId}-${index}`}
                  onPress={() => chooseAggregatedSource(source)}
                  disabled={!source.book.bookUrl}
                  accessibilityRole="button"
                  accessibilityLabel={`使用 ${source.sourceName} 查看 ${sourcePicker.book.name}`}
                  style={({ pressed }) => [
                    styles.candidateRow,
                    {
                      backgroundColor: pressed ? theme.colors.fill : 'transparent',
                      borderTopWidth: index === 0 ? 0 : StyleSheet.hairlineWidth,
                      borderTopColor: theme.colors.separator,
                      opacity: source.book.bookUrl ? 1 : 0.6,
                    },
                  ]}
                >
                  <View style={styles.bookText}>
                    <AppText variant="body" numberOfLines={1}>
                      {source.sourceName}
                    </AppText>

                    <AppText
                      variant="caption1"
                      color="secondaryLabel"
                      numberOfLines={1}
                      style={{ marginTop: 2 }}
                    >
                      {[source.book.author, source.book.latestChapter]
                        .filter((value) => Boolean(value))
                        .join(' · ') || '无附加信息'}
                    </AppText>
                  </View>

                  <ChevronRight size={16} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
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
  bookText: {
    flex: 1,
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
