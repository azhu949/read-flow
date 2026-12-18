import { useFocusEffect, useLocalSearchParams, usePreventRemove, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { Spinner } from '@/components/ui/Spinner';
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { SourceEmptyState } from '@/features/source/components/SourceEmptyState';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import {
  applyBatchSwitchPlan,
  loadBatchSwitchPlan,
  type BatchSwitchPlan,
} from '@/services/sourceSwitch';
import { useAppStore } from '@/stores/appStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * 批量换源预览。
 *
 * 为选中的在线书逐本搜索同名同作者的候选，自动取排序第一条作为最佳候选；
 * 确认前不改动数据，确认后逐本换源并汇总成功与失败原因。
 */
export default function BatchSwitchSourceScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ bookIds?: string }>();
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);

  const bookIds = useMemo(
    () =>
      (typeof params.bookIds === 'string' ? params.bookIds : '')
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    [params.bookIds],
  );

  const [plan, setPlan] = useState<BatchSwitchPlan | null>(null);
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [reloadToken, setReloadToken] = useState(0);
  const [applying, setApplying] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [applyProgress, setApplyProgress] = useState({ done: 0, total: 0 });
  const mountedRef = useRef(true);
  const focusedRef = useRef(true);
  const cancelApplyRef = useRef(false);

  const leaveNow = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/bookshelf');
  }, [router]);

  const disablePrevention = usePreventRemove(applying, ({ repeat }) => {
    Alert.alert('批量换源进行中', '返回会中断后续书籍的换源，当前正在处理的书籍会继续完成。', [
      { text: '继续等待', style: 'cancel' },
      {
        text: '停止并返回',
        style: 'destructive',
        onPress: () => {
          cancelApplyRef.current = true;
          setApplying(false);
          repeat();
        },
      },
    ]);
  });

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      cancelApplyRef.current = true;
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;

      return () => {
        focusedRef.current = false;
      };
    }, []),
  );

  useEffect(() => {
    if (bootstrapStatus !== 'ready' || bookIds.length === 0) {
      return;
    }

    let active = true;

    loadBatchSwitchPlan(bookIds, {
      onProgress: (done, total) => {
        if (active) {
          setProgress({ done, total });
        }
      },
      shouldCancel: () => !active,
    })
      .then((nextPlan) => {
        if (!active) {
          return;
        }

        setPlan(nextPlan);
        setError(null);
        setStatus('success');
      })
      .catch((loadError: unknown) => {
        if (!active) {
          return;
        }

        setPlan(null);
        setError(getErrorMessage(loadError));
        setStatus('error');
      });

    return () => {
      active = false;
    };
  }, [bootstrapStatus, bookIds, reloadToken]);

  const goBack = () => {
    if (!applying) {
      leaveNow();
      return;
    }

    Alert.alert('批量换源进行中', '返回会中断后续书籍的换源，当前正在处理的书籍会继续完成。', [
      { text: '继续等待', style: 'cancel' },
      {
        text: '停止并返回',
        style: 'destructive',
        onPress: () => {
          cancelApplyRef.current = true;
          setApplying(false);
          disablePrevention();
          leaveNow();
        },
      },
    ]);
  };

  const retry = () => {
    setStatus('loading');
    setProgress({ done: 0, total: 0 });
    setReloadToken((token) => token + 1);
  };

  const submitApply = async () => {
    if (!plan || applying || plan.readyCount === 0) {
      return;
    }

    cancelApplyRef.current = false;
    setStopping(false);
    setApplying(true);
    setApplyProgress({ done: 0, total: plan.readyCount });

    try {
      const result = await applyBatchSwitchPlan(plan, {
        onProgress: (done, total) => {
          if (mountedRef.current) {
            setApplyProgress({ done, total });
          }
        },
        shouldCancel: () => cancelApplyRef.current || !mountedRef.current,
      });

      if (!mountedRef.current || !focusedRef.current) {
        return;
      }

      const lines = [
        result.cancelled
          ? `已处理 ${result.items.length} / ${result.total} 本：成功换源 ${result.succeeded} 本，失败 ${result.failed} 本，未处理 ${result.remaining} 本。`
          : `成功换源 ${result.succeeded} 本，失败 ${result.failed} 本。`,
      ];
      const failures = result.items.filter((item) => !item.ok).slice(0, 5);

      for (const failure of failures) {
        lines.push(`《${failure.title}》：${failure.message}`);
      }

      if (result.failed > failures.length) {
        lines.push(`另有 ${result.failed - failures.length} 本失败。`);
      }

      Alert.alert(result.cancelled ? '批量换源已停止' : '批量换源完成', lines.join('\n'), [
        {
          text: '好',
          onPress: () => {
            disablePrevention();
            leaveNow();
          },
        },
      ]);
    } catch (applyError) {
      if (mountedRef.current && focusedRef.current) {
        Alert.alert('批量换源失败', getErrorMessage(applyError));
      }
    } finally {
      if (mountedRef.current) {
        setApplying(false);
        setStopping(false);
      }
    }
  };

  const handleApply = () => {
    if (!plan || applying || plan.readyCount === 0) {
      return;
    }

    Alert.alert(
      '确认批量换源',
      `将对 ${plan.readyCount} 本在线书执行换源：目录会替换为最佳候选书源版本，已缓存正文会被清除，阅读进度与书签按章节序号迁移。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '开始换源',
          onPress: () => {
            void submitApply();
          },
        },
      ],
    );
  };

  const handleStopApply = () => {
    if (!applying || stopping) {
      return;
    }

    cancelApplyRef.current = true;
    setStopping(true);
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <SourceNavButton symbol="chevron.left" label="返回" onPress={goBack} />
        <AppText variant="headline">批量换源</AppText>
        <View style={styles.headerSpacer} />
      </View>

      {bookIds.length === 0 ? (
        <SourceEmptyState
          symbol="exclamationmark.triangle"
          title="缺少书籍参数"
          description="请从书架批量管理进入"
        />
      ) : status === 'error' ? (
        <SourceEmptyState
          symbol="exclamationmark.triangle"
          title="搜索可换书源失败"
          description={error ?? '请稍后重试'}
          actionLabel="重试"
          onAction={retry}
        />
      ) : !plan || (status === 'loading' && !applying) ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <Spinner />
          <AppText variant="footnote" color="secondaryLabel">
            {progress.total > 0
              ? `正在搜索第 ${Math.min(progress.done + 1, progress.total)} / ${progress.total} 本的最佳候选`
              : '正在准备搜索书源'}
          </AppText>
        </View>
      ) : (
        <>
          <Card style={{ marginTop: theme.spacing.md }}>
            <AppText variant="subheadline">
              可换源 {plan.readyCount} 本 · 跳过 {plan.skippedCount} 本
            </AppText>
            <AppText
              variant="caption1"
              color="secondaryLabel"
              style={{ marginTop: theme.spacing.xs }}
            >
              每本自动采用按书名、作者与最新章节匹配度排序的第一条候选。确认后逐本替换目录并迁移阅读进度与书签，已缓存正文会被清除。
            </AppText>
          </Card>

          {plan.items.length === 0 ? (
            <SourceEmptyState
              symbol="magnifyingglass"
              title="没有可处理的书籍"
              description="请返回书架重新选择"
            />
          ) : (
            <Card padded={false} style={{ marginTop: theme.spacing.lg }}>
              {plan.items.map((item, index) => {
                const last = index === plan.items.length - 1;
                const ready = item.status === 'ready' && item.candidate !== null;
                const candidate = item.candidate;

                return (
                  <View
                    key={item.bookId}
                    style={[
                      styles.itemRow,
                      {
                        paddingVertical: theme.spacing.md,
                        paddingHorizontal: theme.layout.cardPadding,
                        borderBottomWidth: last ? 0 : theme.layout.hairline,
                        borderBottomColor: theme.colors.separator,
                      },
                    ]}
                  >
                    <AppText variant="body" numberOfLines={1}>
                      {item.title}
                    </AppText>

                    <AppText variant="caption1" color="secondaryLabel" numberOfLines={1}>
                      {item.author ?? '未知作者'}
                    </AppText>

                    {ready && candidate ? (
                      <>
                        <AppText
                          variant="footnote"
                          color="accent"
                          numberOfLines={2}
                          style={{ marginTop: theme.spacing.xs }}
                        >
                          {item.currentSourceName ?? '未知书源'} → {candidate.sourceName}
                          {candidate.channel ? `（${candidate.channel}）` : ''}
                        </AppText>
                        <AppText
                          variant="caption1"
                          color="tertiaryLabel"
                          numberOfLines={2}
                          style={{ marginTop: 2 }}
                        >
                          {[
                            candidate.latestChapter ? `最新：${candidate.latestChapter}` : '',
                            item.candidateCount > 1 ? `共 ${item.candidateCount} 个候选` : '',
                          ]
                            .filter((value) => value.length > 0)
                            .join(' · ')}
                        </AppText>
                      </>
                    ) : (
                      <AppText
                        variant="caption1"
                        color={item.status === 'failed' ? 'danger' : 'warning'}
                        style={{ marginTop: theme.spacing.xs }}
                      >
                        {item.status === 'skipped'
                          ? '跳过：仅在线书籍支持换源'
                          : (item.reason ?? '无法换源')}
                      </AppText>
                    )}
                  </View>
                );
              })}
            </Card>
          )}

          <View style={{ marginTop: theme.spacing.xl }}>
            <SourceActionButton
              label={
                applying
                  ? `正在换源 ${Math.min(applyProgress.done + 1, Math.max(applyProgress.total, 1))}/${applyProgress.total}`
                  : `批量换源（${plan.readyCount} 本）`
              }
              symbol="arrow.clockwise"
              busy={applying}
              onPress={handleApply}
              disabled={plan.readyCount === 0}
              fullWidth
            />
            {applying ? (
              <View style={{ marginTop: theme.spacing.sm }}>
                <SourceActionButton
                  label={stopping ? '正在停止，等待当前书籍完成' : '停止换源'}
                  variant="secondary"
                  busy={stopping}
                  onPress={handleStopApply}
                  fullWidth
                />
              </View>
            ) : null}
          </View>
        </>
      )}
    </Screen>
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
  itemRow: {
    gap: 2,
  },
});
