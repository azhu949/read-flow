/**
 * 歌词视图（缺口 83）。
 *
 * - 有时间标签：按播放时间高亮当前行并自动滚动到视口中部；传入 onSeek 时可点击行跳转；
 * - 纯文本（无时间标签）：退化为静态文本块，与上一轮的展示一致；
 * - 当前时间由调用方传入（音频播放器进度或视频 onTimeUpdate），组件本身不订阅播放器。
 */

import { useCallback, useEffect, useMemo, useRef, type ComponentRef } from 'react';
import { Pressable, ScrollView, StyleSheet, View, type LayoutChangeEvent } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { findActiveLyricIndex, parseLrc } from '@/features/reader/lyric';
import type { ReaderPalette } from '@/theme';

export interface ChapterLyricViewProps {
  /** 章节歌词原始文本（LRC 或纯文本） */
  lyric: string | null | undefined;
  /** 当前播放时间（秒）：用于高亮与滚动；不传只显示文本 */
  currentTime?: number;
  /** 点击时间轴歌词行跳转（秒）；不传时行不可点击 */
  onSeek?: (seconds: number) => void;
  palette: ReaderPalette;
  accent: string;
  /** 时间轴歌词滚动区最大高度，默认 240 */
  maxHeight?: number;
}

export function ChapterLyricView({
  lyric,
  currentTime,
  onSeek,
  palette,
  accent,
  maxHeight = 240,
}: ChapterLyricViewProps) {
  const raw = (lyric ?? '').trim();
  const parsed = useMemo(() => parseLrc(raw), [raw]);
  const activeIndex =
    parsed.timed && typeof currentTime === 'number' && Number.isFinite(currentTime)
      ? findActiveLyricIndex(parsed.lines, currentTime)
      : -1;
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const lineOffsetsRef = useRef<number[]>([]);
  const lineHeightsRef = useRef<number[]>([]);
  const viewportHeightRef = useRef(0);
  const activeIndexRef = useRef(activeIndex);
  const pendingScrollRef = useRef(false);

  const tryScrollToActive = useCallback(
    (animated: boolean): boolean => {
      const index = activeIndexRef.current;

      if (!parsed.timed || index < 0) {
        return true;
      }

      const y = lineOffsetsRef.current[index];

      if (typeof y !== 'number') {
        return false;
      }

      const height = lineHeightsRef.current[index] ?? 0;
      const viewport = viewportHeightRef.current;

      if (viewport <= 0) {
        return false;
      }

      scrollRef.current?.scrollTo({
        y: Math.max(0, y + height / 2 - viewport / 2),
        animated,
      });

      return true;
    },
    [parsed.timed],
  );

  // 歌词内容变化时清空旧测量结果；ScrollView 以 raw 为 key 重新挂载，会重新触发行布局
  useEffect(() => {
    lineOffsetsRef.current = [];
    lineHeightsRef.current = [];
    viewportHeightRef.current = 0;
  }, [raw]);

  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);

  // 当前行变化或歌词重新测量后把该行滚到视口中部；布局未就绪时先记下，由 onLayout 补滚
  useEffect(() => {
    if (!parsed.timed || activeIndex < 0) {
      pendingScrollRef.current = false;
      return;
    }

    pendingScrollRef.current = true;

    if (tryScrollToActive(true)) {
      pendingScrollRef.current = false;
    }
  }, [activeIndex, parsed, tryScrollToActive]);

  if (parsed.lines.length === 0) {
    return null;
  }

  if (!parsed.timed) {
    return (
      <View
        style={[
          styles.plainBlock,
          { backgroundColor: palette.toolbar, borderColor: palette.separator },
        ]}
      >
        <AppText variant="subheadline" style={{ color: palette.text }}>
          {raw}
        </AppText>
      </View>
    );
  }

  const handleViewportLayout = (event: LayoutChangeEvent) => {
    viewportHeightRef.current = event.nativeEvent.layout.height;

    if (pendingScrollRef.current && tryScrollToActive(false)) {
      pendingScrollRef.current = false;
    }
  };

  return (
    <ScrollView
      key={raw}
      ref={scrollRef}
      style={{ maxHeight }}
      contentContainerStyle={styles.listContent}
      showsVerticalScrollIndicator={false}
      onLayout={handleViewportLayout}
    >
      {parsed.lines.map((line, index) => {
        const active = index === activeIndex;
        const time = line.time;
        const content = (
          <AppText
            variant="subheadline"
            style={[
              styles.lineText,
              {
                color: active ? accent : palette.mutedText,
                fontWeight: active ? '700' : '400',
              },
            ]}
          >
            {line.text}
          </AppText>
        );

        return (
          <View
            key={`${index}:${time ?? 0}`}
            onLayout={(event) => {
              lineOffsetsRef.current[index] = event.nativeEvent.layout.y;
              lineHeightsRef.current[index] = event.nativeEvent.layout.height;

              if (pendingScrollRef.current && tryScrollToActive(false)) {
                pendingScrollRef.current = false;
              }
            }}
          >
            {time !== null && onSeek ? (
              <Pressable
                onPress={() => onSeek(time)}
                accessibilityRole="button"
                accessibilityLabel={`跳转到歌词：${line.text}`}
                style={styles.lineRow}
              >
                {content}
              </Pressable>
            ) : (
              <View style={styles.lineRow}>{content}</View>
            )}
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  plainBlock: {
    padding: 12,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  listContent: {
    paddingVertical: 6,
  },
  lineRow: {
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  lineText: {
    textAlign: 'center',
  },
});
