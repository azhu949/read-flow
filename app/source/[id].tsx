import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import {
  BookOpen,
  ChevronLeft,
  Compass,
  ListChecks,
  LogIn,
  Pencil,
  ScrollText,
  Search,
  Server,
} from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Platform, StyleSheet, Switch, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { Screen } from '@/components/ui/Screen';
import { loadBookSource, updateSourceFlags, type BookSourceDetail } from '@/services/bookSources';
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
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!sourceId) {
      setStatus('error');
      setError('缺少书源参数');
      return;
    }

    setStatus((previous) => (previous === 'success' ? previous : 'loading'));

    try {
      const data = await loadBookSource(sourceId);
      setDetail(data);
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

  const handleToggle = useCallback(
    async (patch: { enabled?: boolean; enabledSearch?: boolean; enabledExplore?: boolean }) => {
      if (!sourceId) {
        return;
      }

      try {
        const next = await updateSourceFlags(sourceId, patch);
        setDetail((previous) => (previous ? { ...previous, source: next } : previous));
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
            <InfoRow label="书源地址" value={source.url} />
          </Card>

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
                icon={Search}
                title="测试搜索"
                subtitle="用关键词验证搜索地址与规则是否可用"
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
    </Screen>
  );
}

function InfoRow({
  label,
  value,
  showDivider = false,
}: {
  label: string;
  value: string;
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

      <AppText variant="body" numberOfLines={1} style={styles.rowValue}>
        {value}
      </AppText>
    </View>
  );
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
