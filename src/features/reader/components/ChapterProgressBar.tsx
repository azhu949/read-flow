/**
 * 页脚章节导航条：左右是上一章 / 下一章图标，中间是可拖动的细进度条。
 *
 * 拖动时只在条上方浮出页码提示，松手才回调 onSeek 真正定位，
 * 避免拖动过程中反复让 WebView 重排。
 */

import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { ReaderPalette } from '@/theme/readerTheme';

interface ChapterProgressBarProps {
  /** 本章内进度，0~1 */
  ratio: number;
  /** 拖动中的提示文案，入参是 0~1 的比例 */
  formatLabel: (ratio: number) => string;
  palette: ReaderPalette;
  accent: string;
  /** 单页章节没有可跳转的位置 */
  disabled?: boolean;
  canPrevious: boolean;
  canNext: boolean;
  onSeek: (ratio: number) => void;
  onPrevious: () => void;
  onNext: () => void;
}

const BAR_HEIGHT = 3;
/** 触摸区高度：条本身很细，靠上下留白扩大命中范围 */
const HIT_HEIGHT = 26;
const KNOB_SIZE = 9;
const BUBBLE_WIDTH = 92;
/** 松手后保留拖动值的时间，等父级把新进度回传上来，避免条回跳 */
const SETTLE_MS = 450;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function ChapterProgressBar({
  ratio,
  formatLabel,
  palette,
  accent,
  disabled = false,
  canPrevious,
  canNext,
  onSeek,
  onPrevious,
  onNext,
}: ChapterProgressBarProps) {
  const [trackWidth, setTrackWidth] = useState(0);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const widthRef = useRef(0);
  const dragRatioRef = useRef<number | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    widthRef.current = width;
    setTrackWidth(width);
  }, []);

  const ratioFromX = useCallback((x: number): number | null => {
    const width = widthRef.current;
    return width > 0 ? clamp01(x / width) : null;
  }, []);

  const handleGrant = useCallback(
    (event: GestureResponderEvent) => {
      if (disabled) {
        return;
      }

      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }

      const next = ratioFromX(event.nativeEvent.locationX);

      if (next === null) {
        return;
      }

      dragRatioRef.current = next;
      setDragRatio(next);
      setDragging(true);
    },
    [disabled, ratioFromX],
  );

  const handleMove = useCallback(
    (event: GestureResponderEvent) => {
      if (disabled || dragRatioRef.current === null) {
        return;
      }

      const next = ratioFromX(event.nativeEvent.locationX);

      if (next === null) {
        return;
      }

      dragRatioRef.current = next;
      setDragRatio(next);
    },
    [disabled, ratioFromX],
  );

  const handleRelease = useCallback(() => {
    const value = dragRatioRef.current;

    setDragging(false);

    if (value === null) {
      return;
    }

    onSeek(value);

    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
    }

    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      dragRatioRef.current = null;
      setDragRatio(null);
    }, SETTLE_MS);
  }, [onSeek]);

  useEffect(
    () => () => {
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
      }
    },
    [],
  );

  const displayRatio = clamp01(dragRatio ?? ratio);
  const fillWidth = trackWidth * displayRatio;
  const knobLeft = Math.min(
    Math.max(fillWidth - KNOB_SIZE / 2, 0),
    Math.max(0, trackWidth - KNOB_SIZE),
  );
  const bubbleLeft = Math.min(
    Math.max(fillWidth - BUBBLE_WIDTH / 2, 0),
    Math.max(0, trackWidth - BUBBLE_WIDTH),
  );

  return (
    <View style={styles.row}>
      <Pressable
        onPress={onPrevious}
        disabled={!canPrevious}
        hitSlop={10}
        style={styles.chapterButton}
        accessibilityRole="button"
        accessibilityLabel="上一章"
      >
        <SymbolView
          name="chevron.left.2"
          size={15}
          weight="semibold"
          tintColor={canPrevious ? palette.text : palette.mutedText}
        />
      </Pressable>

      <View
        style={styles.trackHost}
        onLayout={handleLayout}
        onStartShouldSetResponder={() => !disabled}
        onMoveShouldSetResponder={() => !disabled}
        onResponderTerminationRequest={() => false}
        onResponderGrant={handleGrant}
        onResponderMove={handleMove}
        onResponderRelease={handleRelease}
        onResponderTerminate={handleRelease}
        accessibilityRole="adjustable"
        accessibilityLabel="章节进度"
        accessibilityValue={{ min: 0, max: 100, now: Math.round(displayRatio * 100) }}
      >
        <View style={[styles.track, { backgroundColor: palette.separator }]}>
          <View style={[styles.fill, { backgroundColor: accent, width: fillWidth }]} />
        </View>

        <View
          pointerEvents="none"
          style={[styles.knob, { backgroundColor: accent, left: knobLeft }]}
        />

        {dragging && trackWidth > 0 ? (
          <View
            pointerEvents="none"
            style={[
              styles.bubble,
              {
                left: bubbleLeft,
                backgroundColor: palette.toolbar,
                borderColor: palette.separator,
              },
            ]}
          >
            <AppText numberOfLines={1} style={{ color: palette.text, fontSize: 12 }}>
              {formatLabel(displayRatio)}
            </AppText>
          </View>
        ) : null}
      </View>

      <Pressable
        onPress={onNext}
        disabled={!canNext}
        hitSlop={10}
        style={styles.chapterButton}
        accessibilityRole="button"
        accessibilityLabel="下一章"
      >
        <SymbolView
          name="chevron.right.2"
          size={15}
          weight="semibold"
          tintColor={canNext ? palette.text : palette.mutedText}
        />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    height: HIT_HEIGHT,
    gap: 2,
  },
  chapterButton: {
    width: 32,
    height: HIT_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trackHost: {
    flex: 1,
    height: HIT_HEIGHT,
    justifyContent: 'center',
  },
  track: {
    height: BAR_HEIGHT,
    borderRadius: BAR_HEIGHT / 2,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: BAR_HEIGHT / 2,
  },
  knob: {
    position: 'absolute',
    top: (HIT_HEIGHT - KNOB_SIZE) / 2,
    width: KNOB_SIZE,
    height: KNOB_SIZE,
    borderRadius: KNOB_SIZE / 2,
  },
  bubble: {
    position: 'absolute',
    bottom: HIT_HEIGHT - 6,
    width: BUBBLE_WIDTH,
    paddingVertical: 4,
    alignItems: 'center',
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
