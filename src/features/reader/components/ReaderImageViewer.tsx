import { Image } from 'expo-image';
import { Minus, Plus, Share, X } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { shareReaderImage } from '@/services/readerImages';
import { getErrorMessage } from '@/utils/errors';

export interface ReaderImageViewerImage {
  /** 图片地址：远程 http(s) 或内联 data URL */
  uri: string;
  themeFingerprint?: string;
  alt: string;
  /** 用于远程图片加载与保存的 Referer，可为空 */
  referer?: string | null;
}

export interface ReaderImageViewerProps {
  image: ReaderImageViewerImage;
  onClose: () => void;
}

const MIN_SCALE = 1;
const MAX_SCALE = 5;
const ZOOM_STEP = 1.25;

interface ViewerState {
  scale: number;
  x: number;
  y: number;
  mode: 'none' | 'pan' | 'pinch';
  startScale: number;
  startDistance: number;
  startX: number;
  startY: number;
  startTranslateX: number;
  startTranslateY: number;
}

const INITIAL_VIEWER_STATE: ViewerState = {
  scale: MIN_SCALE,
  x: 0,
  y: 0,
  mode: 'none',
  startScale: MIN_SCALE,
  startDistance: 1,
  startX: 0,
  startY: 0,
  startTranslateX: 0,
  startTranslateY: 0,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function touchDistance(touches: readonly { pageX: number; pageY: number }[]): number {
  const first = touches[0];
  const second = touches[1];

  if (!first || !second) {
    return 0;
  }

  return Math.hypot(second.pageX - first.pageX, second.pageY - first.pageY);
}

/** 限制缩放后的图片不拖出可视区域 */
function clampViewport(state: ViewerState, width: number, height: number): ViewerState {
  const scale = clamp(state.scale, MIN_SCALE, MAX_SCALE);
  const maxX = Math.max(0, (width * scale - width) / 2);
  const maxY = Math.max(0, (height * scale - height) / 2);

  return {
    ...state,
    scale,
    x: clamp(state.x, -maxX, maxX),
    y: clamp(state.y, -maxY, maxY),
  };
}

/**
 * 正文图片全屏查看器。
 *
 * 支持双指缩放、放大后单指拖动与加减按钮微调；右上角关闭，
 * 底部提供保存 / 分享（下载到缓存后调起系统分享面板）。
 */
export function ReaderImageViewer({ image, onClose }: ReaderImageViewerProps) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [view, setView] = useState<ViewerState>(INITIAL_VIEWER_STATE);

  const panResponder = useMemo(() => {
    const finishGesture = (): void => {
      setView((previous) => {
        if (previous.scale <= MIN_SCALE + 0.02) {
          return { ...previous, scale: MIN_SCALE, x: 0, y: 0, mode: 'none' };
        }

        const clamped = clampViewport(previous, width, height);

        return { ...clamped, mode: 'none' };
      });
    };

    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        const touches = event.nativeEvent.touches;

        setView((previous) => {
          if (touches.length >= 2) {
            return {
              ...previous,
              mode: 'pinch',
              startScale: previous.scale,
              startDistance: Math.max(1, touchDistance(touches)),
            };
          }

          const touch = touches[0];

          if (!touch) {
            return { ...previous, mode: 'none' };
          }

          return {
            ...previous,
            mode: 'pan',
            startX: touch.pageX,
            startY: touch.pageY,
            startTranslateX: previous.x,
            startTranslateY: previous.y,
          };
        });
      },
      onPanResponderMove: (event) => {
        const touches = event.nativeEvent.touches;

        setView((previous) => {
          if (touches.length >= 2) {
            const gesture: ViewerState =
              previous.mode === 'pinch'
                ? previous
                : {
                    ...previous,
                    mode: 'pinch',
                    startScale: previous.scale,
                    startDistance: Math.max(1, touchDistance(touches)),
                  };
            const distance = touchDistance(touches);

            if (distance <= 0) {
              return gesture;
            }

            const nextScale = clamp(
              gesture.startScale * (distance / gesture.startDistance),
              MIN_SCALE,
              MAX_SCALE,
            );

            return clampViewport({ ...gesture, scale: nextScale }, width, height);
          }

          if (touches.length !== 1) {
            return previous;
          }

          const touch = touches[0];

          if (!touch) {
            return previous;
          }

          const gesture: ViewerState =
            previous.mode === 'pan'
              ? previous
              : {
                  ...previous,
                  mode: 'pan',
                  startX: touch.pageX,
                  startY: touch.pageY,
                  startTranslateX: previous.x,
                  startTranslateY: previous.y,
                };

          if (gesture.scale <= MIN_SCALE) {
            return gesture;
          }

          return clampViewport(
            {
              ...gesture,
              x: gesture.startTranslateX + (touch.pageX - gesture.startX),
              y: gesture.startTranslateY + (touch.pageY - gesture.startY),
            },
            width,
            height,
          );
        });
      },
      onPanResponderRelease: finishGesture,
      onPanResponderTerminate: finishGesture,
    });
  }, [height, width]);

  const resetTransform = (): void => {
    setView((previous) => ({ ...previous, scale: MIN_SCALE, x: 0, y: 0 }));
  };

  const changeZoom = (factor: number): void => {
    setView((previous) => {
      const nextScale = clamp(previous.scale * factor, MIN_SCALE, MAX_SCALE);

      if (nextScale <= MIN_SCALE + 0.02) {
        return { ...previous, scale: MIN_SCALE, x: 0, y: 0 };
      }

      return clampViewport({ ...previous, scale: nextScale }, width, height);
    });
  };

  const handleRetry = (): void => {
    setFailed(false);
    setLoaded(false);
    setReloadKey((value) => value + 1);
  };

  const handleShare = async (): Promise<void> => {
    if (sharing) {
      return;
    }

    setSharing(true);

    try {
      await shareReaderImage({ src: image.uri, referer: image.referer });
    } catch (error) {
      Alert.alert('保存失败', getErrorMessage(error));
    } finally {
      setSharing(false);
    }
  };

  const refererHeader =
    image.referer && /^https?:\/\//i.test(image.referer) ? { Referer: image.referer } : undefined;

  return (
    <Modal
      visible
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
      presentationStyle="fullScreen"
    >
      <View style={styles.root}>
        <View style={[styles.gestureArea, StyleSheet.absoluteFill]} {...panResponder.panHandlers}>
          <View
            style={[
              styles.imageWrap,
              {
                width,
                height,
                transform: [{ scale: view.scale }, { translateX: view.x }, { translateY: view.y }],
              },
            ]}
          >
            <Image
              key={reloadKey}
              source={{
                uri: image.uri,
                headers: refererHeader,
                ...(image.themeFingerprint && /^https?:\/\//i.test(image.uri)
                  ? { cacheKey: `${image.uri}|theme=${image.themeFingerprint}` }
                  : {}),
              }}
              style={{ width, height }}
              contentFit="contain"
              transition={0}
              onLoad={() => {
                setLoaded(true);
                setFailed(false);
              }}
              onError={() => {
                setLoaded(false);
                setFailed(true);
              }}
            />
          </View>

          {!loaded && !failed ? (
            <View style={styles.centerOverlay} pointerEvents="none">
              <ActivityIndicator color="#FFFFFF" />
            </View>
          ) : null}

          {failed ? (
            <View style={styles.centerOverlay}>
              <AppText variant="subheadline" style={styles.errorText}>
                图片加载失败
              </AppText>

              <Pressable
                onPress={handleRetry}
                style={styles.retryButton}
                accessibilityRole="button"
                accessibilityLabel="重试加载图片"
              >
                <AppText variant="subheadline" style={styles.retryLabel}>
                  重试
                </AppText>
              </Pressable>
            </View>
          ) : null}
        </View>

        <View
          style={[
            styles.topBar,
            {
              paddingTop: insets.top + 8,
              paddingLeft: insets.left + 12,
              paddingRight: insets.right + 12,
            },
          ]}
        >
          <AppText variant="subheadline" numberOfLines={1} style={styles.title}>
            {image.alt || '正文图片'}
          </AppText>

          <Pressable
            onPress={onClose}
            style={styles.iconButton}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="关闭图片"
          >
            <X size={22} strokeWidth={2.2} color="#FFFFFF" />
          </Pressable>
        </View>

        <View
          style={[
            styles.bottomBar,
            {
              paddingBottom: insets.bottom + 12,
              paddingLeft: insets.left + 12,
              paddingRight: insets.right + 12,
            },
          ]}
        >
          <View style={styles.zoomGroup}>
            <Pressable
              onPress={() => changeZoom(1 / ZOOM_STEP)}
              disabled={view.scale <= MIN_SCALE}
              style={[styles.iconButton, view.scale <= MIN_SCALE && styles.disabledButton]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="缩小图片"
            >
              <Minus size={20} strokeWidth={2.2} color="#FFFFFF" />
            </Pressable>

            <Pressable
              onPress={resetTransform}
              style={styles.zoomValue}
              accessibilityRole="button"
              accessibilityLabel="恢复原始比例"
            >
              <AppText variant="footnote" style={styles.zoomText}>
                {Math.round(view.scale * 100)}%
              </AppText>
            </Pressable>

            <Pressable
              onPress={() => changeZoom(ZOOM_STEP)}
              disabled={view.scale >= MAX_SCALE - 0.01}
              style={[styles.iconButton, view.scale >= MAX_SCALE - 0.01 && styles.disabledButton]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="放大图片"
            >
              <Plus size={20} strokeWidth={2.2} color="#FFFFFF" />
            </Pressable>
          </View>

          <Pressable
            onPress={() => void handleShare()}
            disabled={sharing}
            style={styles.shareButton}
            accessibilityRole="button"
            accessibilityLabel="保存或分享图片"
          >
            {sharing ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <>
                <Share size={18} strokeWidth={2.2} color="#FFFFFF" />
                <AppText variant="subheadline" style={styles.shareLabel}>
                  保存 / 分享
                </AppText>
              </>
            )}
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
  gestureArea: {
    overflow: 'hidden',
  },
  imageWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerOverlay: {
    position: 'absolute',
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  errorText: {
    color: '#FFFFFF',
  },
  retryButton: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
  },
  retryLabel: {
    color: '#FFFFFF',
  },
  topBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    zIndex: 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingBottom: 10,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
  },
  title: {
    flex: 1,
    color: '#FFFFFF',
  },
  iconButton: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
  },
  disabledButton: {
    opacity: 0.38,
  },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingTop: 10,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
  },
  zoomGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  zoomValue: {
    minWidth: 58,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  zoomText: {
    color: '#FFFFFF',
  },
  shareButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 40,
    paddingHorizontal: 16,
    borderRadius: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
  },
  shareLabel: {
    color: '#FFFFFF',
  },
});
