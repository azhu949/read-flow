/**
 * 视频弹幕叠加层（缺口 83）。
 *
 * - 时间轴驱动：每收到新的 currentTime，就把 (上一时刻, 当前时刻] 内的弹幕加入活跃列表；
 * - 多轨道：按 danmaku.ts 的 allocateDanmakuLane 贪心分配，轨道数按高度与字号自动计算（上限 8）；
 * - 从右到左滚动：每条弹幕用 Animated.timing 把 translateX 从视口宽移到 -文本宽，原生驱动；
 * - 暂停时不清空：播放暂停时已有弹幕冻结在原地（停止动画并保留进度），恢复后按剩余进度继续；
 * - 大跨度跳转（后退或前进超过 2.5 秒）清空当前弹幕，不补发中间弹幕。
 *
 * 性能：活跃弹幕上限 60 条；动画脱离 JS 线程（useNativeDriver）；每条弹幕完成后自行移除。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import {
  allocateDanmakuLane,
  danmakuTravelDuration,
  estimateDanmakuWidth,
  filterDanmakuItems,
  type DanmakuItem,
} from '@/features/reader/danmaku';
import type { DanmakuSettings } from '@/features/reader/danmakuSettings';

/** 同时存在的弹幕上限，防止异常时间轴造成堆积 */
const MAX_ACTIVE_DANMAKU = 60;
/** 卡片顶部留给播放器标题栏的偏移 */
const TOP_INSET = 8;
/** 自动轨道数上限 */
const MAX_AUTO_LANES = 8;
/** 无时间轴弹幕：发送间隔（秒） */
const UNTIMED_INTERVAL_SEC = 0.6;
/** 无时间轴弹幕：单次状态推进最多补发条数，避免长帧堆积 */
const UNTIMED_MAX_PER_TICK = 3;
const DEFAULT_DANMAKU_COLOR = '#FFFFFF';

interface ActiveDanmaku {
  key: string;
  text: string;
  color: string;
  fontSize: number;
  top: number;
  durationMs: number;
  textWidth: number;
}

export interface DanmakuOverlayProps {
  /** 解析后的弹幕条目（时间升序；内部按关键词再次过滤） */
  items: readonly DanmakuItem[];
  currentTime: number;
  playing: boolean;
  settings: DanmakuSettings;
  width: number;
  height: number;
  /** 固定轨道数；不传按高度与字号自动计算 */
  laneCount?: number;
}

function resolveFontSize(item: DanmakuItem, baseFontSize: number): number {
  if (!item.fontSize || !Number.isFinite(item.fontSize)) {
    return baseFontSize;
  }

  // B 站字号以 25 为默认值，限制在 0.75 ~ 1.4 倍基准字号之间
  const ratio = Math.min(1.4, Math.max(0.75, item.fontSize / 25));

  return Math.max(10, Math.round(baseFontSize * ratio));
}

export function DanmakuOverlay({
  items,
  currentTime,
  playing,
  settings,
  width,
  height,
  laneCount,
}: DanmakuOverlayProps) {
  const [active, setActive] = useState<ActiveDanmaku[]>([]);
  const prevTimeRef = useRef(-0.5);
  const laneEndsRef = useRef<number[]>([]);
  const seqRef = useRef(0);
  const untimedCursorRef = useRef(0);
  const untimedCreditRef = useRef(0);

  const filtered = useMemo(
    () => filterDanmakuItems(items, settings.blockedKeywords),
    [items, settings.blockedKeywords],
  );
  const timed = useMemo(() => items.some((item) => item.time > 0), [items]);

  const rowHeight = Math.round(settings.fontSize * 1.45) + 4;
  const autoLanes = Math.max(
    1,
    Math.min(MAX_AUTO_LANES, Math.floor(height / Math.max(1, rowHeight))),
  );
  const lanes = laneCount && laneCount > 0 ? Math.floor(laneCount) : autoLanes;

  useEffect(() => {
    const previous = prevTimeRef.current;

    if (!settings.enabled || filtered.length === 0 || width <= 0 || height <= 0) {
      prevTimeRef.current = currentTime;
      laneEndsRef.current = [];
      void Promise.resolve().then(() => {
        setActive((list) => (list.length === 0 ? list : []));
      });
      return;
    }

    const delta = currentTime - previous;
    const jumped = delta < -0.25 || delta > 2.5;

    if (!timed) {
      // 无时间轴弹幕：不按 item.time 命中，改为按固定间隔循环取条目发送
      if (jumped) {
        prevTimeRef.current = currentTime;
        laneEndsRef.current = [];
        untimedCreditRef.current = 0;
        void Promise.resolve().then(() => {
          setActive((list) => (list.length === 0 ? list : []));
        });
        return;
      }

      prevTimeRef.current = currentTime;

      if (!playing || delta <= 0) {
        return;
      }

      untimedCreditRef.current += delta;

      const count = Math.min(
        UNTIMED_MAX_PER_TICK,
        Math.floor(untimedCreditRef.current / UNTIMED_INTERVAL_SEC),
      );

      if (count <= 0) {
        return;
      }

      untimedCreditRef.current -= count * UNTIMED_INTERVAL_SEC;

      const spawned: ActiveDanmaku[] = [];
      let laneEnds = laneEndsRef.current;

      for (let step = 0; step < count; step += 1) {
        const item = filtered[untimedCursorRef.current % filtered.length];

        if (!item) {
          continue;
        }

        untimedCursorRef.current += 1;

        const spawnTime = Math.max(0, currentTime - (count - 1 - step) * UNTIMED_INTERVAL_SEC);
        const fontSize = resolveFontSize(item, settings.fontSize);
        const durationMs = danmakuTravelDuration(item.text, fontSize, settings.speed, width);
        const allocation = allocateDanmakuLane(laneEnds, spawnTime, durationMs / 1000, lanes);

        laneEnds = allocation.laneEnds;
        seqRef.current += 1;
        spawned.push({
          key: `${spawnTime}:${seqRef.current}`,
          text: item.text,
          color: item.color ?? DEFAULT_DANMAKU_COLOR,
          fontSize,
          top: TOP_INSET + allocation.lane * rowHeight,
          durationMs,
          textWidth: estimateDanmakuWidth(item.text, fontSize),
        });
      }

      laneEndsRef.current = laneEnds;

      if (spawned.length > 0) {
        void Promise.resolve().then(() => {
          setActive((list) => [...list, ...spawned].slice(-MAX_ACTIVE_DANMAKU));
        });
      }

      return;
    }

    // 大跨度跳转（后退或前进超过 2.5 秒）：清空当前弹幕，不补发中间弹幕
    if (jumped) {
      prevTimeRef.current = currentTime;
      laneEndsRef.current = [];
      void Promise.resolve().then(() => {
        setActive((list) => (list.length === 0 ? list : []));
      });
      return;
    }

    prevTimeRef.current = currentTime;

    // 暂停时只推进上一时刻：暂停中拖动进度条不补发弹幕，恢复播放后从当前位置继续
    if (!playing || delta <= 0) {
      return;
    }

    const due = filtered.filter((item) => item.time > previous && item.time <= currentTime);

    if (due.length === 0) {
      return;
    }

    const spawned: ActiveDanmaku[] = [];
    let laneEnds = laneEndsRef.current;

    due.forEach((item) => {
      const fontSize = resolveFontSize(item, settings.fontSize);
      const durationMs = danmakuTravelDuration(item.text, fontSize, settings.speed, width);
      const allocation = allocateDanmakuLane(laneEnds, item.time, durationMs / 1000, lanes);

      laneEnds = allocation.laneEnds;
      seqRef.current += 1;
      spawned.push({
        key: `${item.time}:${seqRef.current}`,
        text: item.text,
        color: item.color ?? DEFAULT_DANMAKU_COLOR,
        fontSize,
        top: TOP_INSET + allocation.lane * rowHeight,
        durationMs,
        textWidth: estimateDanmakuWidth(item.text, fontSize),
      });
    });

    laneEndsRef.current = laneEnds;

    void Promise.resolve().then(() => {
      setActive((list) => [...list, ...spawned].slice(-MAX_ACTIVE_DANMAKU));
    });
  }, [
    currentTime,
    filtered,
    height,
    lanes,
    playing,
    rowHeight,
    settings.enabled,
    settings.fontSize,
    settings.speed,
    timed,
    width,
  ]);

  const handleItemDone = useCallback((key: string) => {
    setActive((list) => list.filter((item) => item.key !== key));
  }, []);

  if (!settings.enabled || active.length === 0) {
    return null;
  }

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {active.map((item) => (
        <DanmakuLaneItem
          key={item.key}
          item={item}
          canvasWidth={width}
          playing={playing}
          opacity={settings.opacity}
          onDone={handleItemDone}
        />
      ))}
    </View>
  );
}

interface DanmakuLaneItemProps {
  item: ActiveDanmaku;
  canvasWidth: number;
  playing: boolean;
  opacity: number;
  onDone: (key: string) => void;
}

/** 单条弹幕：从视口右侧滚出左侧；暂停时停止动画并保留当前位置 */
function DanmakuLaneItem({ item, canvasWidth, playing, opacity, onDone }: DanmakuLaneItemProps) {
  // Animated.Value 放 state 而不是 ref.current：渲染期需要直接读取它生成插值（react-hooks/refs 约束）
  const [progress] = useState(() => new Animated.Value(0));
  const progressRef = useRef(0);
  const startedRef = useRef(false);
  const doneRef = useRef(false);

  useEffect(() => {
    if (doneRef.current) {
      return;
    }

    if (!playing) {
      // 暂停：只停原生动画，数值留在原地；不再挂 addListener 逐帧回传 JS
      progress.stopAnimation();
      return;
    }

    let cancelled = false;
    let animation: Animated.CompositeAnimation | null = null;

    const startFrom = (raw: number) => {
      if (cancelled || doneRef.current) {
        return;
      }

      const current = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : progressRef.current;
      progressRef.current = current;

      const remaining = 1 - current;

      if (remaining <= 0.001) {
        doneRef.current = true;
        onDone(item.key);
        return;
      }

      animation = Animated.timing(progress, {
        toValue: 1,
        duration: Math.max(120, Math.round(item.durationMs * remaining)),
        easing: Easing.linear,
        useNativeDriver: true,
      });

      animation.start(({ finished }) => {
        if (finished && !cancelled) {
          doneRef.current = true;
          onDone(item.key);
        }
      });
    };

    if (!startedRef.current) {
      // 首次挂载进度已知为 0，无需向原生读值
      startedRef.current = true;
      startFrom(0);
    } else {
      // 恢复播放：原生驱动下 JS 侧数值不可靠，向原生读取一次当前进度后按剩余时长继续
      progress.stopAnimation(startFrom);
    }

    return () => {
      cancelled = true;
      animation?.stop();
    };
  }, [item.durationMs, item.key, onDone, playing, progress]);

  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [canvasWidth, -item.textWidth],
  });

  return (
    <Animated.View style={[styles.item, { top: item.top, opacity, transform: [{ translateX }] }]}>
      <AppText
        numberOfLines={1}
        style={[
          styles.itemText,
          {
            color: item.color,
            fontSize: item.fontSize,
            lineHeight: Math.round(item.fontSize * 1.25),
          },
        ]}
      >
        {item.text}
      </AppText>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  item: {
    position: 'absolute',
    left: 0,
    flexDirection: 'row',
  },
  itemText: {
    fontWeight: '700',
    textShadowColor: 'rgba(0, 0, 0, 0.7)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
});
