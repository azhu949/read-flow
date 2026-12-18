/**
 * 滑块：朗读语速与阅读设置共用。
 *
 * 拖动过程中只回调预览值，松手才提交，避免朗读被连续打断或正文反复重排。
 * 触摸落在整条轨道上，滑块本身不接收事件，locationX 可以直接换算比例。
 */

import { useCallback, useRef, useState } from 'react';
import { StyleSheet, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';

/** 默认滑块直径 */
const DEFAULT_THUMB_SIZE = 14;
/** 轨道的最小触控高度 */
const TRACK_MIN_HEIGHT = 28;
const RAIL_HEIGHT = 4;

interface RateSliderProps {
  value: number;
  min: number;
  max: number;
  step: number;
  accent: string;
  trackColor: string;
  /** 无障碍朗读标签，默认朗读语速 */
  accessibilityLabel?: string;
  /** 滑块直径，默认 14 */
  thumbSize?: number;
  /** 滑块颜色，默认与已填充轨道同色 */
  thumbColor?: string;
  /** 传入时给滑块加投影，做出系统滑块浮在轨道上的效果 */
  thumbShadowColor?: string;
  /** 拖动中的预览值 */
  onPreview: (value: number) => void;
  /** 松手后的最终值 */
  onCommit: (value: number) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function quantize(value: number, min: number, max: number, step: number): number {
  const steps = Math.round((value - min) / step);
  return clamp(Number((min + steps * step).toFixed(2)), min, max);
}

export function RateSlider({
  value,
  min,
  max,
  step,
  accent,
  trackColor,
  accessibilityLabel = '朗读语速',
  thumbSize = DEFAULT_THUMB_SIZE,
  thumbColor,
  thumbShadowColor,
  onPreview,
  onCommit,
}: RateSliderProps) {
  const [width, setWidth] = useState(0);
  const widthRef = useRef(0);
  const latestRef = useRef(value);
  const thumbRadius = thumbSize / 2;
  const trackHeight = Math.max(TRACK_MIN_HEIGHT, thumbSize + 4);
  const railTop = (trackHeight - RAIL_HEIGHT) / 2;

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    widthRef.current = next;
    setWidth(next);
  }, []);

  const valueFromX = useCallback(
    (x: number): number | null => {
      const usable = widthRef.current - thumbSize;

      if (usable <= 0) {
        return null;
      }

      const ratio = clamp((x - thumbRadius) / usable, 0, 1);
      return quantize(min + ratio * (max - min), min, max, step);
    },
    [max, min, step, thumbRadius, thumbSize],
  );

  const handleDrag = useCallback(
    (event: GestureResponderEvent) => {
      const next = valueFromX(event.nativeEvent.locationX);

      if (next !== null) {
        latestRef.current = next;
        onPreview(next);
      }
    },
    [onPreview, valueFromX],
  );

  const handleRelease = useCallback(() => {
    onCommit(latestRef.current);
  }, [onCommit]);

  const usable = Math.max(0, width - thumbSize);
  const ratio = max > min ? clamp((value - min) / (max - min), 0, 1) : 0;
  const center = thumbRadius + usable * ratio;

  return (
    <View
      style={[styles.track, { height: trackHeight }]}
      onLayout={handleLayout}
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min, max, now: value }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(event) => {
        const delta = event.nativeEvent.actionName === 'decrement' ? -step : step;
        const next = quantize(value + delta, min, max, step);
        latestRef.current = next;
        onPreview(next);
        onCommit(next);
      }}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={handleDrag}
      onResponderMove={handleDrag}
      onResponderRelease={handleRelease}
      onResponderTerminate={handleRelease}
    >
      <View
        style={[styles.rail, { top: railTop, backgroundColor: trackColor }]}
        pointerEvents="none"
      />
      <View
        style={[styles.fill, { top: railTop, backgroundColor: accent, width: center }]}
        pointerEvents="none"
      />
      <View
        style={[
          styles.thumb,
          {
            top: (trackHeight - thumbSize) / 2,
            left: center - thumbRadius,
            width: thumbSize,
            height: thumbSize,
            borderRadius: thumbRadius,
            backgroundColor: thumbColor ?? accent,
          },
          thumbShadowColor ? [styles.thumbShadow, { shadowColor: thumbShadowColor }] : null,
        ]}
        pointerEvents="none"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flex: 1,
    justifyContent: 'center',
  },
  rail: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: RAIL_HEIGHT,
    borderRadius: RAIL_HEIGHT / 2,
  },
  fill: {
    position: 'absolute',
    left: 0,
    height: RAIL_HEIGHT,
    borderRadius: RAIL_HEIGHT / 2,
  },
  thumb: {
    position: 'absolute',
  },
  thumbShadow: {
    shadowOpacity: 1,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
  },
});
