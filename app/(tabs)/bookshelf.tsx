import * as DocumentPicker from 'expo-document-picker';
import { useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useCallback, useMemo, useState, type ReactElement } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import type { BookWithProgress } from '@/domain';
import { BookContextMenu } from '@/features/bookshelf/components/BookContextMenu';
import { BookGridItem } from '@/features/bookshelf/components/BookGridItem';
import { BookListItem } from '@/features/bookshelf/components/BookListItem';
import { BookshelfEmptyState } from '@/features/bookshelf/components/BookshelfEmptyState';
import {
  BookshelfFilterTabs,
  type BookshelfFilterTab,
} from '@/features/bookshelf/components/BookshelfFilterTabs';
import { BookshelfGlass } from '@/features/bookshelf/components/BookshelfGlass';
import {
  BOOKSHELF_CONTROL_SIZE,
  BookshelfHeaderActions,
} from '@/features/bookshelf/components/BookshelfHeaderActions';
import { BookshelfSearchBar } from '@/features/bookshelf/components/BookshelfSearchBar';
import {
  BOOKSHELF_SELECTION_TOOLBAR_HEIGHT,
  BookshelfSelectionToolbar,
} from '@/features/bookshelf/components/BookshelfSelectionToolbar';
import { ContinueReadingCard } from '@/features/bookshelf/components/ContinueReadingCard';
import { useBookshelfData } from '@/features/bookshelf/hooks/useBookshelfData';
import { moveBooksToGroup } from '@/services/bookGroups';
import { deleteBooks, setBookFavorite } from '@/services/bookshelf';
import {
  MAX_BATCH_EXPORT_BOOKS,
  MAX_BATCH_EXPORT_TOTAL_BYTES,
  exportBooksZip,
} from '@/services/bookExport';
import { importEpubFile } from '@/services/epubImport';
import { checkBookshelfUpdates } from '@/services/onlineBook';
import { importTxtFile } from '@/services/txtImport';
import { BOOKSHELF_GROUP_ALL, useBookshelfStore } from '@/stores/bookshelfStore';
import { useTxtTocRulesStore } from '@/stores/txtTocRulesStore';
import { useBookshelfUpdateStore } from '@/stores/bookshelfUpdateStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/** 虚拟分组：未归入任何自定义分组的书籍 */
const BOOKSHELF_GROUP_UNGROUPED = '__ungrouped__';
/** 标签行里「收藏」的键，与分组 id 区分开 */
const FAVORITE_TAB_KEY = '__favorite__';

/**
 * 书架。
 *
 * 版式仿 Apple Books：大标题与右上角玻璃胶囊（搜索、添加、更多）随内容一起滚动；
 * 视图、排序、批量选择、管理分组收进「更多」的系统下拉菜单，下拉刷新即检查更新；
 * 没有筛选时顶部显示最近在读的一本，长按书籍弹出系统上下文菜单。
 */
export default function BookshelfScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  const viewMode = useBookshelfStore((state) => state.viewMode);
  const sortKey = useBookshelfStore((state) => state.sortKey);
  const activeGroupId = useBookshelfStore((state) => state.activeGroupId);
  const keyword = useBookshelfStore((state) => state.keyword);
  const favoriteOnly = useBookshelfStore((state) => state.favoriteOnly);
  const updateRefreshTick = useBookshelfUpdateStore((state) => state.refreshTick);
  const setViewMode = useBookshelfStore((state) => state.setViewMode);
  const setSortKey = useBookshelfStore((state) => state.setSortKey);
  const setActiveGroup = useBookshelfStore((state) => state.setActiveGroup);
  const setKeyword = useBookshelfStore((state) => state.setKeyword);
  const setFavoriteOnly = useBookshelfStore((state) => state.setFavoriteOnly);

  const [searchOpen, setSearchOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  /** 批量管理：选择模式下点击书籍切换选中，不再进入阅读 */
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [removing, setRemoving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [moving, setMoving] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateProgress, setUpdateProgress] = useState({ done: 0, total: 0 });

  const groupFilter =
    activeGroupId === BOOKSHELF_GROUP_ALL
      ? undefined
      : activeGroupId === BOOKSHELF_GROUP_UNGROUPED
        ? null
        : activeGroupId;

  const { status, books, groups, error, reload } = useBookshelfData({
    keyword,
    groupId: groupFilter,
    sortKey,
    favoriteOnly,
    refreshKey: updateRefreshTick,
  });

  /** 标签行：全部、收藏，后接各自定义分组；收藏与分组互斥 */
  const filterTabs = useMemo<BookshelfFilterTab[]>(
    () => [
      {
        key: BOOKSHELF_GROUP_ALL,
        label: '全部',
        selected: !favoriteOnly && activeGroupId === BOOKSHELF_GROUP_ALL,
      },
      { key: FAVORITE_TAB_KEY, label: '收藏', selected: favoriteOnly },
      ...groups.map((group) => ({
        key: group.id,
        label: group.name,
        selected: !favoriteOnly && activeGroupId === group.id,
      })),
    ],
    [activeGroupId, favoriteOnly, groups],
  );

  const hasFilters =
    keyword.trim().length > 0 || activeGroupId !== BOOKSHELF_GROUP_ALL || favoriteOnly;
  const isInitialLoading = status === 'idle' || (status === 'loading' && books.length === 0);

  /** 最近读过的一本；书架没有筛选时放进顶部的继续阅读卡片，网格里照常保留 */
  const continueBook = useMemo(
    () =>
      books.reduce<BookWithProgress | null>((latest, book) => {
        if (book.lastReadAt === null) {
          return latest;
        }

        return latest === null || (latest.lastReadAt ?? 0) < book.lastReadAt ? book : latest;
      }, null),
    [books],
  );
  const showContinueCard = !selecting && !hasFilters && status !== 'error' && continueBook !== null;

  const activeGroupName =
    activeGroupId === BOOKSHELF_GROUP_UNGROUPED
      ? '未分组'
      : groups.find((group) => group.id === activeGroupId)?.name;
  const sectionTitle =
    keyword.trim().length > 0
      ? '搜索结果'
      : favoriteOnly
        ? '收藏'
        : (activeGroupName ?? '全部书籍');

  const clearFilters = () => {
    setKeyword('');
    setActiveGroup(BOOKSHELF_GROUP_ALL);
    setFavoriteOnly(false);
  };

  const handleSelectFilter = (key: string) => {
    if (key === FAVORITE_TAB_KEY) {
      const next = !favoriteOnly;
      setFavoriteOnly(next);

      // 收藏与分组共用一组筛选，开启收藏时回到「全部」
      if (next) {
        setActiveGroup(BOOKSHELF_GROUP_ALL);
      }

      return;
    }

    setFavoriteOnly(false);
    setActiveGroup(key);
  };

  const closeSearch = () => {
    setSearchOpen(false);
    setKeyword('');
  };

  const toggleSearch = () => {
    if (searchOpen) {
      closeSearch();
      return;
    }

    setSearchOpen(true);
  };

  const handleImport = useCallback(async () => {
    if (importing) {
      return;
    }

    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled) {
        return;
      }

      const asset = result.assets[0];

      if (!asset) {
        return;
      }

      const lowerName = asset.name.toLowerCase();
      const isEpub = lowerName.endsWith('.epub');

      if (!isEpub && !lowerName.endsWith('.txt')) {
        Alert.alert('暂不支持该格式', '当前支持导入 TXT 与 EPUB 文件。');
        return;
      }

      setImporting(true);

      let message: string;

      if (isEpub) {
        const imported = await importEpubFile({
          uri: asset.uri,
          name: asset.name,
          size: asset.size,
        });

        message = `《${imported.title}》${imported.author ? ` · ${imported.author}` : ''}\n${imported.chapterCount} 章 · ${imported.characterCount} 字 · EPUB`;
      } else {
        await useTxtTocRulesStore.getState().load();

        const imported = await importTxtFile(
          {
            uri: asset.uri,
            name: asset.name,
            size: asset.size,
          },
          { rules: useTxtTocRulesStore.getState().rules },
        );

        message = `《${imported.title}》\n${imported.chapterCount} 章 · ${imported.characterCount} 字 · ${imported.encoding}`;
      }

      setKeyword('');
      setActiveGroup(BOOKSHELF_GROUP_ALL);
      setFavoriteOnly(false);
      await reload();

      Alert.alert('导入成功', message);
    } catch (importError) {
      Alert.alert('导入失败', getErrorMessage(importError));
    } finally {
      setImporting(false);
    }
  }, [importing, reload, setActiveGroup, setFavoriteOnly, setKeyword]);

  const contentWidth =
    Math.min(width, theme.layout.maxContentWidth) - theme.layout.screenPadding * 2;
  const gridGap = theme.spacing.md;
  const gridItemWidth = Math.floor((contentWidth - gridGap * 2) / 3);

  const openReader = (bookId: string) => {
    router.push({ pathname: '/reader/[id]', params: { id: bookId } });
  };

  const openDetail = (bookId: string) => {
    router.push({ pathname: '/book/[id]', params: { id: bookId } });
  };

  /** 选择模式只对当前筛选结果生效，避免误删不可见书籍 */
  const selectedBooks = selecting ? books.filter((book) => selectedIds.has(book.id)) : [];
  const selectedCount = selectedBooks.length;
  const allSelected = books.length > 0 && selectedCount === books.length;
  const busyLabel = removing ? '正在移出书架' : moving ? '正在移动' : exporting ? '正在导出' : null;

  const enterSelecting = () => {
    setSelectedIds(new Set());
    setSelecting(true);
  };

  const exitSelecting = () => {
    setSelectedIds(new Set());
    setSelecting(false);
  };

  const toggleSelect = (bookId: string) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);

      if (next.has(bookId)) {
        next.delete(bookId);
      } else {
        next.add(bookId);
      }

      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelectedIds(allSelected ? new Set() : new Set(books.map((book) => book.id)));
  };

  const handleRemoveSelected = () => {
    if (removing || selectedBooks.length === 0) {
      return;
    }

    Alert.alert(
      '移出书架',
      `确定将选中的 ${selectedBooks.length} 本书移出书架吗？\n\n章节目录、正文缓存、阅读进度与书签都会删除，无法恢复。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '移出书架',
          style: 'destructive',
          onPress: () => {
            void runRemoveSelected();
          },
        },
      ],
    );
  };

  const runRemoveSelected = async () => {
    setRemoving(true);

    try {
      await deleteBooks(selectedBooks.map((book) => book.id));
      setSelecting(false);
      setSelectedIds(new Set());
      await reload();
    } catch (removeError) {
      Alert.alert('移出失败', getErrorMessage(removeError));
    } finally {
      setRemoving(false);
    }
  };

  const handleBatchSwitch = () => {
    if (selectedCount === 0 || removing || moving || exporting) {
      return;
    }

    router.push({
      pathname: '/book/batch-switch-source',
      params: { bookIds: selectedBooks.map((book) => book.id).join(',') },
    });
  };

  const handleBatchExport = () => {
    if (selectedCount === 0 || removing || moving || exporting) {
      return;
    }

    if (selectedBooks.length > MAX_BATCH_EXPORT_BOOKS) {
      Alert.alert(
        '无法导出',
        `单次最多导出 ${MAX_BATCH_EXPORT_BOOKS} 本，当前已选择 ${selectedBooks.length} 本，请分批导出。`,
      );
      return;
    }

    Alert.alert(
      '导出选中书籍',
      `将把选中的 ${selectedBooks.length} 本书打包为一个 zip。单次最多导出 ${MAX_BATCH_EXPORT_BOOKS} 本、总大小不超过 ${Math.round(
        MAX_BATCH_EXPORT_TOTAL_BYTES / (1024 * 1024),
      )} MB，超过限制的书籍会跳过并在结束时说明。`,
      [
        { text: '取消', style: 'cancel' },
        { text: '开始导出', onPress: () => void runBatchExport() },
      ],
    );
  };

  const runBatchExport = async () => {
    if (selectedCount === 0 || removing || moving || exporting) {
      return;
    }

    setExporting(true);

    try {
      const result = await exportBooksZip(selectedBooks.map((book) => book.id));
      const available = await Sharing.isAvailableAsync();

      if (!available) {
        Alert.alert('导出完成', `已生成 ${result.file.fileName}，当前设备不支持系统分享。`);
        return;
      }

      await Sharing.shareAsync(result.file.uri, {
        mimeType: result.file.mimeType,
        dialogTitle: '导出选中书籍',
      });

      if (result.failed.length > 0) {
        const failureLines = result.failed
          .slice(0, 5)
          .map((item) => `《${item.title}》：${item.reason}`)
          .join('\n');

        Alert.alert(
          '部分书籍未导出',
          `${result.exportedCount} 本已打包，${result.failed.length} 本失败。\n${failureLines}`,
        );
      }
    } catch (exportError) {
      Alert.alert('导出失败', getErrorMessage(exportError));
    } finally {
      setExporting(false);
    }
  };

  /** 下拉刷新触发：检查在线书籍的目录更新 */
  const handleCheckUpdates = async () => {
    if (checkingUpdates) {
      return;
    }

    setCheckingUpdates(true);
    setUpdateProgress({ done: 0, total: 0 });

    try {
      const summary = await checkBookshelfUpdates({
        onProgress: (done, total) => setUpdateProgress({ done, total }),
      });

      await reload();

      if (summary.checked === 0) {
        Alert.alert('检查更新', '书架里还没有在线书籍。');
        return;
      }

      if (summary.updated > 0) {
        Alert.alert(
          '检查完成',
          `${summary.updated} 本有更新，共新增 ${summary.addedChapters} 章。${
            summary.failed > 0 ? `\n${summary.failed} 本检查失败。` : ''
          }`,
        );
      } else {
        Alert.alert(
          '检查完成',
          summary.failed > 0
            ? `没有发现新章节，${summary.failed} 本检查失败。`
            : '所有在线书籍都是最新目录。',
        );
      }
    } catch (updateError) {
      Alert.alert('检查更新失败', getErrorMessage(updateError));
    } finally {
      setCheckingUpdates(false);
    }
  };

  /** groupId 为 null 表示移出分组 */
  const handleMoveSelected = async (groupId: string | null) => {
    if (moving || selectedBooks.length === 0) {
      return;
    }

    setMoving(true);

    try {
      await moveBooksToGroup(
        selectedBooks.map((book) => book.id),
        groupId,
      );
      setSelecting(false);
      setSelectedIds(new Set());
      await reload();
    } catch (moveError) {
      Alert.alert('移动失败', getErrorMessage(moveError));
    } finally {
      setMoving(false);
    }
  };

  // 以下为长按菜单里的单本操作

  const handleToggleFavorite = async (book: BookWithProgress) => {
    try {
      await setBookFavorite(book.id, !book.isFavorite);
      await reload();
    } catch (favoriteError) {
      Alert.alert(book.isFavorite ? '取消收藏失败' : '收藏失败', getErrorMessage(favoriteError));
    }
  };

  const handleMoveBook = async (book: BookWithProgress, groupId: string | null) => {
    if ((book.groupId ?? null) === groupId) {
      return;
    }

    try {
      await moveBooksToGroup([book.id], groupId);
      await reload();
    } catch (moveError) {
      Alert.alert('移动失败', getErrorMessage(moveError));
    }
  };

  const runRemoveBook = async (bookId: string) => {
    try {
      await deleteBooks([bookId]);
      await reload();
    } catch (removeError) {
      Alert.alert('移出失败', getErrorMessage(removeError));
    }
  };

  const handleRemoveBook = (book: BookWithProgress) => {
    Alert.alert(
      '移出书架',
      `确定将《${book.title}》移出书架吗？\n\n章节目录、正文缓存、阅读进度与书签都会删除，无法恢复。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '移出书架',
          style: 'destructive',
          onPress: () => {
            void runRemoveBook(book.id);
          },
        },
      ],
    );
  };

  /** 普通模式下给书籍包上长按菜单；点按由菜单的链接直接打开阅读页 */
  const withBookMenu = (book: BookWithProgress, content: ReactElement) => (
    <BookContextMenu
      key={book.id}
      book={book}
      groups={groups}
      onRead={(target) => openReader(target.id)}
      onOpenDetail={(target) => openDetail(target.id)}
      onToggleFavorite={(target) => void handleToggleFavorite(target)}
      onMoveToGroup={(target, groupId) => void handleMoveBook(target, groupId)}
      onRemove={handleRemoveBook}
    >
      {content}
    </BookContextMenu>
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.background }]}>
      <ScrollView
        style={styles.root}
        // 上下留白交给系统：顶部让出状态栏，底部按悬浮 Tab 栏的高度自动补上
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: theme.spacing.xs,
            // 选择模式下底部多出悬浮工具栏，留够空间让最后一行能滚到它上方
            paddingBottom:
              theme.spacing.huge +
              (selecting ? BOOKSHELF_SELECTION_TOOLBAR_HEIGHT + theme.spacing.sm : 0),
          },
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          selecting ? undefined : (
            <RefreshControl
              refreshing={checkingUpdates}
              onRefresh={() => void handleCheckUpdates()}
              tintColor={theme.colors.secondaryLabel}
              titleColor={theme.colors.secondaryLabel}
              title={
                checkingUpdates
                  ? `正在检查更新 ${updateProgress.done}/${updateProgress.total || '…'}`
                  : '下拉检查更新'
              }
            />
          )
        }
      >
        <View
          style={[
            styles.body,
            {
              maxWidth: theme.layout.maxContentWidth,
              paddingHorizontal: theme.layout.screenPadding,
            },
          ]}
        >
          <View style={[styles.header, { paddingTop: theme.spacing.md }]}>
            <AppText
              variant="largeTitle"
              numberOfLines={1}
              style={[styles.title, { marginRight: theme.spacing.md }]}
            >
              {selecting ? `已选 ${selectedCount} 本` : '书架'}
            </AppText>

            {selecting ? (
              <BookshelfGlass
                style={[
                  styles.selectionCapsule,
                  { gap: theme.spacing.lg, paddingHorizontal: theme.spacing.lg },
                ]}
              >
                <Pressable
                  onPress={toggleSelectAll}
                  disabled={books.length === 0}
                  hitSlop={8}
                  accessibilityRole="button"
                >
                  {({ pressed }) => (
                    <AppText
                      variant="body"
                      color={books.length === 0 ? 'tertiaryLabel' : 'label'}
                      style={{ opacity: pressed ? 0.5 : 1 }}
                    >
                      {allSelected ? '取消全选' : '全选'}
                    </AppText>
                  )}
                </Pressable>

                <Pressable
                  onPress={exitSelecting}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="完成，退出批量管理"
                >
                  {({ pressed }) => (
                    <AppText
                      variant="headline"
                      color="accent"
                      style={{ opacity: pressed ? 0.5 : 1 }}
                    >
                      完成
                    </AppText>
                  )}
                </Pressable>
              </BookshelfGlass>
            ) : (
              <BookshelfHeaderActions
                viewMode={viewMode}
                sortKey={sortKey}
                onSearch={toggleSearch}
                onImportFile={() => void handleImport()}
                onImportUrl={() => router.push('/book/import-url')}
                onSelectBooks={enterSelecting}
                onViewModeChange={setViewMode}
                onSortKeyChange={setSortKey}
                onManageGroups={() => router.push('/group/manage')}
              />
            )}
          </View>

          {searchOpen ? (
            <View style={{ marginTop: theme.spacing.md }}>
              <BookshelfSearchBar
                value={keyword}
                onChangeText={setKeyword}
                onCancel={closeSearch}
              />
            </View>
          ) : null}

          <View style={{ marginTop: theme.spacing.md }}>
            <BookshelfFilterTabs tabs={filterTabs} onSelect={handleSelectFilter} />
          </View>

          {importing ? (
            <View
              style={[
                styles.importing,
                {
                  marginTop: theme.spacing.md,
                  paddingHorizontal: theme.spacing.md,
                  paddingVertical: theme.spacing.sm,
                  borderRadius: theme.radius.sm,
                  backgroundColor: theme.colors.accentSoft,
                },
              ]}
            >
              <ActivityIndicator size="small" color={theme.colors.accent} />
              <AppText variant="footnote" color="accent">
                正在导入并解析章节
              </AppText>
            </View>
          ) : null}

          {showContinueCard && continueBook ? (
            <View style={{ marginTop: theme.spacing.lg }}>
              {withBookMenu(continueBook, <ContinueReadingCard book={continueBook} />)}
            </View>
          ) : null}

          {status === 'error' ? (
            <BookshelfEmptyState
              symbol="exclamationmark.triangle"
              title="书架加载失败"
              description={error ?? '请稍后重试'}
              actionLabel="重试"
              onAction={() => void reload()}
            />
          ) : isInitialLoading ? (
            <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
              <ActivityIndicator color={theme.colors.secondaryLabel} />
              <AppText variant="footnote" color="secondaryLabel">
                正在读取书架
              </AppText>
            </View>
          ) : books.length === 0 ? (
            hasFilters ? (
              <BookshelfEmptyState
                symbol="magnifyingglass"
                title="没有符合条件的书籍"
                description="换个关键词、分组，或关闭收藏筛选再试试"
                actionLabel="清除筛选"
                onAction={clearFilters}
              />
            ) : (
              <BookshelfEmptyState
                symbol="books.vertical"
                title="书架还是空的"
                description="导入 TXT 文件后，书籍与章节目录会出现在这里"
                actionLabel="导入 TXT 文件"
                onAction={() => void handleImport()}
              />
            )
          ) : (
            <>
              <View
                style={[
                  styles.sectionHeader,
                  { marginTop: theme.spacing.xl, marginBottom: theme.spacing.md },
                ]}
              >
                <View style={[styles.sectionTitle, { gap: theme.spacing.sm }]}>
                  <AppText variant="title3" numberOfLines={1} style={styles.sectionTitleText}>
                    {sectionTitle}
                  </AppText>

                  <AppText variant="footnote" color="secondaryLabel">
                    {books.length} 本
                  </AppText>
                </View>

                {hasFilters ? (
                  <Pressable onPress={clearFilters} hitSlop={8} accessibilityRole="button">
                    {({ pressed }) => (
                      <AppText
                        variant="subheadline"
                        color="accent"
                        style={{ opacity: pressed ? 0.5 : 1 }}
                      >
                        清除筛选
                      </AppText>
                    )}
                  </Pressable>
                ) : null}
              </View>

              {viewMode === 'grid' ? (
                <View style={[styles.grid, { columnGap: gridGap, rowGap: theme.spacing.xl }]}>
                  {books.map((book) => (
                    // 每本书包一层固定宽度：长按菜单的链接会把它内部的触发视图和菜单视图一起摊平成网格子项，
                    // 看不见的菜单子项是 0 宽但也会占一份列间距，直接放网格里一行只能摆两本
                    <View key={book.id} style={{ width: gridItemWidth }}>
                      {selecting ? (
                        <BookGridItem
                          book={book}
                          width={gridItemWidth}
                          selectionMode
                          selected={selectedIds.has(book.id)}
                          onPress={() => toggleSelect(book.id)}
                        />
                      ) : (
                        withBookMenu(book, <BookGridItem book={book} width={gridItemWidth} />)
                      )}
                    </View>
                  ))}
                </View>
              ) : (
                <Card padded={false}>
                  {books.map((book, index) => {
                    const showDivider = index < books.length - 1;

                    return selecting ? (
                      <BookListItem
                        key={book.id}
                        book={book}
                        showDivider={showDivider}
                        selectionMode
                        selected={selectedIds.has(book.id)}
                        onPress={() => toggleSelect(book.id)}
                      />
                    ) : (
                      withBookMenu(book, <BookListItem book={book} showDivider={showDivider} />)
                    );
                  })}
                </Card>
              )}
            </>
          )}
        </View>
      </ScrollView>

      {selecting ? (
        <View
          pointerEvents="box-none"
          // 悬浮 Tab 栏盖在页面底部；Tab 页的底部安全区已包含它的高度，工具栏整体浮在它上方
          style={[styles.toolbarDock, { bottom: insets.bottom + theme.spacing.sm }]}
        >
          <View style={{ width: contentWidth }}>
            <BookshelfSelectionToolbar
              groups={groups}
              selectedCount={selectedCount}
              busyLabel={busyLabel}
              onMoveToGroup={(groupId) => void handleMoveSelected(groupId)}
              onExport={handleBatchExport}
              onSwitchSource={handleBatchSwitch}
              onRemove={handleRemoveSelected}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  scrollContent: {
    alignItems: 'center',
  },
  body: {
    width: '100%',
    alignSelf: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    flexShrink: 1,
  },
  selectionCapsule: {
    flexDirection: 'row',
    alignItems: 'center',
    height: BOOKSHELF_CONTROL_SIZE,
    borderRadius: BOOKSHELF_CONTROL_SIZE / 2,
  },
  importing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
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
  sectionTitleText: {
    flexShrink: 1,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  toolbarDock: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
});
