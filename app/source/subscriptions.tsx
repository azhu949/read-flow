import { BottomSheet, RNHostView } from '@expo/ui';
import { Button, HStack, Host, Image } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  font,
  frame,
  interactiveDismissDisabled,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { FormField } from '@/components/ui/FormField';
import { Screen } from '@/components/ui/Screen';
import { BookshelfEmptyState } from '@/features/bookshelf/components/BookshelfEmptyState';
import { BookshelfGlass } from '@/features/bookshelf/components/BookshelfGlass';
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { SourceGlassIconButton } from '@/features/source/components/SourceGlassIconButton';
import { SourceIconButton } from '@/features/source/components/SourceIconButton';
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

/** 玻璃胶囊里每个按钮的点击区域边长，即 iOS 要求的 44pt 最小触控尺寸 */
const CONTROL_SIZE = 44;
/** 图标字号，与系统导航栏按钮一致 */
const ICON_POINT_SIZE = 17;

type SystemImageName = NonNullable<ComponentProps<typeof Image>['systemName']>;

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
      <View style={[styles.headerRow, { paddingTop: theme.spacing.md }]}>
        <SourceGlassIconButton symbol="chevron.left" label="返回" onPress={goBack} />

        {loadError ? null : (
          <SubscriptionsHeaderActions
            onRefreshAll={() => {
              void refreshAll();
            }}
            onAdd={() => setAddOpen(true)}
          />
        )}
      </View>

      <AppText variant="largeTitle" style={{ marginTop: theme.spacing.md }}>
        书源订阅
      </AppText>

      <AppText
        variant="footnote"
        color="tertiaryLabel"
        style={{ marginTop: theme.spacing.sm, marginHorizontal: theme.spacing.xs }}
      >
        订阅地址指向 Legado 书源 JSON。更新时按书源地址增量写入，保留本地 id 与手动启停； 最多{' '}
        {SOURCE_SUBSCRIPTION_LIMIT} 条订阅。建议使用 https 地址，明文 http 添加时需要二次确认。
      </AppText>

      {refreshingAll || progress ? (
        <View style={[styles.progressRow, { marginTop: theme.spacing.md }]}>
          {refreshingAll ? <ActivityIndicator size="small" color={theme.colors.accent} /> : null}
          <AppText variant="footnote" color="secondaryLabel" style={styles.flexOne}>
            {refreshingAll ? `正在更新 ${progress ?? ''}` : (progress ?? '')}
          </AppText>
          {refreshingAll ? (
            <SourceActionButton
              label={stopping ? '正在停止' : '停止'}
              symbol="stop.fill"
              variant="secondary"
              size="compact"
              disabled={stopping}
              onPress={stopRefreshAll}
            />
          ) : null}
        </View>
      ) : null}

      <View style={{ marginTop: theme.spacing.xl }}>
        {loading ? (
          <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
            <ActivityIndicator color={theme.colors.secondaryLabel} />
            <AppText variant="footnote" color="secondaryLabel">
              正在读取订阅
            </AppText>
          </View>
        ) : loadError ? (
          <BookshelfEmptyState
            symbol="exclamationmark.triangle"
            title="读取订阅失败"
            description={loadError}
            actionLabel="重试"
            onAction={retryLoad}
          />
        ) : subscriptions.length === 0 ? (
          <BookshelfEmptyState
            symbol="tray.and.arrow.down"
            title="还没有书源订阅"
            description="添加一个书源 JSON 地址，之后可以一键把远程更新同步到本地"
            actionLabel="新增订阅"
            onAction={() => setAddOpen(true)}
          />
        ) : (
          <>
            <View
              style={[
                styles.sectionHeader,
                { marginBottom: theme.spacing.md, marginHorizontal: theme.spacing.xs },
              ]}
            >
              <View style={[styles.sectionTitle, { gap: theme.spacing.sm }]}>
                <AppText variant="title3">订阅</AppText>
                <AppText variant="footnote" color="secondaryLabel">
                  {subscriptions.length} 条
                </AppText>
              </View>
            </View>

            <Card padded={false}>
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
                      style={({ pressed }) => [styles.rowMain, { opacity: pressed ? 0.55 : 1 }]}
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
                        variant="footnote"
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

                    <SourceIconButton
                      symbol="trash"
                      label={`删除订阅 ${subscription.name}`}
                      tintColor={theme.colors.danger}
                      size={17}
                      weight="regular"
                      boxSize={36}
                      onPress={() => handleDelete(subscription)}
                    />

                    {index < subscriptions.length - 1 ? (
                      <View
                        pointerEvents="none"
                        style={[
                          styles.divider,
                          {
                            left: theme.layout.cardPadding,
                            height: theme.layout.hairline,
                            backgroundColor: theme.colors.separator,
                          },
                        ]}
                      />
                    ) : null}
                  </View>
                );
              })}
            </Card>
          </>
        )}
      </View>

      {loadError ? null : (
        <AppText
          variant="footnote"
          color="tertiaryLabel"
          style={{ marginTop: theme.spacing.sm, marginHorizontal: theme.spacing.xs }}
        >
          点击订阅条目可立即更新；更新只会增删书源条目，不会删除书架里的书。
        </AppText>
      )}

      <BottomSheet
        isPresented={addOpen}
        onDismiss={closeAdd}
        containerColor={theme.colors.surface}
        contentPadding={{ top: 16 }}
        modifiers={[interactiveDismissDisabled(saving)]}
      >
        <RNHostView matchContents={{ vertical: true }}>
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={{
              backgroundColor: theme.colors.surface,
              paddingBottom: insets.bottom + theme.spacing.lg,
            }}
          >
            <View
              style={[
                styles.sheetHeader,
                {
                  paddingHorizontal: theme.layout.screenPadding,
                  borderBottomColor: theme.colors.separator,
                },
              ]}
            >
              <View style={styles.sheetSide}>
                <Pressable
                  onPress={closeAdd}
                  disabled={saving}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="取消"
                >
                  {({ pressed }) => (
                    <AppText
                      variant="body"
                      color={saving ? 'tertiaryLabel' : 'accent'}
                      style={{ opacity: pressed ? 0.5 : 1 }}
                    >
                      取消
                    </AppText>
                  )}
                </Pressable>
              </View>

              <AppText variant="headline" numberOfLines={1} style={styles.sheetTitle}>
                新增订阅
              </AppText>

              <View style={[styles.sheetSide, styles.sheetSideEnd]}>
                <Pressable
                  onPress={() => {
                    void handleCreate();
                  }}
                  disabled={saving || draftUrl.trim().length === 0}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="添加订阅"
                >
                  {({ pressed }) =>
                    saving ? (
                      <ActivityIndicator size="small" color={theme.colors.accent} />
                    ) : (
                      <AppText
                        variant="headline"
                        color={draftUrl.trim().length === 0 ? 'tertiaryLabel' : 'accent'}
                        style={{ opacity: pressed ? 0.5 : 1 }}
                      >
                        添加
                      </AppText>
                    )
                  }
                </Pressable>
              </View>
            </View>

            <View
              style={{
                gap: theme.spacing.lg,
                paddingHorizontal: theme.layout.screenPadding,
                paddingTop: theme.spacing.lg,
              }}
            >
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
            </View>
          </KeyboardAvoidingView>
        </RNHostView>
      </BottomSheet>
    </Screen>
  );
}

interface SubscriptionsHeaderActionsProps {
  onRefreshAll: () => void;
  onAdd: () => void;
}

/** 书源订阅右上角的玻璃胶囊：更新全部、新增订阅 */
function SubscriptionsHeaderActions({ onRefreshAll, onAdd }: SubscriptionsHeaderActionsProps) {
  const theme = useAppTheme();

  const renderIcon = (name: SystemImageName) => (
    <Image
      systemName={name}
      color={theme.colors.label}
      modifiers={[
        font({ size: ICON_POINT_SIZE, weight: 'medium' }),
        frame({ width: CONTROL_SIZE, height: CONTROL_SIZE }),
        contentShape(shapes.rectangle()),
      ]}
    />
  );

  return (
    <BookshelfGlass style={styles.actionCapsule}>
      <Host matchContents colorScheme={theme.scheme}>
        <HStack spacing={0}>
          <Button
            onPress={onRefreshAll}
            modifiers={[buttonStyle('plain'), accessibilityLabel('更新全部订阅')]}
          >
            {renderIcon('arrow.clockwise')}
          </Button>
          <Button
            onPress={onAdd}
            modifiers={[buttonStyle('plain'), accessibilityLabel('新增订阅')]}
          >
            {renderIcon('plus')}
          </Button>
        </HStack>
      </Host>
    </BookshelfGlass>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  actionCapsule: {
    borderRadius: CONTROL_SIZE / 2,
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
  flexOne: {
    flex: 1,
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
  divider: {
    position: 'absolute',
    right: 0,
    bottom: 0,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetSide: {
    width: 56,
  },
  sheetSideEnd: {
    alignItems: 'flex-end',
  },
  sheetTitle: {
    flex: 1,
    textAlign: 'center',
  },
});
