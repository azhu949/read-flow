import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import {
  BookOpen,
  ChevronLeft,
  Compass,
  Cookie,
  ListChecks,
  LogIn,
  Pencil,
  QrCode,
  ScrollText,
  Search,
  Server,
  Variable,
} from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Platform, StyleSheet, Switch, View } from 'react-native';

import { AppText, type TextColorRole } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { Screen } from '@/components/ui/Screen';
import { SourceCookiesModal } from '@/features/source/components/SourceCookiesModal';
import { SourceQrShareModal } from '@/features/source/components/SourceQrShareModal';
import { SourceVariablesModal } from '@/features/source/components/SourceVariablesModal';
import {
  buildLegadoSourceJson,
  loadBookSource,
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
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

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

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  };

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

  const formattedConfig = useMemo(() => {
    if (!source) {
      return '';
    }

    try {
      return JSON.stringify(JSON.parse(source.rawConfig), null, 2);
    } catch {
      return source.rawConfig;
    }
  }, [source]);

  const qrValue = useMemo(() => {
    if (!qrVisible || !source) {
      return '';
    }

    return buildLegadoSourceJson(source, detail?.groupName ?? null, false);
  }, [qrVisible, source, detail?.groupName]);

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />

        {source ? (
          <IconButton
            icon={Pencil}
            label="编辑书源"
            onPress={() => router.push({ pathname: '/source/edit/[id]', params: { id: sourceId } })}
          />
        ) : null}
      </View>

      {status === 'error' ? (
        <EmptyState
          icon={Server}
          title="书源加载失败"
          description={error ?? '请稍后重试'}
          actionLabel="重试"
          onActionPress={load}
        />
      ) : !source ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            正在读取书源
          </AppText>
        </View>
      ) : (
        <>
          <AppText
            variant="title2"
            numberOfLines={2}
            style={{ marginTop: theme.spacing.lg, textAlign: 'center' }}
          >
            {source.name}
          </AppText>

          <AppText
            variant="footnote"
            color="secondaryLabel"
            numberOfLines={1}
            style={{ marginTop: theme.spacing.xs, textAlign: 'center' }}
          >
            {source.url}
          </AppText>

          <Card padded={false} style={{ marginTop: theme.spacing.xl }}>
            <InfoRow label="分组" value={detail?.groupName ?? '未分组'} showDivider />
            <InfoRow label="权重" value={String(source.weight)} showDivider />
            <InfoRow label="书源地址" value={source.url} showDivider />
            <InfoRow
              label="失效等级"
              value={describeSourceHealthLevel(healthLevel)}
              valueColor={healthColor}
            />
          </Card>

          {source.lastError ? (
            <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.xs }}>
              <AppText variant="footnote" color="secondaryLabel">
                最近错误
              </AppText>

              <AppText
                variant="footnote"
                color={healthLevel === 'failed' ? 'danger' : 'warning'}
                selectable
              >
                {source.lastError}
              </AppText>

              {source.lastErrorAt ? (
                <AppText variant="caption1" color="tertiaryLabel">
                  {formatHealthTime(source.lastErrorAt)}
                  {health && health.consecutiveFailures > 0
                    ? ` · 连续失败 ${health.consecutiveFailures} 次`
                    : ''}
                </AppText>
              ) : null}
            </Card>
          ) : null}

          {isAutoDisabled ? (
            <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.xs }}>
              <AppText variant="footnote" color="secondaryLabel">
                自动停用
              </AppText>

              <AppText variant="caption1" color="danger">
                已连续失败达到阈值并自动停用；打开下方「启用书源」会重置失败计数，连续失败{' '}
                {SOURCE_HEALTH_AUTO_DISABLE_THRESHOLD} 次会再次自动停用。
              </AppText>
            </Card>
          ) : null}

          <View style={{ marginTop: theme.spacing.md }}>
            <Card padded={false}>
              <ListRow
                icon={BookOpen}
                title="在该书源搜索"
                subtitle="只使用当前书源搜索书籍并进入详情预览"
                onPress={() =>
                  router.push({ pathname: '/source/search/[id]', params: { id: sourceId } })
                }
                showDivider
              />
              <ListRow
                icon={ListChecks}
                title="规则编辑"
                subtitle="可视化修改搜索、详情、目录、正文与发现规则"
                onPress={() =>
                  router.push({ pathname: '/source/rules/[id]', params: { id: sourceId } })
                }
                showDivider
              />
              <ListRow
                icon={Variable}
                title="书源变量"
                subtitle="查看脚本读写的源变量并清除"
                onPress={() => setVariablesVisible(true)}
                showDivider
              />
              <ListRow
                icon={Cookie}
                title="Cookie 管理"
                subtitle="查看当前书源保存的 Cookie 并清除"
                onPress={() => setCookiesVisible(true)}
                showDivider
              />
              <ListRow
                icon={Search}
                title="书源调试"
                subtitle="测试搜索并查看请求头、响应体与规则逐步结果"
                onPress={() =>
                  router.push({ pathname: '/source/test/[id]', params: { id: sourceId } })
                }
                showDivider
              />
              <ListRow
                icon={LogIn}
                title="登录书源"
                subtitle="按书源的登录界面填写账号，登录后自动保存凭证"
                onPress={() =>
                  router.push({ pathname: '/source/login/[id]', params: { id: sourceId } })
                }
                showDivider
              />
              <ListRow
                icon={Compass}
                title="浏览发现页"
                subtitle="执行书源的发现页脚本，按分类查看书籍"
                onPress={() =>
                  router.push({ pathname: '/source/explore/[id]', params: { id: sourceId } })
                }
                showDivider
              />
              <ListRow
                icon={QrCode}
                title="二维码分享"
                subtitle="把当前书源 JSON 生成二维码，供其它设备扫码导入"
                onPress={() => setQrVisible(true)}
                showDivider
              />
              <ListRow
                icon={ScrollText}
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

          <View style={{ marginTop: theme.layout.sectionGap }}>
            <View style={styles.sectionHeader}>
              <AppText variant="headline">原始配置</AppText>
              <AppText variant="caption1" color="tertiaryLabel">
                完整保留
              </AppText>
            </View>

            <Card style={{ marginTop: theme.spacing.md }}>
              <AppText
                selectable
                style={{
                  fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
                  fontSize: 11,
                  lineHeight: 16,
                  color: theme.colors.secondaryLabel,
                }}
              >
                {formattedConfig}
              </AppText>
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
          borderBottomWidth: showDivider ? theme.layout.hairline : 0,
          borderBottomColor: theme.colors.separator,
        },
      ]}
    >
      <AppText variant="body" color="secondaryLabel">
        {label}
      </AppText>

      <AppText variant="body" color={valueColor} numberOfLines={1} style={styles.rowValue}>
        {value}
      </AppText>
    </View>
  );
}

function formatHealthTime(timestamp: number): string {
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
          borderBottomWidth: showDivider ? theme.layout.hairline : 0,
          borderBottomColor: theme.colors.separator,
        },
      ]}
    >
      <View style={styles.rowText}>
        <AppText variant="body">{label}</AppText>

        {description ? (
          <AppText variant="caption1" color="secondaryLabel" style={{ marginTop: 2 }}>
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
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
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
});
