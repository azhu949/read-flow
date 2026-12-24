import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Switch, View } from 'react-native';

import { AppText, type TextColorRole } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { SourceCookiesModal } from '@/features/source/components/SourceCookiesModal';
import { SourceEmptyState } from '@/features/source/components/SourceEmptyState';
import { SourceEntryRow } from '@/features/source/components/SourceEntryRow';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import { SourceQrShareModal } from '@/features/source/components/SourceQrShareModal';
import { SourceVariablesModal } from '@/features/source/components/SourceVariablesModal';
import {
  buildLegadoSourceJson,
  loadBookSource,
  removeErrorCommentSegments,
  updateSourceFlags,
  type BookSourceDetail,
} from '@/services/bookSources';
import {
  describeSourceHealthLevel,
  getSourceHealthLevel,
  loadSourceHealth,
  SOURCE_HEALTH_AUTO_DISABLE_THRESHOLD,
  type SourceHealthRecord,
} from '@/services/sourceHealth';
import { readSourceVariableComment } from '@/services/sourceRules';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';
import { normalizeLastUpdateTimeMs, normalizeRespondTime } from '@/utils/timestamp';

export default function SourceDetailScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const sourceId = typeof params.id === 'string' ? params.id : '';

  const [status, setStatus] = useState<AsyncStatus>('idle');
  const [detail, setDetail] = useState<BookSourceDetail | null>(null);
  const [health, setHealth] = useState<SourceHealthRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [qrVisible, setQrVisible] = useState(false);
  const [variablesVisible, setVariablesVisible] = useState(false);
  const [cookiesVisible, setCookiesVisible] = useState(false);

  const load = useCallback(async () => {
    if (!sourceId) {
      setStatus('error');
      setError('缺少书源参数');
      return;
    }

    setStatus((previous) => (previous === 'success' ? previous : 'loading'));

    try {
      const [data, healthMap] = await Promise.all([loadBookSource(sourceId), loadSourceHealth()]);
      setDetail(data);
      setHealth(healthMap[sourceId] ?? null);
      setError(null);
      setStatus('success');
    } catch (loadError) {
      setError(getErrorMessage(loadError));
      setStatus('error');
    }
  }, [sourceId]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const source = detail?.source ?? null;
  const healthLevel = source ? getSourceHealthLevel(source, health ?? undefined) : 'healthy';
  const healthColor: TextColorRole =
    healthLevel === 'failed' ? 'danger' : healthLevel === 'warning' ? 'warning' : 'label';
  const isAutoDisabled = Boolean(health?.autoDisabled) && source !== null && !source.enabled;

  const handleToggle = useCallback(
    async (patch: { enabled?: boolean; enabledSearch?: boolean; enabledExplore?: boolean }) => {
      if (!sourceId) {
        return;
      }

      try {
        const next = await updateSourceFlags(sourceId, patch);
        const healthMap = await loadSourceHealth();
        setDetail((previous) => (previous ? { ...previous, source: next } : previous));
        setHealth(healthMap[sourceId] ?? null);
      } catch (toggleError) {
        Alert.alert('更新失败', getErrorMessage(toggleError));
      }
    },
    [sourceId],
  );

  const qrValue = useMemo(() => {
    if (!qrVisible || !source) {
      return '';
    }

    return buildLegadoSourceJson(source, detail?.groupName ?? null, false);
  }, [qrVisible, source, detail?.groupName]);

  const variableComment = useMemo(
    () => (source ? readSourceVariableComment(source.rawConfig) : ''),
    [source],
  );

  // 只展示手写注释：自动写入的 // Error: 段由「最近错误」卡片单独展示
  const sourceComment = useMemo(
    () => (source ? removeErrorCommentSegments(source.bookSourceComment) : null),
    [source],
  );

  return (
    <>
      <Stack.Screen
        options={{
          headerShown: true,
          title: '书源详情',
          headerBackButtonDisplayMode: 'minimal',
          headerTintColor: theme.colors.label,
          headerTitleStyle: {
            color: theme.colors.label,
            fontSize: theme.typography.headline.fontSize,
            fontWeight: '600',
          },
          headerStyle: { backgroundColor: theme.colors.background },
          headerShadowVisible: false,
          headerRight: source
            ? () => (
                <SourceNavButton
                  symbol="pencil"
                  label="编辑书源"
                  onPress={() =>
                    router.push({ pathname: '/source/edit/[id]', params: { id: sourceId } })
                  }
                />
              )
            : undefined,
        }}
      />

      <Screen scroll topInset={false}>
        {status === 'error' ? (
          <SourceEmptyState
            symbol="exclamationmark.triangle"
            title="书源加载失败"
            description={error ?? '请稍后重试'}
            actionLabel="重试"
            onAction={() => void load()}
          />
        ) : !source ? (
          <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
            <ActivityIndicator color={theme.colors.secondaryLabel} />
            <AppText variant="footnote" color="secondaryLabel">
              正在读取书源
            </AppText>
          </View>
        ) : (
          <>
            <View style={{ marginTop: theme.spacing.lg }}>
              <AppText variant="title2" numberOfLines={2}>
                {source.name}
              </AppText>

              <AppText
                variant="footnote"
                color="secondaryLabel"
                numberOfLines={1}
                style={{ marginTop: theme.spacing.xs }}
              >
                {source.url}
              </AppText>
            </View>

            <Card padded={false} style={{ marginTop: theme.spacing.xl }}>
              <InfoRow label="分组" value={detail?.groupName ?? '未分组'} showDivider />
              <InfoRow label="权重" value={String(source.weight)} showDivider />
              <InfoRow label="书源地址" value={source.url} showDivider />
              <InfoRow label="响应时间" value={formatRespondTime(source.respondTime)} showDivider />
              <InfoRow
                label="最后更新"
                value={formatLastUpdateTime(source.lastUpdateTime)}
                showDivider
              />
              <InfoRow
                label="失效等级"
                value={describeSourceHealthLevel(healthLevel)}
                valueColor={healthColor}
              />
            </Card>

            {sourceComment ? (
              <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.xs }}>
                <AppText variant="footnote" color="secondaryLabel">
                  书源注释
                </AppText>

                <AppText variant="footnote" color="label" selectable>
                  {sourceComment}
                </AppText>
              </Card>
            ) : null}

            {source.lastError ? (
              <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.xs }}>
                <View style={styles.noticeHeader}>
                  <SymbolView
                    name="exclamationmark.triangle.fill"
                    size={14}
                    tintColor={
                      healthLevel === 'failed' ? theme.colors.danger : theme.colors.warning
                    }
                  />
                  <AppText variant="footnote" color="secondaryLabel">
                    最近错误
                  </AppText>
                </View>

                <AppText
                  variant="footnote"
                  color={healthLevel === 'failed' ? 'danger' : 'warning'}
                  selectable
                >
                  {source.lastError}
                </AppText>

                {source.lastErrorAt ? (
                  <AppText variant="caption1" color="tertiaryLabel">
                    {formatDateTime(source.lastErrorAt)}
                    {health && health.consecutiveFailures > 0
                      ? ` · 连续失败 ${health.consecutiveFailures} 次`
                      : ''}
                  </AppText>
                ) : null}
              </Card>
            ) : null}

            {isAutoDisabled ? (
              <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.xs }}>
                <View style={styles.noticeHeader}>
                  <SymbolView
                    name="exclamationmark.triangle.fill"
                    size={14}
                    tintColor={theme.colors.danger}
                  />
                  <AppText variant="footnote" color="secondaryLabel">
                    自动停用
                  </AppText>
                </View>

                <AppText variant="caption1" color="danger">
                  已连续失败达到阈值并自动停用；打开下方「启用书源」会重置失败计数，连续失败{' '}
                  {SOURCE_HEALTH_AUTO_DISABLE_THRESHOLD} 次会再次自动停用。
                </AppText>
              </Card>
            ) : null}

            <View style={{ marginTop: theme.spacing.md }}>
              <Card padded={false}>
                <SourceEntryRow
                  symbol="magnifyingglass"
                  title="在该书源搜索"
                  subtitle="只使用当前书源搜索书籍并进入详情预览"
                  onPress={() =>
                    router.push({ pathname: '/source/search/[id]', params: { id: sourceId } })
                  }
                  showDivider
                />
                <SourceEntryRow
                  symbol="list.bullet"
                  title="规则编辑"
                  subtitle="可视化修改搜索、详情、目录、正文与发现规则"
                  onPress={() =>
                    router.push({ pathname: '/source/rules/[id]', params: { id: sourceId } })
                  }
                  showDivider
                />
                <SourceEntryRow
                  symbol="curlybraces"
                  title="书源变量"
                  subtitle="查看、编辑脚本读写的源变量并清除"
                  onPress={() => setVariablesVisible(true)}
                  showDivider
                />
                <SourceEntryRow
                  symbol="key"
                  title="Cookie 管理"
                  subtitle="查看当前书源保存的 Cookie 并清除"
                  onPress={() => setCookiesVisible(true)}
                  showDivider
                />
                <SourceEntryRow
                  symbol="ladybug"
                  title="书源调试"
                  subtitle="测试搜索并查看请求头、响应体与规则逐步结果"
                  onPress={() =>
                    router.push({ pathname: '/source/test/[id]', params: { id: sourceId } })
                  }
                  showDivider
                />
                <SourceEntryRow
                  symbol="person"
                  title="登录书源"
                  subtitle="按书源的登录界面填写账号，登录后自动保存凭证"
                  onPress={() =>
                    router.push({ pathname: '/source/login/[id]', params: { id: sourceId } })
                  }
                  showDivider
                />
                <SourceEntryRow
                  symbol="safari"
                  title="浏览发现页"
                  subtitle="执行书源的发现页脚本，按分类查看书籍"
                  onPress={() =>
                    router.push({ pathname: '/source/explore/[id]', params: { id: sourceId } })
                  }
                  showDivider
                />
                <SourceEntryRow
                  symbol="qrcode"
                  title="二维码分享"
                  subtitle="把当前书源 JSON 生成二维码，供其它设备扫码导入"
                  onPress={() => setQrVisible(true)}
                  showDivider
                />
                <SourceEntryRow
                  symbol="doc.text"
                  title="书源日志"
                  subtitle="查看请求、登录与解析过程记录"
                  onPress={() =>
                    router.push({ pathname: '/source/logs/[id]', params: { id: sourceId } })
                  }
                />
              </Card>
            </View>

            <View style={{ marginTop: theme.spacing.md }}>
              <Card padded={false}>
                <SwitchRow
                  label="启用书源"
                  description="关闭后不参与搜索与发现"
                  value={source.enabled}
                  onValueChange={(value) => void handleToggle({ enabled: value })}
                  showDivider
                />
                <SwitchRow
                  label="允许搜索"
                  value={source.enabledSearch}
                  onValueChange={(value) => void handleToggle({ enabledSearch: value })}
                  showDivider
                />
                <SwitchRow
                  label="允许发现"
                  value={source.enabledExplore}
                  onValueChange={(value) => void handleToggle({ enabledExplore: value })}
                />
              </Card>
            </View>
          </>
        )}

        <SourceQrShareModal
          visible={qrVisible && source !== null}
          sourceName={source?.name ?? ''}
          value={qrValue}
          onClose={() => setQrVisible(false)}
        />

        {variablesVisible && source ? (
          <SourceVariablesModal
            sourceId={sourceId}
            sourceName={source.name}
            variableComment={variableComment}
            onClose={() => setVariablesVisible(false)}
          />
        ) : null}

        {cookiesVisible && source ? (
          <SourceCookiesModal
            sourceId={sourceId}
            sourceName={source.name}
            onClose={() => setCookiesVisible(false)}
          />
        ) : null}
      </Screen>
    </>
  );
}

function InfoRow({
  label,
  value,
  valueColor = 'label',
  showDivider = false,
}: {
  label: string;
  value: string;
  valueColor?: TextColorRole;
  showDivider?: boolean;
}) {
  const theme = useAppTheme();

  return (
    <View
      style={[
        styles.row,
        {
          paddingVertical: theme.spacing.md,
          paddingHorizontal: theme.layout.cardPadding,
        },
      ]}
    >
      <AppText variant="body" color="secondaryLabel">
        {label}
      </AppText>

      <AppText variant="body" color={valueColor} numberOfLines={1} style={styles.rowValue}>
        {value}
      </AppText>

      {showDivider ? (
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
}

function formatRespondTime(value: number | null | undefined): string {
  const normalized = normalizeRespondTime(value);

  return normalized !== null ? `${normalized} ms` : '暂无';
}

function formatLastUpdateTime(timestamp: number | null | undefined): string {
  const normalized = normalizeLastUpdateTimeMs(timestamp);

  return normalized !== null ? formatDateTime(normalized) : '暂无';
}

function formatDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => `${value}`.padStart(2, '0');

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function SwitchRow({
  label,
  description,
  value,
  onValueChange,
  showDivider = false,
}: {
  label: string;
  description?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  showDivider?: boolean;
}) {
  const theme = useAppTheme();

  return (
    <View
      style={[
        styles.row,
        {
          paddingVertical: theme.spacing.md,
          paddingHorizontal: theme.layout.cardPadding,
        },
      ]}
    >
      <View style={styles.rowText}>
        <AppText variant="body">{label}</AppText>

        {description ? (
          <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: 2 }}>
            {description}
          </AppText>
        ) : null}
      </View>

      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: theme.colors.fill, true: theme.colors.accent }}
        ios_backgroundColor={theme.colors.fill}
        accessibilityLabel={label}
      />

      {showDivider ? (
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
}

const styles = StyleSheet.create({
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  noticeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  rowText: {
    flex: 1,
  },
  rowValue: {
    flexShrink: 1,
  },
  divider: {
    position: 'absolute',
    right: 0,
    bottom: 0,
  },
});
