import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { useFocusEffect, useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import type { BookSource } from '@/domain';
import { PillTabs } from '@/features/bookstore/components/PillTabs';
import { BookshelfEmptyState } from '@/features/bookshelf/components/BookshelfEmptyState';
import { BookshelfGlass } from '@/features/bookshelf/components/BookshelfGlass';
import { BookshelfSearchBar } from '@/features/bookshelf/components/BookshelfSearchBar';
import { decodeTextFile } from '@/features/local-books/txt/decoding';
import { SourceEntryRow } from '@/features/source/components/SourceEntryRow';
import { SourceListItem } from '@/features/source/components/SourceListItem';
import { SourcesHeaderActions } from '@/features/source/components/SourcesHeaderActions';
import {
  SOURCE_SELECTION_TOOLBAR_HEIGHT,
  SourcesSelectionToolbar,
} from '@/features/source/components/SourcesSelectionToolbar';
import { useSourcesData } from '@/features/sources/hooks/useSourcesData';
import {
  PRESERVE_LOCAL_SOURCE_STATE,
  buildLegadoExport,
  deleteSources,
  importLegadoSources,
  moveSourcesToGroup,
  setSourcesEnabled,
  type BookSourceSortDirection,
  type BookSourceSortKey,
  updateSourceFlags,
} from '@/services/bookSources';
import {
  defaultBookSourceSortDirection,
  loadBookSourceSortPreferences,
  queueBookSourceSortPreferencesSave,
} from '@/services/bookSourcePreferences';
import { useAppStore } from '@/stores/appStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/** 虚拟分组：全部书源 */
const SOURCE_GROUP_ALL = '__all__';
/** 虚拟分组：未归入任何分组的书源 */
const SOURCE_GROUP_UNGROUPED = '__ungrouped__';

/**
 * 书源。
 *
 * 版式对齐书架：大标题与右上角玻璃胶囊随内容一起滚动，搜索收在胶囊里，
 * 导入、选择与导出收进系统下拉菜单，批量操作的五个入口浮在底部玻璃工具栏里。
 */
export default function SourcesScreen() {
  const theme = useAppTheme();
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  const [keyword, setKeyword] = useState('');
  const [sort, setSort] = useState<BookSourceSortKey>('weight');
  const [sortDirection, setSortDirection] = useState<BookSourceSortDirection>('desc');
  const sourceSortPreferencesLoadedRef = useRef(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeGroup, setActiveGroup] = useState<string>(SOURCE_GROUP_ALL);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const pendingFileImportRef = useRef(false);
  const pendingImportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const groupFilter =
    activeGroup === SOURCE_GROUP_ALL
      ? undefined
      : activeGroup === SOURCE_GROUP_UNGROUPED
        ? null
        : activeGroup;

  const { status, sources, groups, total, enabledCount, health, error, reload } = useSourcesData({
    keyword,
    groupId: groupFilter,
    sort,
    sortDirection,
  });

  const groupNames = useMemo(() => {
    const map = new Map<string, string>();
    groups.forEach((group) => map.set(group.id, group.name));
    return map;
  }, [groups]);

  const groupOptions = useMemo(
    () => [
      { value: SOURCE_GROUP_ALL, label: '全部' },
      { value: SOURCE_GROUP_UNGROUPED, label: '未分组' },
      ...groups.map((group) => ({ value: group.id, label: group.name })),
    ],
    [groups],
  );

  const groupTabs = useMemo(
    () =>
      groupOptions.map((option) => ({
        key: option.value,
        label: option.label,
        selected: activeGroup === option.value,
      })),
    [activeGroup, groupOptions],
  );

  const sortTabs = useMemo(
    () => [
      { key: 'weight', label: '自定义顺序', selected: sort === 'weight' },
      { key: 'respondTime', label: '响应时间', selected: sort === 'respondTime' },
      { key: 'lastUpdateTime', label: '更新时间', selected: sort === 'lastUpdateTime' },
    ],
    [sort],
  );

  const sortDirectionTabs = useMemo(() => {
    const labels =
      sort === 'respondTime'
        ? { asc: '快的在前', desc: '慢的在前' }
        : sort === 'lastUpdateTime'
          ? { asc: '旧的在前', desc: '新的在前' }
          : { asc: '权重低到高', desc: '权重高到低' };

    return [
      { key: 'asc', label: labels.asc, selected: sortDirection === 'asc' },
      { key: 'desc', label: labels.desc, selected: sortDirection === 'desc' },
    ];
  }, [sort, sortDirection]);

  const selectedCount = selectedIds.size;
  const allSelected = sources.length > 0 && sources.every((source) => selectedIds.has(source.id));
  const hasFilters = keyword.trim().length > 0 || activeGroup !== SOURCE_GROUP_ALL;
  const isInitialLoading = status === 'idle' || (status === 'loading' && sources.length === 0);
  const busyLabel = batchBusy ? '正在处理' : null;

  const activeGroupName =
    activeGroup === SOURCE_GROUP_UNGROUPED
      ? '未分组'
      : groups.find((group) => group.id === activeGroup)?.name;
  const sectionTitle = keyword.trim().length > 0 ? '搜索结果' : (activeGroupName ?? '全部书源');

  const contentWidth =
    Math.min(width, theme.layout.maxContentWidth) - theme.layout.screenPadding * 2;

  const clearFilters = () => {
    setKeyword('');
    setActiveGroup(SOURCE_GROUP_ALL);
    setSelectedIds(new Set());
  };

  const handleKeywordChange = (value: string) => {
    setKeyword(value);
    setSelectedIds(new Set());
  };

  const handleGroupChange = (value: string) => {
    setActiveGroup(value);
    setSelectedIds(new Set());
  };

  const handleSortChange = (value: string) => {
    if (value !== 'weight' && value !== 'respondTime' && value !== 'lastUpdateTime') {
      return;
    }

    const nextSort = value as BookSourceSortKey;
    const nextDirection = defaultBookSourceSortDirection(nextSort);
    setSort(nextSort);
    setSortDirection(nextDirection);
    queueBookSourceSortPreferencesSave({ sortKey: nextSort, sortDirection: nextDirection });
  };

  const handleSortDirectionChange = (value: string) => {
    if (value !== 'asc' && value !== 'desc') {
      return;
    }

    const nextDirection = value as BookSourceSortDirection;
    setSortDirection(nextDirection);
    queueBookSourceSortPreferencesSave({ sortKey: sort, sortDirection: nextDirection });
  };

  const closeSearch = () => {
    setSearchOpen(false);
    handleKeywordChange('');
  };

  const toggleSearch = () => {
    if (searchOpen) {
      closeSearch();
      return;
    }

    setSearchOpen(true);
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  const toggleSelect = (source: BookSource) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);

      if (next.has(source.id)) {
        next.delete(source.id);
      } else {
        next.add(source.id);
      }

      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelectedIds((previous) => {
      if (allSelected) {
        return new Set();
      }

      const next = new Set(previous);
      sources.forEach((source) => next.add(source.id));
      return next;
    });
  };

  const runBatch = async (task: () => Promise<void>) => {
    if (selectedCount === 0 || batchBusy) {
      return;
    }

    setBatchBusy(true);

    try {
      await task();
      await reload();
      exitSelectMode();
    } catch (batchError) {
      Alert.alert('操作失败', getErrorMessage(batchError));
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchEnabled = (enabled: boolean) => {
    const ids = [...selectedIds];
    void runBatch(() => setSourcesEnabled(ids, enabled));
  };

  const handleBatchMoveToGroup = (groupId: string | null) => {
    const ids = [...selectedIds];
    void runBatch(() => moveSourcesToGroup(ids, groupId));
  };

  const handleBatchDelete = () => {
    const ids = [...selectedIds];

    Alert.alert('删除书源', `确定删除选中的 ${ids.length} 个书源？此操作不可撤销。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void runBatch(() => deleteSources(ids));
        },
      },
    ]);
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

      if (
        !lowerName.endsWith('.json') &&
        !lowerName.endsWith('.txt') &&
        !lowerName.endsWith('.js')
      ) {
        Alert.alert('暂不支持该格式', '请选择 Legado 导出的 JSON 书源文件或 JS 单文件书源。');
        return;
      }

      setImporting(true);
      const bytes = new Uint8Array(await new File(asset.uri).arrayBuffer());
      const decoded = decodeTextFile(bytes);
      const imported = await importLegadoSources(decoded.text, PRESERVE_LOCAL_SOURCE_STATE);

      setKeyword('');
      setActiveGroup(SOURCE_GROUP_ALL);
      await reload();

      Alert.alert(
        '导入完成',
        `新增 ${imported.imported} 个 · 更新 ${imported.updated} 个 · 跳过 ${imported.skipped} 个\n新建分组 ${imported.groupsCreated} 个`,
      );
    } catch (importError) {
      Alert.alert('导入失败', getErrorMessage(importError));
    } finally {
      setImporting(false);
    }
  }, [importing, reload]);

  useFocusEffect(
    useCallback(() => {
      if (bootstrapStatus !== 'ready' || sourceSortPreferencesLoadedRef.current) {
        return;
      }

      let active = true;
      void loadBookSourceSortPreferences().then((preferences) => {
        if (!active) {
          return;
        }

        setSort(preferences.sortKey);
        setSortDirection(preferences.sortDirection);
        sourceSortPreferencesLoadedRef.current = true;
      });

      return () => {
        active = false;
      };
    }, [bootstrapStatus]),
  );

  useFocusEffect(
    useCallback(
      () => () => {
        // 离开页面时取消尚未执行的选文件动作
        pendingFileImportRef.current = false;

        if (pendingImportTimerRef.current) {
          clearTimeout(pendingImportTimerRef.current);
          pendingImportTimerRef.current = null;
        }
      },
      [],
    ),
  );

  const handleImportOption = (option: 'file' | 'clipboard' | 'url' | 'scan') => {
    if (importing) {
      Alert.alert('正在导入', '请等待当前书源导入完成后再试。');
      return;
    }

    if (option === 'file') {
      if (pendingImportTimerRef.current) {
        clearTimeout(pendingImportTimerRef.current);
      }

      pendingFileImportRef.current = true;

      // 等原生菜单收起后再拉起系统文件选择器，避免在 iOS 上被关闭中的菜单抢占
      pendingImportTimerRef.current = setTimeout(() => {
        pendingImportTimerRef.current = null;

        if (!pendingFileImportRef.current) {
          return;
        }

        pendingFileImportRef.current = false;
        void handleImport();
      }, 350);
      return;
    }

    if (option === 'clipboard') {
      router.push({ pathname: '/source/import', params: { mode: 'clipboard' } });
      return;
    }

    if (option === 'url') {
      router.push('/source/import');
      return;
    }

    router.push('/source/scan');
  };

  const handleExport = useCallback(async () => {
    if (exporting) {
      return;
    }

    setExporting(true);

    try {
      const available = await Sharing.isAvailableAsync();

      if (!available) {
        Alert.alert('无法导出', '当前设备不支持系统分享');
        return;
      }

      const result = await buildLegadoExport();

      if (result.count === 0) {
        Alert.alert('没有可导出的书源');
        return;
      }

      const file = new File(Paths.cache, `readflow-sources-${Date.now()}.json`);
      file.create({ overwrite: true });
      await file.write(result.json);

      await Sharing.shareAsync(file.uri, {
        mimeType: 'application/json',
        dialogTitle: '导出书源',
      });
    } catch (exportError) {
      Alert.alert('导出失败', getErrorMessage(exportError));
    } finally {
      setExporting(false);
    }
  }, [exporting]);

  const handleToggle = useCallback(
    async (source: BookSource, enabled: boolean) => {
      try {
        await updateSourceFlags(source.id, { enabled });
        await reload();
      } catch (toggleError) {
        Alert.alert('更新失败', getErrorMessage(toggleError));
      }
    },
    [reload],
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
              (selectMode ? SOURCE_SELECTION_TOOLBAR_HEIGHT + theme.spacing.sm : 0),
          },
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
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
              {selectMode ? `已选 ${selectedCount} 个` : '书源'}
            </AppText>

            {selectMode ? (
              <BookshelfGlass
                style={[
                  styles.selectionCapsule,
                  { gap: theme.spacing.lg, paddingHorizontal: theme.spacing.lg },
                ]}
              >
                <Pressable
                  onPress={toggleSelectAll}
                  disabled={sources.length === 0}
                  hitSlop={8}
                  accessibilityRole="button"
                >
                  {({ pressed }) => (
                    <AppText
                      variant="body"
                      color={sources.length === 0 ? 'tertiaryLabel' : 'label'}
                      style={{ opacity: pressed ? 0.5 : 1 }}
                    >
                      {allSelected ? '取消全选' : '全选'}
                    </AppText>
                  )}
                </Pressable>

                <Pressable
                  onPress={exitSelectMode}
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
              <SourcesHeaderActions
                onSearch={toggleSearch}
                onImport={handleImportOption}
                onSelectSources={() => setSelectMode(true)}
                onExport={handleExport}
              />
            )}
          </View>

          {searchOpen ? (
            <View style={{ marginTop: theme.spacing.md }}>
              <BookshelfSearchBar
                value={keyword}
                onChangeText={handleKeywordChange}
                onCancel={closeSearch}
                placeholder="搜索书源名称、地址或注释"
                accessibilityLabel="搜索书源名称、地址或注释"
              />
            </View>
          ) : null}

          <View style={{ marginTop: theme.spacing.md }}>
            <PillTabs tabs={groupTabs} onSelect={handleGroupChange} bleed />
          </View>

          <View style={{ marginTop: theme.spacing.sm }}>
            <AppText
              variant="caption1"
              color="tertiaryLabel"
              style={{ marginHorizontal: theme.spacing.xs, marginBottom: theme.spacing.xs }}
            >
              排序方式
            </AppText>
            <PillTabs tabs={sortTabs} onSelect={handleSortChange} bleed />
          </View>

          <View style={{ marginTop: theme.spacing.sm }}>
            <AppText
              variant="caption1"
              color="tertiaryLabel"
              style={{ marginHorizontal: theme.spacing.xs, marginBottom: theme.spacing.xs }}
            >
              排序方向
            </AppText>
            <PillTabs tabs={sortDirectionTabs} onSelect={handleSortDirectionChange} bleed />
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
                正在解析并写入书源
              </AppText>
            </View>
          ) : null}

          <AppText
            variant="footnote"
            color="secondaryLabel"
            style={{ marginTop: theme.spacing.sm, marginHorizontal: theme.spacing.xs }}
          >
            书源总数 {total} · 已启用 {enabledCount} · 分组 {groups.length}
          </AppText>

          {status === 'error' ? (
            <BookshelfEmptyState
              symbol="exclamationmark.triangle"
              title="书源加载失败"
              description={error ?? '请稍后重试'}
              actionLabel="重试"
              onAction={() => void reload()}
            />
          ) : isInitialLoading ? (
            <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
              <ActivityIndicator color={theme.colors.secondaryLabel} />
              <AppText variant="footnote" color="secondaryLabel">
                正在读取书源
              </AppText>
            </View>
          ) : sources.length === 0 ? (
            hasFilters ? (
              <BookshelfEmptyState
                symbol="magnifyingglass"
                title="没有符合条件的书源"
                description="换个关键词或分组再试试"
                actionLabel="清除筛选"
                onAction={clearFilters}
              />
            ) : (
              <BookshelfEmptyState
                symbol="antenna.radiowaves.left.and.right"
                title="还没有书源"
                description="导入 Legado 书源 JSON 后，可在这里搜索、分组与启停"
                actionLabel="导入书源"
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
                    {sources.length} 个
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

              <Card padded={false}>
                {sources.map((source, index) => (
                  <SourceListItem
                    key={source.id}
                    source={source}
                    health={health[source.id] ?? null}
                    groupName={source.groupId ? (groupNames.get(source.groupId) ?? null) : null}
                    showDivider={index < sources.length - 1}
                    selectable={selectMode}
                    selected={selectedIds.has(source.id)}
                    onPress={
                      selectMode
                        ? () => toggleSelect(source)
                        : () => router.push({ pathname: '/source/[id]', params: { id: source.id } })
                    }
                    onToggle={
                      selectMode ? undefined : (enabled) => void handleToggle(source, enabled)
                    }
                  />
                ))}
              </Card>

              <AppText
                variant="footnote"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.sm, textAlign: 'center' }}
              >
                当前显示 {sources.length} 个 · 原始书源配置完整保留
              </AppText>
            </>
          )}

          <View
            style={[
              styles.sectionHeader,
              {
                marginTop: theme.layout.sectionGap,
                marginBottom: theme.spacing.sm,
                marginHorizontal: theme.spacing.xs,
              },
            ]}
          >
            <AppText variant="title3">管理</AppText>
          </View>

          <Card padded={false}>
            <SourceEntryRow
              symbol="testtube.2"
              title="批量测源"
              subtitle="用一个关键词测试多个书源并汇总失败原因"
              onPress={() => router.push('/source/batch-test')}
              showDivider
            />
            <SourceEntryRow
              symbol="arrow.triangle.2.circlepath"
              title="书源订阅"
              subtitle="订阅远程书源规则，一键同步更新"
              onPress={() => router.push('/source/subscriptions')}
              showDivider
            />
            <SourceEntryRow
              symbol="folder"
              title="分组管理"
              subtitle="新建、重命名或删除书源分组"
              onPress={() => router.push('/source/groups')}
              showDivider
            />
            <SourceEntryRow
              symbol="arrow.up.arrow.down"
              title="排序管理"
              subtitle="上下移动调整书源的优先顺序"
              onPress={() => router.push('/source/order')}
            />
          </Card>
        </View>
      </ScrollView>

      {selectMode ? (
        <View
          pointerEvents="box-none"
          // 悬浮 Tab 栏盖在页面底部；Tab 页的底部安全区已包含它的高度，工具栏整体浮在它上方
          style={[styles.toolbarDock, { bottom: insets.bottom + theme.spacing.sm }]}
        >
          <View style={{ width: contentWidth }}>
            <SourcesSelectionToolbar
              groups={groups}
              selectedCount={selectedCount}
              busyLabel={busyLabel}
              onEnable={() => handleBatchEnabled(true)}
              onDisable={() => handleBatchEnabled(false)}
              onTest={() =>
                router.push({
                  pathname: '/source/batch-test',
                  params: { ids: [...selectedIds].join(',') },
                })
              }
              onMoveToGroup={handleBatchMoveToGroup}
              onDelete={handleBatchDelete}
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
    height: 44,
    borderRadius: 22,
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
