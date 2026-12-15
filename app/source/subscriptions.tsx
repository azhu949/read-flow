import { useFocusEffect, useRouter } from 'expo-router';
import { ChevronLeft, CloudDownload, Plus, RefreshCw, Square, Trash, X } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Pressable, StyleSheet, Switch, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { confirmInsecureSourceUrl } from '@/features/source/insecureUrlConfirm';
import {
  SOURCE_SUBSCRIPTION_LIMIT,
  createSourceSubscription,
  describeSubscriptionTime,
  loadSourceSubscriptions,
  refreshAllSourceSubscriptions,
  refreshSourceSubscription,
  removeSourceSubscription,
  setSourceSubscriptionEnabled,
  type SourceSubscription,
  type SubscriptionRefreshOutcome,
} from '@/services/sourceSubscriptions';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * 书源订阅。
 *
 * 一条订阅就是一个远程书源 JSON 地址；更新时下载整份规则，
 * 按书源地址增量写入，已存在的书源保留本地 id 与手动启停状态。
 */
export default function SourceSubscriptionsScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [subscriptions, setSubscriptions] = useState<SourceSubscription[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [draftUrl, setDraftUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const submittingRef = useRef(false);
  const refreshControllerRef = useRef<AbortController | null>(null);
  const addRefreshControllerRef = useRef<AbortController | null>(null);
  const focusedRef = useRef(true);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    try {
      setSubscriptions(await loadSourceSubscriptions());
      setLoadError(null);
    } catch (error) {
      setLoadError(getErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, []);

  const retryLoad = () => {
    setLoading(true);
    setLoadError(null);
    void load();
  };

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      refreshControllerRef.current?.abort();
      addRefreshControllerRef.current?.abort();
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      void load();

      return () => {
        // 离开页面时中止在途更新，避免后台继续写库并在其它页面弹窗
        focusedRef.current = false;
        refreshControllerRef.current?.abort();
        addRefreshControllerRef.current?.abort();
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

  const refreshOne = async (subscription: SourceSubscription) => {
    if (busyId || refreshingAll) {
      return;
    }

    const controller = new AbortController();
    refreshControllerRef.current = controller;
    setBusyId(subscription.id);

    try {
      const outcome = await refreshSourceSubscription(subscription.id, controller.signal);

      if (!mountedRef.current) {
        return;
      }

      if (outcome.cancelled || controller.signal.aborted) {
        return;
      }

      if (!focusedRef.current) {
        return;
      }

      await load();

      if (!mountedRef.current || !focusedRef.current) {
        return;
      }

      if (!outcome.success) {
        Alert.alert('更新失败', outcome.message);
      }
    } catch (error) {
      if (mountedRef.current && focusedRef.current && !controller.signal.aborted) {
        Alert.alert('更新失败', getErrorMessage(error));
      }
    } finally {
      if (refreshControllerRef.current === controller) {
        refreshControllerRef.current = null;

        if (mountedRef.current) {
          setBusyId(null);
        }
      }
    }
  };

  const stopRefreshAll = () => {
    if (!refreshingAll || stopping) {
      return;
    }

    setStopping(true);
    refreshControllerRef.current?.abort();
  };

  const refreshAll = async () => {
    if (refreshingAll || busyId) {
      return;
    }

    const targets = subscriptions.filter((item) => item.enabled);

    if (targets.length === 0) {
      Alert.alert('没有启用的订阅', '先启用至少一条订阅，或新增一个书源地址。');
      return;
    }

    const controller = new AbortController();
    refreshControllerRef.current = controller;
    setRefreshingAll(true);
    setStopping(false);
    setProgress(`0 / ${targets.length}`);

    try {
      const result = await refreshAllSourceSubscriptions({
        signal: controller.signal,
        onProgress: (_subscription, done, total) => {
          if (!mountedRef.current || !focusedRef.current) {
            return;
          }

          setProgress(`${done} / ${total}`);
        },
      });

      if (!mountedRef.current || !focusedRef.current) {
        return;
      }

      await load();

      if (!mountedRef.current || !focusedRef.current) {
        return;
      }

      const failed = result.outcomes.filter((outcome) => !outcome.success).length;

      if (result.stopped) {
        const skipped = Math.max(0, result.total - result.completed - result.cancelled);

        Alert.alert(
          '已停止更新',
          `已完成 ${result.completed} / ${result.total}（成功 ${result.completed - failed} 个 · 失败 ${failed} 个），未完成 ${skipped + result.cancelled} 个`,
        );
      } else {
        Alert.alert(
          '更新完成',
          failed > 0
            ? `${result.outcomes.length - failed} 个成功 · ${failed} 个失败`
            : `${result.outcomes.length} 个订阅已更新`,
        );
      }
    } catch (error) {
      if (mountedRef.current && focusedRef.current && !controller.signal.aborted) {
        Alert.alert('更新失败', getErrorMessage(error));
      }
    } finally {
      if (refreshControllerRef.current === controller) {
        refreshControllerRef.current = null;

        if (mountedRef.current) {
          setRefreshingAll(false);
          setStopping(false);
          setProgress(null);
        }
      }
    }
  };

  const toggleEnabled = async (subscription: SourceSubscription, enabled: boolean) => {
    try {
      await setSourceSubscriptionEnabled(subscription.id, enabled);
      setSubscriptions((previous) =>
        previous.map((item) => (item.id === subscription.id ? { ...item, enabled } : item)),
      );
    } catch (error) {
      Alert.alert('更新失败', getErrorMessage(error));
    }
  };

  const handleDelete = (subscription: SourceSubscription) => {
    Alert.alert('删除订阅', `确定删除「${subscription.name}」？已导入的书源会保留。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await removeSourceSubscription(subscription.id);
              await load();
            } catch (error) {
              Alert.alert('删除失败', getErrorMessage(error));
            }
          })();
        },
      },
    ]);
  };

  const closeAdd = () => {
    if (saving) {
      return;
    }

    setAddOpen(false);
    setDraftName('');
    setDraftUrl('');
  };

  const handleCreate = async () => {
    if (submittingRef.current || saving) {
      return;
    }

    if (busyId || refreshingAll) {
      Alert.alert('正在更新订阅', '请等待当前更新完成后再添加新订阅。');
      return;
    }

    const name = draftName;
    const targetUrl = draftUrl;
    submittingRef.current = true;

    try {
      // 明文 http 的地址会在下载后长期自动更新，添加前先让用户确认这一次
      if (!(await confirmInsecureSourceUrl(targetUrl))) {
        return;
      }

      setSaving(true);

      let created: SourceSubscription;

      try {
        created = await createSourceSubscription({ name, url: targetUrl });
      } finally {
        // 创建步骤结束即释放，后续刷新不阻塞再次添加
        submittingRef.current = false;
      }

      if (mountedRef.current) {
        setAddOpen(false);
        setDraftName('');
        setDraftUrl('');
        setSaving(false);
        setBusyId(created.id);
      }

      // 订阅已经写入，后续读取或刷新失败不能再提示「添加失败」
      try {
        await load();

        if (!mountedRef.current || !focusedRef.current) {
          return;
        }

        const controller = new AbortController();
        addRefreshControllerRef.current = controller;

        let outcome: SubscriptionRefreshOutcome;

        try {
          outcome = await refreshSourceSubscription(created.id, controller.signal);
        } finally {
          if (addRefreshControllerRef.current === controller) {
            addRefreshControllerRef.current = null;

            if (mountedRef.current) {
              setBusyId(null);
            }
          }
        }

        if (!mountedRef.current || !focusedRef.current) {
          return;
        }

        if (outcome.cancelled || controller.signal.aborted) {
          return;
        }

        await load();

        if (!mountedRef.current || !focusedRef.current) {
          return;
        }

        if (!outcome.success) {
          Alert.alert('订阅已添加，但更新失败', outcome.message);
        } else {
          Alert.alert('订阅已添加', outcome.message);
        }
      } catch (error) {
        if (mountedRef.current && focusedRef.current) {
          Alert.alert('订阅已添加，但读取失败', getErrorMessage(error));
        }
      } finally {
        if (mountedRef.current) {
          setBusyId(null);
        }
      }
    } catch (error) {
      if (mountedRef.current && focusedRef.current) {
        Alert.alert('添加失败', getErrorMessage(error));
      }
    } finally {
      submittingRef.current = false;

      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>

        <AppText variant="headline">书源订阅</AppText>

        <View style={[styles.headerSide, styles.headerActions]}>
          {loadError ? null : (
            <>
              <IconButton
                icon={RefreshCw}
                label="更新全部订阅"
                onPress={() => {
                  void refreshAll();
                }}
                active={refreshingAll}
              />
              <IconButton icon={Plus} label="新增订阅" onPress={() => setAddOpen(true)} />
            </>
          )}
        </View>
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
        订阅地址指向 Legado 书源 JSON。更新时按书源地址增量写入，保留本地 id 与手动启停； 最多{' '}
        {SOURCE_SUBSCRIPTION_LIMIT} 条订阅。建议使用 https 地址，明文 http 添加时需要二次确认。
      </AppText>

      {refreshingAll || progress ? (
        <View style={[styles.progressRow, { marginTop: theme.spacing.md }]}>
          {refreshingAll ? <ActivityIndicator size="small" color={theme.colors.accent} /> : null}
          <AppText variant="footnote" color="secondaryLabel" style={{ flex: 1 }}>
            {refreshingAll ? `正在更新 ${progress ?? ''}` : (progress ?? '')}
          </AppText>
          {refreshingAll ? (
            <AppButton
              label={stopping ? '正在停止' : '停止'}
              icon={Square}
              variant="secondary"
              disabled={stopping}
              onPress={stopRefreshAll}
            />
          ) : null}
        </View>
      ) : null}

      {loading ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            正在读取订阅
          </AppText>
        </View>
      ) : loadError ? (
        <EmptyState
          icon={CloudDownload}
          title="读取订阅失败"
          description={loadError}
          actionLabel="重试"
          onActionPress={retryLoad}
        />
      ) : subscriptions.length === 0 ? (
        <EmptyState
          icon={CloudDownload}
          title="还没有书源订阅"
          description="添加一个书源 JSON 地址，之后可以一键把远程更新同步到本地"
          actionLabel="新增订阅"
          onActionPress={() => setAddOpen(true)}
        />
      ) : (
        <Card padded={false} style={{ marginTop: theme.spacing.lg }}>
          {subscriptions.map((subscription, index) => {
            const busy = busyId === subscription.id;

            return (
              <View
                key={subscription.id}
                style={[
                  styles.row,
                  {
                    paddingHorizontal: theme.layout.cardPadding,
                    paddingVertical: theme.spacing.md,
                    borderBottomWidth: index < subscriptions.length - 1 ? theme.layout.hairline : 0,
                    borderBottomColor: theme.colors.separator,
                  },
                ]}
              >
                <Pressable
                  onPress={() => {
                    void refreshOne(subscription);
                  }}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={`更新订阅 ${subscription.name}`}
                  style={styles.rowMain}
                >
                  <AppText
                    variant="body"
                    numberOfLines={1}
                    color={subscription.enabled ? 'label' : 'tertiaryLabel'}
                  >
                    {subscription.name}
                  </AppText>

                  <AppText
                    variant="caption1"
                    color="tertiaryLabel"
                    numberOfLines={1}
                    style={{ marginTop: 2 }}
                  >
                    {subscription.url}
                  </AppText>

                  <AppText
                    variant="caption1"
                    color={subscription.lastFailed ? 'danger' : 'secondaryLabel'}
                    numberOfLines={2}
                    style={{ marginTop: 2 }}
                  >
                    {busy
                      ? '正在更新'
                      : `${describeSubscriptionTime(subscription)}${
                          subscription.lastMessage ? ` · ${subscription.lastMessage}` : ''
                        }`}
                  </AppText>
                </Pressable>

                <Switch
                  value={subscription.enabled}
                  onValueChange={(enabled) => {
                    void toggleEnabled(subscription, enabled);
                  }}
                  trackColor={{ false: theme.colors.fill, true: theme.colors.accent }}
                  ios_backgroundColor={theme.colors.fill}
                  accessibilityLabel={`${subscription.name} 启用开关`}
                />

                <Pressable
                  onPress={() => handleDelete(subscription)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={`删除订阅 ${subscription.name}`}
                >
                  <Trash size={18} color={theme.colors.tertiaryLabel} strokeWidth={2} />
                </Pressable>
              </View>
            );
          })}
        </Card>
      )}

      {loadError ? null : (
        <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
          点击订阅条目可立即更新；更新只会增删书源条目，不会删除书架里的书。
        </AppText>
      )}

      <Modal
        transparent
        animationType="slide"
        visible={addOpen}
        statusBarTranslucent
        onRequestClose={closeAdd}
      >
        <View style={[styles.overlay, { backgroundColor: theme.colors.overlay }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={closeAdd} accessibilityLabel="关闭" />

          <View
            style={[
              styles.sheet,
              {
                backgroundColor: theme.colors.surface,
                borderTopColor: theme.colors.separator,
                paddingBottom: insets.bottom + theme.spacing.lg,
                borderTopLeftRadius: theme.radius.xl,
                borderTopRightRadius: theme.radius.xl,
              },
            ]}
          >
            <View style={[styles.sheetHeader, { borderBottomColor: theme.colors.separator }]}>
              <AppText variant="headline">新增订阅</AppText>

              <Pressable onPress={closeAdd} hitSlop={10} accessibilityLabel="关闭">
                <X size={20} color={theme.colors.label} strokeWidth={2} />
              </Pressable>
            </View>

            <View style={{ gap: theme.spacing.lg, paddingTop: theme.spacing.lg }}>
              <FormField
                label="订阅名称"
                value={draftName}
                onChangeText={setDraftName}
                placeholder="可留空，默认用地址里的域名"
              />

              <FormField
                label="书源地址"
                value={draftUrl}
                onChangeText={setDraftUrl}
                placeholder="https://example.com/bookSource.json"
                keyboardType="url"
                autoCapitalize="none"
                hint="添加后会立即更新一次，并在列表里记录结果"
              />

              <AppButton
                label={saving ? '正在添加' : '添加并更新'}
                onPress={() => {
                  void handleCreate();
                }}
                disabled={saving || draftUrl.trim().length === 0}
                fullWidth
              />
            </View>
          </View>
        </View>
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerSide: {
    width: 88,
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerActions: {
    justifyContent: 'flex-end',
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  rowMain: {
    flex: 1,
  },
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '90%',
    paddingHorizontal: 20,
    paddingTop: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
