/**
 * 阅读页页脚。
 *
 * 左侧显示阅读进度（页码与全书百分比），中间显示章节名称，
 * 右侧显示系统时间、电量电池与百分比。
 * 它是普通布局元素，正文区域会为它让出高度，因此不会遮挡正文。
 */

import * as Battery from 'expo-battery';
import { useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { ReaderPalette } from '@/theme/readerTheme';

interface ReaderPageStatusProps {
  chapterTitle: string;
  /** 左侧的进度文案 */
  bottomLeft: string;
  palette: ReaderPalette;
}

function formatClock(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/** 按电量比例填充的电池图形 */
function BatteryGauge({ level, color }: { level: number; color: string }) {
  const ratio = Math.max(0, Math.min(1, level));

  return (
    <View style={styles.batteryWrap}>
      <View style={[styles.batteryBody, { borderColor: color }]}>
        <View style={[styles.batteryFill, { backgroundColor: color, width: `${ratio * 100}%` }]} />
      </View>
      <View style={[styles.batteryTip, { backgroundColor: color }]} />
    </View>
  );
}

export function ReaderPageStatus({ chapterTitle, bottomLeft, palette }: ReaderPageStatusProps) {
  const [clock, setClock] = useState(() => formatClock(new Date()));
  const [batteryLevel, setBatteryLevel] = useState<number | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setClock(formatClock(new Date())), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;

    // expo-battery 在 Android 上只在电量过低/恢复这两个事件里回调，
    // 平时不会推送逐格变化，所以这里主动轮询，避免页脚一直停留在进入阅读页时的数值。
    const refreshLevel = () => {
      Battery.getBatteryLevelAsync()
        .then((level) => {
          if (active && level >= 0) {
            setBatteryLevel(level);
          }
        })
        .catch(() => undefined);
    };

    refreshLevel();
    const timer = setInterval(refreshLevel, 30_000);

    const subscription = (() => {
      try {
        return Battery.addBatteryLevelListener((event) => {
          if (event.batteryLevel >= 0) {
            setBatteryLevel(event.batteryLevel);
          }
        });
      } catch {
        return null;
      }
    })();

    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refreshLevel();
      }
    });

    return () => {
      active = false;
      clearInterval(timer);
      subscription?.remove();
      appStateSubscription.remove();
    };
  }, []);

  const textStyle = [styles.text, { color: palette.mutedText }];
  const batteryLabel = batteryLevel === null ? '' : `${Math.round(batteryLevel * 100)}%`;

  return (
    <View style={styles.bar}>
      <AppText style={[...textStyle, styles.cell, styles.left]} numberOfLines={1}>
        {bottomLeft}
      </AppText>
      <AppText style={[...textStyle, styles.cell, styles.center]} numberOfLines={1}>
        {chapterTitle}
      </AppText>
      <View style={[styles.cell, styles.right]}>
        <AppText style={textStyle} numberOfLines={1}>
          {clock}
        </AppText>
        {batteryLevel === null ? null : (
          <BatteryGauge level={batteryLevel} color={palette.mutedText} />
        )}
        {batteryLabel ? (
          <AppText style={textStyle} numberOfLines={1}>
            {batteryLabel}
          </AppText>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 26,
    gap: 10,
  },
  text: {
    fontSize: 11,
    lineHeight: 16,
  },
  cell: {
    flex: 1,
  },
  left: {
    textAlign: 'left',
  },
  center: {
    textAlign: 'center',
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 4,
  },
  batteryWrap: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  batteryBody: {
    width: 18,
    height: 9,
    borderWidth: 1,
    borderRadius: 2,
    padding: 1.5,
    justifyContent: 'center',
  },
  batteryFill: {
    height: '100%',
    borderRadius: 0.5,
  },
  batteryTip: {
    width: 2,
    height: 4,
    borderRadius: 1,
    marginLeft: 1,
  },
});
