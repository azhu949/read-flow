/**
 * 音频书源章节播放器（缺口 83 升级）。
 *
 * - 播放状态由 useChapterAudio 在阅读页层持有（底栏隐藏 / 打开面板不会中断播放，切章才重建播放器）；
 * - 进度：订阅 expo-audio 的 playbackStatusUpdate（500ms）取 currentTime / duration，自绘可点击、可拖动进度条 seek；
 * - 倍速：1x / 1.25x / 1.5x / 2x 循环；
 * - 上下章与曲目列表：阅读页传入章节列表、当前章下标与切章回调，列表用 FlatList 定位到当前章；
 * - 后台播放：起播时申请后台播放会话模式（audioSession），暂停 / 结束 / 离开时释放并恢复默认模式，并在播放中注册锁屏媒体信息
 *   （Android 锁屏控制是后台持续播放的前提；iOS 还需 app.json 的 UIBackgroundModes 含 audio）。
 */

import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { ListMusic, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import {
  holdBackgroundAudioMode,
  releaseBackgroundAudioMode,
} from '@/features/reader/audioSession';
import { useAudioProgress } from '@/features/reader/useAudioProgress';
import {
  formatVideoTime as formatAudioTime,
  mergePlaybackHeaders,
  parsePlayUrlSource,
} from '@/features/reader/utils/videoSource';
import { useAppTheme, type ReaderPalette } from '@/theme';

/** 音频倍速档位：1x / 1.25x / 1.5x / 2x 循环 */
export const AUDIO_PLAYBACK_RATES = [1, 1.25, 1.5, 2] as const;

/** 下一个倍速档位（到末尾回到 1x） */
export function nextAudioPlaybackRate(rate: number): number {
  const index = (AUDIO_PLAYBACK_RATES as readonly number[]).indexOf(rate);

  return AUDIO_PLAYBACK_RATES[index < 0 ? 0 : (index + 1) % AUDIO_PLAYBACK_RATES.length] ?? 1;
}

/** 倍速文案：1x / 1.25x */
export function formatAudioPlaybackRate(rate: number): string {
  return `${rate}x`;
}

/** 序列化的请求头文本 → 请求头对象（非法内容与非字符串值按空处理） */
function parseHeaderJson(json: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(json);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const result: Record<string, string> = {};

      Object.entries(parsed as Record<string, unknown>).forEach(([name, value]) => {
        if (typeof value === 'string') {
          result[name] = value;
        }
      });

      return result;
    }
  } catch {
    // 非法表头按空对象处理
  }

  return {};
}

/** 章节音频在全局音频会话里的持有者标识 */
const AUDIO_SESSION_OWNER = 'chapter-audio';

/** 播放中登记锁屏 / 通知媒体信息（Android 后台持续播放需要锁屏控制） */
function activateAudioLockScreen(player: AudioPlayer, title?: string): void {
  try {
    player.setActiveForLockScreen(true, title ? { title } : undefined);
  } catch {
    // 平台不支持锁屏控制时忽略
  }
}

function clearAudioLockScreen(player: AudioPlayer): void {
  try {
    player.clearLockScreenControls();
  } catch {
    // 播放器可能已释放
  }
}

export interface ChapterAudioOptions {
  /** 章节标题：写入锁屏 / 通知媒体信息 */
  title?: string;
  /** 书源请求头（含登录 Cookie）：与地址选项里的 header 合并，选项优先 */
  headers?: Record<string, string>;
  /** 请求头是否已就绪：未就绪时先不创建播放器，避免用空请求头发起请求 */
  ready?: boolean;
  /** 章节地址变化后是否自动开始播放一次（上下章、曲目列表切章、播完自动续章） */
  autoPlay?: boolean;
  /** autoPlay 已生效：调用方据此复位 autoPlay 状态，避免之后手动换章被动自动播放 */
  onAutoPlayConsumed?: () => void;
  /** 一章播放结束（didJustFinish 每次结束只回调一次） */
  onEnded?: () => void;
}

export interface ChapterAudioState {
  /** 当前播放器实例：进度条与歌词 / 弹幕面板据此订阅 currentTime 与 seek */
  player: AudioPlayer | null;
  playing: boolean;
  error: string | null;
  /** 当前倍速（切章后保留） */
  rate: number;
  toggle: () => void;
  seek: (seconds: number) => void;
  cycleRate: () => void;
}

interface AudioSnapshot {
  session: object | null;
  playing: boolean;
  error: string | null;
}

/**
 * 章节音频播放状态。
 *
 * 提升到阅读页层持有，避免底栏隐藏或打开设置时组件卸载导致播放中断；
 * 章节地址变化或阅读页卸载时才销毁播放器。
 */
export function useChapterAudio(
  src: string | null,
  options?: ChapterAudioOptions,
): ChapterAudioState {
  const title = options?.title;
  const autoPlay = options?.autoPlay === true;
  const onAutoPlayConsumed = options?.onAutoPlayConsumed;
  const onEnded = options?.onEnded;
  const ready = options?.ready !== false;
  // 请求头按内容序列化：调用方每次渲染新建对象时不会因此重建播放器
  const headersJson = JSON.stringify(options?.headers ?? {});
  const audioSrc = (src ?? '').trim();
  // 每次章节地址或请求头变化生成新的会话标识，旧会话的快照自动失效，避免复用过期状态
  const session = useMemo(() => ({ src: audioSrc, headers: headersJson }), [audioSrc, headersJson]);
  const [snapshot, setSnapshot] = useState<AudioSnapshot>({
    session: null,
    playing: false,
    error: null,
  });
  const [player, setPlayer] = useState<AudioPlayer | null>(null);
  const [rate, setRate] = useState(1);
  const playerRef = useRef<AudioPlayer | null>(null);
  const rateRef = useRef(1);
  const optionsRef = useRef<ChapterAudioOptions>({});
  /** 本次播放结束是否已通知过 onEnded，避免 500ms 状态推送重复触发 */
  const endedNotifiedRef = useRef(false);
  /** 播放请求令牌：播完重播等待 seekTo 完成期间若暂停或切章，旧回调据此失效 */
  const playRequestRef = useRef(0);

  useEffect(() => {
    optionsRef.current = { title, autoPlay, onAutoPlayConsumed, onEnded };
  }, [autoPlay, onAutoPlayConsumed, onEnded, title]);

  // 仅在组件真正卸载时释放后台会话持有；切章由新章节会话续接，避免清理阶段先把模式降回默认
  useEffect(
    () => () => {
      releaseBackgroundAudioMode(AUDIO_SESSION_OWNER);
    },
    [],
  );

  useEffect(() => {
    let active = true;
    let created: AudioPlayer | null = null;

    // 请求头就绪前不建播放器：autoPlay 的消费与建播放器一起推迟到就绪之后，
    // 否则会先用空请求头发起一次注定失败的请求
    if (!ready) {
      return () => {
        active = false;
      };
    }

    // autoPlay 的消费与能否创建播放器解耦：本章无地址或创建失败时也复位调用方标记
    if (optionsRef.current.autoPlay === true) {
      const onConsumed = optionsRef.current.onAutoPlayConsumed;

      void Promise.resolve().then(() => {
        if (active) {
          onConsumed?.();
        }
      });
    }

    const parsedSource = parsePlayUrlSource(audioSrc);
    if (!parsedSource || parsedSource.uri === null) {
      const error = parsedSource?.error ?? null;
      releaseBackgroundAudioMode(AUDIO_SESSION_OWNER);
      playerRef.current = null;
      void Promise.resolve().then(() => {
        if (!active) {
          return;
        }

        setPlayer(null);
        setSnapshot({ session, playing: false, error });
      });

      return () => {
        active = false;
      };
    }

    // 地址里的 `,{...}` 选项不能带进播放地址：纯地址交给播放器，选项 header 合并进请求头
    const sourceHeaders = mergePlaybackHeaders(parseHeaderJson(headersJson), parsedSource.headers);
    const sourceUri = parsedSource.uri;

    try {
      created = createAudioPlayer(
        Object.keys(sourceHeaders).length > 0
          ? { uri: sourceUri, headers: sourceHeaders }
          : { uri: sourceUri },
        {
          updateInterval: 500,
          keepAudioSessionActive: true,
        },
      );
    } catch {
      created = null;
      // 地址畸形或原生创建失败：写入错误快照，播放条据此显示提示，避免点击播放无反馈
      void Promise.resolve().then(() => {
        if (active) {
          setSnapshot({
            session,
            playing: false,
            error: '音频播放失败，请检查章节地址是否可用。',
          });
        }
      });
    }

    playerRef.current = created;
    endedNotifiedRef.current = false;

    if (created) {
      // 切章后沿用之前选择的倍速
      try {
        created.setPlaybackRate(rateRef.current, 'high');
      } catch {
        // 设置倍速失败不影响播放
      }
    }

    const subscription = created?.addListener('playbackStatusUpdate', (status) => {
      const nextError = status.error ? '音频播放失败，请检查章节地址是否可用。' : null;
      const finished = !nextError && Boolean(status.didJustFinish);
      const nextPlaying = nextError || finished ? false : Boolean(status.playing);

      if (finished) {
        if (!endedNotifiedRef.current) {
          endedNotifiedRef.current = true;
          void Promise.resolve().then(() => optionsRef.current.onEnded?.());
        }
      } else if (status.playing) {
        endedNotifiedRef.current = false;
      }

      // 播放结束或出错时释放后台会话模式；自动续章会在下一章起播时重新申请
      if (nextError || finished) {
        if (created) {
          clearAudioLockScreen(created);
        }

        releaseBackgroundAudioMode(AUDIO_SESSION_OWNER);
      }

      setSnapshot((previous) => {
        const base =
          previous.session === session ? previous : { session, playing: false, error: null };
        // 错误恢复且正在播放时清空旧提示；暂停 / 未起播时保留本地 catch 写入的错误提示
        const nextErrorValue = nextError ?? (nextPlaying ? null : base.error);

        // 高频状态推送只在会话 / 播放态 / 错误态真正变化时才写新快照，避免阅读页 2Hz 重渲染
        if (
          previous.session === session &&
          previous.playing === nextPlaying &&
          previous.error === nextErrorValue
        ) {
          return previous;
        }

        return {
          session,
          playing: nextPlaying,
          error: nextErrorValue,
        };
      });
    });

    // 新会话未自动续播或创建失败时释放旧章节的后台会话持有；
    // 自动续播保持持有直到新章节起播，避免切章时先降级回默认模式
    if (!created || optionsRef.current.autoPlay !== true) {
      releaseBackgroundAudioMode(AUDIO_SESSION_OWNER);
    }

    if (created && optionsRef.current.autoPlay === true) {
      const currentPlayer = created;
      const request = (playRequestRef.current += 1);

      void (async () => {
        await holdBackgroundAudioMode(AUDIO_SESSION_OWNER).catch(() => undefined);

        if (!active || playerRef.current !== currentPlayer || playRequestRef.current !== request) {
          return;
        }

        try {
          currentPlayer.play();
          activateAudioLockScreen(currentPlayer, optionsRef.current.title);
          void Promise.resolve().then(() => {
            if (active) {
              setSnapshot({ session, playing: true, error: null });
            }
          });
        } catch {
          releaseBackgroundAudioMode(AUDIO_SESSION_OWNER);
          void Promise.resolve().then(() => {
            if (active) {
              setSnapshot({ session, playing: false, error: '音频播放失败，请稍后重试。' });
            }
          });
        }
      })();
    }

    void Promise.resolve().then(() => {
      if (active) {
        setPlayer(created);
      }
    });

    return () => {
      active = false;
      playRequestRef.current += 1;
      subscription?.remove();
      playerRef.current = null;
      void Promise.resolve().then(() => {
        setPlayer((current) => (current === created ? null : current));
      });

      if (created) {
        clearAudioLockScreen(created);

        try {
          created.pause();
          created.remove();
        } catch {
          // 播放器可能已被释放
        }
      }
    };
  }, [audioSrc, headersJson, ready, session]);

  const playing = snapshot.session === session ? snapshot.playing : false;
  const error = snapshot.session === session ? snapshot.error : null;

  const toggle = useCallback(() => {
    const current = playerRef.current;

    if (!current || !audioSrc) {
      return;
    }

    try {
      if (playing) {
        playRequestRef.current += 1;
        current.pause();
        clearAudioLockScreen(current);
        releaseBackgroundAudioMode(AUDIO_SESSION_OWNER);
        setSnapshot({ session, playing: false, error: null });
        return;
      }

      const request = (playRequestRef.current += 1);
      const shouldRestart = endedNotifiedRef.current;

      void (async () => {
        await holdBackgroundAudioMode(AUDIO_SESSION_OWNER).catch(() => undefined);

        if (playerRef.current !== current || playRequestRef.current !== request) {
          return;
        }

        try {
          if (shouldRestart) {
            // 播放结束后再次点播放：等 seekTo(0) 完成再起播，避免从末尾起播又被结束
            try {
              await current.seekTo(0);
            } catch {
              // seek 失败仍尝试播放，由原生状态回推结果
            }

            if (playerRef.current !== current || playRequestRef.current !== request) {
              return;
            }
          }

          current.setPlaybackRate(rateRef.current, 'high');
          current.play();
          activateAudioLockScreen(current, optionsRef.current.title);
          endedNotifiedRef.current = false;
          setSnapshot({ session, playing: true, error: null });
        } catch {
          releaseBackgroundAudioMode(AUDIO_SESSION_OWNER);
          setSnapshot({
            session,
            playing: false,
            error: '音频播放失败，请稍后重试。',
          });
        }
      })();
    } catch {
      releaseBackgroundAudioMode(AUDIO_SESSION_OWNER);
      setSnapshot({
        session,
        playing: false,
        error: '音频播放失败，请稍后重试。',
      });
    }
  }, [audioSrc, playing, session]);

  const seek = useCallback((seconds: number) => {
    const current = playerRef.current;

    if (!current || !Number.isFinite(seconds)) {
      return;
    }

    endedNotifiedRef.current = false;

    try {
      void current.seekTo(Math.max(0, seconds)).catch(() => undefined);
    } catch {
      // 播放器已释放
    }
  }, []);

  const cycleRate = useCallback(() => {
    const next = nextAudioPlaybackRate(rateRef.current);

    rateRef.current = next;
    setRate(next);

    try {
      playerRef.current?.setPlaybackRate(next, 'high');
    } catch {
      // 播放器已释放
    }
  }, []);

  return { player, playing, error, rate, toggle, seek, cycleRate };
}

export interface AudioTrackItem {
  id: string;
  title: string;
}

export interface ChapterAudioBarProps {
  chapterTitle: string;
  /** 音频章节播放地址（章节 resourceUrl，缺省回落章节内容地址） */
  src: string | null;
  palette: ReaderPalette;
  /** 阅读配色里没有语义强调色，由调用方传入主题强调色 */
  accent: string;
  playing: boolean;
  error: string | null;
  onToggle: () => void;
  /** 播放器实例：订阅进度；为空时只显示静态状态 */
  player?: AudioPlayer | null;
  /** 当前倍速，默认 1 */
  rate?: number;
  onSeek?: (seconds: number) => void;
  onCycleRate?: () => void;
  /** 本书章节列表：提供后显示曲目列表入口 */
  chapters?: readonly AudioTrackItem[];
  chapterIndex?: number;
  onSelectChapter?: (index: number) => void;
  canPrev?: boolean;
  canNext?: boolean;
  onPrev?: () => void;
  onNext?: () => void;
}

const TRACK_ROW_HEIGHT = 46;
const TRACK_ROW_INITIAL = 24;

/**
 * 音频书源章节播放条。
 *
 * 展示播放 / 暂停、上下章、进度条与时间、倍速、曲目列表入口；
 * 播放器由 useChapterAudio 在阅读页层持有，底栏隐藏或打开设置时不会中断播放。
 */
export function ChapterAudioBar({
  chapterTitle,
  src,
  palette,
  accent,
  playing,
  error,
  onToggle,
  player = null,
  rate = 1,
  onSeek,
  onCycleRate,
  chapters,
  chapterIndex,
  onSelectChapter,
  canPrev = false,
  canNext = false,
  onPrev,
  onNext,
}: ChapterAudioBarProps) {
  const audioSrc = (src ?? '').trim();
  const progress = useAudioProgress(player);
  const duration = progress.duration;
  const currentTime = progress.currentTime;
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const [listOpen, setListOpen] = useState(false);
  const [trackWidth, setTrackWidth] = useState(0);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const trackWidthRef = useRef(0);
  const dragRatioRef = useRef<number | null>(null);
  const tracks = chapters ?? [];
  const activeTrackIndex = Math.max(0, Math.min(tracks.length - 1, chapterIndex ?? 0));

  const handleTrackLayout = useCallback((event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;

    trackWidthRef.current = width;
    setTrackWidth(width);
  }, []);

  const ratioFromX = useCallback((x: number): number | null => {
    const width = trackWidthRef.current;

    return width > 0 ? Math.min(1, Math.max(0, x / width)) : null;
  }, []);

  const handleSeekGrant = useCallback(
    (event: GestureResponderEvent) => {
      if (duration <= 0) {
        return;
      }

      const next = ratioFromX(event.nativeEvent.locationX);

      if (next === null) {
        return;
      }

      dragRatioRef.current = next;
      setDragRatio(next);
    },
    [duration, ratioFromX],
  );

  const handleSeekMove = useCallback(
    (event: GestureResponderEvent) => {
      if (dragRatioRef.current === null) {
        return;
      }

      const next = ratioFromX(event.nativeEvent.locationX);

      if (next === null) {
        return;
      }

      dragRatioRef.current = next;
      setDragRatio(next);
    },
    [ratioFromX],
  );

  const handleSeekRelease = useCallback(() => {
    const value = dragRatioRef.current;

    dragRatioRef.current = null;
    setDragRatio(null);

    if (value !== null && duration > 0) {
      onSeek?.(value * duration);
    }
  }, [duration, onSeek]);

  const progressRatio =
    dragRatio ?? (duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0);
  const fillWidth = trackWidth * progressRatio;
  const seekable = Boolean(audioSrc) && duration > 0 && Boolean(onSeek);

  return (
    <View style={{ gap: 6 }}>
      <View style={styles.row}>
        <Pressable
          onPress={() => onPrev?.()}
          disabled={!canPrev || !onPrev}
          accessibilityRole="button"
          accessibilityLabel="上一章"
          hitSlop={6}
          style={[styles.skipButton, { opacity: canPrev && onPrev ? 1 : 0.35 }]}
        >
          <SkipBack size={16} strokeWidth={2.2} color={palette.text} />
        </Pressable>

        <Pressable
          onPress={onToggle}
          disabled={!audioSrc}
          accessibilityRole="button"
          accessibilityLabel={playing ? '暂停章节音频' : '播放章节音频'}
          hitSlop={8}
          style={[
            styles.playButton,
            {
              backgroundColor: palette.toolbar,
              borderColor: palette.separator,
              opacity: audioSrc ? 1 : 0.4,
            },
          ]}
        >
          {playing ? (
            <Pause size={18} strokeWidth={2.2} color={accent} />
          ) : (
            <Play size={18} strokeWidth={2.2} color={accent} />
          )}
        </Pressable>

        <Pressable
          onPress={() => onNext?.()}
          disabled={!canNext || !onNext}
          accessibilityRole="button"
          accessibilityLabel="下一章"
          hitSlop={6}
          style={[styles.skipButton, { opacity: canNext && onNext ? 1 : 0.35 }]}
        >
          <SkipForward size={16} strokeWidth={2.2} color={palette.text} />
        </Pressable>

        <View style={styles.textBlock}>
          <AppText variant="footnote" numberOfLines={1} style={{ color: palette.text }}>
            {chapterTitle || '章节音频'}
          </AppText>
          {audioSrc || !error ? (
            <AppText variant="caption1" numberOfLines={1} style={{ color: palette.mutedText }}>
              {audioSrc
                ? `${formatAudioTime(currentTime)} / ${formatAudioTime(duration)}`
                : '本章没有可播放的音频地址'}
            </AppText>
          ) : null}
        </View>

        {onCycleRate ? (
          <Pressable
            onPress={onCycleRate}
            disabled={!audioSrc}
            accessibilityRole="button"
            accessibilityLabel="切换播放倍速"
            hitSlop={6}
            style={[
              styles.rateChip,
              {
                backgroundColor: palette.toolbar,
                borderColor: palette.separator,
                opacity: audioSrc ? 1 : 0.4,
              },
            ]}
          >
            <AppText variant="caption1" style={{ color: accent }}>
              {formatAudioPlaybackRate(rate)}
            </AppText>
          </Pressable>
        ) : null}

        {tracks.length > 0 ? (
          <Pressable
            onPress={() => setListOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="打开曲目列表"
            hitSlop={6}
            style={styles.iconButton}
          >
            <ListMusic size={18} strokeWidth={2} color={palette.text} />
          </Pressable>
        ) : null}
      </View>

      <View
        style={styles.trackHost}
        onLayout={handleTrackLayout}
        onStartShouldSetResponder={() => seekable}
        onMoveShouldSetResponder={() => seekable}
        onResponderTerminationRequest={() => false}
        onResponderGrant={handleSeekGrant}
        onResponderMove={handleSeekMove}
        onResponderRelease={handleSeekRelease}
        onResponderTerminate={handleSeekRelease}
        accessibilityRole="adjustable"
        accessibilityLabel="音频播放进度"
        accessibilityValue={{ min: 0, max: 100, now: Math.round(progressRatio * 100) }}
      >
        <View style={[styles.trackBar, { backgroundColor: palette.separator }]}>
          <View style={[styles.trackFill, { backgroundColor: accent, width: fillWidth }]} />
        </View>
      </View>

      {error ? (
        <AppText variant="caption1" numberOfLines={2} style={{ color: palette.mutedText }}>
          {error}
        </AppText>
      ) : null}

      {listOpen && tracks.length > 0 ? (
        <Modal
          transparent
          animationType="slide"
          visible
          statusBarTranslucent
          onRequestClose={() => setListOpen(false)}
        >
          <View style={[styles.listOverlay, { backgroundColor: theme.colors.overlay }]}>
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={() => setListOpen(false)}
              accessibilityLabel="关闭曲目列表"
            />

            <View
              style={[
                styles.listSheet,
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
                  styles.listHeader,
                  {
                    borderBottomColor: theme.colors.separator,
                    paddingHorizontal: theme.spacing.lg,
                    paddingVertical: theme.spacing.md,
                  },
                ]}
              >
                <View style={styles.listHeaderTitle}>
                  <AppText variant="headline">曲目列表</AppText>
                  <AppText variant="caption1" color="secondaryLabel">
                    共 {tracks.length} 章
                  </AppText>
                </View>

                <Pressable
                  onPress={() => setListOpen(false)}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel="关闭曲目列表"
                  style={styles.headerAction}
                >
                  <X size={20} strokeWidth={2.2} color={theme.colors.secondaryLabel} />
                </Pressable>
              </View>

              <FlatList
                data={tracks}
                keyExtractor={(item, index) => `${item.id}:${index}`}
                getItemLayout={(_, index) => ({
                  length: TRACK_ROW_HEIGHT,
                  offset: TRACK_ROW_HEIGHT * index,
                  index,
                })}
                initialScrollIndex={activeTrackIndex}
                onScrollToIndexFailed={() => undefined}
                initialNumToRender={TRACK_ROW_INITIAL}
                windowSize={7}
                renderItem={({ item, index }) => {
                  const current = index === activeTrackIndex;

                  return (
                    <Pressable
                      onPress={() => {
                        setListOpen(false);
                        onSelectChapter?.(index);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`${current ? '当前章节，' : ''}${item.title}`}
                      style={[
                        styles.trackRow,
                        {
                          height: TRACK_ROW_HEIGHT,
                          paddingHorizontal: theme.spacing.lg,
                          borderBottomColor: theme.colors.separator,
                        },
                      ]}
                    >
                      <AppText variant="caption1" color="tertiaryLabel" style={styles.trackIndex}>
                        {index + 1}
                      </AppText>
                      <AppText
                        variant="subheadline"
                        numberOfLines={1}
                        style={[
                          styles.trackTitle,
                          {
                            color: current ? accent : theme.colors.label,
                            fontWeight: current ? '700' : '400',
                          },
                        ]}
                      >
                        {item.title}
                      </AppText>
                    </Pressable>
                  );
                }}
              />
            </View>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  skipButton: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textBlock: {
    flex: 1,
    minWidth: 0,
  },
  rateChip: {
    minWidth: 44,
    height: 26,
    paddingHorizontal: 6,
    borderRadius: 13,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconButton: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trackHost: {
    height: 20,
    justifyContent: 'center',
  },
  trackBar: {
    height: 3,
    borderRadius: 2,
    overflow: 'hidden',
  },
  trackFill: {
    height: 3,
    borderRadius: 2,
  },
  listOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  listSheet: {
    width: '100%',
    maxHeight: '72%',
    overflow: 'hidden',
  },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  listHeaderTitle: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  headerAction: {
    minHeight: 24,
    justifyContent: 'center',
  },
  trackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  trackIndex: {
    minWidth: 28,
  },
  trackTitle: {
    flex: 1,
  },
});
