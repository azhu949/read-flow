/**
 * 自动阅读倒计时进度条（右侧竖向）。
 *
 * 只在分页方式的自动阅读中显示：贴屏幕右缘、正文外侧，
 * 从顶部向下填充，每次翻页后由父级用 key 重新挂载，计时归零重走。
 * 用 native driver 的 translateY 动画，不会像逐帧改宽度那样顿。
 */

import { useEffect, useMemo } from 'react';
import { Animated, Easing, StyleSheet, useWindowDimensions, View } from 'react-native';

interface AutoReadProgressBarProps {
  /** 从 0 走到 1 的总时长 */
  durationMs: number;
  color: string;
  trackColor: string;
  /** 距屏幕顶部的位置（正文顶部） */
  top: number;
  /** 距屏幕底部的位置（页脚上方） */
  bottom: number;
  /** 距屏幕右缘的位置，避开边缘返回手势 */
  right: number;
}

export function AutoReadProgressBar({
  durationMs,
  color,
  trackColor,
  top,
  bottom,
  right,
}: AutoReadProgressBarProps) {
  const { height: windowHeight } = useWindowDimensions();
  const barHeight = Math.max(60, Math.round(windowHeight - top - bottom));
  const progress = useMemo(() => new Animated.Value(0), []);

  useEffect(() => {
    progress.setValue(0);

    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: Math.max(200, durationMs),
      easing: Easing.linear,
      useNativeDriver: true,
    });

    animation.start();

    return () => animation.stop();
  }, [durationMs, progress]);

  return (
    <View
      pointerEvents="none"
      style={[styles.track, { top, right, height: barHeight, backgroundColor: trackColor }]}
    >
      <Animated.View
        style={[
          styles.fill,
          {
            height: barHeight,
            backgroundColor: color,
            transform: [
              {
                translateY: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [-barHeight, 0],
                }),
              },
            ],
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    position: 'absolute',
    width: 3,
    borderRadius: 2,
    overflow: 'hidden',
  },
  fill: {
    width: 3,
  },
});
