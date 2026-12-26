import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Spinner } from '@/components/ui/Spinner';
import type { ExploreEntry } from '@/engine/source/legadoExplore';
import { hasRuleBookUrl, type SourceSearchBook } from '@/engine/source/legadoSearch';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { SourceEmptyState } from '@/features/source/components/SourceEmptyState';
import { SourceGlassIconButton } from '@/features/source/components/SourceGlassIconButton';
import { loadHomepageCustomSets, type HomepageCustomSet } from '@/services/homepageCustomSets';
import { homepageEntryKey } from '@/services/homepageSetFeed';
import { getErrorMessage } from '@/utils/errors';
import type {
  ExploreAggregatedBook,
  ExploreAggregatedBookSource,
  ExploreAggregateSource,
} from '@/services/exploreAggregate';
import { useAppTheme } from '@/theme';

import { ExploreControls } from './components/ExploreControls';
import { HomepageCustomSetManager } from './components/HomepageCustomSetManager';
import { HomepageSetFeed } from './components/HomepageSetFeed';
import { PillTabs, type PillTab } from './components/PillTabs';
import { SourcePickerSheet, type SourcePickerItem } from './components/SourcePickerSheet';
import { buildExploreFilterBar } from './exploreFilterBar';
import {
  classifyExploreModuleLayout,
  limitExploreBooks,
  resolveExploreLayout,
} from './exploreLayout';
import { useExploreAggregate } from './useExploreAggregate';
import { useExploreFeed } from './useExploreFeed';

const SYMBOL_PATTERN = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/gu;

const SETS_TAB_KEY = '__homepage_sets__';
const AGGREGATE_TAB_KEY = '__aggregate__';
const RANKING_TAB_KEY = '__ranking__';
const CATEGORY_TAB_PREFIX = 'category:';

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

  const [view, setView] = useState<'source' | 'aggregate' | 'sets'>('source');
  const [sourcePicker, setSourcePicker] = useState<ExploreAggregatedBook | null>(null);
  const [customSets, setCustomSets] = useState<HomepageCustomSet[]>([]);
  const [selectedSetId, setSelectedSetId] = useState<string | null>(null);
  const [setsError, setSetsError] = useState<string | null>(null);
  const setsRequest = useRef(0);
  const selectedSet = customSets.find((set) => set.id === selectedSetId) ?? customSets[0];
  const [customSetManagerOpen, setCustomSetManagerOpen] = useState(false);
  // 聚合修改了后台保留的单源会话时，再次打开需要同步分类、筛选值与第一页。
  const staleSourceRef = useRef<string | null>(null);
  const bar = useMemo(
    () => buildExploreFilterBar(feed.entries, feed.infoMap, feed.activeEntryUrl),
    [feed.activeEntryUrl, feed.entries, feed.infoMap],
  );
  const aggregate = useExploreAggregate(
    active && view === 'aggregate',
    feed.sources,
    feed.sourceStatus,
  );

  const reloadCustomSets = useCallback(() => {
    const request = ++setsRequest.current;
    return loadHomepageCustomSets().then(
      (sets) => {
        if (request !== setsRequest.current) return;
        setCustomSets(sets);
        setSetsError(null);
      },
      (error) => {
        if (request !== setsRequest.current) return;
        setSetsError(getErrorMessage(error));
        throw error;
      },
    );
  }, []);

  useEffect(() => {
    if (active) void reloadCustomSets().catch(() => undefined);
  }, [active, reloadCustomSets]);

  const openManager = async () => {
    try {
      if (!customSets.length || setsError) await reloadCustomSets();
      setCustomSetManagerOpen(true);
    } catch (error) {
      Alert.alert('读取合集失败', getErrorMessage(error));
    }
  };

  const currentCustomModule = useMemo(() => {
    if (
      view !== 'source' ||
      !feed.activeSourceId ||
      !feed.activeEntry ||
      feed.categoryStatus !== 'success'
    )
      return null;
    const moduleKey = homepageEntryKey(feed.activeEntry);
    if (!moduleKey) return null;
    return { sourceId: feed.activeSourceId, moduleKey, title: feed.activeEntryTitle || moduleKey };
  }, [view, feed.activeEntry, feed.activeSourceId, feed.activeEntryTitle, feed.categoryStatus]);

  const changing =
    view === 'aggregate' ? aggregate.pending : feed.filterPending || feed.actionPending;
  const aggregateBars = useMemo(
    () =>
      aggregate.controlSources.map((source) => ({
        source,
        bar: buildExploreFilterBar(source.entries, source.infoMap),
      })),
    [aggregate.controlSources],
  );

  const contentWidth =
    Math.min(width, theme.layout.maxContentWidth) - theme.layout.screenPadding * 2;
  const columnGap = theme.spacing.md;
  const itemWidth = Math.max(88, Math.floor((contentWidth - columnGap * 2) / 3));
  const coverHeight = Math.round(itemWidth * 1.42);
  const sourceLayout = useMemo(() => resolveExploreLayout(feed.activeEntry), [feed.activeEntry]);
  const sourceLayoutKind = useMemo(
    () => classifyExploreModuleLayout(feed.activeEntry),
    [feed.activeEntry],
  );
  const sourceColumns =
    sourceLayoutKind === 'card' || sourceLayoutKind === 'ranking' ? 1 : sourceLayout.columns;
  const sourceGap = sourceLayout.gap ?? columnGap;
  const sourceItemWidth = Math.max(
    88,
    Math.floor((contentWidth - sourceGap * (sourceColumns - 1)) / sourceColumns),
  );
  const sourceCoverHeight = Math.round(sourceItemWidth / sourceLayout.aspectRatio);
  const sourceBooks = useMemo(
    () => limitExploreBooks(feed.books, sourceLayout),
    [feed.books, sourceLayout],
  );

  const busy =
    feed.sourceStatus === 'loading' ||
    (view === 'aggregate'
      ? aggregate.categoryStatus === 'loading' || aggregate.booksStatus === 'loading'
      : view === 'source' && (feed.categoryStatus === 'loading' || feed.booksStatus === 'loading'));

  const handleRefresh = () => {
    if (view === 'sets') {
      void feed.refresh({ reloadCategories: false });
      void reloadCustomSets().catch(() => undefined);
      return;
    }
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

  const openPreview = (book: SourceSearchBook, sourceId = feed.activeSourceId) => {
    if (!sourceId || !hasRuleBookUrl(book)) {
      return;
    }

    router.push({
      pathname: '/source/preview',
      params: {
        sourceId,
        bookUrl: book.bookUrl,
        title: book.name,
        bookType: book.type,
      },
    });
  };

  const openAggregatedSource = (source: ExploreAggregatedBookSource, title: string) => {
    if (!hasRuleBookUrl(source.book)) {
      return;
    }

    router.push({
      pathname: '/source/preview',
      params: {
        sourceId: source.sourceId,
        bookUrl: source.book.bookUrl,
        title,
        bookType: source.book.type,
      },
    });
  };

  const openAggregatedBook = (item: ExploreAggregatedBook) => {
    const available = item.sources.filter((source) => hasRuleBookUrl(source.book));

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

  const renderPageControls = () => {
    const nextDisabled = changing || !feed.hasNext || feed.booksStatus !== 'success';

    return (
      <View style={[styles.pageControls, { gap: theme.spacing.md }]}>
        <Pressable
          onPress={feed.prevPage}
          disabled={changing || feed.page <= 1}
          accessibilityRole="button"
          accessibilityLabel="上一页"
          hitSlop={8}
          style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
        >
          <AppText
            variant="footnote"
            color={changing || feed.page <= 1 ? 'tertiaryLabel' : 'accent'}
          >
            上一页
          </AppText>
        </Pressable>

        <AppText variant="footnote" color="secondaryLabel">
          第 {feed.page} 页
        </AppText>

        <Pressable
          onPress={feed.nextPage}
          disabled={nextDisabled}
          accessibilityRole="button"
          accessibilityLabel="下一页"
          hitSlop={8}
          style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
        >
          <AppText variant="footnote" color={nextDisabled ? 'tertiaryLabel' : 'accent'}>
            下一页
          </AppText>
        </Pressable>
      </View>
    );
  };

  const renderSourceContent = () => {
    if (feed.categoryStatus === 'idle' || feed.categoryStatus === 'loading') {
      return <LoadingView label="正在读取书源分类" />;
    }

    if (feed.categoryStatus === 'error') {
      return (
        <SourceEmptyState
          symbol="exclamationmark.triangle"
          title="发现页加载失败"
          description={feed.categoryError ?? '书源脚本执行失败，可在书源页测试'}
          actionLabel="重试"
          onAction={feed.retryCategories}
        />
      );
    }

    if (
      feed.categoryStatus === 'success' &&
      bar.categories.length === 0 &&
      bar.filters.length === 0 &&
      bar.buttons.length === 0
    ) {
      return (
        <SourceEmptyState
          symbol="safari"
          title="该书源没有可用的发现分类"
          description="没有可用的发现分类或首页模块，可以换一个书源试试"
        />
      );
    }

    if (bar.categories.length === 0) {
      return (
        <SourceEmptyState
          symbol="safari"
          title="当前书源只有筛选或按钮"
          description="调整上方筛选条件，或点击按钮执行书源动作后再查看"
        />
      );
    }

    if (feed.booksStatus === 'error') {
      return (
        <>
          {feed.page > 1 ? (
            <View style={[styles.listHeader, { marginTop: theme.spacing.sm }]}>
              <AppText
                variant="footnote"
                color="secondaryLabel"
                numberOfLines={1}
                style={styles.listTitle}
              >
                {plainLabel(feed.activeEntryTitle) || '发现'}
              </AppText>
              {renderPageControls()}
            </View>
          ) : null}

          <SourceEmptyState
            symbol="exclamationmark.triangle"
            title="分类书籍加载失败"
            description={feed.booksError ?? '请稍后重试或换一个分类'}
            actionLabel="重试"
            onAction={feed.retryBooks}
          />
        </>
      );
    }

    if (feed.booksStatus === 'idle' || feed.booksStatus === 'loading') {
      return <LoadingView label="正在加载分类书籍" />;
    }

    if (feed.books.length === 0) {
      return (
        <>
          {feed.page > 1 ? (
            <View style={[styles.listHeader, { marginTop: theme.spacing.sm }]}>
              <AppText
                variant="footnote"
                color="secondaryLabel"
                numberOfLines={1}
                style={styles.listTitle}
              >
                {plainLabel(feed.activeEntryTitle) || '发现'}
              </AppText>
              {renderPageControls()}
            </View>
          ) : null}

          <SourceEmptyState
            symbol="safari"
            title="该分类下暂无书籍"
            description={
              feed.page > 1
                ? '当前页没有更多书籍，可返回上一页或换一个分类'
                : '换一个分类，或刷新后再试'
            }
          />
        </>
      );
    }

    const renderGridBook = (book: SourceSearchBook, index: number) => {
      const canOpen = hasRuleBookUrl(book);

      return (
        <Pressable
          onPress={() => openPreview(book)}
          disabled={!canOpen}
          accessibilityRole="button"
          accessibilityLabel={`查看 ${book.name}`}
          style={({ pressed }) => [
            styles.gridItem,
            {
              width: sourceItemWidth,
              marginBottom: theme.spacing.xl,
              opacity: pressed ? 0.7 : canOpen ? 1 : 0.6,
            },
          ]}
        >
          <BookCover
            title={book.name}
            author={book.author ?? undefined}
            coverUrl={book.coverUrl}
            toneIndex={index}
            width={sourceItemWidth}
            height={sourceCoverHeight}
            borderRadius={theme.radius.xs}
          />

          <AppText variant="subheadline" numberOfLines={2} style={{ marginTop: theme.spacing.sm }}>
            {book.name}
          </AppText>

          <AppText
            variant="caption1"
            color="secondaryLabel"
            numberOfLines={1}
            style={{ marginTop: 2 }}
          >
            {book.author ?? '佚名'}
          </AppText>
        </Pressable>
      );
    };

    const renderCardBook = (book: SourceSearchBook, index: number) => {
      const canOpen = hasRuleBookUrl(book);
      const cardCoverWidth = 82;
      const cardCoverHeight = Math.round(cardCoverWidth / sourceLayout.aspectRatio);

      return (
        <Pressable
          onPress={() => openPreview(book)}
          disabled={!canOpen}
          accessibilityRole="button"
          accessibilityLabel={`查看 ${book.name}`}
          style={({ pressed }) => [
            styles.cardItem,
            {
              marginBottom: sourceGap,
              opacity: pressed ? 0.7 : canOpen ? 1 : 0.6,
            },
          ]}
        >
          <BookCover
            title={book.name}
            author={book.author ?? undefined}
            coverUrl={book.coverUrl}
            toneIndex={index}
            width={cardCoverWidth}
            height={cardCoverHeight}
            borderRadius={theme.radius.xs}
          />
          <View style={styles.cardText}>
            <AppText variant="headline" numberOfLines={2}>
              {book.name}
            </AppText>
            <AppText variant="footnote" color="secondaryLabel" numberOfLines={1}>
              {book.author ?? '佚名'}
            </AppText>
            {book.latestChapter ? (
              <AppText variant="caption1" color="tertiaryLabel" numberOfLines={2}>
                {book.latestChapter}
              </AppText>
            ) : null}
          </View>
        </Pressable>
      );
    };

    const renderRankingBook = (book: SourceSearchBook, index: number) => {
      const canOpen = hasRuleBookUrl(book);
      const rankingCoverWidth = 54;
      const rankingCoverHeight = Math.round(rankingCoverWidth / sourceLayout.aspectRatio);

      return (
        <Pressable
          onPress={() => openPreview(book)}
          disabled={!canOpen}
          accessibilityRole="button"
          accessibilityLabel={`第 ${index + 1} 名 ${book.name}`}
          style={({ pressed }) => [
            styles.rankingItem,
            { opacity: pressed ? 0.7 : canOpen ? 1 : 0.6 },
          ]}
        >
          <AppText variant="title3" color={index < 3 ? 'accent' : 'secondaryLabel'}>
            {index + 1}
          </AppText>
          <BookCover
            title={book.name}
            author={book.author ?? undefined}
            coverUrl={book.coverUrl}
            toneIndex={index}
            width={rankingCoverWidth}
            height={rankingCoverHeight}
            borderRadius={theme.radius.xs}
          />
          <View style={styles.cardText}>
            <AppText variant="headline" numberOfLines={2}>
              {book.name}
            </AppText>
            <AppText variant="footnote" color="secondaryLabel" numberOfLines={1}>
              {book.author ?? '佚名'}
            </AppText>
            {book.latestChapter ? (
              <AppText variant="caption1" color="tertiaryLabel" numberOfLines={1}>
                {book.latestChapter}
              </AppText>
            ) : null}
          </View>
        </Pressable>
      );
    };

    const renderBanner = () => {
      const bannerWidth = Math.max(180, Math.floor(contentWidth * 0.72));
      const bannerCoverWidth = Math.max(96, Math.floor(bannerWidth * 0.34));
      const bannerCoverHeight = Math.round(bannerCoverWidth / sourceLayout.aspectRatio);

      return (
        <ScrollView
          horizontal
          decelerationRate="fast"
          snapToInterval={bannerWidth + sourceGap}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: sourceGap, paddingBottom: theme.spacing.huge }}
          accessibilityLabel="首页推荐轮播"
        >
          {sourceBooks.map((book, index) => {
            const canOpen = hasRuleBookUrl(book);

            return (
              <Pressable
                key={`${book.bookUrl ?? book.name}-${index}`}
                onPress={() => openPreview(book)}
                disabled={!canOpen}
                accessibilityRole="button"
                accessibilityLabel={`查看 ${book.name}`}
                style={({ pressed }) => [
                  styles.bannerItem,
                  {
                    width: bannerWidth,
                    opacity: pressed ? 0.7 : canOpen ? 1 : 0.6,
                  },
                ]}
              >
                <BookCover
                  title={book.name}
                  author={book.author ?? undefined}
                  coverUrl={book.coverUrl}
                  toneIndex={index}
                  width={bannerCoverWidth}
                  height={bannerCoverHeight}
                  borderRadius={theme.radius.xs}
                />
                <View style={styles.cardText}>
                  <AppText variant="headline" numberOfLines={2}>
                    {book.name}
                  </AppText>
                  <AppText variant="footnote" color="secondaryLabel" numberOfLines={1}>
                    {book.author ?? '佚名'}
                  </AppText>
                  {book.latestChapter ? (
                    <AppText variant="caption1" color="tertiaryLabel" numberOfLines={2}>
                      {book.latestChapter}
                    </AppText>
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      );
    };

    const renderBooks = () => {
      if (sourceLayoutKind === 'banner') {
        return renderBanner();
      }

      if (sourceLayoutKind === 'card') {
        return (
          <FlatList
            data={sourceBooks}
            keyExtractor={(book, index) => `${book.bookUrl ?? book.name}-${index}`}
            style={styles.grid}
            contentInsetAdjustmentBehavior="automatic"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
            renderItem={({ item, index }) => renderCardBook(item, index)}
          />
        );
      }

      if (sourceLayoutKind === 'ranking') {
        return (
          <FlatList
            data={sourceBooks}
            keyExtractor={(book, index) => `${book.bookUrl ?? book.name}-${index}`}
            style={styles.grid}
            contentInsetAdjustmentBehavior="automatic"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
            renderItem={({ item, index }) => renderRankingBook(item, index)}
          />
        );
      }

      return (
        <FlatList
          data={sourceBooks}
          keyExtractor={(book, index) => `${book.bookUrl ?? book.name}-${index}`}
          numColumns={sourceColumns}
          style={styles.grid}
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          columnWrapperStyle={sourceColumns > 1 ? { gap: sourceGap } : undefined}
          contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
          renderItem={({ item, index }) => renderGridBook(item, index)}
        />
      );
    };

    return (
      <>
        <View style={[styles.listHeader, { marginTop: theme.spacing.sm }]}>
          <AppText
            variant="footnote"
            color="secondaryLabel"
            numberOfLines={1}
            style={styles.listTitle}
          >
            {plainLabel(feed.activeEntryTitle) || '发现'} · {feed.books.length} 本
          </AppText>

          {renderPageControls()}
        </View>

        {renderBooks()}
      </>
    );
  };

  const renderAggregateContent = () => {
    if (aggregate.categoryStatus === 'idle' || aggregate.categoryStatus === 'loading') {
      return <LoadingView label="正在聚合各书源分类" />;
    }

    if (aggregate.categoryStatus === 'error') {
      return (
        <SourceEmptyState
          symbol="exclamationmark.triangle"
          title="聚合分类加载失败"
          description={aggregate.categoryError ?? '请稍后重试'}
          actionLabel="重试"
          onAction={aggregate.retryCategories}
        />
      );
    }

    if (aggregate.categories.length === 0) {
      if (aggregateBars.length > 0) {
        return (
          <SourceEmptyState
            symbol="safari"
            title="当前只有筛选或按钮"
            description="可在上方按书源调整筛选条件或执行书源动作"
          />
        );
      }
      return (
        <SourceEmptyState
          symbol="safari"
          title="没有可聚合的发现分类"
          description="启用发现能力的书源都没有返回带地址的分类"
        />
      );
    }

    if (aggregate.booksStatus === 'error') {
      return (
        <SourceEmptyState
          symbol="exclamationmark.triangle"
          title="聚合书籍加载失败"
          description={aggregate.booksError ?? '请稍后重试或换一个聚合分类'}
          actionLabel="重试"
          onAction={aggregate.retryBooks}
        />
      );
    }

    if (aggregate.booksStatus === 'idle' || aggregate.booksStatus === 'loading') {
      return <LoadingView label="正在加载聚合书籍" />;
    }

    if (aggregate.books.length === 0) {
      return (
        <SourceEmptyState
          symbol="safari"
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
            variant="footnote"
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
            const hasBookUrl = item.sources.some((source) => hasRuleBookUrl(source.book));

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
                    marginBottom: theme.spacing.xl,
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
                  borderRadius={theme.radius.xs}
                />

                <AppText
                  variant="subheadline"
                  numberOfLines={2}
                  style={{ marginTop: theme.spacing.sm }}
                >
                  {item.book.name}
                </AppText>

                <AppText
                  variant="caption1"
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
        <SourceEmptyState
          symbol="exclamationmark.triangle"
          title="发现书源加载失败"
          description={feed.sourceError ?? '请稍后重试'}
          actionLabel="重试"
          onAction={() => void feed.refresh()}
        />
      );
    }

    if (view === 'sets') {
      if (setsError) {
        return (
          <SourceEmptyState
            symbol="exclamationmark.triangle"
            title="读取合集失败"
            description={setsError}
            actionLabel="重试"
            onAction={handleRefresh}
          />
        );
      }
      if (!selectedSet?.modules.length) {
        return (
          <SourceEmptyState
            symbol="books.vertical"
            title={selectedSet ? '这个合集还没有模块' : '还没有合集'}
            description="在单个书源中选好发现分类，再点右上角的管理合集加入。"
            actionLabel={selectedSet && feed.sources.length ? '选择发现分类' : '管理合集'}
            onAction={() =>
              selectedSet && feed.sources.length ? setView('source') : void openManager()
            }
          />
        );
      }
      return active ? (
        <HomepageSetFeed
          key={selectedSet.id}
          set={selectedSet}
          sources={feed.sources}
          onOpen={(sourceId, book) => openPreview(book, sourceId)}
        />
      ) : null;
    }

    if (feed.sources.length === 0) {
      return (
        <SourceEmptyState
          symbol="safari"
          title="暂无发现书源"
          description="请启用书源的发现功能，并配置发现地址或首页模块"
          actionLabel="去书源页"
          onAction={() => router.push('/(tabs)/sources')}
        />
      );
    }

    return view === 'aggregate' ? renderAggregateContent() : renderSourceContent();
  };

  const selection = aggregate.selection;
  const aggregateCategories =
    view === 'aggregate' ? aggregate.categories.filter((category) => !category.ranking) : [];

  const sourceTabs: PillTab[] = [
    { key: AGGREGATE_TAB_KEY, label: '聚合', selected: view === 'aggregate' },
    { key: SETS_TAB_KEY, label: '我的合集', selected: view === 'sets' },
    ...feed.sources.map((source) => ({
      key: source.id,
      label: source.name,
      selected: view === 'source' && feed.activeSourceId === source.id,
    })),
  ];

  const categoryTabs: PillTab[] =
    view === 'sets'
      ? customSets.map((set) => ({
          key: set.id,
          label: set.name,
          selected: set.id === selectedSet?.id,
        }))
      : view === 'aggregate' && aggregate.categories.length > 0
        ? [
            ...(aggregate.hasRanking
              ? [{ key: RANKING_TAB_KEY, label: '榜单', selected: selection?.kind === 'ranking' }]
              : []),
            ...aggregateCategories.map((category) => ({
              key: `${CATEGORY_TAB_PREFIX}${category.key}`,
              label: `${plainLabel(category.title)} · ${category.sourceIds.length} 源`,
              selected: selection?.kind === 'category' && selection.key === category.key,
            })),
          ]
        : [];

  const handleSourceTab = (key: string) => {
    if (key === SETS_TAB_KEY) {
      setView('sets');
      return;
    }
    if (key === AGGREGATE_TAB_KEY) {
      setView('aggregate');
      return;
    }

    setView('source');
    feed.selectSource(key, staleSourceRef.current === key);
    staleSourceRef.current = null;
  };

  const handleCategoryTab = (key: string) => {
    if (view === 'sets') {
      setSelectedSetId(key);
      return;
    }
    if (key === RANKING_TAB_KEY) {
      aggregate.selectRanking();
      return;
    }

    if (!key.startsWith(CATEGORY_TAB_PREFIX)) {
      return;
    }

    const categoryKey = key.slice(CATEGORY_TAB_PREFIX.length);
    const category = aggregate.categories.find((item) => item.key === categoryKey);

    if (category) {
      aggregate.selectCategory(category);
    }
  };

  const changeSourceEntry = (entry: ExploreEntry, value?: string) => {
    aggregate.invalidate();
    return value === undefined ? feed.runEntryAction(entry) : feed.applyFilter(entry, value);
  };

  const changeAggregateEntry = (
    source: ExploreAggregateSource,
    entry: ExploreEntry,
    value?: string,
  ) => {
    if (source.sourceId === feed.activeSourceId) staleSourceRef.current = source.sourceId;
    return aggregate.changeEntry(source, entry, value);
  };

  const sourcePickerItems: SourcePickerItem[] =
    sourcePicker?.sources.map((source, index) => ({
      key: `${source.sourceId}-${index}`,
      title: source.sourceName,
      meta:
        [source.book.author, source.book.latestChapter]
          .filter((value) => Boolean(value))
          .join(' · ') || '无附加信息',
      disabled: !hasRuleBookUrl(source.book),
      accessibilityLabel: `使用 ${source.sourceName} 查看 ${sourcePicker.book.name}`,
      onPress: () => chooseAggregatedSource(source),
    })) ?? [];

  return (
    <View style={styles.root}>
      <View style={[styles.toolbar, { marginTop: theme.spacing.lg }]}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          numberOfLines={1}
          style={styles.listTitle}
        >
          {view === 'sets'
            ? selectedSet?.name || '我的合集'
            : view === 'aggregate'
              ? '多源聚合发现'
              : '多书源发现'}
        </AppText>

        <View style={styles.toolbarActions}>
          <Pressable
            onPress={() => void openManager()}
            disabled={changing}
            accessibilityRole="button"
            accessibilityLabel="管理首页合集"
            hitSlop={8}
          >
            <AppText variant="footnote" color={changing ? 'tertiaryLabel' : 'accent'}>
              管理合集
            </AppText>
          </Pressable>
          <SourceGlassIconButton
            symbol="arrow.clockwise"
            label="刷新发现"
            onPress={handleRefresh}
            busy={busy}
            disabled={changing}
          />
        </View>
      </View>

      {feed.sources.length > 0 || customSets.length > 0 || view === 'sets' ? (
        <PillTabs
          tabs={sourceTabs}
          onSelect={handleSourceTab}
          disabled={changing}
          bleed
          style={{ marginTop: theme.spacing.sm }}
        />
      ) : null}

      {categoryTabs.length > 0 ? (
        <PillTabs
          tabs={categoryTabs}
          onSelect={handleCategoryTab}
          disabled={changing}
          bleed
          style={{ marginTop: theme.spacing.sm }}
        />
      ) : null}

      {view === 'source' ? (
        feed.entries.length > 0 ? (
          <ScrollView
            key={feed.activeSourceId}
            keyboardShouldPersistTaps="handled"
            style={[styles.controls, { marginTop: theme.spacing.sm }]}
          >
            <ExploreControls
              bar={bar}
              onSelectEntry={feed.selectEntry}
              onApplyFilter={changeSourceEntry}
              onEntryAction={changeSourceEntry}
              disabled={changing}
            />
          </ScrollView>
        ) : null
      ) : view === 'aggregate' && aggregateBars.length > 0 ? (
        <ScrollView
          key={selection?.kind === 'category' ? selection.key : RANKING_TAB_KEY}
          keyboardShouldPersistTaps="handled"
          style={[styles.controls, { marginTop: theme.spacing.sm }]}
          contentContainerStyle={{ gap: theme.spacing.md }}
        >
          {aggregateBars.map(({ source, bar: sourceBar }) => (
            <View key={source.sourceId} style={{ gap: theme.spacing.xs }}>
              <AppText variant="footnote" color="secondaryLabel" accessibilityRole="header">
                {plainLabel(source.sourceName)}
              </AppText>
              <ExploreControls
                bar={sourceBar}
                onApplyFilter={(entry, value) => changeAggregateEntry(source, entry, value)}
                onEntryAction={(entry) => changeAggregateEntry(source, entry)}
                disabled={changing || aggregate.booksStatus === 'loading'}
              />
            </View>
          ))}
        </ScrollView>
      ) : null}

      <View style={[styles.body, { marginTop: theme.spacing.sm }]}>{renderContent()}</View>

      {sourcePicker ? (
        <SourcePickerSheet
          title={sourcePicker.book.name}
          subtitle={`选择书源查看详情（共 ${sourcePicker.sources.length} 个来源）`}
          items={sourcePickerItems}
          onClose={() => setSourcePicker(null)}
        />
      ) : null}
      {customSetManagerOpen ? (
        <HomepageCustomSetManager
          sets={customSets}
          sourceNames={new Map(feed.sources.map((source) => [source.id, source.name]))}
          currentModule={currentCustomModule}
          onClose={() => setCustomSetManagerOpen(false)}
          onOpen={(id) => {
            setSelectedSetId(id);
            setView('sets');
            setCustomSetManagerOpen(false);
          }}
          onChanged={reloadCustomSets}
        />
      ) : null}
    </View>
  );
}

function LoadingView({ label }: { label: string }) {
  const theme = useAppTheme();

  return (
    <View
      style={{ paddingVertical: theme.spacing.xxxl, alignItems: 'center', gap: theme.spacing.sm }}
    >
      <Spinner color={theme.colors.secondaryLabel} />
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
  toolbarActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  body: {
    flex: 1,
  },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 6,
    marginHorizontal: 4,
  },
  listTitle: {
    flex: 1,
  },
  pageControls: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  controls: {
    flexGrow: 0,
    maxHeight: '40%',
  },
  grid: {
    flex: 1,
  },
  gridItem: {},
  cardItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 4,
  },
  rankingItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 92,
    paddingHorizontal: 4,
  },
  bannerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 12,
    borderRadius: 16,
    backgroundColor: 'rgba(127, 127, 127, 0.10)',
  },
  cardText: {
    flex: 1,
    gap: 4,
  },
});
