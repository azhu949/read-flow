import { Button, HStack, Host, Image, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  background,
  buttonStyle,
  contentShape,
  disabled,
  font,
  foregroundStyle,
  frame,
  padding,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useMemo, useRef, useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  StyleSheet,
  View,
  useWindowDimensions,
  type ListRenderItemInfo,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Screen } from '@/components/ui/Screen';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { BookstoreSearchField } from '@/features/bookstore/components/BookstoreSearchField';
import { BookshelfGlass } from '@/features/bookshelf/components/BookshelfGlass';
import { SourceGlassIconButton } from '@/features/source/components/SourceGlassIconButton';
import { SourceListItem } from '@/features/source/components/SourceListItem';
import {
  loadSourceOptions,
  setSourcesEnabled,
  type BookSourceOption,
} from '@/services/bookSources';
import { getNetworkSettings } from '@/services/networkSettings';
import {
  SOURCE_BATCH_DEPTH_STEPS,
  testSourcesBatch,
  type SourceBatchStepResult,
  type SourceBatchTestDepth,
  type SourceBatchTestItem,
} from '@/services/sourceTest';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/** 悬浮操作栏高度 */
const BATCH_TEST_TOOLBAR_HEIGHT = 58;
/** 让按钮占满整条工具栏宽度，上限取一个远大于屏宽的值即可 */
const ITEM_MAX_WIDTH = 10000;
/** 结果行左侧图标槽宽度，分隔线从文字起始处开始 */
const RESULT_ICON_SLOT = 22;

type SystemImageName = NonNullable<ComponentProps<typeof Image>['systemName']>;

/**
 * 批量测源。
 *
 * 关键词留空时使用各书源自带的测试关键词（缺省为「我的」），测试深度可选仅搜索 / 含目录 / 含正文 / 发现 / 段评 / 批量正文；
 * 搜索成功后按需抓取详情、目录与首个非分卷章节正文，按步展示数量、耗时与失败原因。
 * 发现、段评与批量正文是可选能力探测：未配置、无数据或失败只记录在该步，不改变书源的测试结论。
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
  { value: 'explore', label: '发现' },
  { value: 'review', label: '段评' },
  { value: 'contentBatch', label: '批量正文' },
];

const STEP_LABELS: Record<SourceBatchStepResult['key'], string> = {
  search: '搜索',
  catalog: '目录',
  content: '正文',
  explore: '发现',
  review: '段评',
  contentBatch: '批量正文',
};

const STEP_UNITS: Record<SourceBatchStepResult['key'], string> = {
  search: '条',
  catalog: '章',
  content: '字',
  explore: '条',
  review: '条',
  contentBatch: '章',
};

/** 各测试深度的步骤说明，展示在深度选择下方 */
const DEPTH_DESCRIPTIONS: Record<SourceBatchTestDepth, string> = {
  search: '只请求搜索规则并统计解析条数。',
  catalog: '搜索成功后用第一个可用的结果抓取详情与目录，统计章节数。',
  content: '搜索与目录通过后，再抓取首个非分卷章节的正文并统计字数。',
  explore:
    '搜索之后读取发现分类，取第一个带地址的分类加载第 1 页并统计书籍条数；发现未配置或失败不影响测试结论。',
  review:
    '搜索与目录通过后，取目录首章调用段评接口并统计评论条数；段评未配置或失败不影响测试结论。',
  contentBatch:
    '搜索与目录通过后，取目录前两章执行一次批量正文规则并统计回存章节数；未配置批量正文或失败不影响测试结论。',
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

/** 汇总行文案：按当前深度的步骤顺序列出各步通过的书源数 */
function describeStepPassCounts(
  depth: SourceBatchTestDepth,
  counts: Record<SourceBatchStepResult['key'], number>,
): string {
  return SOURCE_BATCH_DEPTH_STEPS[depth]
    .map((key) => `${STEP_LABELS[key]}通过 ${counts[key]}`)
    .join(' · ');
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
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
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

  const contentWidth =
    Math.min(width, theme.layout.maxContentWidth) - theme.layout.screenPadding * 2;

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
      explore: 0,
      review: 0,
      contentBatch: 0,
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
          <View
            style={[
              styles.sectionHeader,
              { marginBottom: theme.spacing.md, marginHorizontal: theme.spacing.xs },
            ]}
          >
            <View style={[styles.sectionTitle, { gap: theme.spacing.sm }]}>
              <AppText variant="title3">选择书源</AppText>
              <AppText variant="footnote" color="secondaryLabel">
                已选 {selectedSources.length} / 共 {sources.length}
              </AppText>
            </View>
          </View>

          {loading ? (
            <View style={[styles.loading, { paddingVertical: theme.spacing.xl }]}>
              <ActivityIndicator color={theme.colors.secondaryLabel} />
              <AppText variant="footnote" color="secondaryLabel">
                正在读取书源
              </AppText>
            </View>
          ) : null}
        </View>
      );
    }

    if (item.kind === 'source') {
      return (
        <View
          style={{
            backgroundColor: theme.colors.surface,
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
            paddingHorizontal: theme.layout.cardPadding,
            paddingVertical: theme.spacing.md,
            borderTopLeftRadius: item.isFirst ? theme.radius.card : 0,
            borderTopRightRadius: item.isFirst ? theme.radius.card : 0,
            borderBottomLeftRadius: item.isLast ? theme.radius.card : 0,
            borderBottomRightRadius: item.isLast ? theme.radius.card : 0,
          },
        ]}
      >
        <View style={styles.resultIcon}>
          {result.status === 'success' ? (
            <SymbolView name="checkmark.circle.fill" size={20} tintColor={theme.colors.accent} />
          ) : result.status === 'cancelled' ? (
            <SymbolView name="stop.circle.fill" size={18} tintColor={theme.colors.tertiaryLabel} />
          ) : (
            <SymbolView
              name="exclamationmark.triangle.fill"
              size={17}
              tintColor={result.status === 'empty' ? theme.colors.warning : theme.colors.danger}
            />
          )}
        </View>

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

        {!item.isLast ? (
          <View
            pointerEvents="none"
            style={[
              styles.divider,
              {
                left: theme.layout.cardPadding + RESULT_ICON_SLOT + 10,
                height: theme.layout.hairline,
                backgroundColor: theme.colors.separator,
              },
            ]}
          />
        ) : null}
      </View>
    );
  };

  const listHeader = (
    <View>
      <View style={[styles.headerRow, { paddingTop: theme.spacing.md }]}>
        <SourceGlassIconButton symbol="chevron.left" label="返回" onPress={goBack} />

        <BookshelfGlass style={[styles.selectionCapsule, { paddingHorizontal: theme.spacing.lg }]}>
          <Host matchContents colorScheme={theme.scheme}>
            <Button
              onPress={toggleSelectAll}
              modifiers={[
                buttonStyle('plain'),
                disabled(running || sources.length === 0),
                accessibilityLabel(allSelected ? '取消全选' : '全选'),
              ]}
            >
              <Text
                modifiers={[
                  font({ size: theme.typography.body.fontSize }),
                  foregroundStyle(
                    running || sources.length === 0
                      ? theme.colors.tertiaryLabel
                      : theme.colors.label,
                  ),
                ]}
              >
                {allSelected ? '取消全选' : '全选'}
              </Text>
            </Button>
          </Host>
        </BookshelfGlass>
      </View>

      <AppText variant="largeTitle" style={{ marginTop: theme.spacing.md }}>
        批量测源
      </AppText>

      <AppText
        variant="footnote"
        color="tertiaryLabel"
        style={{ marginTop: theme.spacing.sm, marginHorizontal: theme.spacing.xs }}
      >
        用同一个关键词依次测试选中的书源（关键词留空时使用各书源的测试关键词，缺省为「我的」），并发{' '}
        {concurrency}（可在「网络设置」调整）。
      </AppText>

      <Card style={{ marginTop: theme.spacing.lg, gap: theme.spacing.md }}>
        <BookstoreSearchField
          value={keyword}
          placeholder="输入用于测试的关键词（可留空）"
          onChangeText={setKeyword}
          accessibilityLabel="输入用于测试的关键词"
        />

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
            {DEPTH_DESCRIPTIONS[depth]}
          </AppText>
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
            {describeStepPassCounts(depth, stepPassCounts)}
          </AppText>

          <ProgressBar ratio={total === 0 ? 0 : done / total} />

          {!running && problemIds.length > 0 ? (
            <Host matchContents={{ vertical: true }} colorScheme={theme.scheme} style={styles.host}>
              <Button
                onPress={disableProblemSources}
                modifiers={[
                  buttonStyle('plain'),
                  accessibilityLabel(`停用失败或无结果的 ${problemIds.length} 个书源`),
                ]}
              >
                <HStack
                  spacing={theme.spacing.sm}
                  modifiers={[
                    padding({ horizontal: theme.spacing.lg }),
                    frame({ maxWidth: ITEM_MAX_WIDTH, minHeight: 46 }),
                    background(theme.colors.fill, shapes.capsule()),
                    contentShape(shapes.capsule()),
                  ]}
                >
                  <Image
                    systemName="poweroff"
                    color={theme.colors.accent}
                    modifiers={[font({ size: 17, weight: 'semibold' })]}
                  />
                  <Text
                    modifiers={[
                      font({ size: 17, weight: 'semibold' }),
                      foregroundStyle(theme.colors.label),
                    ]}
                  >
                    {`停用失败或无结果的 ${problemIds.length} 个书源`}
                  </Text>
                </HStack>
              </Button>
            </Host>
          ) : null}
        </Card>
      ) : null}

      {running && resultList.length === 0 ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.xl }]}>
          <ActivityIndicator color={theme.colors.secondaryLabel} />
          <AppText variant="footnote" color="secondaryLabel">
            {stopping ? '正在等待当前请求结束' : '正在请求第一个书源'}
          </AppText>
        </View>
      ) : null}

      {resultList.length > 0 ? (
        <View
          style={[
            styles.sectionHeader,
            {
              marginTop: theme.layout.sectionGap,
              marginBottom: theme.spacing.md,
              marginHorizontal: theme.spacing.xs,
            },
          ]}
        >
          <View style={[styles.sectionTitle, { gap: theme.spacing.sm }]}>
            <AppText variant="title3">测试结果</AppText>
            <AppText variant="footnote" color="secondaryLabel">
              {resultList.length} 条
            </AppText>
          </View>
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.background }]}>
      <Screen>
        <FlatList
          data={rows}
          keyExtractor={rowKey}
          renderItem={renderRow}
          ListHeaderComponent={listHeader}
          extraData={selectedIds}
          style={styles.list}
          contentContainerStyle={{
            paddingBottom: theme.spacing.huge + BATCH_TEST_TOOLBAR_HEIGHT + theme.spacing.sm,
          }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        />
      </Screen>

      <View
        pointerEvents="box-none"
        // 悬浮 Tab 栏盖在页面底部；底部安全区已包含它的高度，工具栏整体浮在它上方
        style={[styles.toolbarDock, { bottom: insets.bottom + theme.spacing.sm }]}
      >
        <View style={{ width: contentWidth }}>
          <BatchTestToolbar
            running={running}
            stopping={stopping}
            canStart={selectedSources.length > 0 && !running}
            onStart={() => {
              void start();
            }}
            onStop={stop}
          />
        </View>
      </View>
    </View>
  );
}

interface BatchTestToolbarProps {
  running: boolean;
  stopping: boolean;
  canStart: boolean;
  onStart: () => void;
  onStop: () => void;
}

/** 底部悬浮玻璃操作栏：未测试时为「开始测试」，测试中为「停止」 */
function BatchTestToolbar({ running, stopping, canStart, onStart, onStop }: BatchTestToolbarProps) {
  const theme = useAppTheme();
  const active = running ? !stopping : canStart;
  const tint = running
    ? stopping
      ? theme.colors.tertiaryLabel
      : theme.colors.danger
    : canStart
      ? theme.colors.accent
      : theme.colors.tertiaryLabel;
  const symbol: SystemImageName = running ? 'stop.fill' : 'play.fill';
  const title = running ? (stopping ? '正在停止' : '停止') : '开始测试';

  return (
    <BookshelfGlass style={styles.toolbar}>
      <Host matchContents={{ vertical: true }} colorScheme={theme.scheme} style={styles.host}>
        <Button
          onPress={running ? onStop : onStart}
          modifiers={[buttonStyle('plain'), disabled(!active), accessibilityLabel(title)]}
        >
          <HStack
            spacing={6}
            modifiers={[
              frame({ maxWidth: ITEM_MAX_WIDTH, minHeight: theme.layout.minTouchTarget }),
              contentShape(shapes.rectangle()),
            ]}
          >
            <Image
              systemName={symbol}
              color={tint}
              modifiers={[font({ size: 19, weight: 'semibold' })]}
            />
            <Text modifiers={[font({ size: 17, weight: 'semibold' }), foregroundStyle(tint)]}>
              {title}
            </Text>
          </HStack>
        </Button>
      </Host>
    </BookshelfGlass>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  list: {
    flex: 1,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  selectionCapsule: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 44,
    borderRadius: 22,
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
  resultIcon: {
    width: RESULT_ICON_SLOT,
    alignItems: 'center',
  },
  resultText: {
    flex: 1,
  },
  divider: {
    position: 'absolute',
    right: 0,
    bottom: 0,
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
  toolbar: {
    height: BATCH_TEST_TOOLBAR_HEIGHT,
    borderRadius: BATCH_TEST_TOOLBAR_HEIGHT / 2,
    justifyContent: 'center',
  },
  host: {
    alignSelf: 'stretch',
  },
});
