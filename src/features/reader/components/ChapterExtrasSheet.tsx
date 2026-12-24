/**
 * 章节歌词与弹幕面板（缺口 83 升级）。
 *
 * - 歌词：交给 ChapterLyricView，按播放时间高亮并自动滚动，传入 onSeek 时可点击跳转；
 * - 弹幕：解析为时间轴条目（B 站 XML / JSON / 时间前缀行 / 纯文本），按时间列表展示，
 *   当前时间对应条目高亮，传入 onSeek 时可点击跳转；无时间信息时保持纯文本序号列表；
 * - 弹幕设置：调用方传入 danmakuSettings + onDanmakuSettingsChange 时面板内显示设置区；
 * - 时间来源：优先订阅音频播放器（audioPlayer），否则在面板内轮询视频播放器进度（getCurrentTime），
 *   未传 getCurrentTime 时回退外部传入的 currentTime。
 */

import type { AudioPlayer } from 'expo-audio';
import { X } from 'lucide-react-native';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  View,
  type ListRenderItemInfo,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { ChapterLyricView } from '@/features/reader/components/ChapterLyricView';
import { DanmakuSettingsPanel } from '@/features/reader/components/DanmakuSettingsPanel';
import {
  findActiveDanmakuIndex,
  parseDanmaku,
  splitDanmakuLines,
  type DanmakuItem,
} from '@/features/reader/danmaku';
import type { DanmakuSettings } from '@/features/reader/danmakuSettings';
import { useAudioProgress } from '@/features/reader/useAudioProgress';
import { formatVideoTime } from '@/features/reader/utils/videoSource';
import { useAppTheme, type ReaderPalette } from '@/theme';

export { splitDanmakuLines };

export interface ChapterExtrasSheetProps {
  chapterTitle: string;
  /** 章节歌词文本（音频书源 ruleContent.subContent / chapter.putLyric） */
  lyric: string | null | undefined;
  /** 章节弹幕文本（视频书源 ruleContent.subContent / chapter.putDanmaku） */
  danmaku: string | null | undefined;
  onClose: () => void;
  /** 音频播放器：传入时内部订阅播放进度，优先于 getCurrentTime */
  audioPlayer?: AudioPlayer | null;
  /** 视频当前进度读取入口（ChapterVideoPlayerHandle.getCurrentTime）：面板内定时轮询，不经过阅读页状态 */
  getCurrentTime?: () => number;
  /** 外部当前播放时间（秒）：未传 getCurrentTime 时使用 */
  currentTime?: number;
  /** 点击歌词行 / 时间轴弹幕条目跳转（秒） */
  onSeek?: (seconds: number) => void;
  /** 弹幕设置：与 onDanmakuSettingsChange 同时传入时显示设置区 */
  danmakuSettings?: DanmakuSettings;
  onDanmakuSettingsChange?: (next: DanmakuSettings) => void;
  /** 阅读配色；不传时按应用主题推导 */
  palette?: ReaderPalette;
  /** 强调色（当前歌词行 / 当前弹幕高亮） */
  accent?: string;
}

/** 章节是否带歌词或弹幕（两者都没有时阅读页不显示入口） */
export function hasChapterExtras(
  lyric: string | null | undefined,
  danmaku: string | null | undefined,
): boolean {
  return Boolean((lyric ?? '').trim() || (danmaku ?? '').trim());
}

/** 视频进度轮询间隔（毫秒），与 ChapterVideoPlayer 的 timeUpdate 间隔一致 */
const VIDEO_TIME_POLL_INTERVAL_MS = 500;

interface DanmakuRowProps {
  item: DanmakuItem;
  index: number;
  timed: boolean;
  active: boolean;
  accent: string;
  indexColor: string;
  onSeek?: (seconds: number) => void;
}

const DanmakuRow = memo(function DanmakuRow({
  item,
  index,
  timed,
  active,
  accent,
  indexColor,
  onSeek,
}: DanmakuRowProps) {
  const row = (
    <>
      <AppText
        variant="caption1"
        style={[styles.danmakuIndex, { color: active ? accent : indexColor }]}
      >
        {timed ? formatVideoTime(item.time) : index + 1}
      </AppText>
      <AppText
        variant="subheadline"
        style={[styles.danmakuText, active ? { color: accent, fontWeight: '600' } : null]}
      >
        {item.text}
      </AppText>
    </>
  );

  if (timed && onSeek) {
    return (
      <Pressable
        onPress={() => onSeek(item.time)}
        accessibilityRole="button"
        accessibilityLabel={`跳转到弹幕：${item.text}`}
        style={styles.danmakuRow}
      >
        {row}
      </Pressable>
    );
  }

  return <View style={styles.danmakuRow}>{row}</View>;
});

/** 章节歌词与弹幕面板：歌词按时间轴高亮，弹幕按时间轴列表展示 */
export function ChapterExtrasSheet({
  chapterTitle,
  lyric,
  danmaku,
  onClose,
  audioPlayer = null,
  getCurrentTime,
  currentTime,
  onSeek,
  danmakuSettings,
  onDanmakuSettingsChange,
  palette: paletteProp,
  accent: accentProp,
}: ChapterExtrasSheetProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const accent = accentProp ?? theme.colors.accent;
  const palette: ReaderPalette = paletteProp ?? {
    background: theme.colors.background,
    text: theme.colors.label,
    mutedText: theme.colors.secondaryLabel,
    toolbar: theme.colors.fill,
    separator: theme.colors.separator,
    shadow: theme.colors.shadow,
    scrim: theme.colors.overlay,
  };
  const lyricText = (lyric ?? '').trim();
  const parsedDanmaku = useMemo(() => parseDanmaku(danmaku), [danmaku]);
  const audioProgress = useAudioProgress(audioPlayer);
  const getTimeRef = useRef(getCurrentTime);

  useEffect(() => {
    getTimeRef.current = getCurrentTime;
  }, [getCurrentTime]);

  const hasVideoTimeSource = !audioPlayer && typeof getCurrentTime === 'function';
  const [polledVideoTime, setPolledVideoTime] = useState(
    () => getCurrentTime?.() ?? currentTime ?? 0,
  );

  useEffect(() => {
    if (!hasVideoTimeSource) {
      return;
    }

    const read = () => {
      const next = getTimeRef.current?.();

      if (typeof next === 'number' && Number.isFinite(next)) {
        setPolledVideoTime((previous) => (previous === next ? previous : next));
      }
    };

    read();
    const timer = setInterval(read, VIDEO_TIME_POLL_INTERVAL_MS);

    return () => clearInterval(timer);
  }, [hasVideoTimeSource]);

  const playbackTime = audioPlayer
    ? audioProgress.currentTime
    : hasVideoTimeSource
      ? polledVideoTime
      : (currentTime ?? 0);
  const danmakuTimed = parsedDanmaku.timed;
  const activeDanmakuIndex = danmakuTimed
    ? findActiveDanmakuIndex(parsedDanmaku.items, playbackTime)
    : -1;

  const header = (
    <View style={{ gap: theme.spacing.md }}>
      {lyricText ? (
        <View style={{ gap: theme.spacing.sm }}>
          <AppText variant="footnote" color="secondaryLabel">
            歌词
          </AppText>
          <ChapterLyricView
            lyric={lyric}
            currentTime={playbackTime}
            onSeek={onSeek}
            palette={palette}
            accent={accent}
          />
        </View>
      ) : null}

      {parsedDanmaku.items.length > 0 ? (
        <AppText variant="footnote" color="secondaryLabel">
          {danmakuTimed
            ? `弹幕 · 时间轴 ${parsedDanmaku.items.length} 条`
            : `弹幕 · ${parsedDanmaku.items.length} 条`}
        </AppText>
      ) : null}

      {parsedDanmaku.items.length > 0 && danmakuSettings && onDanmakuSettingsChange ? (
        <DanmakuSettingsPanel
          settings={danmakuSettings}
          onChange={onDanmakuSettingsChange}
          colors={{
            text: theme.colors.label,
            mutedText: theme.colors.secondaryLabel,
            surface: theme.colors.fill,
            border: theme.colors.separator,
            accent,
          }}
        />
      ) : null}
    </View>
  );

  const renderDanmakuItem = useCallback(
    ({ item, index }: ListRenderItemInfo<DanmakuItem>) => (
      <DanmakuRow
        item={item}
        index={index}
        timed={danmakuTimed}
        active={danmakuTimed && index === activeDanmakuIndex}
        accent={accent}
        indexColor={theme.colors.tertiaryLabel}
        onSeek={onSeek}
      />
    ),
    [accent, activeDanmakuIndex, danmakuTimed, onSeek, theme.colors.tertiaryLabel],
  );

  return (
    <Modal transparent animationType="slide" visible statusBarTranslucent onRequestClose={onClose}>
      <View style={[styles.overlay, { backgroundColor: theme.colors.overlay }]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityLabel="关闭歌词与弹幕"
        />

        <View
          style={[
            styles.sheet,
            {
              paddingBottom: insets.bottom,
              backgroundColor: theme.colors.surface,
              borderTopLeftRadius: theme.radius.xl,
              borderTopRightRadius: theme.radius.xl,
            },
          ]}
        >
          <View
            style={[
              styles.header,
              {
                borderBottomColor: theme.colors.separator,
                paddingHorizontal: theme.spacing.lg,
                paddingVertical: theme.spacing.md,
              },
            ]}
          >
            <View style={styles.headerTitleBlock}>
              <AppText variant="headline">歌词与弹幕</AppText>
              <AppText
                variant="caption1"
                color="secondaryLabel"
                numberOfLines={1}
                style={styles.subtitle}
              >
                {chapterTitle}
              </AppText>
            </View>

            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="关闭歌词与弹幕"
              style={styles.headerAction}
            >
              <X size={20} strokeWidth={2.2} color={theme.colors.secondaryLabel} />
            </Pressable>
          </View>

          <FlatList
            data={parsedDanmaku.items}
            extraData={activeDanmakuIndex}
            keyExtractor={(item, index) => `${index}:${item.time}:${item.text}`}
            renderItem={renderDanmakuItem}
            ListHeaderComponent={header}
            initialNumToRender={30}
            windowSize={9}
            contentContainerStyle={[
              styles.content,
              {
                paddingHorizontal: theme.spacing.lg,
                paddingVertical: theme.spacing.md,
                gap: theme.spacing.sm,
              },
            ]}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    width: '100%',
    maxHeight: '72%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitleBlock: {
    flex: 1,
    minWidth: 0,
  },
  subtitle: {
    marginTop: 2,
  },
  headerAction: {
    minHeight: 24,
    justifyContent: 'center',
  },
  content: {
    paddingBottom: 24,
  },
  danmakuRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingVertical: 2,
  },
  danmakuIndex: {
    minWidth: 42,
  },
  danmakuText: {
    flex: 1,
  },
});
