/**
 * 阅读页页眉与页脚。
 *
 * 顶部显示章节进度与章节标题，底部显示阅读进度、系统时间与电量。
 * 两条都是普通布局元素，正文区域会为它们让出高度，因此不会遮挡正文。
 */

import * as Battery from 'expo-battery';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { ReaderPalette } from '@/theme/readerTheme';

interface ReaderPageStatusProps {
  position: 'top' | 'bottom';
  chapterLabel: string;
  chapterTitle: string;
  /** 底部左侧的进度文案；顶部不使用 */
  bottomLeft: string;
  palette: ReaderPalette;
}

function formatClock(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export function ReaderPageStatus({
  position,
  chapterLabel,
  chapterTitle,
  bottomLeft,
  palette,
}: ReaderPageStatusProps) {
  const [clock, setClock] = useState(() => formatClock(new Date()));
  const [batteryLevel, setBatteryLevel] = useState<number | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setClock(formatClock(new Date())), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;

    Battery.getBatteryLevelAsync()
      .then((level) => {
        if (active && level >= 0) {
          setBatteryLevel(level);
        }
      })
      .catch(() => undefined);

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

    return () => {
      active = false;
      subscription?.remove();
    };
  }, []);

  const textStyle = [styles.text, { color: palette.mutedText }];

  if (position === 'top') {
    return (
      <View style={styles.bar}>
        <AppText style={textStyle} numberOfLines={1}>
          {chapterLabel}
        </AppText>
        <AppText style={[...textStyle, styles.title]} numberOfLines={1}>
          {chapterTitle}
        </AppText>
      </View>
    );
  }

  const batteryLabel = batteryLevel === null ? '' : `${Math.round(batteryLevel * 100)}%`;

  return (
    <View style={styles.bar}>
      <AppText style={textStyle} numberOfLines={1}>
        {bottomLeft}
      </AppText>
      <AppText style={[...textStyle, styles.title]} numberOfLines={1}>
        {clock}
        {batteryLabel ? `　${batteryLabel}` : ''}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 26,
    gap: 12,
  },
  text: {
    fontSize: 11,
    lineHeight: 16,
  },
  title: {
    flexShrink: 1,
    textAlign: 'right',
  },
});
