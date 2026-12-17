/**
 * 朗读语速滑块。
 *
 * 拖动过程中只回调预览值，松手才提交，避免朗读被连续打断。
 * 触摸落在整条轨道上，滑块本身不接收事件，locationX 可以直接换算比例。
 */

import { useCallback, useRef, useState } from 'react';
import { StyleSheet, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';

const THUMB_SIZE = 14;
const THUMB_RADIUS = THUMB_SIZE / 2;

interface RateSliderProps {
  value: number;
  min: number;
  max: number;
  step: number;
  accent: string;
  trackColor: string;
  /** 无障碍朗读标签，默认朗读语速 */
  accessibilityLabel?: string;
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
  onPreview,
  onCommit,
}: RateSliderProps) {
  const [width, setWidth] = useState(0);
  const widthRef = useRef(0);
  const latestRef = useRef(value);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    widthRef.current = next;
    setWidth(next);
  }, []);

  const valueFromX = useCallback(
    (x: number): number | null => {
      const usable = widthRef.current - THUMB_SIZE;

      if (usable <= 0) {
        return null;
      }

      const ratio = clamp((x - THUMB_RADIUS) / usable, 0, 1);
      return quantize(min + ratio * (max - min), min, max, step);
    },
    [max, min, step],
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

  const usable = Math.max(0, width - THUMB_SIZE);
  const ratio = max > min ? clamp((value - min) / (max - min), 0, 1) : 0;
  const center = THUMB_RADIUS + usable * ratio;

  return (
    <View
      style={styles.track}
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
      <View style={[styles.rail, { backgroundColor: trackColor }]} pointerEvents="none" />
      <View
        style={[styles.fill, { backgroundColor: accent, width: center }]}
        pointerEvents="none"
      />
      <View
        style={[styles.thumb, { backgroundColor: accent, left: center - THUMB_RADIUS }]}
        pointerEvents="none"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flex: 1,
    height: 28,
    justifyContent: 'center',
  },
  rail: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 12,
    height: 4,
    borderRadius: 2,
  },
  fill: {
    position: 'absolute',
    left: 0,
    top: 12,
    height: 4,
    borderRadius: 2,
  },
  thumb: {
    position: 'absolute',
    top: 7,
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_RADIUS,
  },
});
