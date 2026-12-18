import { BottomSheet, RNHostView } from '@expo/ui';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { useCallback, useRef, useState } from 'react';
import { Alert, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import QRCode from 'react-native-qrcode-svg';

import { AppText } from '@/components/ui/AppText';
import { base64DecodeToBytes, utf8Encode } from '@/engine/legado-js/encoding';
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { SourceIconButton } from '@/features/source/components/SourceIconButton';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/** 二维码版本 40、纠错级别 L 的字节模式容量上限 */
const QR_MAX_BYTES = 2953;
/** 二维码按高分辨率渲染后再等比缩放展示，导出时沿用同一矢量尺寸 */
const QR_EXPORT_SIZE = 600;

interface QrSvgHandle {
  toDataURL: (callback: (base64: string) => void) => void;
}

interface SourceQrShareModalProps {
  visible: boolean;
  sourceName: string;
  value: string;
  onClose: () => void;
}

/**
 * 书源二维码分享。
 *
 * 二维码内容就是当前书源的 Legado JSON 文本，ReadFlow 扫码页与 Legado 都能识别；
 * 单个二维码的字节上限约 2953 字节，超出时直接提示改用 JSON 文件导出。
 */
export function SourceQrShareModal({
  visible,
  sourceName,
  value,
  onClose,
}: SourceQrShareModalProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const qrRef = useRef<QrSvgHandle | null>(null);
  const [sharing, setSharing] = useState(false);
  // 关闭动画期间继续显示最后一份内容，避免高度突跳
  const [lastValue, setLastValue] = useState(value);
  const [previousValue, setPreviousValue] = useState(value);

  if (value !== previousValue) {
    setPreviousValue(value);

    if (value) {
      setLastValue(value);
    }
  }

  const shownValue = value || lastValue;

  const handleQrRef = useCallback((ref: unknown) => {
    qrRef.current = ref as QrSvgHandle | null;
  }, []);

  const byteLength = utf8Encode(shownValue).length;
  const tooLarge = byteLength > QR_MAX_BYTES;
  const qrSize = Math.max(Math.min(width - 140, 260), 180);

  const handleShare = async () => {
    if (sharing || tooLarge) {
      return;
    }

    const svg = qrRef.current;

    if (!svg) {
      Alert.alert('二维码尚未生成', '请稍后重试');
      return;
    }

    setSharing(true);

    try {
      const available = await Sharing.isAvailableAsync();

      if (!available) {
        Alert.alert('无法分享', '当前设备不支持系统分享');
        return;
      }

      const base64 = await new Promise<string>((resolve, reject) => {
        try {
          svg.toDataURL((data) => {
            if (data) {
              resolve(data);
              return;
            }

            reject(new Error('二维码图片生成失败'));
          });
        } catch (error) {
          reject(error);
        }
      });

      const normalized = base64.includes(',') ? base64.slice(base64.lastIndexOf(',') + 1) : base64;
      const file = new File(Paths.cache, `readflow-source-qr-${Date.now()}.png`);
      file.create({ overwrite: true });
      await file.write(base64DecodeToBytes(normalized));

      await Sharing.shareAsync(file.uri, {
        mimeType: 'image/png',
        dialogTitle: '分享书源二维码',
      });
    } catch (error) {
      Alert.alert('分享失败', getErrorMessage(error));
    } finally {
      setSharing(false);
    }
  };

  return (
    <BottomSheet
      isPresented={visible}
      onDismiss={onClose}
      containerColor={theme.colors.surface}
      contentPadding={{ top: 16, bottom: 0 }}
    >
      <RNHostView matchContents={{ vertical: true }}>
        <View
          style={{
            backgroundColor: theme.colors.surface,
            padding: theme.layout.cardPadding,
            paddingBottom: insets.bottom + theme.layout.cardPadding,
          }}
        >
          <View style={styles.header}>
            <AppText variant="headline">二维码分享</AppText>

            <SourceIconButton
              symbol="xmark"
              label="关闭"
              size={15}
              weight="semibold"
              tintColor={theme.colors.tertiaryLabel}
              onPress={onClose}
              boxSize={36}
            />
          </View>

          <AppText
            variant="footnote"
            color="secondaryLabel"
            numberOfLines={2}
            style={{ marginTop: theme.spacing.xs }}
          >
            {sourceName}
          </AppText>

          {tooLarge ? (
            <View
              style={[
                styles.notice,
                {
                  marginTop: theme.spacing.lg,
                  padding: theme.spacing.lg,
                  backgroundColor: theme.colors.fill,
                  borderRadius: theme.radius.md,
                },
              ]}
            >
              <AppText variant="subheadline">内容过长，无法生成二维码</AppText>

              <AppText
                variant="footnote"
                color="secondaryLabel"
                style={{ marginTop: theme.spacing.xs }}
              >
                该书源 JSON 共 {byteLength} 字节，超过单个二维码 {QR_MAX_BYTES}{' '}
                字节的上限。请改用书源页的「导出书源」保存 JSON 文件分享。
              </AppText>
            </View>
          ) : (
            <>
              <View
                style={[
                  styles.qrBox,
                  {
                    marginTop: theme.spacing.lg,
                    padding: theme.spacing.md,
                    borderRadius: theme.radius.lg,
                  },
                ]}
              >
                <View style={{ width: qrSize, height: qrSize, overflow: 'hidden' }}>
                  <View
                    style={{
                      width: QR_EXPORT_SIZE,
                      height: QR_EXPORT_SIZE,
                      transformOrigin: 'top left',
                      transform: [{ scale: qrSize / QR_EXPORT_SIZE }],
                    }}
                  >
                    {shownValue ? (
                      <QRCode
                        value={shownValue}
                        size={QR_EXPORT_SIZE}
                        ecl="L"
                        color="#000000"
                        backgroundColor="#FFFFFF"
                        quietZone={Math.round(QR_EXPORT_SIZE * 0.06)}
                        getRef={handleQrRef}
                      />
                    ) : null}
                  </View>
                </View>
              </View>

              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.md, textAlign: 'center' }}
              >
                用 ReadFlow 或 Legado 扫码导入，二维码内容为当前书源 JSON（{byteLength} 字节）
              </AppText>
            </>
          )}

          <View style={[styles.actions, { marginTop: theme.spacing.lg }]}>
            {!tooLarge ? (
              <SourceActionButton
                label={sharing ? '正在生成图片' : '分享二维码图片'}
                symbol="square.and.arrow.up"
                variant="secondary"
                onPress={() => {
                  void handleShare();
                }}
                disabled={sharing}
              />
            ) : null}

            <SourceActionButton label="关闭" onPress={onClose} />
          </View>
        </View>
      </RNHostView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  notice: {
    alignItems: 'flex-start',
  },
  qrBox: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 12,
  },
});
