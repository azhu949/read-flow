import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { useFocusEffect, useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import {
  ArrowUpDown,
  CloudDownload,
  Download,
  FlaskConical,
  Folder,
  Power,
  PowerOff,
  Server,
  Trash,
  Upload,
  type LucideIcon,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ActionSheet } from '@/components/ui/ActionSheet';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import type { BookSource } from '@/domain';
import { decodeTextFile } from '@/features/local-books/txt/decoding';
import { SourceListItem } from '@/features/source/components/SourceListItem';
import { useSourcesData } from '@/features/sources/hooks/useSourcesData';
import {
  PRESERVE_LOCAL_SOURCE_STATE,
  buildLegadoExport,
  deleteSources,
  importLegadoSources,
  moveSourcesToGroup,
  setSourcesEnabled,
  updateSourceFlags,
} from '@/services/bookSources';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/** 虚拟分组：全部书源 */
const SOURCE_GROUP_ALL = '__all__';
/** 虚拟分组：未归入任何分组的书源 */
const SOURCE_GROUP_UNGROUPED = '__ungrouped__';

export default function SourcesScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [keyword, setKeyword] = useState('');
  const [activeGroup, setActiveGroup] = useState<string>(SOURCE_GROUP_ALL);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [groupSheetOpen, setGroupSheetOpen] = useState(false);
  const [importSheetOpen, setImportSheetOpen] = useState(false);
  const pendingFileImportRef = useRef(false);

  const groupFilter =
    activeGroup === SOURCE_GROUP_ALL
      ? undefined
      : activeGroup === SOURCE_GROUP_UNGROUPED
        ? null
        : activeGroup;

  const { status, sources, groups, total, enabledCount, health, error, reload } = useSourcesData({
    keyword,
    groupId: groupFilter,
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

  const selectedCount = selectedIds.size;
  const allSelected = sources.length > 0 && sources.every((source) => selectedIds.has(source.id));
  const hasFilters = keyword.trim().length > 0 || activeGroup !== SOURCE_GROUP_ALL;
  const isInitialLoading = status === 'idle' || (status === 'loading' && sources.length === 0);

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

  const handleBatchMove = (value: string) => {
    const ids = [...selectedIds];
    const groupId = value === SOURCE_GROUP_UNGROUPED ? null : value;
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

      if (!lowerName.endsWith('.json') && !lowerName.endsWith('.txt')) {
        Alert.alert('暂不支持该格式', '请选择 Legado 导出的 JSON 书源文件。');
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

  useEffect(() => {
    if (importSheetOpen) {
      // 重新打开面板时丢弃上次尚未执行的「从文件导入」
      pendingFileImportRef.current = false;
      return;
    }

    if (!pendingFileImportRef.current) {
      return;
    }

    // 等 ActionSheet 的 Modal 完全关闭后再拉起系统文件选择器，
    // 避免 iOS 上文件选择器被关闭中的弹层抢占。
    const timer = setTimeout(() => {
      if (!pendingFileImportRef.current) {
        return;
      }

      pendingFileImportRef.current = false;
      void handleImport();
    }, 350);

    return () => {
      clearTimeout(timer);
      pendingFileImportRef.current = false;
    };
  }, [importSheetOpen, handleImport]);

  useFocusEffect(
    useCallback(
      () => () => {
        // 离开页面时取消尚未执行的选文件动作
        pendingFileImportRef.current = false;
      },
      [],
    ),
  );

  const openImportSheet = () => {
    if (importing) {
      Alert.alert('正在导入', '请等待当前书源导入完成后再试。');
      return;
    }

    pendingFileImportRef.current = false;
    setImportSheetOpen(true);
  };

  const handleImportOption = (option: 'file' | 'clipboard' | 'url' | 'scan') => {
    if (importing) {
      Alert.alert('正在导入', '请等待当前书源导入完成后再试。');
      return;
    }

    if (option === 'file') {
      pendingFileImportRef.current = true;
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
    <Screen>
      {selectMode ? (
        <View style={[styles.header, { paddingTop: theme.spacing.md }]}>
          <Pressable onPress={exitSelectMode} hitSlop={8}>
            <AppText variant="body" color="accent">
              取消
            </AppText>
          </Pressable>

          <AppText variant="headline">已选 {selectedCount} 个</AppText>

          <Pressable onPress={toggleSelectAll} hitSlop={8}>
            <AppText variant="body" color="accent">
              {allSelected ? '取消全选' : '全选'}
            </AppText>
          </Pressable>
        </View>
      ) : (
        <View style={[styles.header, { paddingTop: theme.spacing.md }]}>
          <AppText variant="largeTitle">书源</AppText>

          <View style={styles.headerActions}>
            <Pressable
              onPress={() => setSelectMode(true)}
              hitSlop={8}
              style={styles.selectButton}
              accessibilityRole="button"
              accessibilityLabel="批量选择书源"
            >
              <AppText variant="body" color="accent">
                选择
              </AppText>
            </Pressable>

            <IconButton
              icon={Download}
              label="导出书源"
              onPress={handleExport}
              active={exporting}
            />
            <IconButton icon={Upload} label="导入书源" onPress={openImportSheet} />
          </View>
        </View>
      )}

      {selectMode ? null : (
        <>
          <Card style={{ marginTop: theme.spacing.lg }}>
            <View style={styles.stats}>
              <View style={styles.statItem}>
                <AppText variant="title2">{total}</AppText>
                <AppText variant="caption1" color="secondaryLabel">
                  书源总数
                </AppText>
              </View>

              <View style={[styles.statDivider, { backgroundColor: theme.colors.separator }]} />

              <View style={styles.statItem}>
                <AppText variant="title2">{enabledCount}</AppText>
                <AppText variant="caption1" color="secondaryLabel">
                  已启用
                </AppText>
              </View>

              <View style={[styles.statDivider, { backgroundColor: theme.colors.separator }]} />

              <View style={styles.statItem}>
                <AppText variant="title2">{groups.length}</AppText>
                <AppText variant="caption1" color="secondaryLabel">
                  分组
                </AppText>
              </View>
            </View>
          </Card>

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
                正在解析并写入书源
              </AppText>
            </View>
          ) : null}
        </>
      )}

      <View style={{ marginTop: theme.spacing.md }}>
        <SearchInput
          value={keyword}
          placeholder="搜索书源名称或地址"
          onChangeText={handleKeywordChange}
        />
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.spacing.sm, paddingVertical: theme.spacing.md }}
        style={{ flexGrow: 0 }}
      >
        {groupOptions.map((option) => (
          <Chip
            key={option.value}
            label={option.label}
            selected={activeGroup === option.value}
            onPress={() => handleGroupChange(option.value)}
          />
        ))}
      </ScrollView>

      <ScrollView
        showsVerticalScrollIndicator={false}
        style={{ flex: 1 }}
        // 底部留白交给系统，按悬浮 Tab 栏的高度自动补上
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
      >
        {status === 'error' ? (
          <EmptyState
            icon={Server}
            title="书源加载失败"
            description={error ?? '请稍后重试'}
            actionLabel="重试"
            onActionPress={reload}
          />
        ) : isInitialLoading ? (
          <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
            <ActivityIndicator color={theme.colors.accent} />
            <AppText variant="footnote" color="secondaryLabel">
              正在读取书源
            </AppText>
          </View>
        ) : sources.length === 0 ? (
          hasFilters ? (
            <EmptyState
              icon={Server}
              title="没有符合条件的书源"
              description="换个关键词或分组再试试"
              actionLabel="清除筛选"
              onActionPress={clearFilters}
            />
          ) : (
            <EmptyState
              icon={Server}
              title="还没有书源"
              description="导入 Legado 书源 JSON 后，可在这里搜索、分组与启停"
              actionLabel="导入书源"
              onActionPress={openImportSheet}
            />
          )
        ) : (
          <>
            <Card padded={false}>
              {sources.map((source, index) => (
                <View key={source.id} style={{ paddingHorizontal: theme.layout.cardPadding }}>
                  <SourceListItem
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
                </View>
              ))}
            </Card>

            <AppText
              variant="caption1"
              color="tertiaryLabel"
              style={{ marginTop: theme.spacing.md, textAlign: 'center' }}
            >
              当前显示 {sources.length} 个 · 原始书源配置完整保留
            </AppText>
          </>
        )}

        <View style={{ marginTop: theme.layout.sectionGap }}>
          <Card padded={false}>
            <ListRow
              icon={FlaskConical}
              title="批量测源"
              subtitle="用一个关键词测试多个书源并汇总失败原因"
              onPress={() => router.push('/source/batch-test')}
              showDivider
            />
            <ListRow
              icon={CloudDownload}
              title="书源订阅"
              subtitle="订阅远程书源规则，一键同步更新"
              onPress={() => router.push('/source/subscriptions')}
              showDivider
            />
            <ListRow
              icon={Folder}
              title="分组管理"
              subtitle="新建、重命名或删除书源分组"
              onPress={() => router.push('/source/groups')}
              showDivider
            />
            <ListRow
              icon={ArrowUpDown}
              title="排序管理"
              subtitle="上下移动调整书源的优先顺序"
              onPress={() => router.push('/source/order')}
            />
          </Card>
        </View>
      </ScrollView>

      {selectMode ? (
        <View
          style={[
            styles.batchBar,
            {
              borderTopColor: theme.colors.separator,
              backgroundColor: theme.colors.surface,
              // 悬浮 Tab 栏盖在页面底部；Tab 页的底部安全区已包含它的高度，操作栏整体让出来
              marginBottom: insets.bottom,
            },
          ]}
        >
          <BatchAction
            icon={Power}
            label="启用"
            disabled={selectedCount === 0 || batchBusy}
            onPress={() => handleBatchEnabled(true)}
          />
          <BatchAction
            icon={PowerOff}
            label="停用"
            disabled={selectedCount === 0 || batchBusy}
            onPress={() => handleBatchEnabled(false)}
          />
          <BatchAction
            icon={FlaskConical}
            label="测源"
            disabled={selectedCount === 0 || batchBusy}
            onPress={() =>
              router.push({
                pathname: '/source/batch-test',
                params: { ids: [...selectedIds].join(',') },
              })
            }
          />
          <BatchAction
            icon={Folder}
            label="分组"
            disabled={selectedCount === 0 || batchBusy}
            onPress={() => setGroupSheetOpen(true)}
          />
          <BatchAction
            icon={Trash}
            label="删除"
            danger
            disabled={selectedCount === 0 || batchBusy}
            onPress={handleBatchDelete}
          />
        </View>
      ) : null}

      <ActionSheet<string>
        visible={groupSheetOpen}
        title="移动到分组"
        options={[
          { value: SOURCE_GROUP_UNGROUPED, label: '未分组' },
          ...groups.map((group) => ({ value: group.id, label: group.name })),
        ]}
        onSelect={handleBatchMove}
        onClose={() => setGroupSheetOpen(false)}
      />

      <ActionSheet<'file' | 'clipboard' | 'url' | 'scan'>
        visible={importSheetOpen}
        title="导入书源"
        options={[
          { value: 'file', label: '从文件导入' },
          { value: 'clipboard', label: '从剪贴板读取' },
          { value: 'url', label: '从地址导入' },
          { value: 'scan', label: '扫码导入' },
        ]}
        onSelect={handleImportOption}
        onClose={() => setImportSheetOpen(false)}
      />
    </Screen>
  );
}

function BatchAction({
  icon: Icon,
  label,
  onPress,
  disabled,
  danger = false,
}: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  const theme = useAppTheme();
  const color = disabled
    ? theme.colors.tertiaryLabel
    : danger
      ? theme.colors.danger
      : theme.colors.label;

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      style={styles.batchAction}
    >
      <Icon size={20} color={color} strokeWidth={2} />
      <AppText variant="caption2" style={{ color, marginTop: 2 }}>
        {label}
      </AppText>
    </Pressable>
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
  selectButton: {
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  stats: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  statItem: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  statDivider: {
    width: StyleSheet.hairlineWidth,
    height: 32,
  },
  importing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  batchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingVertical: 6,
    marginHorizontal: -20,
  },
  batchAction: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
  },
});
