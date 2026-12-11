import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronDown, ChevronLeft, ChevronRight, KeyRound, LogOut } from 'lucide-react-native';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { MessageDialog } from '@/components/ui/MessageDialog';
import { Screen } from '@/components/ui/Screen';
import { SourceWebPage } from '@/components/ui/SourceWebPage';
import type { LegadoBrowserRequest } from '@/engine/legado-js/types';
import { loadBookSource } from '@/services/bookSources';
import {
  applySourceLoginField,
  defaultLoginValues,
  isLoginInputField,
  isLoginSettingField,
  loginSource,
  logoutSource,
  readSourceLoginStatus,
  runSourceAction,
  type LoginUiField,
  type SourceLoginStatus,
} from '@/services/sourceLogin';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const SYMBOL_PATTERN = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/gu;

/** 书源里的按钮标题常带装饰符号，展示时去掉，避免界面元素杂乱 */
function plainLabel(value: string): string {
  return value.replace(SYMBOL_PATTERN, '').replace(/\s+/g, ' ').trim() || value;
}

/** 操作按钮保留书源自带的图标，只收拾多余空白 */
function actionLabel(value: string): string {
  return value.replace(/\s+/g, ' ').trim() || value;
}

export default function SourceLoginScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const sourceId = typeof params.id === 'string' ? params.id : '';

  const [sourceName, setSourceName] = useState('');
  const [status, setStatus] = useState<SourceLoginStatus | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dialog, setDialog] = useState<{
    title: string;
    message: string;
    tone: 'default' | 'danger';
  } | null>(null);
  const [webPage, setWebPage] = useState<{
    url: string;
    title: string;
    resolve: ((html: string) => void) | null;
  } | null>(null);
  /** 本轮操作是否打开过网页：网页本身就是反馈，关闭后不再补弹窗 */
  const pageOpenedRef = useRef(false);

  const load = useCallback(async () => {
    if (!sourceId) {
      setError('缺少书源参数');
      return;
    }

    try {
      const [{ source }, loginStatus] = await Promise.all([
        loadBookSource(sourceId),
        readSourceLoginStatus(sourceId),
      ]);

      setSourceName(source.name);
      setStatus(loginStatus);
      // 默认值来自 loginUi，已被用户保存过的取值优先。
      setValues((previous) => ({
        ...defaultLoginValues(loginStatus.fields),
        ...loginStatus.loginInfo,
        ...previous,
      }));
      setError(null);
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    }
  }, [sourceId]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const inputFields = useMemo<LoginUiField[]>(
    () => (status?.fields ?? []).filter(isLoginInputField),
    [status],
  );

  const settingFields = useMemo<LoginUiField[]>(
    () => (status?.fields ?? []).filter(isLoginSettingField),
    [status],
  );

  const actionFields = useMemo<LoginUiField[]>(
    () => (status?.fields ?? []).filter((field) => field.type === 'button' && field.action),
    [status],
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  };

  /** 书源要求打开网页时，把页面交给 SourceWebPage 并等待最终 HTML */
  const openBrowser = useCallback(
    (request: LegadoBrowserRequest) =>
      new Promise<string>((resolve) => {
        pageOpenedRef.current = true;
        setWebPage({ url: request.url, title: request.title, resolve });
      }),
    [],
  );

  const openUrl = useCallback((url: string, title?: string) => {
    const target = url.trim();

    // 书源的 startBrowser 与设置页保持一致，统一在应用内打开
    if (target.startsWith('data:') || /^https?:\/\//i.test(target)) {
      setWebPage({ url: target, title: title || '书源页面', resolve: null });
      return;
    }

    void Linking.openURL(target).catch(() => {
      setDialog({ title: '无法打开链接', message: target, tone: 'danger' });
    });
  }, []);

  const handleLogin = useCallback(async () => {
    if (!sourceId || busy) {
      return;
    }

    setBusy(true);
    setError(null);

    const logs: string[] = [];

    try {
      const result = await loginSource(sourceId, {
        values,
        onToast: (text) => {
          const trimmed = text.trim();

          if (trimmed) {
            logs.push(trimmed);
          }
        },
        onOpenUrl: openUrl,
        openBrowser,
      });

      const detail = logs[logs.length - 1] || result.message;

      setDialog({
        title: result.success ? '登录成功' : '登录失败',
        message: result.success ? detail : `登录未成功：${detail}`,
        tone: result.success ? 'default' : 'danger',
      });

      // 登录脚本已经写回会话，状态直接就地更新，
      // 不必再跑一次 loginCheckJs（那会多一轮脚本执行与网络请求）。
      setStatus((previous) =>
        previous
          ? {
              ...previous,
              loggedIn: result.success,
              loginInfo: result.state.loginInfo,
              hint: result.success ? '登录状态正常' : previous.hint,
            }
          : previous,
      );
    } catch (loginError) {
      setDialog({
        title: '登录失败',
        message: getErrorMessage(loginError),
        tone: 'danger',
      });
    } finally {
      setBusy(false);
    }
  }, [busy, openBrowser, openUrl, sourceId, values]);

  const handleLogout = useCallback(async () => {
    if (!sourceId || busy) {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await logoutSource(sourceId);
      setValues({});
      setDialog({ title: '已退出登录', message: '书源的登录凭证已清除', tone: 'default' });
      setStatus((previous) =>
        previous ? { ...previous, loggedIn: false, loginInfo: {}, hint: '尚未登录' } : previous,
      );
    } catch (logoutError) {
      setDialog({ title: '退出登录失败', message: getErrorMessage(logoutError), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  }, [busy, sourceId]);

  const handleSettingChange = useCallback(
    async (field: LoginUiField, value: string) => {
      if (!sourceId || busy) {
        return;
      }

      // 下拉项重复点同一个值不必再跑一遍 action；文本项失焦即提交
      if (field.type === 'select' && (values[field.name] ?? field.defaultValue) === value) {
        return;
      }

      const nextValues = { ...values, [field.name]: value };

      setValues(nextValues);
      setBusy(true);
      setError(null);

      try {
        pageOpenedRef.current = false;

        const result = await applySourceLoginField(sourceId, field, value, nextValues, {
          onOpenUrl: openUrl,
          openBrowser,
        });

        setStatus((previous) =>
          previous ? { ...previous, loginInfo: result.state.loginInfo } : previous,
        );

        if (result.message && !pageOpenedRef.current) {
          setDialog({ title: plainLabel(field.name), message: result.message, tone: 'default' });
        }
      } catch (settingError) {
        setDialog({
          title: `${plainLabel(field.name)} 设置失败`,
          message: getErrorMessage(settingError),
          tone: 'danger',
        });
      } finally {
        setBusy(false);
      }
    },
    [busy, openBrowser, openUrl, sourceId, values],
  );

  const handleAction = useCallback(
    async (label: string, action: string) => {
      if (!sourceId || busy) {
        return;
      }

      setBusy(true);
      setError(null);

      try {
        pageOpenedRef.current = false;

        const output = await runSourceAction(sourceId, action, {
          onOpenUrl: openUrl,
          openBrowser,
          values,
        });

        // 打开过网页的操作，页面本身就是反馈，关闭后不再补一层弹窗
        if (output && !pageOpenedRef.current) {
          setDialog({ title: label, message: output, tone: 'default' });
        }

        await load();
      } catch (actionError) {
        setDialog({
          title: `${label} 执行失败`,
          message: getErrorMessage(actionError),
          tone: 'danger',
        });
      } finally {
        setBusy(false);
      }
    },
    [busy, load, openBrowser, openUrl, sourceId, values],
  );

  if (!sourceId) {
    return (
      <Screen scroll>
        <EmptyState icon={KeyRound} title="缺少书源参数" description="请返回书源列表重新进入" />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
      </View>

      <AppText variant="title2" style={{ marginTop: theme.spacing.md }}>
        {sourceName || '书源'}
      </AppText>

      <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: theme.spacing.xs }}>
        登录状态：{status?.loggedIn ? '已登录' : '未登录'}
      </AppText>

      {error ? (
        <Card style={{ marginTop: theme.spacing.md }}>
          <AppText variant="subheadline" color="danger">
            加载失败
          </AppText>

          <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: 6 }}>
            {error}
          </AppText>

          <View style={{ marginTop: theme.spacing.md }}>
            <AppButton label="重试" onPress={() => void load()} />
          </View>
        </Card>
      ) : null}

      {status && !status.hasLoginUi ? (
        <View style={{ marginTop: theme.spacing.lg }}>
          <EmptyState
            icon={KeyRound}
            title="该书源没有声明登录界面"
            description="书源没有提供 loginUrl 或 loginUi，可能不需要登录即可使用"
          />
        </View>
      ) : null}

      {status && (inputFields.length > 0 || status.hasLoginScript || status.loggedIn) ? (
        <Card style={{ marginTop: theme.spacing.lg }}>
          {inputFields.length > 0 ? (
            <View style={{ gap: theme.spacing.md }}>
              {inputFields.map((field) => (
                <FormField
                  key={field.name}
                  label={plainLabel(field.name)}
                  value={values[field.name] ?? field.defaultValue}
                  onChangeText={(text) =>
                    setValues((previous) => ({ ...previous, [field.name]: text }))
                  }
                  secureTextEntry={field.type === 'secret'}
                  autoCapitalize="none"
                  placeholder={plainLabel(field.name)}
                />
              ))}
            </View>
          ) : null}

          <View
            style={{
              marginTop: inputFields.length > 0 ? theme.spacing.lg : 0,
              gap: theme.spacing.sm,
            }}
          >
            {status.loggedIn ? (
              <>
                <AppButton
                  fullWidth
                  label={busy ? '正在执行书源脚本' : '退出登录'}
                  variant="secondary"
                  icon={LogOut}
                  onPress={handleLogout}
                  disabled={busy}
                />

                <AppText variant="caption1" color="tertiaryLabel">
                  如需刷新登录凭证，请先退出登录再登录
                </AppText>
              </>
            ) : status.hasLoginScript ? (
              <AppButton
                fullWidth
                label={busy ? '正在执行登录脚本' : '登录'}
                onPress={handleLogin}
                disabled={busy}
              />
            ) : null}
          </View>
        </Card>
      ) : null}

      {settingFields.length > 0 ? (
        <Card style={{ marginTop: theme.spacing.lg }}>
          <Pressable
            onPress={() => setSettingsOpen((previous) => !previous)}
            accessibilityRole="button"
            accessibilityState={{ expanded: settingsOpen }}
            style={styles.actionsHeader}
          >
            <AppText variant="headline">书源设置</AppText>

            <View style={styles.actionsToggle}>
              <AppText variant="footnote" color="secondaryLabel">
                {settingFields.length} 项
              </AppText>

              {settingsOpen ? (
                <ChevronDown size={16} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
              ) : (
                <ChevronRight size={16} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
              )}
            </View>
          </Pressable>

          {settingsOpen ? (
            <View style={{ gap: theme.spacing.md, marginTop: theme.spacing.md }}>
              <AppText variant="caption1" color="tertiaryLabel">
                这些是书源自带的设置项，不是登录账号
              </AppText>

              {settingFields.map((field) =>
                field.type === 'select' && field.options.length > 0 ? (
                  <View key={field.name}>
                    <AppText variant="footnote" color="secondaryLabel">
                      {plainLabel(field.name)}
                    </AppText>

                    <View
                      style={[
                        styles.chipRow,
                        { gap: theme.spacing.sm, marginTop: theme.spacing.xs },
                      ]}
                    >
                      {field.options.map((option) => (
                        <Chip
                          key={option}
                          label={option}
                          selected={(values[field.name] ?? field.defaultValue) === option}
                          onPress={() => {
                            void handleSettingChange(field, option);
                          }}
                        />
                      ))}
                    </View>
                  </View>
                ) : (
                  <FormField
                    key={field.name}
                    label={plainLabel(field.name)}
                    value={values[field.name] ?? field.defaultValue}
                    onChangeText={(text) =>
                      setValues((previous) => ({ ...previous, [field.name]: text }))
                    }
                    onEndEditing={() => {
                      void handleSettingChange(field, values[field.name] ?? field.defaultValue);
                    }}
                    autoCapitalize="none"
                    placeholder={plainLabel(field.name)}
                  />
                ),
              )}
            </View>
          ) : null}
        </Card>
      ) : null}

      {actionFields.length > 0 ? (
        <View style={{ marginTop: theme.spacing.lg }}>
          <Pressable
            onPress={() => setActionsOpen((previous) => !previous)}
            accessibilityRole="button"
            accessibilityState={{ expanded: actionsOpen }}
            style={styles.actionsHeader}
          >
            <AppText variant="headline">书源提供的操作</AppText>

            <View style={styles.actionsToggle}>
              <AppText variant="footnote" color="secondaryLabel">
                {actionFields.length} 项
              </AppText>

              {actionsOpen ? (
                <ChevronDown size={16} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
              ) : (
                <ChevronRight size={16} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
              )}
            </View>
          </Pressable>

          {actionsOpen ? (
            <View
              style={[styles.actionGrid, { marginTop: theme.spacing.sm, gap: theme.spacing.sm }]}
            >
              {actionFields.map((field) => (
                <View key={`${field.name}-${field.action ?? ''}`} style={styles.actionCell}>
                  <AppButton
                    fullWidth
                    label={actionLabel(field.name)}
                    variant="secondary"
                    onPress={() => {
                      if (field.action) {
                        void handleAction(plainLabel(field.name), field.action);
                      }
                    }}
                    disabled={busy}
                  />
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {!status && !error ? (
        <View style={{ marginTop: theme.spacing.xl, alignItems: 'center' }}>
          <ActivityIndicator color={theme.colors.accent} />
        </View>
      ) : null}

      <MessageDialog
        visible={dialog !== null}
        title={dialog?.title ?? ''}
        message={dialog?.message ?? ''}
        tone={dialog?.tone ?? 'default'}
        onClose={() => setDialog(null)}
      />

      <SourceWebPage
        page={webPage}
        capture={webPage?.resolve != null}
        onClose={(html) => {
          webPage?.resolve?.(html);
          setWebPage(null);
        }}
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
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  actionsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  actionsToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
  },
  actionGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  actionCell: {
    flexBasis: '47%',
    flexGrow: 1,
    minWidth: 150,
  },
});
