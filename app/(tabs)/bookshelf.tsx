import * as DocumentPicker from 'expo-document-picker';
import { useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import {
  Download,
  FolderInput,
  LibraryBig,
  ListChecks,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ActionSheet, type ActionSheetOption } from '@/components/ui/ActionSheet';
import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { BookGridItem } from '@/features/bookshelf/components/BookGridItem';
import { BookListItem } from '@/features/bookshelf/components/BookListItem';
import { useBookshelfData } from '@/features/bookshelf/hooks/useBookshelfData';
import { moveBooksToGroup } from '@/services/bookGroups';
import { deleteBooks } from '@/services/bookshelf';
import {
  MAX_BATCH_EXPORT_BOOKS,
  MAX_BATCH_EXPORT_TOTAL_BYTES,
  exportBooksZip,
} from '@/services/bookExport';
import { importEpubFile } from '@/services/epubImport';
import { checkBookshelfUpdates } from '@/services/onlineBook';
import { importTxtFile } from '@/services/txtImport';
import {
  BOOKSHELF_GROUP_ALL,
  BOOKSHELF_SORT_LABELS,
  BOOKSHELF_SORT_ORDER,
  useBookshelfStore,
  type BookshelfSortKey,
  type BookshelfViewMode,
} from '@/stores/bookshelfStore';
import { useTxtTocRulesStore } from '@/stores/txtTocRulesStore';
import { useBookshelfUpdateStore } from '@/stores/bookshelfUpdateStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/** 虚拟分组：未归入任何自定义分组的书籍 */
const BOOKSHELF_GROUP_UNGROUPED = '__ungrouped__';

const VIEW_OPTIONS: readonly { value: BookshelfViewMode; label: string }[] = [
  { value: 'grid', label: '网格' },
  { value: 'list', label: '列表' },
];

const SORT_OPTIONS: readonly ActionSheetOption<BookshelfSortKey>[] = BOOKSHELF_SORT_ORDER.map(
  (key) => ({ value: key, label: BOOKSHELF_SORT_LABELS[key] }),
);

type AddBookMethod = 'file' | 'url';

const ADD_BOOK_OPTIONS: readonly ActionSheetOption<AddBookMethod>[] = [
  { value: 'file', label: '导入 TXT / EPUB 文件' },
  { value: 'url', label: '通过书籍链接导入' },
];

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
  const [sortOpen, setSortOpen] = useState(false);
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  /** 批量管理：选择模式下点击书籍切换选中，不再进入阅读 */
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [removing, setRemoving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moveSheetOpen, setMoveSheetOpen] = useState(false);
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

  const groupOptions = useMemo(
    () => [
      { value: BOOKSHELF_GROUP_ALL, label: '全部' },
      ...groups.map((group) => ({ value: group.id, label: group.name })),
    ],
    [groups],
  );

  /** 批量移动分组的选择项，未分组排在最前 */
  const groupSelectOptions = useMemo(
    () => [
      { value: BOOKSHELF_GROUP_UNGROUPED, label: '未分组' },
      ...groups.map((group) => ({ value: group.id, label: group.name })),
    ],
    [groups],
  );

  const hasFilters =
    keyword.trim().length > 0 || activeGroupId !== BOOKSHELF_GROUP_ALL || favoriteOnly;
  const isInitialLoading = status === 'idle' || (status === 'loading' && books.length === 0);

  const clearFilters = () => {
    setKeyword('');
    setActiveGroup(BOOKSHELF_GROUP_ALL);
    setFavoriteOnly(false);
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
    } catch (error) {
      Alert.alert('导入失败', getErrorMessage(error));
    } finally {
      setImporting(false);
    }
  }, [importing, reload, setActiveGroup, setFavoriteOnly, setKeyword]);

  const contentWidth =
    Math.min(width, theme.layout.maxContentWidth) - theme.layout.screenPadding * 2;
  const gridGap = theme.spacing.md;
  const gridItemWidth = Math.floor((contentWidth - gridGap * 2) / 3);

  /** 点击直接阅读，长按进入书籍详情 */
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
    } catch (error) {
      Alert.alert('移出失败', getErrorMessage(error));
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
    } catch (error) {
      Alert.alert('检查更新失败', getErrorMessage(error));
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleMoveSelected = async (target: string) => {
    if (moving || selectedBooks.length === 0) {
      return;
    }

    const groupId = target === BOOKSHELF_GROUP_UNGROUPED ? null : target;
    setMoving(true);

    try {
      await moveBooksToGroup(
        selectedBooks.map((book) => book.id),
        groupId,
      );
      setSelecting(false);
      setSelectedIds(new Set());
      await reload();
    } catch (error) {
      Alert.alert('移动失败', getErrorMessage(error));
    } finally {
      setMoving(false);
    }
  };

  return (
    <Screen>
      <View style={[styles.header, { paddingTop: theme.spacing.md }]}>
        <AppText variant="largeTitle">{selecting ? `已选 ${selectedCount} 本` : '书架'}</AppText>

        <View style={styles.headerActions}>
          {selecting ? (
            <>
              <AppText variant="subheadline" color="accent" onPress={toggleSelectAll}>
                {allSelected ? '取消全选' : '全选'}
              </AppText>
              <IconButton icon={X} label="退出批量管理" onPress={exitSelecting} />
            </>
          ) : (
            <>
              <IconButton icon={Upload} label="添加书籍" onPress={() => setAddSheetOpen(true)} />
              <IconButton
                icon={RefreshCw}
                label="检查更新"
                active={checkingUpdates}
                onPress={() => void handleCheckUpdates()}
              />
              <IconButton
                icon={Search}
                label="搜索书架"
                active={searchOpen}
                onPress={() => {
                  setSearchOpen((value) => !value);
                  if (searchOpen) {
                    setKeyword('');
                  }
                }}
              />
              <IconButton
                icon={SlidersHorizontal}
                label="排序方式"
                active={sortOpen}
                onPress={() => setSortOpen(true)}
              />
              <IconButton icon={ListChecks} label="批量管理书架" onPress={enterSelecting} />
            </>
          )}
        </View>
      </View>

      {searchOpen ? (
        <View style={{ marginTop: theme.spacing.md }}>
          <SearchInput
            value={keyword}
            placeholder="搜索书名或作者"
            autoFocus
            onChangeText={setKeyword}
          />
        </View>
      ) : null}

      {importing ? (
        <View
          style={[
            styles.importing,
            {
              backgroundColor: theme.colors.accentSoft,
              borderRadius: theme.radius.sm,
              paddingHorizontal: theme.spacing.md,
              paddingVertical: theme.spacing.sm,
              marginTop: theme.spacing.md,
            },
          ]}
        >
          <ActivityIndicator size="small" color={theme.colors.accent} />
          <AppText variant="footnote" color="accent">
            正在导入并解析章节
          </AppText>
        </View>
      ) : null}

      <View style={{ marginTop: theme.spacing.md }}>
        <SegmentedControl options={VIEW_OPTIONS} value={viewMode} onChange={setViewMode} />
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.spacing.sm, paddingVertical: theme.spacing.md }}
        style={{ flexGrow: 0 }}
      >
        <Chip
          label="收藏"
          selected={favoriteOnly}
          onPress={() => {
            const next = !favoriteOnly;
            setFavoriteOnly(next);

            // 收藏与分组共用一组筛选，开启收藏时回到「全部」
            if (next) {
              setActiveGroup(BOOKSHELF_GROUP_ALL);
            }
          }}
        />

        {groupOptions.map((option) => (
          <Chip
            key={option.value}
            label={option.label}
            selected={!favoriteOnly && activeGroupId === option.value}
            onPress={() => {
              setFavoriteOnly(false);
              setActiveGroup(option.value);
            }}
          />
        ))}

        <Chip label="管理分组" onPress={() => router.push('/group/manage')} />
      </ScrollView>

      <ScrollView
        showsVerticalScrollIndicator={false}
        style={{ flex: 1 }}
        // 底部留白交给系统，按悬浮 Tab 栏的高度自动补上
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
      >
        {checkingUpdates ? (
          <View
            style={[
              styles.importing,
              {
                backgroundColor: theme.colors.accentSoft,
                borderRadius: theme.radius.sm,
                paddingHorizontal: theme.spacing.md,
                paddingVertical: theme.spacing.sm,
                marginBottom: theme.spacing.sm,
              },
            ]}
          >
            <ActivityIndicator size="small" color={theme.colors.accent} />
            <AppText variant="footnote" color="accent">
              正在检查更新 {updateProgress.done}/{updateProgress.total || '…'}
            </AppText>
          </View>
        ) : null}

        <View style={[styles.summary, { marginBottom: theme.spacing.sm }]}>
          <AppText variant="footnote" color="secondaryLabel">
            共 {books.length} 本 · 按{BOOKSHELF_SORT_LABELS[sortKey]}排序
            {favoriteOnly ? ' · 仅收藏' : ''}
          </AppText>

          {hasFilters ? (
            <AppText variant="footnote" color="accent" onPress={clearFilters}>
              清除筛选
            </AppText>
          ) : null}
        </View>

        {status === 'error' ? (
          <EmptyState
            icon={LibraryBig}
            title="书架加载失败"
            description={error ?? '请稍后重试'}
            actionLabel="重试"
            onActionPress={reload}
          />
        ) : isInitialLoading ? (
          <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
            <ActivityIndicator color={theme.colors.accent} />
            <AppText variant="footnote" color="secondaryLabel">
              正在读取书架
            </AppText>
          </View>
        ) : books.length === 0 ? (
          hasFilters ? (
            <EmptyState
              icon={LibraryBig}
              title="没有符合条件的书籍"
              description="换个关键词、分组，或关闭收藏筛选再试试"
              actionLabel="清除筛选"
              onActionPress={clearFilters}
            />
          ) : (
            <EmptyState
              icon={LibraryBig}
              title="书架还是空的"
              description="导入 TXT 文件后，书籍与章节目录会出现在这里"
              actionLabel="导入 TXT 文件"
              onActionPress={handleImport}
            />
          )
        ) : viewMode === 'grid' ? (
          <View style={[styles.grid, { columnGap: gridGap, rowGap: theme.spacing.xl }]}>
            {books.map((book) => (
              <BookGridItem
                key={book.id}
                book={book}
                width={gridItemWidth}
                selectionMode={selecting}
                selected={selectedIds.has(book.id)}
                onPress={() => (selecting ? toggleSelect(book.id) : openReader(book.id))}
                onLongPress={selecting ? undefined : () => openDetail(book.id)}
              />
            ))}
          </View>
        ) : (
          <Card padded={false}>
            {books.map((book, index) => (
              <BookListItem
                key={book.id}
                book={book}
                showDivider={index < books.length - 1}
                selectionMode={selecting}
                selected={selectedIds.has(book.id)}
                onPress={() => (selecting ? toggleSelect(book.id) : openReader(book.id))}
                onLongPress={selecting ? undefined : () => openDetail(book.id)}
              />
            ))}
          </Card>
        )}
      </ScrollView>

      {selecting ? (
        <View
          style={[
            styles.selectionBar,
            {
              paddingVertical: theme.spacing.sm,
              borderTopColor: theme.colors.separator,
              // 悬浮 Tab 栏盖在页面底部；Tab 页的底部安全区已包含它的高度，操作栏整体让出来
              marginBottom: insets.bottom,
            },
          ]}
        >
          <View style={{ gap: theme.spacing.sm }}>
            <View style={[styles.selectionActions, { gap: theme.spacing.sm }]}>
              <View style={styles.selectionAction}>
                <AppButton
                  label={moving ? '正在移动' : '移动到分组'}
                  variant="secondary"
                  icon={FolderInput}
                  disabled={removing || moving || exporting || selectedCount === 0}
                  onPress={() => setMoveSheetOpen(true)}
                  fullWidth
                />
              </View>

              <View style={styles.selectionAction}>
                <AppButton
                  label={exporting ? '正在导出' : '导出选中'}
                  variant="secondary"
                  icon={Download}
                  disabled={removing || moving || exporting || selectedCount === 0}
                  onPress={() => void handleBatchExport()}
                  fullWidth
                />
              </View>
            </View>

            <View style={[styles.selectionActions, { gap: theme.spacing.sm }]}>
              <View style={styles.selectionAction}>
                <AppButton
                  label="批量换源"
                  variant="secondary"
                  icon={RefreshCw}
                  disabled={removing || moving || exporting || selectedCount === 0}
                  onPress={handleBatchSwitch}
                  fullWidth
                />
              </View>

              <View style={styles.selectionAction}>
                <AppButton
                  label={removing ? '正在移出书架' : `移出选中（${selectedCount}）`}
                  variant="danger"
                  icon={Trash2}
                  disabled={removing || moving || exporting || selectedCount === 0}
                  onPress={handleRemoveSelected}
                  fullWidth
                />
              </View>
            </View>
          </View>
        </View>
      ) : null}

      <ActionSheet<BookshelfSortKey>
        visible={sortOpen}
        title="书籍排序"
        options={SORT_OPTIONS}
        value={sortKey}
        onSelect={setSortKey}
        onClose={() => setSortOpen(false)}
      />

      <ActionSheet<string>
        visible={moveSheetOpen}
        title="移动到分组"
        options={groupSelectOptions}
        onSelect={(value) => void handleMoveSelected(value)}
        onClose={() => setMoveSheetOpen(false)}
      />

      <ActionSheet<AddBookMethod>
        visible={addSheetOpen}
        title="添加书籍"
        options={ADD_BOOK_OPTIONS}
        onSelect={(method) => {
          if (method === 'url') {
            router.push('/book/import-url');
            return;
          }

          void handleImport();
        }}
        onClose={() => setAddSheetOpen(false)}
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
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  importing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  selectionBar: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  selectionActions: {
    flexDirection: 'row',
  },
  selectionAction: {
    flex: 1,
  },
});
