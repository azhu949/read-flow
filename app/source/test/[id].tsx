import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { SegmentedControl, type SegmentOption } from '@/components/ui/SegmentedControl';
import { hasRuleBookUrl, type SourceSearchBook } from '@/engine/source/legadoSearch';
import { BookstoreSearchField } from '@/features/bookstore/components/BookstoreSearchField';
import {
  SourceDebugExchangeCard,
  SourceDebugStepList,
} from '@/features/source/components/SourceDebugPanels';
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import {
  SOURCE_DEBUG_RESPONSE_LIMIT,
  debugSource,
  describeSourceProbeProgress,
  type SourceDebugDepth,
  type SourceDebugProbe,
  type SourceDebugResult,
} from '@/services/sourceDebug';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const MAX_VISIBLE_RESULTS = 50;

const DEPTH_OPTIONS: readonly SegmentOption<SourceDebugDepth>[] = [
  { value: 'search', label: '仅搜索' },
  { value: 'catalog', label: '含目录' },
  { value: 'content', label: '含正文' },
  { value: 'explore', label: '发现' },
  { value: 'review', label: '段评' },
  { value: 'contentBatch', label: '批量正文' },
];

const PROBE_LABELS: Record<SourceDebugProbe['key'], string> = {
  explore: '发现',
  review: '段评',
  contentBatch: '批量正文',
};

const PROBE_STATUS_LABELS: Record<SourceDebugProbe['status'], string> = {
  success: '可用',
  empty: '无数据',
  failed: '失败',
  skipped: '未配置',
};

function probeStatusColor(
  status: SourceDebugProbe['status'],
): 'success' | 'warning' | 'danger' | 'tertiaryLabel' {
  if (status === 'failed') {
    return 'danger';
  }

  if (status === 'empty') {
    return 'warning';
  }

  if (status === 'skipped') {
    return 'tertiaryLabel';
  }

  return 'success';
}

/** 探测明细行：条数在前，后接分类 / 章节说明或失败原因 */
function describeProbeDetail(probe: SourceDebugProbe): string {
  const message = probe.message ?? '没有说明';

  return probe.count > 0 ? `${probe.count} 条 · ${message}` : message;
}

function resultStatusMeta(result: SourceDebugResult): {
  title: string;
  color: 'success' | 'warning' | 'danger';
} {
  if (result.status === 'failed') {
    return { title: '调试失败', color: 'danger' };
  }

  if (result.status === 'empty') {
    return { title: '未得到完整结果', color: 'warning' };
  }

  return { title: '调试通过', color: 'success' };
}

function describeResultSummary(result: SourceDebugResult): string {
  const parts = [`搜索 ${result.total} 条`];

  if (
    result.depth === 'catalog' ||
    result.depth === 'content' ||
    result.depth === 'review' ||
    result.depth === 'contentBatch'
  ) {
    parts.push(`目录 ${result.chapterCount} 章`);
  }

  if (result.depth === 'content') {
    parts.push(`正文 ${result.contentLength} 字`);
  }

  // 可选能力探测不计入调试结论，只在摘要末尾补充状态
  result.probes.forEach((probe) => {
    parts.push(describeSourceProbeProgress(probe));
  });

  return parts.join(' · ');
}

/**
 * 书源调试。
 *
 * 按书源配置执行搜索，可选继续抓取详情、目录与首个章节正文，或探测发现分类、首章段评与批量正文规则；
 * 记录每次请求的请求头/请求体与响应体，并逐步展示规则字段的提取结果，
 * 便于定位搜索地址、请求头或某条规则的问题。不会保存任何书籍。
 */
export default function SourceTestScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const sourceId = typeof params.id === 'string' ? params.id : '';

  const [keyword, setKeyword] = useState('');
  const [depth, setDepth] = useState<SourceDebugDepth>('search');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SourceDebugResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  };

  const openPreview = useCallback(
    (book: SourceSearchBook) => {
      if (!hasRuleBookUrl(book)) {
        return;
      }

      router.push({
        pathname: '/source/preview',
        params: { sourceId, bookUrl: book.bookUrl, title: book.name, bookType: book.type },
      });
    },
    [router, sourceId],
  );

  const run = useCallback(async () => {
    const value = keyword.trim();

    if (running || !sourceId) {
      return;
    }

    setRunning(true);
    setError(null);

    try {
      const data = await debugSource(sourceId, value, { depth });
      setResult(data);
    } catch (runError) {
      setResult(null);
      setError(getErrorMessage(runError));
    } finally {
      setRunning(false);
    }
  }, [depth, keyword, running, sourceId]);

  const visibleBooks = result?.books.slice(0, MAX_VISIBLE_RESULTS) ?? [];
  const statusMeta = result ? resultStatusMeta(result) : null;

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <SourceNavButton symbol="chevron.left" label="返回" onPress={goBack} />
        <AppText variant="headline">书源调试</AppText>
        <View style={styles.headerSpacer} />
      </View>

      <Card style={{ marginTop: theme.spacing.lg }}>
        <BookstoreSearchField
          value={keyword}
          placeholder="输入书名或作者（留空用书源测试关键词）"
          onChangeText={setKeyword}
          onSubmit={() => {
            void run();
          }}
        />

        <View style={{ marginTop: theme.spacing.md }}>
          <SegmentedControl
            options={DEPTH_OPTIONS}
            value={depth}
            onChange={(next) => {
              if (!running) {
                setDepth(next);
              }
            }}
          />
        </View>

        <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.sm }}>
          仅搜索只请求搜索页；含目录会继续抓取详情与目录；含正文再抓首章正文。发现、段评与批量正文是可选能力探测：搜索（段评与批量正文还需目录）之后读取发现分类第
          1
          页、首章段评，或取目录前两章执行一次批量正文规则；没有配置或请求失败只记录在探测结果里，不改变调试结论。本页保留每次请求的请求头、响应体与规则步骤，不会保存任何书籍。
        </AppText>

        <View style={{ marginTop: theme.spacing.md }}>
          <SourceActionButton
            label={running ? '正在调试' : '开始调试'}
            symbol="magnifyingglass"
            busy={running}
            fullWidth
            onPress={() => {
              void run();
            }}
            disabled={running || !sourceId}
          />
        </View>
      </Card>

      {running ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.xxl }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            正在请求书源
          </AppText>
        </View>
      ) : null}

      {error ? (
        <Card style={{ marginTop: theme.spacing.lg }}>
          <AppText variant="subheadline" color="danger">
            调试失败
          </AppText>

          <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: 6 }}>
            {error}
          </AppText>

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.sm }}>
            请检查搜索地址、请求头与搜索规则配置。
          </AppText>
        </Card>
      ) : null}

      {result && statusMeta ? (
        <>
          <View style={{ marginTop: theme.layout.sectionGap }}>
            <View style={styles.sectionHeader}>
              <AppText variant="headline">调试结果</AppText>
              <AppText variant="caption1" color="secondaryLabel">
                总耗时 {result.elapsedMs} ms
              </AppText>
            </View>

            <Card style={{ marginTop: theme.spacing.md }}>
              <AppText variant="subheadline" color={statusMeta.color}>
                {statusMeta.title}
              </AppText>

              <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: 4 }}>
                {describeResultSummary(result)}
              </AppText>

              {result.error ? (
                <AppText variant="footnote" color="danger" style={{ marginTop: 6 }}>
                  {result.error}
                </AppText>
              ) : null}

              {result.status === 'success' ? (
                <AppText
                  variant="caption1"
                  color="tertiaryLabel"
                  style={{ marginTop: theme.spacing.sm }}
                >
                  响应时间按搜索阶段耗时记录
                </AppText>
              ) : result.status === 'failed' ? (
                <AppText
                  variant="caption1"
                  color="tertiaryLabel"
                  style={{ marginTop: theme.spacing.sm }}
                >
                  已把错误信息写回书源注释
                </AppText>
              ) : null}
            </Card>
          </View>

          {result.probes.length > 0 ? (
            <View style={{ marginTop: theme.layout.sectionGap }}>
              <View style={styles.sectionHeader}>
                <AppText variant="headline">可选能力探测</AppText>
                <AppText variant="caption1" color="tertiaryLabel">
                  {result.probes.length} 步
                </AppText>
              </View>

              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.xs }}
              >
                发现、段评与批量正文是可选能力：没有配置、没有数据或请求失败都只在这里记录，不改变调试结论，也不会写回书源注释；探测过程发起的请求不计入「请求与响应」列表。
              </AppText>

              <Card padded={false} style={{ marginTop: theme.spacing.md }}>
                {result.probes.map((probe, index) => (
                  <View
                    key={probe.key}
                    style={{
                      paddingVertical: theme.spacing.md,
                      paddingHorizontal: theme.layout.cardPadding,
                      borderBottomWidth:
                        index === result.probes.length - 1 ? 0 : theme.layout.hairline,
                      borderBottomColor: theme.colors.separator,
                    }}
                  >
                    <View style={styles.sectionHeader}>
                      <AppText variant="footnote" style={{ flex: 1 }}>
                        {PROBE_LABELS[probe.key]}
                      </AppText>

                      <AppText variant="caption1" color={probeStatusColor(probe.status)}>
                        {PROBE_STATUS_LABELS[probe.status]} · {probe.elapsedMs} ms
                      </AppText>
                    </View>

                    <AppText
                      variant="caption1"
                      color="secondaryLabel"
                      selectable
                      style={{ marginTop: 4 }}
                    >
                      {describeProbeDetail(probe)}
                    </AppText>
                  </View>
                ))}
              </Card>
            </View>
          ) : null}

          {result.exchanges.length > 0 ? (
            <View style={{ marginTop: theme.layout.sectionGap }}>
              <View style={styles.sectionHeader}>
                <AppText variant="headline">请求与响应</AppText>
                <AppText variant="caption1" color="tertiaryLabel">
                  {result.exchanges.length} 次
                </AppText>
              </View>

              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.xs }}
              >
                请求头、请求体与 JSON 响应体里的敏感字段已脱敏；响应最多显示前{' '}
                {SOURCE_DEBUG_RESPONSE_LIMIT} 个字符。
              </AppText>

              {result.exchanges.map((exchange, index) => (
                <SourceDebugExchangeCard
                  key={`${result.elapsedMs}-${exchange.stage}-${index}`}
                  exchange={exchange}
                  initiallyExpanded={index === 0}
                />
              ))}
            </View>
          ) : null}

          {result.steps.length > 0 ? (
            <View style={{ marginTop: theme.layout.sectionGap }}>
              <View style={styles.sectionHeader}>
                <AppText variant="headline">规则步骤</AppText>
                <AppText variant="caption1" color="tertiaryLabel">
                  {result.steps.length} 步
                </AppText>
              </View>

              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.xs }}
              >
                按执行顺序列出每个字段的规则与输出；列表类阶段只记录前两条条目的字段结果。
              </AppText>

              <SourceDebugStepList steps={result.steps} />
            </View>
          ) : null}

          {result.total > 0 ? (
            <View style={{ marginTop: theme.layout.sectionGap }}>
              <View style={styles.sectionHeader}>
                <AppText variant="headline">搜索结果</AppText>
                <AppText variant="caption1" color="secondaryLabel">
                  {result.total} 条
                </AppText>
              </View>

              <AppText
                variant="caption1"
                color="tertiaryLabel"
                numberOfLines={1}
                style={{ marginTop: theme.spacing.xs }}
              >
                {result.searchRequestUrl}
              </AppText>

              <Card padded={false} style={{ marginTop: theme.spacing.md }}>
                {visibleBooks.map((book, index) => (
                  <TestResultRow
                    key={`${book.name}-${index}`}
                    book={book}
                    showDivider={index < visibleBooks.length - 1}
                    onPress={hasRuleBookUrl(book) ? () => openPreview(book) : undefined}
                  />
                ))}
              </Card>

              {result.total > MAX_VISIBLE_RESULTS ? (
                <AppText
                  variant="caption1"
                  color="tertiaryLabel"
                  style={{ marginTop: theme.spacing.sm, textAlign: 'center' }}
                >
                  仅展示前 {MAX_VISIBLE_RESULTS} 条
                </AppText>
              ) : null}
            </View>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}

function TestResultRow({
  book,
  showDivider,
  onPress,
}: {
  book: SourceSearchBook;
  showDivider: boolean;
  onPress?: () => void;
}) {
  const theme = useAppTheme();
  const meta =
    [book.author, book.kind, book.latestChapter, book.updateTime ? `更新 ${book.updateTime}` : null]
      .filter((value) => Boolean(value))
      .join(' · ') || '无附加信息';

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={onPress ? `预览 ${book.name}` : undefined}
      style={({ pressed }) => [
        styles.resultRow,
        {
          paddingHorizontal: theme.layout.cardPadding,
          paddingVertical: theme.spacing.md,
          borderBottomWidth: showDivider ? theme.layout.hairline : 0,
          borderBottomColor: theme.colors.separator,
          opacity: pressed ? 0.6 : 1,
        },
      ]}
    >
      <View style={styles.resultText}>
        <AppText variant="body" numberOfLines={2}>
          {book.name}
        </AppText>

        <AppText
          variant="caption1"
          color="secondaryLabel"
          numberOfLines={1}
          style={{ marginTop: 2 }}
        >
          {meta}
        </AppText>
      </View>

      {book.wordCount ? (
        <AppText variant="caption1" color="tertiaryLabel">
          {book.wordCount}
        </AppText>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerSpacer: {
    width: 44,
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
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  resultText: {
    flex: 1,
  },
});
