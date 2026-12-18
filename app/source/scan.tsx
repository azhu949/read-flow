import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Linking, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import { confirmInsecureSourceUrl } from '@/features/source/insecureUrlConfirm';
import {
  PRESERVE_LOCAL_SOURCE_STATE,
  importLegadoSources,
  importLegadoSourcesFromUrl,
  type SourceImportResult,
} from '@/services/bookSources';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import { isLegadoDeepLink, readLegadoDeepLinkSource } from '@/utils/legadoDeepLink';

/** 顶部导航按钮的可点区域 */
const NAV_BUTTON_SIZE = 44;

/**
 * 扫码导入书源。
 *
 * 二维码里可能是三种内容：
 * - 书源 JSON 文本（书源分享码常见做法）
 * - legado://import/bookSource?src=<书源地址>
 * - 指向书源 JSON 的 http(s) 地址
 * 三种最终都走同一套导入逻辑，这里只负责取出内容。
 */

function describeResult(result: SourceImportResult): string {
  const parts = [`新增 ${result.imported} 个`, `更新 ${result.updated} 个`];

  if (result.skipped > 0) {
    parts.push(`跳过 ${result.skipped} 个`);
  }

  if (result.groupsCreated > 0) {
    parts.push(`新建分组 ${result.groupsCreated} 个`);
  }

  return parts.join(' · ');
}

/** 取出可直接下载的远程地址；内容不是地址时返回 null */
function readRemoteUrl(value: string): string | null {
  return /^https?:\/\//i.test(value) ? value : null;
}

export default function SourceScanScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const [permission, requestPermission, getPermission] = useCameraPermissions();

  const [busy, setBusy] = useState(false);
  const [scannedCode, setScannedCode] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lockedRef = useRef(false);

  // 从系统设置返回时重新读取权限，避免页面停在旧的拒绝态
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void getPermission();
      }
    });

    return () => {
      subscription.remove();
    };
  }, [getPermission]);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  };

  const handlePayload = useCallback(async (raw: string) => {
    const value = raw.trim();

    if (!value) {
      setError('二维码内容为空');
      return;
    }

    setBusy(true);
    setError(null);

    try {
      const target = isLegadoDeepLink(value) ? readLegadoDeepLinkSource(value) : null;
      const remoteUrl = readRemoteUrl(target ?? value);

      if (remoteUrl) {
        if (!(await confirmInsecureSourceUrl(remoteUrl))) {
          setError('已取消：该地址使用明文 http，没有下载书源');
          return;
        }

        const outcome = await importLegadoSourcesFromUrl(remoteUrl, PRESERVE_LOCAL_SOURCE_STATE);
        setResult(describeResult(outcome));
        return;
      }

      const text = target || value;

      if (!/^[[{]/.test(text)) {
        setError('二维码内容不是书源 JSON、legado:// 链接或书源地址');
        return;
      }

      const outcome = await importLegadoSources(text, PRESERVE_LOCAL_SOURCE_STATE);
      setResult(describeResult(outcome));
    } catch (scanError) {
      setError(getErrorMessage(scanError));
    } finally {
      setBusy(false);
    }
  }, []);

  const handleBarcode = (barcode: BarcodeScanningResult) => {
    if (lockedRef.current) {
      return;
    }

    lockedRef.current = true;
    setScannedCode(barcode.data ?? '');
    void handlePayload(barcode.data ?? '');
  };

  const resetScanner = () => {
    lockedRef.current = false;
    setScannedCode(null);
    setResult(null);
    setError(null);
  };

  const renderCamera = () => {
    if (!permission) {
      return (
        <View style={[styles.centered, { gap: theme.spacing.sm }]}>
          <ActivityIndicator color={theme.colors.secondaryLabel} />
          <AppText variant="footnote" color="secondaryLabel">
            正在检查相机权限
          </AppText>
        </View>
      );
    }

    if (!permission.granted) {
      const mustOpenSettings = permission.canAskAgain === false;

      return (
        <View
          style={[styles.centered, { gap: theme.spacing.md, paddingHorizontal: theme.spacing.lg }]}
        >
          <SymbolView name="qrcode.viewfinder" size={40} tintColor={theme.colors.tertiaryLabel} />

          <AppText variant="body" style={{ textAlign: 'center' }}>
            需要相机权限才能扫码
          </AppText>

          <AppText variant="footnote" color="secondaryLabel" style={{ textAlign: 'center' }}>
            相机只用于识别书源二维码，不会保存或上传画面。
          </AppText>

          <SourceActionButton
            label={mustOpenSettings ? '打开系统设置后重试' : '授予相机权限'}
            onPress={() => {
              if (mustOpenSettings) {
                void Linking.openSettings().catch(() => {
                  Alert.alert('无法打开系统设置', '请手动前往系统设置开启相机权限');
                });
                return;
              }

              void requestPermission();
            }}
          />
        </View>
      );
    }

    return (
      <>
        <CameraView
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={scannedCode ? undefined : handleBarcode}
        />

        <View pointerEvents="none" style={styles.overlay}>
          <View style={[styles.frame, { borderColor: theme.colors.accent }]} />

          <AppText
            variant="footnote"
            // 文字叠加在相机取景画面上，固定白色以保证任意画面下都可读
            style={{ color: '#FFFFFF', marginTop: theme.spacing.md, textAlign: 'center' }}
          >
            {busy ? '正在导入书源' : '把书源二维码放进框内'}
          </AppText>
        </View>
      </>
    );
  };

  return (
    <Screen>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <SourceNavButton symbol="chevron.left" label="返回" onPress={goBack} />
        <AppText variant="headline" numberOfLines={1} style={styles.headerTitle}>
          扫码导入
        </AppText>
        <View style={styles.headerSpacer} />
      </View>

      <View
        style={[
          styles.cameraBox,
          {
            backgroundColor: theme.colors.fill,
            borderRadius: theme.radius.xl,
            marginTop: theme.spacing.md,
          },
        ]}
      >
        {renderCamera()}
      </View>

      {busy ? (
        <View style={[styles.status, { marginTop: theme.spacing.md }]}>
          <ActivityIndicator color={theme.colors.secondaryLabel} />
          <AppText variant="footnote" color="secondaryLabel">
            正在写入书源
          </AppText>
        </View>
      ) : null}

      {result ? (
        <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.sm }}>
          <View style={styles.cardHeader}>
            <SymbolView name="checkmark.circle.fill" size={17} tintColor={theme.colors.accent} />
            <AppText variant="subheadline">导入完成</AppText>
          </View>

          <AppText variant="footnote" color="secondaryLabel">
            {result}
          </AppText>

          <View style={[styles.actions, { marginTop: theme.spacing.sm, gap: theme.spacing.sm }]}>
            <SourceActionButton
              label="继续扫描"
              symbol="arrow.clockwise"
              variant="secondary"
              flex
              onPress={resetScanner}
            />
            <SourceActionButton label="返回书源" flex onPress={goBack} />
          </View>
        </Card>
      ) : null}

      {error ? (
        <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.sm }}>
          <View style={styles.cardHeader}>
            <SymbolView
              name="exclamationmark.triangle.fill"
              size={16}
              tintColor={theme.colors.danger}
            />
            <AppText variant="subheadline" color="danger">
              扫描失败
            </AppText>
          </View>

          <AppText variant="footnote" color="secondaryLabel">
            {error}
          </AppText>

          <View style={[styles.actions, { marginTop: theme.spacing.sm, gap: theme.spacing.sm }]}>
            <SourceActionButton
              label="重新扫描"
              symbol="arrow.clockwise"
              flex
              onPress={resetScanner}
            />
            <SourceActionButton label="返回书源" variant="secondary" flex onPress={goBack} />
          </View>
        </Card>
      ) : null}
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
  headerSpacer: {
    width: NAV_BUTTON_SIZE,
  },
  cameraBox: {
    flex: 1,
    overflow: 'hidden',
    justifyContent: 'center',
  },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  frame: {
    width: 240,
    height: 240,
    borderRadius: 16,
    borderWidth: 2,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  status: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  actions: {
    flexDirection: 'row',
  },
});
