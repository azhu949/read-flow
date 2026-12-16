import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  Play,
  PowerOff,
  Square,
} from 'lucide-react-native';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  View,
  type ListRenderItemInfo,
} from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { IconButton } from '@/components/ui/IconButton';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { SourceListItem } from '@/features/source/components/SourceListItem';
import {
  loadSourceOptions,
  setSourcesEnabled,
  type BookSourceOption,
} from '@/services/bookSources';
import { getNetworkSettings } from '@/services/networkSettings';
import {
  testSourcesBatch,
  type SourceBatchStepResult,
  type SourceBatchTestDepth,
  type SourceBatchTestItem,
} from '@/services/sourceTest';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * 批量测源。
 *
 * 一次用一个关键词把所有选中书源跑一遍，测试深度可选仅搜索 / 含目录 / 含正文；
 * 搜索成功后按需抓取详情、目录与首个非分卷章节正文，按步展示数量、耗时与失败原因。
 * 首个未通过步骤失败或为空的书源可以一键停用。
 *
 * 选择列表只读 id / name / url / enabled 的轻量投影，并用 FlatList 虚拟化渲染，
 * 避免书源上千条时把规则全文读进内存、一次性挂载全部行。
 *
 * 结果统计基于本轮开测时的书源快照：停用问题书源只更新本地条目的启用状态，
 * 不再重新计算选中集，刚测出的失败原因不会从结果里消失。
 *
 * 结果行与选择行统一作为 FlatList 数据渲染，避免每完成一条就把全部结果行重挂一遍。
 */

interface ResultRow {
  kind: 'result';
  sourceId: string;
  name: string;
  result: SourceBatchTestItem;
  isFirst: boolean;
  isLast: boolean;
}

interface SelectionRow {
  kind: 'selection';
}

interface SourceRow {
  kind: 'source';
  source: BookSourceOption;
  isFirst: boolean;
  isLast: boolean;
}

type BatchRow = ResultRow | SelectionRow | SourceRow;

function rowKey(row: BatchRow): string {
  if (row.kind === 'result') {
    return `result:${row.sourceId}`;
  }

  if (row.kind === 'source') {
    return `source:${row.source.id}`;
  }

  return 'selection';
}

const DEPTH_OPTIONS: readonly { value: SourceBatchTestDepth; label: string }[] = [
  { value: 'search', label: '仅搜索' },
  { value: 'catalog', label: '含目录' },
  { value: 'content', label: '含正文' },
];

const STEP_LABELS: Record<SourceBatchStepResult['key'], string> = {
  search: '搜索',
  catalog: '目录',
  content: '正文',
};

const STEP_UNITS: Record<SourceBatchStepResult['key'], string> = {
  search: '条',
  catalog: '章',
  content: '字',
};

/** 单步测试结果的说明文案 */
function describeStep(step: SourceBatchStepResult): string {
  const label = STEP_LABELS[step.key];

  if (step.status === 'skipped') {
    return `${label}：${step.message ?? '未执行'}`;
  }

  if (step.status === 'failed') {
    return `${label}：失败 · ${step.message ?? '请求失败'} · ${step.elapsedMs} ms`;
  }

  if (step.status === 'empty') {
    return `${label}：无结果 · ${step.message ?? '没有解析到内容'} · ${step.elapsedMs} ms`;
  }

  const extra = step.message ? ` · ${step.message}` : '';
  return `${label}：${step.count} ${STEP_UNITS[step.key]}${extra} · ${step.elapsedMs} ms`;
}

function stepColor(
  status: SourceBatchStepResult['status'],
): 'secondaryLabel' | 'warning' | 'danger' | 'tertiaryLabel' {
  if (status === 'failed') {
    return 'danger';
  }

  if (status === 'empty') {
    return 'warning';
  }

  if (status === 'skipped') {
    return 'tertiaryLabel';
  }

  return 'secondaryLabel';
}

export default function SourceBatchTestScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ ids?: string }>();

  const [sources, setSources] = useState<BookSourceOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [keyword, setKeyword] = useState('');
  const [depth, setDepth] = useState<SourceBatchTestDepth>('content');
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [results, setResults] = useState<Map<string, SourceBatchTestItem>>(new Map());
  /** 本轮测试的书源快照：结果与统计只认它，不受选中集后续变化影响 */
  const [runSources, setRunSources] = useState<BookSourceOption[]>([]);

  const stopRef = useRef(false);
  const runIdRef = useRef(0);
  const concurrency = getNetworkSettings().searchConcurrency;

  const load = useCallback(async () => {
    setLoading(true);

    try {
      const data = await loadSourceOptions({ limit: 10000 });
      setSources(data);

      const presetIds = (params.ids ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0);

      if (presetIds.length > 0) {
        const available = new Set(data.map((source) => source.id));
        setSelectedIds(new Set(presetIds.filter((id) => available.has(id))));
      } else {
        setSelectedIds(new Set(data.filter((source) => source.enabled).map((source) => source.id)));
      }
    } catch (error) {
      Alert.alert('读取书源失败', getErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [params.ids]);

  useFocusEffect(
    useCallback(() => {
      void load();

      return () => {
        // 离开页面后停止后续书源，在途请求会自然结束
        stopRef.current = true;
      };
    }, [load]),
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  };

  const sourceNames = useMemo(() => {
    const map = new Map<string, string>();
    sources.forEach((source) => map.set(source.id, source.name));
    return map;
  }, [sources]);

  const selectedSources = useMemo(
    () => sources.filter((source) => selectedIds.has(source.id)),
    [selectedIds, sources],
  );

  const allSelected = sources.length > 0 && selectedIds.size === sources.length;

  const toggleSelect = (source: BookSourceOption) => {
    if (running) {
      return;
    }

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
    if (running) {
      return;
    }

    setSelectedIds(allSelected ? new Set() : new Set(sources.map((source) => source.id)));
  };

  const resultList = useMemo(() => {
    return runSources
      .map((source) => ({ source, result: results.get(source.id) }))
      .filter((entry): entry is { source: BookSourceOption; result: SourceBatchTestItem } =>
        Boolean(entry.result),
      );
  }, [results, runSources]);

  const problemIds = useMemo(
    () =>
      resultList
        .filter(
          (entry) =>
            entry.source.enabled &&
            entry.result.status !== 'success' &&
            entry.result.status !== 'cancelled',
        )
        .map((entry) => entry.source.id),
    [resultList],
  );

  const successCount = resultList.filter((entry) => entry.result.status === 'success').length;
  const emptyCount = resultList.filter((entry) => entry.result.status === 'empty').length;
  const failedCount = resultList.filter((entry) => entry.result.status === 'failed').length;
  const cancelledCount = resultList.filter((entry) => entry.result.status === 'cancelled').length;

  const stepPassCounts = useMemo(() => {
    const counts: Record<SourceBatchStepResult['key'], number> = {
      search: 0,
      catalog: 0,
      content: 0,
    };

    resultList.forEach(({ result }) => {
      result.steps.forEach((step) => {
        if (step.status === 'success') {
          counts[step.key] += 1;
        }
      });
    });

    return counts;
  }, [resultList]);

  const start = async () => {
    if (running) {
      return;
    }

    if (selectedSources.length === 0) {
      Alert.alert('没有选中书源', '先勾选要测试的书源。');
      return;
    }

    if (!keyword.trim()) {
      Alert.alert('请输入关键词', '同一个关键词会用于所有选中的书源。');
      return;
    }

    const runId = runIdRef.current + 1;
    runIdRef.current = runId;
    stopRef.current = false;
    setRunning(true);
    setStopping(false);
    setStopped(false);
    setDone(0);
    setTotal(selectedSources.length);
    setResults(new Map());
    // 快照本轮参与测试的书源，之后选中集怎么变都不再影响结果列表与统计
    setRunSources(selectedSources);

    try {
      await testSourcesBatch(
        selectedSources.map((source) => source.id),
        keyword,
        {
          depth,
          onProgress: (item, currentDone) => {
            if (runId !== runIdRef.current) {
              return;
            }

            setResults((previous) => {
              const next = new Map(previous);
              next.set(item.sourceId, item);
              return next;
            });
            setDone(currentDone);
          },
          shouldStop: () => stopRef.current,
        },
      );
    } catch (error) {
      if (runId === runIdRef.current) {
        Alert.alert('批量测源失败', getErrorMessage(error));
      }
    } finally {
      // 只有本轮自己的收尾才能结束运行态，避免旧任务把新一轮提前放行
      if (runId === runIdRef.current) {
        setRunning(false);
        setStopping(false);
        setStopped(stopRef.current);
      }
    }
  };

  const stop = () => {
    if (!running || stopRef.current) {
      return;
    }

    // 只置停止标记，等本轮 Promise 收尾后才放开「开始测试」，避免两轮并行
    stopRef.current = true;
    setStopping(true);
  };

  const disableProblemSources = () => {
    const ids = problemIds;

    if (ids.length === 0) {
      return;
    }

    Alert.alert(
      '停用书源',
      `将停用 ${ids.length} 个测试失败或没有结果的书源，之后可以单独重新启用。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '停用',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              try {
                await setSourcesEnabled(ids, false);
                const disabled = new Set(ids);

                // 只本地更新启用状态：重新读库会把选中集重置成「全部启用书源」，
                // 让刚测出的失败条目退出结果列表，统计与失败原因一起被清空
                setSources((previous) =>
                  previous.map((source) =>
                    disabled.has(source.id) ? { ...source, enabled: false } : source,
                  ),
                );
                setRunSources((previous) =>
                  previous.map((source) =>
                    disabled.has(source.id) ? { ...source, enabled: false } : source,
                  ),
                );
                setSelectedIds((previous) => {
                  const next = new Set(previous);
                  disabled.forEach((sourceId) => next.delete(sourceId));
                  return next;
                });

                Alert.alert('已停用', `已停用 ${ids.length} 个书源。`);
              } catch (error) {
                Alert.alert('停用失败', getErrorMessage(error));
              }
            })();
          },
        },
      ],
    );
  };

  const rows = useMemo<BatchRow[]>(() => {
    const next: BatchRow[] = resultList.map((entry, index) => ({
      kind: 'result',
      sourceId: entry.source.id,
      name: entry.result.sourceName || sourceNames.get(entry.source.id) || entry.source.name,
      result: entry.result,
      isFirst: index === 0,
      isLast: index === resultList.length - 1,
    }));

    // 运行中只展示本轮结果，选择列表等测试结束再挂载
    if (!running) {
      next.push({ kind: 'selection' });

      sources.forEach((source, index) => {
        next.push({
          kind: 'source',
          source,
          isFirst: index === 0,
          isLast: index === sources.length - 1,
        });
      });
    }

    return next;
  }, [resultList, running, sourceNames, sources]);

  const renderRow = ({ item }: ListRenderItemInfo<BatchRow>) => {
    if (item.kind === 'selection') {
      return (
        <View style={{ marginTop: theme.layout.sectionGap }}>
          <View style={styles.sectionHeader}>
            <AppText variant="headline">选择书源</AppText>

            <Pressable onPress={toggleSelectAll} hitSlop={8}>
              <AppText variant="body" color="accent">
                {allSelected ? '取消全选' : '全选'}
              </AppText>
            </Pressable>
          </View>

          <AppText
            variant="caption1"
            color="secondaryLabel"
            style={{ marginTop: theme.spacing.xs }}
          >
            已选 {selectedSources.length} 个 · 共 {sources.length} 个
          </AppText>

          {loading ? (
            <View style={[styles.loading, { paddingVertical: theme.spacing.xl }]}>
              <ActivityIndicator color={theme.colors.accent} />
              <AppText variant="footnote" color="secondaryLabel">
                正在读取书源
              </AppText>
            </View>
          ) : (
            <View style={{ height: theme.spacing.md }} />
          )}
        </View>
      );
    }

    if (item.kind === 'source') {
      return (
        <View
          style={{
            backgroundColor: theme.colors.surface,
            paddingHorizontal: theme.layout.cardPadding,
            borderTopLeftRadius: item.isFirst ? theme.radius.card : 0,
            borderTopRightRadius: item.isFirst ? theme.radius.card : 0,
            borderBottomLeftRadius: item.isLast ? theme.radius.card : 0,
            borderBottomRightRadius: item.isLast ? theme.radius.card : 0,
          }}
        >
          <SourceListItem
            source={item.source}
            groupName={null}
            showDivider={!item.isLast}
            selectable
            selected={selectedIds.has(item.source.id)}
            onPress={() => toggleSelect(item.source)}
          />
        </View>
      );
    }

    const { result } = item;

    return (
      <View
        style={[
          styles.resultRow,
          {
            backgroundColor: theme.colors.surface,
            marginTop: item.isFirst ? theme.spacing.md : 0,
            paddingHorizontal: theme.layout.cardPadding,
            paddingVertical: theme.spacing.md,
            borderTopLeftRadius: item.isFirst ? theme.radius.card : 0,
            borderTopRightRadius: item.isFirst ? theme.radius.card : 0,
            borderBottomLeftRadius: item.isLast ? theme.radius.card : 0,
            borderBottomRightRadius: item.isLast ? theme.radius.card : 0,
            borderBottomWidth: item.isLast ? 0 : theme.layout.hairline,
            borderBottomColor: theme.colors.separator,
          },
        ]}
      >
        {result.status === 'success' ? (
          <CheckCircle2 size={18} color={theme.colors.accent} strokeWidth={2} />
        ) : result.status === 'cancelled' ? (
          <Square size={16} color={theme.colors.tertiaryLabel} strokeWidth={2} />
        ) : (
          <AlertCircle
            size={18}
            color={result.status === 'empty' ? theme.colors.warning : theme.colors.danger}
            strokeWidth={2}
          />
        )}

        <View style={styles.resultText}>
          <AppText variant="body" numberOfLines={1}>
            {item.name}
          </AppText>

          <View style={{ marginTop: 2, gap: 2 }}>
            {result.steps.map((step) => (
              <AppText
                key={step.key}
                variant="caption1"
                color={stepColor(step.status)}
                numberOfLines={2}
              >
                {describeStep(step)}
              </AppText>
            ))}
          </View>
        </View>
      </View>
    );
  };

  const listHeader = (
    <View>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>
        <AppText variant="headline">批量测源</AppText>
        <View style={styles.headerSide} />
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
        用同一个关键词依次测试选中的书源，并发 {concurrency}（可在「网络设置」调整）。
      </AppText>

      <Card style={{ marginTop: theme.spacing.lg, gap: theme.spacing.md }}>
        <SearchInput value={keyword} placeholder="输入用于测试的关键词" onChangeText={setKeyword} />

        <View style={{ gap: theme.spacing.xs }}>
          <AppText variant="footnote" color="secondaryLabel">
            测试深度
          </AppText>

          <SegmentedControl
            options={DEPTH_OPTIONS}
            value={depth}
            onChange={(value) => {
              if (!running) {
                setDepth(value);
              }
            }}
          />

          <AppText variant="caption1" color="tertiaryLabel">
            {depth === 'search'
              ? '只请求搜索规则并统计解析条数。'
              : depth === 'catalog'
                ? '搜索成功后用第一个可用的结果抓取详情与目录，统计章节数。'
                : '搜索与目录通过后，再抓取首个非分卷章节的正文并统计字数。'}
          </AppText>
        </View>

        <View style={styles.actionRow}>
          <AppButton
            label={running ? (stopping ? '正在停止' : '测试中') : '开始测试'}
            icon={running ? undefined : Play}
            onPress={() => {
              void start();
            }}
            disabled={running || selectedSources.length === 0}
          />

          {running ? (
            <AppButton
              label={stopping ? '正在停止' : '停止'}
              icon={Square}
              variant="secondary"
              disabled={stopping}
              onPress={stop}
            />
          ) : null}
        </View>
      </Card>

      {total > 0 ? (
        <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.sm }}>
          <View style={styles.summaryRow}>
            <AppText variant="body">
              已完成 {done} / {total}
              {stopped ? '（已停止）' : ''}
            </AppText>

            <AppText variant="caption1" color="secondaryLabel">
              成功 {successCount} · 无结果 {emptyCount} · 失败 {failedCount}
              {cancelledCount > 0 ? ` · 已停止 ${cancelledCount}` : ''}
            </AppText>
          </View>

          <AppText variant="caption1" color="tertiaryLabel">
            {depth === 'search'
              ? `搜索通过 ${stepPassCounts.search}`
              : depth === 'catalog'
                ? `搜索通过 ${stepPassCounts.search} · 目录通过 ${stepPassCounts.catalog}`
                : `搜索通过 ${stepPassCounts.search} · 目录通过 ${stepPassCounts.catalog} · 正文通过 ${stepPassCounts.content}`}
          </AppText>

          <ProgressBar ratio={total === 0 ? 0 : done / total} />

          {!running && problemIds.length > 0 ? (
            <AppButton
              label={`停用失败或无结果的 ${problemIds.length} 个书源`}
              icon={PowerOff}
              variant="secondary"
              onPress={disableProblemSources}
            />
          ) : null}
        </Card>
      ) : null}

      {running && resultList.length === 0 ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.xl }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            {stopping ? '正在等待当前请求结束' : '正在请求第一个书源'}
          </AppText>
        </View>
      ) : null}
    </View>
  );

  return (
    <Screen>
      <FlatList
        data={rows}
        keyExtractor={rowKey}
        renderItem={renderRow}
        ListHeaderComponent={listHeader}
        extraData={selectedIds}
        style={styles.list}
        contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerSide: {
    width: 64,
    flexDirection: 'row',
    alignItems: 'center',
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  resultText: {
    flex: 1,
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
});
