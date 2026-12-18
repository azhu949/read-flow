import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Platform, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { SourceEmptyState } from '@/features/source/components/SourceEmptyState';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import type { SourceDebugLog } from '@/domain';
import { clearSourceDebugLogs, loadSourceDebugLogs } from '@/services/sourceDebugLogs';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const LOG_LIMIT = 100;

const LEVEL_LABEL: Record<SourceDebugLog['level'], string> = {
  debug: '请求',
  info: '信息',
  warn: '警告',
  error: '错误',
};

type LevelColor = 'accent' | 'secondaryLabel' | 'warning' | 'danger';

function levelColor(level: SourceDebugLog['level']): LevelColor {
  if (level === 'error') {
    return 'danger';
  }

  if (level === 'warn') {
    return 'warning';
  }

  if (level === 'debug') {
    return 'accent';
  }

  return 'secondaryLabel';
}

function formatLogTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => `${value}`.padStart(2, '0');

  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}:${pad(date.getSeconds())}`;
}

/**
 * 书源日志。
 *
 * 记录脚本发出的请求、服务端响应与解析结果，用于排查登录态、
 * 规则失效等问题。请求里的 Cookie 已在写入时脱敏。
 */
export default function SourceLogsScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const sourceId = typeof params.id === 'string' ? params.id : '';

  const [logs, setLogs] = useState<SourceDebugLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (!sourceId) {
      setError('缺少书源参数');
      setLoading(false);
      return;
    }

    try {
      const data = await loadSourceDebugLogs(sourceId, LOG_LIMIT);
      setLogs(data);
      setError(null);
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    } finally {
      setLoading(false);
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

  const copyAll = useCallback(async () => {
    if (logs.length === 0) {
      return;
    }

    const text = logs
      .map((log) => {
        const head = `[${LEVEL_LABEL[log.level]}] ${formatLogTime(log.createdAt)} ${log.message}`;

        return log.detail ? `${head}\n${log.detail}` : head;
      })
      .join('\n\n');

    await Clipboard.setStringAsync(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }, [logs]);

  const confirmClear = useCallback(() => {
    if (logs.length === 0 || !sourceId) {
      return;
    }

    Alert.alert('清空日志', '将删除这本书源的全部记录，操作无法撤销。', [
      { text: '取消', style: 'cancel' },
      {
        text: '清空',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await clearSourceDebugLogs(sourceId);
              setLogs([]);
            } catch (clearError) {
              Alert.alert('清空失败', getErrorMessage(clearError));
            }
          })();
        },
      },
    ]);
  }, [logs.length, sourceId]);

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <SourceNavButton symbol="chevron.left" label="返回" onPress={goBack} />
        <AppText variant="headline">书源日志</AppText>
        <View style={styles.headerActions}>
          <SourceNavButton symbol="arrow.clockwise" label="刷新" onPress={() => void load()} />
          <SourceNavButton symbol="trash" label="清空日志" onPress={confirmClear} />
        </View>
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.sm }}>
        记录书源脚本与规则流程发出的请求与响应，最多保留最近 {LOG_LIMIT} 条。请求头与 Cookie
        已脱敏，只保留长度与首尾四位；需要查看完整请求头、响应体或规则逐步结果时，请使用书源详情里的「书源调试」。
      </AppText>

      {loading ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.xxl }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            正在读取日志
          </AppText>
        </View>
      ) : error ? (
        <SourceEmptyState
          symbol="doc.text"
          title="日志读取失败"
          description={error}
          actionLabel="重试"
          onAction={() => void load()}
        />
      ) : logs.length === 0 ? (
        <SourceEmptyState
          symbol="doc.text"
          title="还没有日志"
          description="执行书源的登录、搜索或发现操作后，请求与解析记录会出现在这里。"
        />
      ) : (
        <>
          <View style={{ marginTop: theme.spacing.md }}>
            <SourceActionButton
              label={copied ? '已复制' : '复制全部日志'}
              variant="secondary"
              symbol={copied ? 'checkmark' : 'doc.on.doc'}
              onPress={() => void copyAll()}
            />
          </View>

          <Card padded={false} style={{ marginTop: theme.spacing.md }}>
            {logs.map((log, index) => (
              <View
                key={log.id}
                style={{
                  paddingVertical: theme.spacing.md,
                  paddingHorizontal: theme.layout.cardPadding,
                  borderBottomWidth: index === logs.length - 1 ? 0 : theme.layout.hairline,
                  borderBottomColor: theme.colors.separator,
                }}
              >
                <View style={styles.logHead}>
                  <AppText variant="caption1" color={levelColor(log.level)}>
                    {LEVEL_LABEL[log.level]}
                  </AppText>

                  <AppText variant="caption1" color="tertiaryLabel">
                    {formatLogTime(log.createdAt)}
                  </AppText>
                </View>

                <AppText variant="footnote" selectable style={{ marginTop: 4 }}>
                  {log.message}
                </AppText>

                {log.detail ? (
                  <AppText
                    selectable
                    style={[styles.detail, { color: theme.colors.secondaryLabel }]}
                  >
                    {log.detail}
                  </AppText>
                ) : null}
              </View>
            ))}
          </Card>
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
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  logHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  detail: {
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
    fontSize: 11,
    lineHeight: 16,
    marginTop: 6,
  },
});
