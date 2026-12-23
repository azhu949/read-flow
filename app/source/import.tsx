import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { FormField } from '@/components/ui/FormField';
import { Screen } from '@/components/ui/Screen';
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import { confirmInsecureSourceUrl } from '@/features/source/insecureUrlConfirm';
import {
  PRESERVE_LOCAL_SOURCE_STATE,
  SOURCE_FILE_MAX_BYTES,
  importLegadoSources,
  importLegadoSourcesFromUrl,
  isSourceTextTooLarge,
  type SourceImportResult,
} from '@/services/bookSources';
import { useAppStore } from '@/stores/appStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import { isLegadoDeepLink, readLegadoDeepLinkSource } from '@/utils/legadoDeepLink';

const EMPTY_HINT =
  '支持 Legado 书源数组、单个书源对象、{ bookSources: [...] } 与 JS 单文件书源；剪贴板中的 http(s) 地址或 legado:// 链接会填入下方「从地址导入」。';

/** 从剪贴板内容里识别可直接下载的书源地址 */
function readClipboardSourceUrl(value: string): string | null {
  const target = isLegadoDeepLink(value) ? readLegadoDeepLinkSource(value) : value;

  return target && /^https?:\/\//i.test(target) ? target : null;
}

const SOURCE_FILE_MAX_MB = SOURCE_FILE_MAX_BYTES / 1024 / 1024;

/** 粘贴链路与下载链路共用同一体积上限，超出时引导改用地址导入 */
function alertSourceTextTooLarge(): void {
  Alert.alert(
    '书源文本过大',
    `内容超过 ${SOURCE_FILE_MAX_MB}MB，请改用「从地址导入」，避免输入框卡死。`,
  );
}

function describeResult(result: SourceImportResult): string {
  const lines = [`新增 ${result.imported} 个`, `更新 ${result.updated} 个`];

  if (result.skipped > 0) {
    lines.push(`跳过 ${result.skipped} 个`);
  }

  if (result.groupsCreated > 0) {
    lines.push(`新建分组 ${result.groupsCreated} 个`);
  }

  return lines.join(' · ');
}

/**
 * 书源导入：剪贴板、地址与扫码同一入口。
 *
 * 二维码只是把内容交给同一个导入链路，扫码页负责取到文本或地址。
 */
export default function SourceImportScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: string; url?: string; ts?: string }>();
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);

  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<'clipboard' | 'url' | 'text' | null>(null);
  const clipboardLoaded = useRef(false);
  const deepLinkHandledRef = useRef<string | null>(null);

  const goBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  }, [router]);

  const finishImport = useCallback(
    (result: SourceImportResult) => {
      Alert.alert('导入完成', describeResult(result), [
        { text: '继续导入', style: 'cancel' },
        { text: '返回书源', onPress: goBack },
      ]);
    },
    [goBack],
  );

  const readClipboard = useCallback(async () => {
    try {
      const content = await Clipboard.getStringAsync();

      if (!content.trim()) {
        Alert.alert('剪贴板为空', '先复制书源文本或书源地址，再点这里。');
        return;
      }

      const trimmed = content.trim();
      const remoteUrl = readClipboardSourceUrl(trimmed);

      if (remoteUrl) {
        setUrl(remoteUrl);
        Alert.alert('已识别书源地址', '已填入下方「从地址导入」，请确认后点击导入。');
        return;
      }

      if (isSourceTextTooLarge(trimmed)) {
        alertSourceTextTooLarge();
        return;
      }

      setText(trimmed);
    } catch (error) {
      Alert.alert('读取剪贴板失败', getErrorMessage(error));
    }
  }, []);

  useEffect(() => {
    if (params.mode !== 'clipboard' || clipboardLoaded.current) {
      return;
    }

    clipboardLoaded.current = true;
    void readClipboard();
  }, [params.mode, readClipboard]);

  const handlePaste = async () => {
    if (busy) {
      return;
    }

    setBusy('clipboard');

    try {
      await readClipboard();
    } finally {
      setBusy(null);
    }
  };

  /** 受控 multiline 输入框吞下几 MB 文本会卡住主线程，超限直接拒绝 */
  const handleChangeText = (value: string) => {
    if (isSourceTextTooLarge(value)) {
      alertSourceTextTooLarge();
      return;
    }

    setText(value);
  };

  const handleImportText = async () => {
    if (busy) {
      return;
    }

    if (!text.trim()) {
      Alert.alert('没有内容', '请粘贴书源文本，或先从剪贴板读取。');
      return;
    }

    if (isSourceTextTooLarge(text)) {
      alertSourceTextTooLarge();
      return;
    }

    setBusy('text');

    try {
      const result = await importLegadoSources(text, PRESERVE_LOCAL_SOURCE_STATE);
      setText('');
      finishImport(result);
    } catch (error) {
      Alert.alert('导入失败', getErrorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const handleImportUrl = useCallback(
    async (overrideUrl?: string) => {
      if (busy) {
        return;
      }

      const targetUrl = overrideUrl ?? url;

      // 明文 http 下载的规则会在本地执行脚本，下载前先让用户确认这一次
      if (!(await confirmInsecureSourceUrl(targetUrl))) {
        return;
      }

      setBusy('url');

      try {
        const result = await importLegadoSourcesFromUrl(targetUrl, PRESERVE_LOCAL_SOURCE_STATE);
        setUrl('');
        finishImport(result);
      } catch (error) {
        Alert.alert('导入失败', getErrorMessage(error));
      } finally {
        setBusy(null);
      }
    },
    [busy, url, finishImport],
  );

  // 外部 legado://import/bookSource?src= 链接由 +native-intent 重定向到本页并带上 mode/url。
  // 这里只回填地址，由用户核对后手动点击「从地址导入」，避免外部链接静默写入或覆盖书源。
  useEffect(() => {
    if (params.mode !== 'deeplink' || bootstrapStatus !== 'ready') {
      return;
    }

    const targetUrl = typeof params.url === 'string' ? params.url.trim() : '';

    if (!/^https?:\/\//i.test(targetUrl)) {
      return;
    }

    const handledKey = `${targetUrl}#${params.ts ?? ''}`;

    if (deepLinkHandledRef.current === handledKey) {
      return;
    }

    deepLinkHandledRef.current = handledKey;
    setUrl(targetUrl);
    Alert.alert(
      '已填入外部书源地址',
      '该地址来自外部链接，可能覆盖已有同地址书源。请核对地址可靠后，手动点击「从地址导入」。',
    );
  }, [params.mode, params.url, params.ts, bootstrapStatus]);

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <SourceNavButton symbol="chevron.left" label="返回" onPress={goBack} />
        <AppText variant="headline" numberOfLines={1} style={styles.headerTitle}>
          导入书源
        </AppText>
        <SourceNavButton
          symbol="qrcode.viewfinder"
          label="扫码导入"
          onPress={() => router.push('/source/scan')}
        />
      </View>

      <AppText
        variant="footnote"
        color="tertiaryLabel"
        style={{ marginTop: theme.spacing.md, marginHorizontal: theme.spacing.xs }}
      >
        已有相同地址的书源会被更新，本地 id、分组与手动启停保持不变。
      </AppText>

      <Card style={{ marginTop: theme.spacing.lg, gap: theme.spacing.lg }}>
        <View>
          <AppText variant="footnote" color="secondaryLabel">
            书源内容
          </AppText>

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: 2 }}>
            {EMPTY_HINT}
          </AppText>
        </View>

        <FormField
          label="粘贴书源文本"
          value={text}
          onChangeText={handleChangeText}
          placeholder='例如：[{"bookSourceName":"示例","bookSourceUrl":"https://example.com"}]'
          hint={`单个文本上限 ${SOURCE_FILE_MAX_MB}MB，更大的合集请改用「从地址导入」。`}
          multiline
          autoCapitalize="none"
        />

        <View style={[styles.actionRow, { gap: theme.spacing.sm }]}>
          <SourceActionButton
            label={busy === 'clipboard' ? '读取中' : '读取剪贴板'}
            symbol="doc.on.clipboard"
            variant="secondary"
            flex
            busy={busy === 'clipboard'}
            disabled={busy !== null}
            onPress={() => {
              void handlePaste();
            }}
          />

          <SourceActionButton
            label={busy === 'text' ? '导入中' : '导入文本'}
            symbol="tray.and.arrow.up"
            flex
            busy={busy === 'text'}
            disabled={busy !== null}
            onPress={() => {
              void handleImportText();
            }}
          />
        </View>
      </Card>

      <Card style={{ marginTop: theme.spacing.lg, gap: theme.spacing.lg }}>
        <View>
          <AppText variant="footnote" color="secondaryLabel">
            从地址导入
          </AppText>

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: 2 }}>
            下载远程书源 JSON 后导入，UA 与超时跟随「网络设置」。
          </AppText>
        </View>

        <FormField
          label="书源地址"
          value={url}
          onChangeText={setUrl}
          placeholder="https://example.com/bookSource.json"
          keyboardType="url"
          autoCapitalize="none"
        />

        <SourceActionButton
          label={busy === 'url' ? '下载中' : '从地址导入'}
          symbol="link"
          fullWidth
          busy={busy === 'url'}
          disabled={busy !== null}
          onPress={() => {
            void handleImportUrl();
          }}
        />
      </Card>

      <Card style={{ marginTop: theme.spacing.lg, gap: theme.spacing.sm }}>
        <AppText variant="footnote" color="secondaryLabel">
          扫码导入
        </AppText>

        <AppText variant="caption1" color="tertiaryLabel">
          支持书源文本生成的二维码、legado:// 分享链接，以及指向书源 JSON 的网址。
        </AppText>

        <SourceActionButton
          label="打开相机扫码"
          symbol="qrcode.viewfinder"
          variant="secondary"
          fullWidth
          onPress={() => router.push('/source/scan')}
        />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
  },
  actionRow: {
    flexDirection: 'row',
  },
});
