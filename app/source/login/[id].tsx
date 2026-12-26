import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { FormField } from '@/components/ui/FormField';
import { MessageDialog } from '@/components/ui/MessageDialog';
import { Screen } from '@/components/ui/Screen';
import { SourceWebPage, type SourceWebPageRequest } from '@/components/ui/SourceWebPage';
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { SourceChoiceChip } from '@/features/source/components/SourceChoiceChip';
import { SourceDisclosureHeader } from '@/features/source/components/SourceDisclosureHeader';
import { SourceEmptyState } from '@/features/source/components/SourceEmptyState';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import type {
  LegadoBrowserPageOptions,
  LegadoBrowserRequest,
  LegadoBrowserResult,
} from '@/engine/legado-js/types';
import type { LoginUiV2Row } from '@/engine/source/loginUiV2';
import { saveSourceCookiesFromPage } from '@/services/sourceCookies';
import {
  applySourceLoginField,
  defaultLoginValues,
  isLoginInputField,
  isLoginSettingField,
  loginSource,
  logoutSource,
  readSourceLoginStatus,
  runSourceAction,
  submitSourceLoginV2Action,
  type LoginUiField,
  type SourceLoginStatus,
  type SourceLoginV2ActionResult,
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
  const params = useLocalSearchParams<{ id: string; kind?: string }>();
  const sourceId = useMemo(() => {
    const id = typeof params.id === 'string' ? params.id : '';
    return id && params.kind === 'rss' ? { rssId: id } : id;
  }, [params.id, params.kind]);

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
  const [webPage, setWebPage] = useState<
    | (SourceWebPageRequest & {
        /** 网页登录入口需要采集页面 Cookie，不能只在脚本等待页面结果时采集 */
        capture?: boolean;
        resolve: ((result: LegadoBrowserResult) => void) | null;
      })
    | null
  >(null);
  /** 本轮操作是否打开过网页：网页本身就是反馈，关闭后不再补弹窗 */
  const pageOpenedRef = useRef(false);
  /** 打开的是网页登录页：关闭后重新检查登录状态 */
  const refreshAfterPageRef = useRef(false);

  const load = useCallback(async () => {
    if (!sourceId) {
      setError('缺少书源参数');
      return;
    }

    try {
      const loginStatus = await readSourceLoginStatus(sourceId);
      setSourceName(loginStatus.sourceName);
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

  const labelFields = useMemo<LoginUiField[]>(
    () => (status?.fields ?? []).filter((field) => field.type === 'label'),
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

  const v2Rows = status?.loginUiV2?.rows ?? null;
  /** 书源声明的网页登录地址：说明卡据此提供打开入口 */
  const webLoginUrl = status?.webLoginUrl ?? null;

  const fieldsByName = useMemo(() => {
    const map = new Map<string, LoginUiField>();

    (status?.fields ?? []).forEach((field) => {
      map.set(field.name, field);
    });

    return map;
  }, [status]);

  /** v2 动作重渲染后同步表单：显式下发 row.value 的字段覆盖，其余字段保留用户当前输入 */
  const applyV2ResultValues = useCallback(
    (fields: LoginUiField[], rows: LoginUiV2Row[], loginInfo: Record<string, string>) => {
      const explicit = new Set<string>();

      rows.forEach((row) => {
        if (row.type !== 'label' && row.type !== 'button' && row.value !== null) {
          explicit.add(row.key ?? row.name);
        }
      });

      setValues((previous) => {
        const rendered = new Set(fields.map((field) => field.name));
        const defaults = defaultLoginValues(fields);
        const next: Record<string, string> = {};

        Object.entries(previous).forEach(([key, value]) => {
          if (!rendered.has(key)) {
            next[key] = value;
          }
        });

        fields.forEach((field) => {
          if (field.type === 'label') {
            return;
          }

          if (explicit.has(field.name)) {
            next[field.name] = field.defaultValue;
            return;
          }

          next[field.name] = Object.prototype.hasOwnProperty.call(previous, field.name)
            ? (previous[field.name] ?? '')
            : (defaults[field.name] ?? field.defaultValue);
        });

        Object.entries(loginInfo).forEach(([key, value]) => {
          if (!Object.prototype.hasOwnProperty.call(next, key)) {
            next[key] = value;
          }
        });

        return next;
      });
    },
    [],
  );

  /** v2 动作结果统一落地：rows 与 stateJson 分开更新，渲染失败也保存新 state 并提示 */
  const handleV2ActionResult = useCallback(
    (label: string, result: SourceLoginV2ActionResult, options: { handleClose?: boolean } = {}) => {
      setStatus((previous) =>
        previous
          ? {
              ...previous,
              fields: result.fields ?? previous.fields,
              loginUiV2: result.rows
                ? { rows: result.rows, stateJson: result.stateJson }
                : previous.loginUiV2
                  ? { rows: previous.loginUiV2.rows, stateJson: result.stateJson }
                  : previous.loginUiV2,
              loginInfo: result.loginInfo,
              loggedIn: result.loggedIn,
              hint: result.hint,
            }
          : previous,
      );

      if (result.rows && result.fields) {
        applyV2ResultValues(result.fields, result.rows, result.loginInfo);
      }

      const v2Message =
        result.message ||
        Object.values(result.command.error ?? {})
          .filter((item) => item.length > 0)
          .join('\n');

      if (options.handleClose && result.command.close) {
        setDialog({ title: label, message: v2Message || '已完成', tone: 'default' });
        return;
      }

      const messages = [v2Message, result.renderError].filter((item): item is string =>
        Boolean(item),
      );

      if (messages.length > 0 && !pageOpenedRef.current) {
        setDialog({
          title: label,
          message: messages.join('\n'),
          tone: result.command.error || result.renderError ? 'danger' : 'default',
        });
      }
    },
    [applyV2ResultValues],
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  };

  /** 书源要求打开网页时，把页面交给 SourceWebPage 并等待最终 HTML 与 Cookie */
  const openBrowser = useCallback(
    (request: LegadoBrowserRequest) =>
      new Promise<LegadoBrowserResult>((resolve) => {
        pageOpenedRef.current = true;
        setWebPage({
          url: request.url,
          title: request.title,
          html: request.html,
          resolve,
        });
      }),
    [],
  );

  const openUrl = useCallback(
    (url: string, title?: string, html?: string, options?: LegadoBrowserPageOptions) => {
      const target = url.trim();

      // 书源的 startBrowser 与设置页保持一致，统一在应用内打开
      if (target.startsWith('data:') || /^https?:\/\//i.test(target) || Boolean(html?.trim())) {
        pageOpenedRef.current = true;
        setWebPage({ url: target, title: title || '书源页面', html, ...options, resolve: null });
        return;
      }

      void Linking.openURL(target).catch(() => {
        setDialog({ title: '无法打开链接', message: target, tone: 'danger' });
      });
    },
    [],
  );

  /** 打开书源的网页登录地址；网页关闭后同步页面可见 Cookie 并重新检查登录状态 */
  const openWebLogin = useCallback(
    (url: string) => {
      const target = url.trim();

      if (!/^https?:\/\//i.test(target) && !target.startsWith('data:')) {
        openUrl(url, '网页登录');
        return;
      }

      refreshAfterPageRef.current = true;
      setWebPage({ url: target, title: '网页登录', capture: true, resolve: null });
    },
    [openUrl],
  );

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
      setDialog({ title: '已退出登录', message: '登录凭证已清除', tone: 'default' });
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
      const label = plainLabel(field.label ?? field.name);

      setValues(nextValues);
      const v2State = status?.loginUiV2 ?? null;

      // 登录 UI v2 的字段值直接作为表单，只有带 action 的开关才触发 loginAction
      if (v2State && !field.action) {
        return;
      }

      setBusy(true);
      setError(null);

      try {
        pageOpenedRef.current = false;

        if (v2State && field.action) {
          const result = await submitSourceLoginV2Action(sourceId, {
            action: field.action,
            stateJson: v2State.stateJson,
            form: nextValues,
            onOpenUrl: openUrl,
            openBrowser,
          });

          handleV2ActionResult(label, result);

          return;
        }

        const result = await applySourceLoginField(sourceId, field, value, nextValues, {
          onOpenUrl: openUrl,
          openBrowser,
        });

        setStatus((previous) =>
          previous ? { ...previous, loginInfo: result.state.loginInfo } : previous,
        );

        if (result.message && !pageOpenedRef.current) {
          setDialog({ title: label, message: result.message, tone: 'default' });
        }
      } catch (settingError) {
        setDialog({
          title: `${label} 设置失败`,
          message: getErrorMessage(settingError),
          tone: 'danger',
        });
      } finally {
        setBusy(false);
      }
    },
    [busy, handleV2ActionResult, openBrowser, openUrl, sourceId, status?.loginUiV2, values],
  );

  /**
   * 执行 loginUi 按钮声明的动作。
   * isLongClick 为 true 表示由长按触发（对应 Legado 的 isLongClick），普通点击为 false；
   * 登录 UI v2 的 loginAction 协议没有长按维度，不区分。
   */
  const handleAction = useCallback(
    async (label: string, action: string, isLongClick = false) => {
      if (!sourceId || busy) {
        return;
      }

      setBusy(true);
      setError(null);

      try {
        pageOpenedRef.current = false;

        const v2State = status?.loginUiV2 ?? null;

        if (v2State) {
          const result = await submitSourceLoginV2Action(sourceId, {
            action,
            stateJson: v2State.stateJson,
            form: values,
            onOpenUrl: openUrl,
            openBrowser,
          });

          handleV2ActionResult(label, result, { handleClose: true });

          return;
        }

        const output = await runSourceAction(sourceId, action, {
          onOpenUrl: openUrl,
          openBrowser,
          values,
          isLongClick,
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
    [busy, handleV2ActionResult, load, openBrowser, openUrl, sourceId, status, values],
  );

  const sessionActions = status ? (
    <View style={{ gap: theme.spacing.sm }}>
      {status.loggedIn ? (
        <>
          <SourceActionButton
            fullWidth
            label={busy ? '正在执行书源脚本' : '退出登录'}
            variant="secondary"
            symbol="rectangle.portrait.and.arrow.right"
            busy={busy}
            onPress={handleLogout}
            disabled={busy}
          />

          <AppText variant="caption1" color="tertiaryLabel">
            如需刷新登录凭证，请先退出登录再登录
          </AppText>
        </>
      ) : status.hasLoginScript ? (
        <SourceActionButton
          fullWidth
          label={busy ? '正在执行登录脚本' : '登录'}
          busy={busy}
          onPress={handleLogin}
          disabled={busy}
        />
      ) : null}
    </View>
  ) : null;

  const renderV2Row = (row: LoginUiV2Row, index: number) => {
    const key = row.key ?? row.name;
    const field = fieldsByName.get(key);

    if (row.type === 'label') {
      return (
        <AppText key={`v2-label-${index}`} variant="footnote" color="secondaryLabel">
          {plainLabel(row.name)}
        </AppText>
      );
    }

    if (row.type === 'button') {
      const action = row.action ?? '';

      return (
        <SourceActionButton
          key={`v2-button-${index}`}
          fullWidth
          variant="secondary"
          label={actionLabel(row.name)}
          disabled={busy}
          onPress={() => {
            if (action) {
              void handleAction(plainLabel(row.name), action);
            }
          }}
        />
      );
    }

    if (row.type === 'select' || row.type === 'toggle') {
      const options =
        row.type === 'toggle'
          ? ['false', 'true']
          : (row.options ??
            row.chars?.filter(
              (item): item is string => typeof item === 'string' && item.length > 0,
            ) ??
            []);
      const current = values[key] ?? field?.defaultValue ?? row.value ?? '';

      return (
        <View key={`v2-choice-${index}`}>
          <AppText variant="footnote" color="secondaryLabel">
            {plainLabel(row.name)}
          </AppText>

          <View style={[styles.chipRow, { gap: theme.spacing.sm, marginTop: theme.spacing.xs }]}>
            {options.map((option) => (
              <SourceChoiceChip
                key={option}
                label={option}
                selected={current === option}
                onPress={() => {
                  if (field) {
                    void handleSettingChange(field, option);
                    return;
                  }

                  setValues((previous) => ({ ...previous, [key]: option }));
                }}
              />
            ))}
          </View>
        </View>
      );
    }

    return (
      <FormField
        key={`v2-input-${index}`}
        label={plainLabel(row.name)}
        value={values[key] ?? field?.defaultValue ?? row.value ?? row.default ?? ''}
        onChangeText={(text) => setValues((previous) => ({ ...previous, [key]: text }))}
        secureTextEntry={row.type === 'password'}
        autoCapitalize="none"
        placeholder={plainLabel(row.name)}
      />
    );
  };

  if (!sourceId) {
    return (
      <Screen scroll>
        <SourceEmptyState symbol="key" title="缺少书源参数" description="请返回书源列表重新进入" />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <SourceNavButton symbol="chevron.left" label="返回" onPress={goBack} />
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
            <SourceActionButton label="重试" onPress={() => void load()} />
          </View>
        </Card>
      ) : null}

      {status?.loginUiError && !error ? (
        <Card style={{ marginTop: theme.spacing.md }}>
          <AppText variant="subheadline" color="danger">
            登录界面解析失败
          </AppText>

          <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: 6 }}>
            {status.loginUiError}
          </AppText>
        </Card>
      ) : null}

      {status &&
      !status.loggedIn &&
      (webLoginUrl || (!status.hasLoginUi && !status.loginUiError)) ? (
        <View style={{ marginTop: theme.spacing.lg }}>
          {status.hasLoginEntry ? (
            <Card>
              <AppText variant="subheadline">
                {webLoginUrl ? '网页登录' : '登录配置无法执行'}
              </AppText>

              <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: 6 }}>
                {webLoginUrl
                  ? '请在网页中完成登录，再点「完成并返回」。'
                  : '登录界面为空或登录脚本无法在应用内执行，请检查书源的 loginUi 与 loginUrl 配置。'}
              </AppText>

              {webLoginUrl ? (
                <View style={{ marginTop: theme.spacing.md, gap: theme.spacing.sm }}>
                  <SourceActionButton
                    fullWidth
                    label="打开登录网页"
                    symbol="safari"
                    onPress={() => openWebLogin(webLoginUrl)}
                  />

                  <AppText variant="caption1" color="tertiaryLabel">
                    仅同步网页可读取的 Cookie。HttpOnly Cookie 无法自动回传。
                  </AppText>
                </View>
              ) : null}
            </Card>
          ) : (
            <SourceEmptyState
              symbol="key"
              title="该书源没有声明登录界面"
              description="书源没有提供 loginUrl 或 loginUi，可能不需要登录即可使用"
            />
          )}
        </View>
      ) : null}

      {status && v2Rows ? (
        <Card style={{ marginTop: theme.spacing.lg }}>
          <View style={{ gap: theme.spacing.md }}>
            {v2Rows.map((row, index) => renderV2Row(row, index))}
          </View>

          {status.hasLoginScript || status.loggedIn ? (
            <View style={{ marginTop: theme.spacing.lg }}>{sessionActions}</View>
          ) : null}
        </Card>
      ) : null}

      {status &&
      !v2Rows &&
      (labelFields.length > 0 ||
        inputFields.length > 0 ||
        status.hasLoginScript ||
        status.loggedIn) ? (
        <Card style={{ marginTop: theme.spacing.lg }}>
          {labelFields.length > 0 ? (
            <View
              style={{
                gap: theme.spacing.sm,
                marginBottom: inputFields.length > 0 ? theme.spacing.md : 0,
              }}
            >
              {labelFields.map((field) => (
                <AppText key={field.name} variant="footnote" color="secondaryLabel">
                  {plainLabel(field.label ?? field.name)}
                </AppText>
              ))}
            </View>
          ) : null}

          {inputFields.length > 0 ? (
            <View style={{ gap: theme.spacing.md }}>
              {inputFields.map((field) => (
                <FormField
                  key={field.name}
                  label={plainLabel(field.label ?? field.name)}
                  value={values[field.name] ?? field.defaultValue}
                  onChangeText={(text) =>
                    setValues((previous) => ({ ...previous, [field.name]: text }))
                  }
                  secureTextEntry={field.type === 'secret'}
                  autoCapitalize="none"
                  placeholder={plainLabel(field.label ?? field.name)}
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
            {sessionActions}
          </View>
        </Card>
      ) : null}

      {!v2Rows && settingFields.length > 0 ? (
        <Card style={{ marginTop: theme.spacing.lg }}>
          <SourceDisclosureHeader
            title="书源设置"
            meta={`${settingFields.length} 项`}
            expanded={settingsOpen}
            onPress={() => setSettingsOpen((previous) => !previous)}
          />

          {settingsOpen ? (
            <View style={{ gap: theme.spacing.md, marginTop: theme.spacing.md }}>
              <AppText variant="caption1" color="tertiaryLabel">
                这些是书源自带的设置项，不是登录账号
              </AppText>

              {settingFields.map((field) =>
                field.type === 'select' && field.options.length > 0 ? (
                  <View key={field.name}>
                    <AppText variant="footnote" color="secondaryLabel">
                      {plainLabel(field.label ?? field.name)}
                    </AppText>

                    <View
                      style={[
                        styles.chipRow,
                        { gap: theme.spacing.sm, marginTop: theme.spacing.xs },
                      ]}
                    >
                      {field.options.map((option) => (
                        <SourceChoiceChip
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
                    label={plainLabel(field.label ?? field.name)}
                    value={values[field.name] ?? field.defaultValue}
                    onChangeText={(text) =>
                      setValues((previous) => ({ ...previous, [field.name]: text }))
                    }
                    onEndEditing={() => {
                      void handleSettingChange(field, values[field.name] ?? field.defaultValue);
                    }}
                    autoCapitalize="none"
                    placeholder={plainLabel(field.label ?? field.name)}
                  />
                ),
              )}
            </View>
          ) : null}
        </Card>
      ) : null}

      {!v2Rows && actionFields.length > 0 ? (
        <View style={{ marginTop: theme.spacing.lg }}>
          <SourceDisclosureHeader
            title="书源提供的操作"
            meta={`${actionFields.length} 项`}
            expanded={actionsOpen}
            onPress={() => setActionsOpen((previous) => !previous)}
          />

          {actionsOpen ? (
            <View
              style={[styles.actionGrid, { marginTop: theme.spacing.sm, gap: theme.spacing.sm }]}
            >
              {actionFields.map((field) => (
                <View key={`${field.name}-${field.action ?? ''}`} style={styles.actionCell}>
                  <SourceActionButton
                    fullWidth
                    label={actionLabel(field.label ?? field.name)}
                    variant="secondary"
                    onPress={() => {
                      if (field.action) {
                        void handleAction(plainLabel(field.label ?? field.name), field.action);
                      }
                    }}
                    // 长按与普通点击执行同一个动作，脚本通过 isLongClick 区分触发方式
                    onLongPress={() => {
                      if (field.action) {
                        void handleAction(
                          plainLabel(field.label ?? field.name),
                          field.action,
                          true,
                        );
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
        capture={webPage?.capture === true || webPage?.resolve != null}
        captureHint="登录完成后点「完成并返回」：应用会读取页面可见 Cookie 写入当前源并重新检查登录状态；HttpOnly Cookie 无法读取。"
        onClose={(html, meta) => {
          const closedPage = webPage;
          webPage?.resolve?.({ html, cookie: meta?.cookie, url: meta?.url });
          setWebPage(null);

          if (refreshAfterPageRef.current) {
            refreshAfterPageRef.current = false;
            void (async () => {
              try {
                const cookie = meta?.cookie ?? '';
                const pageUrl = (meta?.url || closedPage?.url || '').trim();

                if (cookie && pageUrl) {
                  await saveSourceCookiesFromPage(sourceId, pageUrl, cookie);
                }
              } catch (cookieError) {
                setDialog({
                  title: '登录 Cookie 保存失败',
                  message: getErrorMessage(cookieError),
                  tone: 'danger',
                });
              }

              await load();
            })();
          }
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
