/**
 * 视频书源章节播放器（缺口 83）。
 *
 * 基于 expo-video 的 useVideoPlayer + VideoView，自绘控制条（播放/暂停、可点击与拖动的进度条、
 * 时间显示、倍速、全屏、重试）。章节正文按 Legado VideoPlay 语义解析：空文本为空态，
 * `<` 开头视为 mpd 清单文本写入缓存后按 file:// 播放，其余作为 HTTP 地址（先拆 `,{...}` 选项）。
 *
 * 播放器只管播放与展示；歌词/弹幕时间轴同步通过 onTimeUpdate(seconds) 交给调用方（后续节点接入）。
 */

import { File, Paths } from 'expo-file-system';
import {
  useVideoPlayer,
  VideoView,
  type VideoPlayer,
  type VideoPlayerStatus,
  type VideoSource,
} from 'expo-video';
import {
  ExternalLink,
  Maximize,
  MessageSquare,
  MessageSquareOff,
  Minimize,
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  X,
} from 'lucide-react-native';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Modal,
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { DanmakuOverlay } from '@/features/reader/components/DanmakuOverlay';
import { DanmakuSettingsPanel } from '@/features/reader/components/DanmakuSettingsPanel';
import { parseDanmaku } from '@/features/reader/danmaku';
import { DEFAULT_DANMAKU_SETTINGS, type DanmakuSettings } from '@/features/reader/danmakuSettings';
import { findActiveLyricIndex, parseLrc } from '@/features/reader/lyric';
import {
  formatPlaybackRate,
  formatVideoTime,
  isHttpVideoUrl,
  nextPlaybackRate,
  parsePlayUrlSource,
  parseVideoPlaySource,
  PLAYBACK_HEADER_ERROR,
  videoMpdFileName,
} from '@/features/reader/utils/videoSource';
import type { ReaderPalette } from '@/theme/readerTheme';
import { getErrorMessage } from '@/utils/errors';

/** timeUpdate 事件间隔（秒） */
const TIME_UPDATE_INTERVAL = 0.5;
/** 进度条触摸区高度：条本身很细，上下留白扩大命中范围 */
const PROGRESS_HIT_HEIGHT = 28;
const PROGRESS_BAR_HEIGHT = 4;
const PROGRESS_KNOB_SIZE = 12;
const CHROME_TEXT = '#FFFFFF';
const CHROME_MUTED = 'rgba(255, 255, 255, 0.72)';
const CHROME_DISABLED = 'rgba(255, 255, 255, 0.35)';
const CHROME_TRACK = 'rgba(255, 255, 255, 0.28)';
/** 本机 mpd 清单（file://）播放时无法携带书源请求头，expo-video 会忽略非 http 源的 headers */
const MPD_HEADERS_HINT = '本机 mpd 清单无法携带书源请求头，如提示 403 请在浏览器打开。';

interface ResolvedVideoSource {
  kind: 'url' | 'mpd';
  uri: string;
  headers: Record<string, string>;
}

/** 合并两组请求头：同名（不区分大小写）以后一组为准 */
function mergeVideoHeaders(
  base: Record<string, string>,
  extra: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = { ...base };

  Object.entries(extra).forEach(([name, value]) => {
    const existing = Object.keys(merged).find((key) => key.toLowerCase() === name.toLowerCase());

    if (existing) {
      delete merged[existing];
    }

    merged[name] = value;
  });

  return merged;
}

/** mpd 清单文本写入缓存目录（覆盖旧文件），返回 file:// 地址 */
function writeVideoMpdFile(md5: string, text: string): string {
  const file = new File(Paths.cache, videoMpdFileName(md5));

  if (!file.exists) {
    file.create({ intermediates: true, overwrite: true });
  }

  file.writeSync(text);

  const uri = file.uri;

  if (!uri) {
    throw new Error('视频清单缓存文件地址为空');
  }

  return uri;
}

interface ResolvedVideoPlay {
  source: ResolvedVideoSource | null;
  error: string | null;
  externalUrl: string | null;
}

/** 可直接交给播放器的地址：HTTP(S) 或本地 file://（mpd 写入缓存后的地址） */
function isDirectPlayableUri(uri: string): boolean {
  const trimmed = uri.trim();

  return isHttpVideoUrl(trimmed) || /^file:\/\//i.test(trimmed);
}

/**
 * 章节正文 / 兜底地址 → 可播放源与提示信息。
 *
 * 空文本没有资源链接；MPD 清单写入缓存；其余按 HTTP 地址（带 `,{...}` 选项时取纯地址，
 * 选项里的 header 合并进请求头）。正文不是可播放地址（例如「会员专享」说明文字）时改用章节兜底地址。
 * mpd 写缓存失败归为解析错误，由界面上的「重新加载」重试。
 */
function resolveVideoPlayInput(
  rawInput: string,
  fallbackText: string,
  headers: Record<string, string>,
  headerError?: string | null,
): ResolvedVideoPlay {
  if (headerError) {
    return { source: null, error: headerError, externalUrl: null };
  }

  const browserFallback = isHttpVideoUrl(fallbackText)
    ? (parsePlayUrlSource(fallbackText)?.uri ?? null)
    : null;
  const candidates = rawInput === fallbackText ? [rawInput] : [rawInput, fallbackText];
  let parsed: ReturnType<typeof parseVideoPlaySource> = { kind: 'empty' };

  for (const candidate of candidates) {
    const next = parseVideoPlaySource(candidate);

    if (next.kind === 'error') {
      return { source: null, error: next.message, externalUrl: null };
    }

    if (next.kind === 'empty') {
      continue;
    }

    if (next.kind === 'url' && !isDirectPlayableUri(next.uri)) {
      continue;
    }

    parsed = next;
    break;
  }

  if (parsed.kind === 'empty') {
    return { source: null, error: '未获取到资源链接', externalUrl: browserFallback };
  }

  if (parsed.kind === 'url') {
    return {
      source: {
        kind: 'url',
        uri: parsed.uri,
        headers: mergeVideoHeaders(headers, parsed.headers),
      },
      error: null,
      externalUrl: isHttpVideoUrl(parsed.uri) ? parsed.uri : browserFallback,
    };
  }

  try {
    const uri = writeVideoMpdFile(parsed.md5, parsed.text);

    return { source: { kind: 'mpd', uri, headers }, error: null, externalUrl: browserFallback };
  } catch (error) {
    return {
      source: null,
      error: `视频清单保存失败：${getErrorMessage(error)}`,
      externalUrl: browserFallback,
    };
  }
}

/** 播放器句柄：调用方经 ref 按需读取真实播放进度 */
export interface ChapterVideoPlayerHandle {
  /** 当前播放时间（秒），暂停时也能取到真实进度 */
  getCurrentTime: () => number;
  /** 退出全屏：供浮层返回键等外部入口调用 */
  exitFullscreen: () => void;
  /** 暂停播放并保留进度：供朗读等其他音源抢占时调用 */
  pause: () => void;
}

export interface ChapterVideoPlayerProps {
  /** 标题，显示在播放器顶栏 */
  title: string;
  /** 章节正文文本：视频书源里通常是资源地址或 mpd 清单文本 */
  content: string | null | undefined;
  /** 章节地址兜底：正文为空时用章节 resourceUrl / 章节地址播放 */
  fallbackUrl?: string | null;
  /** 播放请求头（书源 header，含登录 Cookie） */
  headers?: Record<string, string>;
  headerError?: string | null;
  /** 播放器界面强调色 */
  accent: string;
  /** 拉到可播放状态后是否自动开始播放，默认不自动播放 */
  autoPlay?: boolean;
  /** autoPlay 已生效：调用方据此复位 autoPlay 状态，避免之后手动换章被动自动播放 */
  onAutoPlayConsumed?: () => void;
  /** 开始播放（手动点击或自动播放真正起播时）：调用方据此停止朗读、章节音频等其它音源 */
  onPlayStart?: () => void;
  canPrevChapter?: boolean;
  canNextChapter?: boolean;
  onPrevChapter?: () => void;
  onNextChapter?: () => void;
  /** 播放进度（秒）：供后续节点做歌词 / 弹幕时间轴同步 */
  onTimeUpdate?: (seconds: number) => void;
  /** 播放结束：阅读页据此自动切到下一章 */
  onEnded?: () => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  /** 在浏览器打开兜底入口：入参是可外部打开的 HTTP(S) 地址 */
  onOpenExternal?: (url: string) => void;
  /** 解析或播放失败回调 */
  onError?: (message: string) => void;
  /** 订阅等动态资源需要重新抓取地址与凭证。普通章节仍在本地重新加载。 */
  onRetry?: () => void;
  /** 点击画面空白处：阅读页用来切换顶栏 / 底栏显隐 */
  onToggleChrome?: () => void;
  /** 浮层标题栏的关闭按钮；章节内嵌播放时不传 */
  onClose?: () => void;
  /** 章节歌词文本：有时间标签时在画面下方显示当前行 */
  lyric?: string | null;
  /** 章节弹幕文本：B 站 XML / JSON 数组 / 时间前缀行 / 纯文本行 */
  danmaku?: string | null;
  /** 弹幕设置；不传时用组件内默认值（不持久化） */
  danmakuSettings?: DanmakuSettings;
  /** 弹幕设置变化；与 danmakuSettings 一起由阅读页传入以持久化 */
  onDanmakuSettingsChange?: (next: DanmakuSettings) => void;
  /** 播放器句柄：阅读页打开歌词与弹幕面板时读取当前进度 */
  ref?: Ref<ChapterVideoPlayerHandle>;
}

/**
 * 章节视频播放器。
 *
 * 章节内容变化时使用方通过 key 重建组件（阅读页按章节 id + 内容生成 key），
 * 卸载时 useVideoPlayer 自动释放播放器，这里额外暂停一次避免切章后残留声音。
 */
export function ChapterVideoPlayer({
  title,
  content,
  fallbackUrl = null,
  headers,
  headerError,
  accent,
  autoPlay = false,
  onAutoPlayConsumed,
  onPlayStart,
  canPrevChapter = false,
  canNextChapter = false,
  onPrevChapter,
  onNextChapter,
  onTimeUpdate,
  onEnded,
  onFullscreenChange,
  onOpenExternal,
  onError,
  onRetry,
  onToggleChrome,
  onClose,
  lyric = null,
  danmaku = null,
  danmakuSettings,
  onDanmakuSettingsChange,
  ref,
}: ChapterVideoPlayerProps) {
  const insets = useSafeAreaInsets();
  const videoRef = useRef<VideoView>(null);
  const [resolved, setResolved] = useState<ResolvedVideoSource | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [externalUrl, setExternalUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<VideoPlayerStatus>('idle');
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [transientHint, setTransientHint] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [trackWidth, setTrackWidth] = useState(0);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [localDanmakuSettings, setLocalDanmakuSettings] =
    useState<DanmakuSettings>(DEFAULT_DANMAKU_SETTINGS);
  const [danmakuPanelOpen, setDanmakuPanelOpen] = useState(false);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const trackWidthRef = useRef(0);
  const dragRatioRef = useRef<number | null>(null);
  const fullscreenRef = useRef(false);
  const rateRef = useRef(rate);
  const pendingAutoplayRef = useRef(false);
  const playerRef = useRef<VideoPlayer | null>(null);
  /** 上一次解析出的播放地址：用于区分「真的换了源」与「只是重新解析出同一地址」 */
  const lastSourceUriRef = useRef<string | null>(null);
  const callbacksRef = useRef({
    onTimeUpdate,
    onEnded,
    onError,
    onFullscreenChange,
    onAutoPlayConsumed,
    onPlayStart,
  });

  useEffect(() => {
    callbacksRef.current = {
      onTimeUpdate,
      onEnded,
      onError,
      onFullscreenChange,
      onAutoPlayConsumed,
      onPlayStart,
    };
  }, [onTimeUpdate, onEnded, onError, onFullscreenChange, onAutoPlayConsumed, onPlayStart]);

  /** 全屏状态写入：同步 ref 并通知调用方调整承载容器，不重建播放器子树 */
  const setFullscreenState = useCallback((next: boolean) => {
    fullscreenRef.current = next;
    setFullscreen(next);
    callbacksRef.current.onFullscreenChange?.(next);
  }, []);

  // 组件卸载（切章等）时若仍处于全屏，通知调用方复位全屏布局
  useEffect(
    () => () => {
      if (fullscreenRef.current) {
        fullscreenRef.current = false;
        callbacksRef.current.onFullscreenChange?.(false);
      }
    },
    [],
  );

  useEffect(() => {
    rateRef.current = rate;
  }, [rate]);

  // 暂停时没有 timeUpdate 事件，需要单独暴露读取入口，供歌词与弹幕面板取真实进度
  useImperativeHandle(
    ref,
    () => ({
      getCurrentTime: () => {
        const instance = playerRef.current;

        if (instance) {
          try {
            const seconds = instance.currentTime;

            if (Number.isFinite(seconds)) {
              return seconds;
            }
          } catch {
            // 播放器尚未就绪时退回最近一次进度状态
          }
        }

        return currentTime;
      },
      exitFullscreen: () => {
        if (fullscreenRef.current) {
          setFullscreenState(false);
        }
      },
      pause: () => {
        const instance = playerRef.current;

        if (!instance) {
          return;
        }

        try {
          instance.pause();
        } catch {
          // 播放器尚未就绪或已释放
        }
      },
    }),
    [currentTime, setFullscreenState],
  );

  // 瞬态操作提示自动消失；致命播放错误仍由 playerError 持有
  useEffect(() => {
    if (!transientHint) {
      return;
    }

    const timer = setTimeout(() => setTransientHint(null), 2500);

    return () => clearTimeout(timer);
  }, [transientHint]);

  // 弹幕与歌词：由阅读页传入章节文本；弹幕设置由阅读页持久化，未传时使用组件内默认值
  const effectiveDanmakuSettings = danmakuSettings ?? localDanmakuSettings;
  const parsedDanmaku = useMemo(() => parseDanmaku(danmaku ?? ''), [danmaku]);
  const parsedLyric = useMemo(() => parseLrc(lyric ?? ''), [lyric]);
  const danmakuAvailable = parsedDanmaku.items.length > 0;

  const handleDanmakuSettingsChange = useCallback(
    (next: DanmakuSettings) => {
      if (onDanmakuSettingsChange) {
        onDanmakuSettingsChange(next);
        return;
      }

      setLocalDanmakuSettings(next);
    },
    [onDanmakuSettingsChange],
  );

  const toggleDanmaku = useCallback(() => {
    handleDanmakuSettingsChange({
      ...effectiveDanmakuSettings,
      enabled: !effectiveDanmakuSettings.enabled,
    });
  }, [effectiveDanmakuSettings, handleDanmakuSettingsChange]);

  const handleCanvasLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;

    setCanvasSize({ width, height });
  }, []);

  // 请求头按内容序列化成稳定对象，避免调用方每次渲染新建对象导致重新解析播放源
  const headersKey = JSON.stringify(headers ?? {});
  const stableHeaders = useMemo<Record<string, string>>(() => {
    try {
      const parsed: unknown = JSON.parse(headersKey);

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
  }, [headersKey]);

  const primaryText = (content ?? '').trim();
  const fallbackText = (fallbackUrl ?? '').trim();
  const rawInput = primaryText || fallbackText;

  // 播放源解析：legado VideoPlay 语义（空 → 空态，`<` 开头 → mpd 落盘，其余按 HTTP 地址）。
  // 解析结果放进微任务再落状态，避免在同一提交里同步 setState 触发级联渲染
  useEffect(() => {
    let active = true;
    const next = resolveVideoPlayInput(rawInput, fallbackText, stableHeaders, headerError);

    void Promise.resolve().then(() => {
      if (!active) {
        return;
      }

      const nextUri = next.source?.uri ?? null;
      const sourceChanged = lastSourceUriRef.current !== nextUri;
      lastSourceUriRef.current = nextUri;

      setResolved(next.source);
      setResolveError(next.error);
      setExternalUrl(next.externalUrl);

      if (next.source?.kind === 'mpd' && Object.keys(next.source.headers).length > 0) {
        setTransientHint(MPD_HEADERS_HINT);
      }

      const current = playerRef.current;

      // 只有源变化时才复位 JS 侧状态：相同地址 expo-video 不会重新加载、也不再触发 statusChange，
      // 无条件置 idle 会让缓冲层常驻且播放状态与实际相反
      if (sourceChanged) {
        setPlaying(false);
        setStatus('idle');
        setPlayerError(null);
        setEnded(false);
        setDuration(0);
        setCurrentTime(0);

        // 原生侧以暂停为确定起点（Android prepare 不重置 playWhenReady）
        if (current) {
          try {
            current.pause();
          } catch {
            // 播放器尚未就绪
          }
        }
      }

      if (!current) {
        return;
      }

      try {
        current.playbackRate = rateRef.current;
      } catch {
        // 播放器尚未就绪
      }
    });

    return () => {
      active = false;
    };
  }, [fallbackText, headerError, rawInput, stableHeaders]);

  const videoSource = useMemo<VideoSource>(() => {
    if (!resolved) {
      return null;
    }

    const sourceHeaders = resolved.headers;
    // mpd 清单落盘为本地 file:// 播放，expo-video 对非 http 源不会附加 headers，因此不传
    const hasHeaders = resolved.kind === 'url' && Object.keys(sourceHeaders).length > 0;

    return {
      uri: resolved.uri,
      ...(hasHeaders ? { headers: sourceHeaders } : {}),
    };
  }, [resolved]);

  const player = useVideoPlayer(videoSource, (instance) => {
    instance.timeUpdateEventInterval = TIME_UPDATE_INTERVAL;
    instance.loop = false;
    instance.keepScreenOnWhilePlaying = true;
  });

  // 播放器实例放进 ref：后续改属性（倍速、跳转）都经 ref 写入，避免直接改写 hook 返回值
  useEffect(() => {
    playerRef.current = player;

    return () => {
      if (playerRef.current === player) {
        playerRef.current = null;
      }
    };
  }, [player]);

  useEffect(() => {
    if (!autoPlay || (resolved === null && resolveError === null)) {
      return;
    }

    if (resolved !== null) {
      pendingAutoplayRef.current = true;
    }

    callbacksRef.current.onAutoPlayConsumed?.();
  }, [autoPlay, resolved, resolveError]);

  useEffect(() => {
    const subscriptions = [
      player.addListener('statusChange', ({ status: nextStatus, error }) => {
        setStatus(nextStatus);

        if (nextStatus === 'error') {
          const message = error?.message || '视频加载失败，请重试。';

          setPlayerError(message);
          callbacksRef.current.onError?.(message);
          return;
        }

        if (nextStatus === 'loading') {
          setPlayerError(null);
          return;
        }

        if (nextStatus === 'readyToPlay') {
          setPlayerError(null);

          const current = playerRef.current;

          if (current) {
            try {
              current.playbackRate = rateRef.current;

              if (current.duration > 0) {
                setDuration(current.duration);
              }
            } catch {
              // 读取时长或设置倍速失败不影响播放
            }
          }

          if (pendingAutoplayRef.current) {
            pendingAutoplayRef.current = false;

            try {
              player.play();
            } catch {
              // 自动播放失败时保留手动播放按钮
            }
          }
        }
      }),
      player.addListener('playingChange', ({ isPlaying }) => {
        setPlaying(isPlaying);

        if (isPlaying) {
          setEnded(false);
          // 手动播放、自动播放、播完重播都从这里通知调用方，由调用方停止朗读与章节音频
          callbacksRef.current.onPlayStart?.();
        }
      }),
      player.addListener('sourceLoad', ({ duration: sourceDuration }) => {
        if (sourceDuration > 0) {
          setDuration(sourceDuration);
        }
      }),
      player.addListener('timeUpdate', ({ currentTime: seconds }) => {
        setCurrentTime(seconds);
        callbacksRef.current.onTimeUpdate?.(seconds);
      }),
      player.addListener('playToEnd', () => {
        setPlaying(false);
        setEnded(true);
        callbacksRef.current.onEnded?.();
      }),
    ];

    return () => {
      subscriptions.forEach((subscription) => {
        try {
          subscription.remove();
        } catch {
          // 播放器可能已释放
        }
      });
    };
  }, [player]);

  // 卸载（切章 / 离开阅读页）时暂停，播放器对象由 useVideoPlayer 释放
  useEffect(
    () => () => {
      try {
        player.pause();
      } catch {
        // 播放器已释放
      }
    },
    [player],
  );

  useEffect(() => {
    const current = playerRef.current;

    if (!current) {
      return;
    }

    try {
      current.playbackRate = rate;
    } catch {
      // 播放器尚未就绪
    }
  }, [player, rate]);

  const retry = useCallback(() => {
    setPlayerError(null);
    setStatus('loading');

    if (!resolved) {
      // 解析阶段失败（mpd 清单写入失败等）：重新解析一次并把结果写回状态
      const next = resolveVideoPlayInput(rawInput, fallbackText, stableHeaders, headerError);

      setResolved(next.source);
      setResolveError(next.error);
      setExternalUrl(next.externalUrl);
      setDuration(0);
      setCurrentTime(0);
      setEnded(false);

      if (!next.source) {
        setStatus('idle');
      }

      return;
    }

    if (!videoSource) {
      return;
    }

    void player.replaceAsync(videoSource).catch(() => {
      setPlayerError('视频重新加载失败，请稍后重试。');
    });
  }, [fallbackText, headerError, player, rawInput, resolved, stableHeaders, videoSource]);

  const togglePlay = useCallback(() => {
    if (!resolved || playerError) {
      return;
    }

    try {
      if (ended) {
        player.replay();
        setEnded(false);
        return;
      }

      if (playing) {
        player.pause();
      } else {
        player.play();
      }
    } catch {
      setTransientHint('播放器操作失败，请重试。');
    }
  }, [ended, player, playerError, playing, resolved]);

  const seekToRatio = useCallback(
    (ratio: number) => {
      const current = playerRef.current;

      if (!resolved || duration <= 0 || !current) {
        return;
      }

      const target = Math.min(1, Math.max(0, ratio)) * duration;

      try {
        current.currentTime = target;
        setCurrentTime(target);
        setEnded(false);
      } catch {
        setTransientHint('跳转播放进度失败。');
      }
    },
    [duration, resolved],
  );

  const handleTrackLayout = useCallback((event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;

    trackWidthRef.current = width;
    setTrackWidth(width);
  }, []);

  const ratioFromX = useCallback((x: number): number | null => {
    const width = trackWidthRef.current;

    return width > 0 ? Math.min(1, Math.max(0, x / width)) : null;
  }, []);

  const handleProgressGrant = useCallback(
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

  const handleProgressMove = useCallback(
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

  const handleProgressRelease = useCallback(() => {
    const value = dragRatioRef.current;

    dragRatioRef.current = null;
    setDragRatio(null);

    if (value !== null) {
      seekToRatio(value);
    }
  }, [seekToRatio]);

  const cycleRate = useCallback(() => {
    setRate((value) => nextPlaybackRate(value));
  }, []);

  // 自绘全屏：由调用方扩展承载容器尺寸，VideoView 与弹幕层保持挂载，不重建子树
  const toggleFullscreen = useCallback(() => {
    setFullscreenState(!fullscreenRef.current);
  }, [setFullscreenState]);

  // 全屏时接管 Android 物理返回键：先退出全屏，不直接离开阅读页
  useEffect(() => {
    if (!fullscreen) {
      return;
    }

    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setFullscreenState(false);
      return true;
    });

    return () => subscription.remove();
  }, [fullscreen, setFullscreenState]);

  const progressRatio =
    dragRatio ?? (duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0);
  const fillWidth = trackWidth * progressRatio;
  const knobLeft = Math.min(
    Math.max(fillWidth - PROGRESS_KNOB_SIZE / 2, 0),
    Math.max(0, trackWidth - PROGRESS_KNOB_SIZE),
  );
  const buffering =
    resolved !== null && !playerError && (status === 'loading' || status === 'idle');
  const mpdHeadersDropped = resolved?.kind === 'mpd' && Object.keys(resolved.headers).length > 0;
  const baseMessage = playerError ?? resolveError;
  const message =
    playerError && mpdHeadersDropped ? `${playerError}\n${MPD_HEADERS_HINT}` : baseMessage;
  const activeLyricText = parsedLyric.timed
    ? (parsedLyric.lines[findActiveLyricIndex(parsedLyric.lines, currentTime)]?.text ?? '')
    : '';

  const stage = (
    <View style={styles.root} onLayout={handleCanvasLayout}>
      {resolved ? (
        <VideoView
          ref={videoRef}
          player={player}
          style={StyleSheet.absoluteFill}
          nativeControls={false}
          contentFit="contain"
          fullscreenOptions={{ enable: false }}
        />
      ) : null}

      {onToggleChrome ? (
        <Pressable
          style={styles.tapOverlay}
          onPress={onToggleChrome}
          accessibilityRole="button"
          accessibilityLabel="显示或隐藏阅读控件"
        />
      ) : null}

      {resolved && danmakuAvailable && effectiveDanmakuSettings.enabled ? (
        <DanmakuOverlay
          items={parsedDanmaku.items}
          currentTime={currentTime}
          playing={playing}
          settings={effectiveDanmakuSettings}
          width={canvasSize.width}
          height={canvasSize.height}
        />
      ) : null}

      {buffering ? (
        <View pointerEvents="none" style={styles.centerOverlay}>
          <ActivityIndicator color={CHROME_TEXT} />
        </View>
      ) : null}

      {message ? (
        <View style={styles.centerOverlay}>
          <AppText numberOfLines={3} style={styles.messageText}>
            {message}
          </AppText>

          {onRetry || resolved || (resolveError && resolveError !== PLAYBACK_HEADER_ERROR) ? (
            <Pressable
              onPress={onRetry ?? retry}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="重新加载视频"
              style={styles.retryButton}
            >
              <RefreshCw size={16} color={CHROME_TEXT} strokeWidth={2.2} />
              <AppText style={styles.retryText}>重新加载</AppText>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {transientHint ? (
        <View pointerEvents="none" style={styles.transientHint}>
          <AppText numberOfLines={2} style={styles.transientHintText}>
            {transientHint}
          </AppText>
        </View>
      ) : null}

      <View
        pointerEvents="box-none"
        style={[styles.topBar, fullscreen && { paddingTop: insets.top + 10 }]}
      >
        <AppText numberOfLines={1} style={styles.titleText}>
          {title || '视频'}
        </AppText>

        {danmakuAvailable ? (
          <>
            <Pressable
              onPress={toggleDanmaku}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={effectiveDanmakuSettings.enabled ? '关闭弹幕' : '显示弹幕'}
              style={styles.iconButton}
            >
              {effectiveDanmakuSettings.enabled ? (
                <MessageSquare size={18} color={CHROME_TEXT} strokeWidth={2} />
              ) : (
                <MessageSquareOff size={18} color={CHROME_DISABLED} strokeWidth={2} />
              )}
            </Pressable>

            <Pressable
              onPress={() => setDanmakuPanelOpen((open) => !open)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="弹幕设置"
              style={styles.iconButton}
            >
              <SlidersHorizontal size={17} color={CHROME_TEXT} strokeWidth={2} />
            </Pressable>
          </>
        ) : null}

        {externalUrl && onOpenExternal ? (
          <Pressable
            onPress={() => onOpenExternal(externalUrl)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="在浏览器打开视频"
            style={styles.iconButton}
          >
            <ExternalLink size={18} color={CHROME_TEXT} strokeWidth={2} />
          </Pressable>
        ) : null}

        {onClose ? (
          <Pressable
            onPress={onClose}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="关闭视频播放器"
            style={styles.iconButton}
          >
            <X size={20} color={CHROME_TEXT} strokeWidth={2.2} />
          </Pressable>
        ) : null}
      </View>

      {activeLyricText ? (
        <View pointerEvents="none" style={styles.lyricOverlay}>
          <AppText numberOfLines={2} style={styles.lyricText}>
            {activeLyricText}
          </AppText>
        </View>
      ) : null}

      {resolved ? (
        <View
          style={[styles.controls, fullscreen && { paddingBottom: Math.max(insets.bottom, 8) }]}
        >
          <View
            style={styles.trackHost}
            onLayout={handleTrackLayout}
            onStartShouldSetResponder={() => duration > 0}
            onMoveShouldSetResponder={() => duration > 0}
            onResponderTerminationRequest={() => false}
            onResponderGrant={handleProgressGrant}
            onResponderMove={handleProgressMove}
            onResponderRelease={handleProgressRelease}
            onResponderTerminate={handleProgressRelease}
            accessibilityRole="adjustable"
            accessibilityLabel="播放进度"
            accessibilityValue={{ min: 0, max: 100, now: Math.round(progressRatio * 100) }}
          >
            <View style={styles.track}>
              <View style={[styles.fill, { backgroundColor: accent, width: fillWidth }]} />
            </View>

            <View
              pointerEvents="none"
              style={[styles.knob, { backgroundColor: accent, left: knobLeft }]}
            />
          </View>

          <View style={styles.controlRow}>
            <Pressable
              onPress={() => onPrevChapter?.()}
              disabled={!canPrevChapter || !onPrevChapter}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="上一章"
              style={[styles.iconButton, (!canPrevChapter || !onPrevChapter) && styles.disabled]}
            >
              <SkipBack size={18} color={CHROME_TEXT} strokeWidth={2} />
            </Pressable>

            <Pressable
              onPress={togglePlay}
              disabled={!resolved || Boolean(playerError)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={playing ? '暂停' : '播放'}
              style={[styles.iconButton, (!resolved || playerError) && styles.disabled]}
            >
              {playing ? (
                <Pause size={20} color={CHROME_TEXT} strokeWidth={2.2} />
              ) : (
                <Play size={20} color={CHROME_TEXT} strokeWidth={2.2} />
              )}
            </Pressable>

            <Pressable
              onPress={() => onNextChapter?.()}
              disabled={!canNextChapter || !onNextChapter}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="下一章"
              style={[styles.iconButton, (!canNextChapter || !onNextChapter) && styles.disabled]}
            >
              <SkipForward size={18} color={CHROME_TEXT} strokeWidth={2} />
            </Pressable>

            <AppText numberOfLines={1} style={styles.timeText}>
              {formatVideoTime(currentTime)} / {formatVideoTime(duration)}
            </AppText>

            <View style={styles.spacer} />

            <Pressable
              onPress={cycleRate}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="切换播放倍速"
              style={styles.textButton}
            >
              <AppText style={styles.controlText}>{formatPlaybackRate(rate)}</AppText>
            </Pressable>

            <Pressable
              onPress={onRetry ?? retry}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="重新加载视频"
              style={styles.iconButton}
            >
              <RefreshCw size={16} color={CHROME_TEXT} strokeWidth={2.2} />
            </Pressable>

            <Pressable
              onPress={toggleFullscreen}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={fullscreen ? '退出全屏' : '全屏播放'}
              style={styles.iconButton}
            >
              {fullscreen ? (
                <Minimize size={18} color={CHROME_TEXT} strokeWidth={2} />
              ) : (
                <Maximize size={18} color={CHROME_TEXT} strokeWidth={2} />
              )}
            </Pressable>
          </View>
        </View>
      ) : null}

      {danmakuPanelOpen && danmakuAvailable && !fullscreen ? (
        <View style={styles.danmakuPanelHost}>
          <View style={styles.danmakuPanelHeader}>
            <AppText style={styles.danmakuPanelTitle}>弹幕设置</AppText>

            <Pressable
              onPress={() => setDanmakuPanelOpen(false)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="关闭弹幕设置"
              style={styles.danmakuPanelClose}
            >
              <X size={16} color={CHROME_TEXT} strokeWidth={2.2} />
            </Pressable>
          </View>

          <DanmakuSettingsPanel
            settings={effectiveDanmakuSettings}
            onChange={handleDanmakuSettingsChange}
            colors={{
              text: CHROME_TEXT,
              mutedText: CHROME_MUTED,
              surface: 'rgba(20, 20, 20, 0.94)',
              border: 'rgba(255, 255, 255, 0.18)',
              accent,
            }}
          />
        </View>
      ) : null}
    </View>
  );

  // 全屏不切换根元素类型：stage 始终挂载在当前位置，全屏只改变承载容器尺寸
  return stage;
}

export interface VideoPlayerOverlayProps {
  /** 视频地址或 mpd 清单文本（openVideoPlayer 动作的 url） */
  url: string;
  title?: string;
  /** 书源要求小窗播放（java.openVideoPlayer 第三参 isFloat） */
  isFloat?: boolean;
  headers?: Record<string, string>;
  headerError?: string | null;
  /** 浮层背景配色（全屏模式铺底） */
  palette: ReaderPalette;
  accent: string;
  onClose: () => void;
  onOpenExternal?: (url: string) => void;
  onError?: (message: string) => void;
  /** 开始播放：调用方据此停止朗读、章节音频等其它音源 */
  onPlayStart?: () => void;
}

/**
 * 书源 openVideoPlayer 动作的内置播放器浮层。
 *
 * isFloat 为 true 时用底部居中的小窗（不可拖动、不进入系统画中画），
 * 否则为铺满屏幕的覆盖层；两者都是同一个 Modal + 播放器，行为差异仅在于尺寸与背景。
 */
export function VideoPlayerOverlay({
  url,
  title,
  isFloat = false,
  headers,
  headerError,
  palette,
  accent,
  onClose,
  onOpenExternal,
  onError,
  onPlayStart,
}: VideoPlayerOverlayProps) {
  const insets = useSafeAreaInsets();
  const playerRef = useRef<ChapterVideoPlayerHandle>(null);
  const [fullscreen, setFullscreen] = useState(false);

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        if (fullscreen) {
          playerRef.current?.exitFullscreen();
          return;
        }

        onClose();
      }}
    >
      <View
        style={[
          styles.overlayBackdrop,
          fullscreen
            ? styles.overlayBackdropFull
            : isFloat
              ? styles.overlayBackdropFloat
              : [styles.overlayBackdropFull, { backgroundColor: palette.background }],
        ]}
      >
        {isFloat ? (
          <Pressable
            style={StyleSheet.absoluteFill}
            pointerEvents={fullscreen ? 'none' : 'auto'}
            onPress={fullscreen ? undefined : onClose}
            accessibilityLabel="关闭视频小窗"
          />
        ) : null}

        <View
          style={
            fullscreen
              ? styles.fullPanel
              : [
                  isFloat ? styles.floatPanel : styles.fullPanel,
                  isFloat
                    ? { marginBottom: Math.max(insets.bottom, 12) + 64 }
                    : { paddingTop: insets.top, paddingBottom: insets.bottom },
                ]
          }
        >
          <ChapterVideoPlayer
            ref={playerRef}
            title={title?.trim() || '视频'}
            content={url}
            headers={headers}
            headerError={headerError}
            accent={accent}
            autoPlay
            onPlayStart={onPlayStart}
            onClose={onClose}
            onOpenExternal={onOpenExternal}
            onError={onError}
            onFullscreenChange={setFullscreen}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
    overflow: 'hidden',
  },
  tapOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  centerOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingHorizontal: 24,
  },
  messageText: {
    color: CHROME_MUTED,
    textAlign: 'center',
    fontSize: 14,
  },
  transientHint: {
    position: 'absolute',
    top: 56,
    left: 16,
    right: 16,
    alignItems: 'center',
  },
  transientHintText: {
    color: CHROME_TEXT,
    fontSize: 13,
    textAlign: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    overflow: 'hidden',
  },
  retryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: CHROME_DISABLED,
  },
  retryText: {
    color: CHROME_TEXT,
    fontSize: 13,
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
  },
  titleText: {
    flex: 1,
    color: CHROME_TEXT,
    fontSize: 14,
    fontWeight: '600',
  },
  iconButton: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 17,
  },
  disabled: {
    opacity: 0.35,
  },
  controls: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 10,
    paddingBottom: 8,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
  },
  trackHost: {
    height: PROGRESS_HIT_HEIGHT,
    justifyContent: 'center',
  },
  track: {
    height: PROGRESS_BAR_HEIGHT,
    borderRadius: PROGRESS_BAR_HEIGHT / 2,
    backgroundColor: CHROME_TRACK,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: PROGRESS_BAR_HEIGHT / 2,
  },
  knob: {
    position: 'absolute',
    top: (PROGRESS_HIT_HEIGHT - PROGRESS_KNOB_SIZE) / 2,
    width: PROGRESS_KNOB_SIZE,
    height: PROGRESS_KNOB_SIZE,
    borderRadius: PROGRESS_KNOB_SIZE / 2,
  },
  controlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  timeText: {
    color: CHROME_MUTED,
    fontSize: 12,
    marginLeft: 4,
  },
  spacer: {
    flex: 1,
  },
  textButton: {
    minWidth: 40,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  controlText: {
    color: CHROME_TEXT,
    fontSize: 13,
  },
  lyricOverlay: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 98,
    alignItems: 'center',
  },
  lyricText: {
    color: CHROME_TEXT,
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
    textShadowColor: 'rgba(0, 0, 0, 0.75)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  danmakuPanelHost: {
    position: 'absolute',
    left: 10,
    right: 10,
    bottom: 94,
    borderRadius: 14,
    overflow: 'hidden',
  },
  danmakuPanelHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: 'rgba(20, 20, 20, 0.94)',
  },
  danmakuPanelTitle: {
    color: CHROME_TEXT,
    fontSize: 14,
    fontWeight: '600',
  },
  danmakuPanelClose: {
    width: 26,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  overlayBackdrop: {
    flex: 1,
  },
  overlayBackdropFull: {
    justifyContent: 'center',
  },
  overlayBackdropFloat: {
    justifyContent: 'flex-end',
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
  },
  fullPanel: {
    flex: 1,
    backgroundColor: '#000000',
  },
  floatPanel: {
    width: '92%',
    aspectRatio: 16 / 9,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#000000',
  },
});
