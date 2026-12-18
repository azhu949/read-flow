import { useFocusEffect, useRouter } from 'expo-router';
import { ChevronLeft, Share, Trash2 } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { Alert, Platform, StyleSheet, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { exportDiagnosticReport } from '@/services/diagnostics';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import { formatFileSize } from '@/utils/format';
import {
  RUNTIME_LOG_MAX_BYTES,
  RUNTIME_LOG_MAX_LINES,
  clearRuntimeLogs,
  readRuntimeLogs,
} from '@/utils/logger';

const DISPLAY_LINE_LIMIT = 200;

/**
 * 运行日志与诊断导出。
 *
 * 展示应用级运行日志（最近 200 条，完整内容最多约 500 条 / 512KB），
 * 支持清空日志与导出包含系统信息、存储概览、设置摘要的诊断报告。
 */
export default function DiagnosticsScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [lines, setLines] = useState<string[]>([]);
  const [bytes, setBytes] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    try {
      const snapshot = await readRuntimeLogs();
      setLines(snapshot.entries);
      setBytes(snapshot.bytes);
      setLoadError(null);
    } catch (error) {
      setLoadError(getErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, []);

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

    router.replace('/settings');
  };

  const handleExport = async () => {
    if (exporting) {
      return;
    }

    setExporting(true);

    try {
      const result = await exportDiagnosticReport();

      if (result === 'unavailable') {
        Alert.alert('无法导出', '当前设备不支持系统分享');
      }
    } catch (error) {
      Alert.alert('导出失败', getErrorMessage(error));
    } finally {
      setExporting(false);
    }
  };

  const handleClear = () => {
    if (exporting || lines.length === 0) {
      return;
    }

    Alert.alert('清空运行日志', '将删除全部运行日志，已导出的文件不受影响，操作无法撤销。', [
      { text: '取消', style: 'cancel' },
      {
        text: '清空',
        style: 'destructive',
        onPress: () => {
          setLines([]);
          setBytes(0);
          void clearRuntimeLogs().catch((error) => {
            Alert.alert('清空失败', getErrorMessage(error));
          });
        },
      },
    ]);
  };

  const displayedLines = lines.slice(-DISPLAY_LINE_LIMIT);

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>

        <AppText variant="headline">运行日志</AppText>

        <View style={[styles.headerSide, styles.headerActions]}>
          <IconButton
            icon={Share}
            label="导出诊断"
            onPress={() => {
              void handleExport();
            }}
          />
        </View>
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
        记录应用运行中的信息、警告、错误与未捕获异常，最多保留约 {RUNTIME_LOG_MAX_LINES} 条、{' '}
        {formatFileSize(RUNTIME_LOG_MAX_BYTES)}，写入文档目录
        logs/readflow.log。导出的诊断报告包含最近日志、应用与系统信息、存储概览与设置摘要，不包含
        Cookie、密码与书源规则正文；书源请求明细请在对应书源日志中查看。
      </AppText>

      {loading ? (
        <Card style={{ marginTop: theme.spacing.md, alignItems: 'center' }}>
          <AppText variant="footnote" color="secondaryLabel">
            正在读取日志
          </AppText>
        </Card>
      ) : loadError ? (
        <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.sm }}>
          <AppText variant="subheadline">日志读取失败</AppText>
          <AppText variant="footnote" color="secondaryLabel">
            {loadError}
          </AppText>
          <AppButton label="重试" variant="secondary" onPress={() => void load()} />
        </Card>
      ) : lines.length === 0 ? (
        <Card style={{ marginTop: theme.spacing.md, alignItems: 'center', gap: theme.spacing.xs }}>
          <AppText variant="subheadline" color="secondaryLabel">
            暂无运行日志
          </AppText>
          <AppText variant="footnote" color="tertiaryLabel" style={{ textAlign: 'center' }}>
            应用启动与运行中的信息、警告、错误和未捕获异常会记录在这里。
          </AppText>
        </Card>
      ) : (
        <Card style={{ marginTop: theme.spacing.md }}>
          <AppText
            variant="footnote"
            color="secondaryLabel"
            style={{ marginBottom: theme.spacing.sm }}
          >
            共 {lines.length} 条 · {formatFileSize(bytes)}
            {lines.length > DISPLAY_LINE_LIMIT
              ? ` · 页面显示最近 ${DISPLAY_LINE_LIMIT} 条，导出包含完整日志`
              : ''}
          </AppText>

          <AppText selectable style={[styles.logText, { color: theme.colors.secondaryLabel }]}>
            {displayedLines.join('\n')}
          </AppText>
        </Card>
      )}

      {lines.length > 0 ? (
        <View style={{ marginTop: theme.layout.sectionGap }}>
          <AppButton
            label="清空运行日志"
            icon={Trash2}
            variant="secondary"
            fullWidth
            disabled={exporting}
            onPress={handleClear}
          />
        </View>
      ) : null}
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
    width: 44,
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerActions: {
    justifyContent: 'flex-end',
  },
  logText: {
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
    fontSize: 11,
    lineHeight: 16,
  },
});
