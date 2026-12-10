import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { Download, Server, Upload } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import type { BookSource } from '@/domain';
import { decodeTextFile } from '@/features/local-books/txt/decoding';
import { SourceListItem } from '@/features/source/components/SourceListItem';
import { useSourcesData } from '@/features/sources/hooks/useSourcesData';
import { buildLegadoExport, importLegadoSources, updateSourceFlags } from '@/services/bookSources';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/** 虚拟分组：全部书源 */
const SOURCE_GROUP_ALL = '__all__';
/** 虚拟分组：未归入任何分组的书源 */
const SOURCE_GROUP_UNGROUPED = '__ungrouped__';

export default function SourcesScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [keyword, setKeyword] = useState('');
  const [activeGroup, setActiveGroup] = useState<string>(SOURCE_GROUP_ALL);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);

  const groupFilter =
    activeGroup === SOURCE_GROUP_ALL
      ? undefined
      : activeGroup === SOURCE_GROUP_UNGROUPED
        ? null
        : activeGroup;

  const { status, sources, groups, total, enabledCount, error, reload } = useSourcesData({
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

  const hasFilters = keyword.trim().length > 0 || activeGroup !== SOURCE_GROUP_ALL;
  const isInitialLoading = status === 'idle' || (status === 'loading' && sources.length === 0);

  const clearFilters = () => {
    setKeyword('');
    setActiveGroup(SOURCE_GROUP_ALL);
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
      const imported = await importLegadoSources(decoded.text);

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
      <View style={[styles.header, { paddingTop: theme.spacing.md }]}>
        <AppText variant="largeTitle">书源</AppText>

        <View style={styles.headerActions}>
          <IconButton icon={Download} label="导出书源" onPress={handleExport} active={exporting} />
          <IconButton icon={Upload} label="导入书源" onPress={handleImport} />
        </View>
      </View>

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

      <View style={{ marginTop: theme.spacing.md }}>
        <SearchInput value={keyword} placeholder="搜索书源名称或地址" onChangeText={setKeyword} />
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
            onPress={() => setActiveGroup(option.value)}
          />
        ))}
      </ScrollView>

      <ScrollView
        showsVerticalScrollIndicator={false}
        style={{ flex: 1 }}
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
              onActionPress={handleImport}
            />
          )
        ) : (
          <>
            <Card padded={false}>
              {sources.map((source, index) => (
                <View key={source.id} style={{ paddingHorizontal: theme.layout.cardPadding }}>
                  <SourceListItem
                    source={source}
                    groupName={source.groupId ? (groupNames.get(source.groupId) ?? null) : null}
                    showDivider={index < sources.length - 1}
                    onPress={() =>
                      router.push({ pathname: '/source/[id]', params: { id: source.id } })
                    }
                    onToggle={(enabled) => void handleToggle(source, enabled)}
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
      </ScrollView>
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
    gap: 8,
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
});
