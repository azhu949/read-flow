import { setIsAudioActiveAsync, useAudioPlayer } from 'expo-audio';
import * as Speech from 'expo-speech';
import type { SpeechOptions } from 'expo-speech';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import type { SpeechEngine } from '@/stores/readerSettingsStore';

import { holdBackgroundAudioMode, releaseBackgroundAudioMode } from '../audioSession';
import { cleanupHttpTtsCache, requestHttpTtsAudio, type HttpTtsRequestConfig } from './httpTts';
import { requestEdgeTtsAudio } from './edgeTts';
import { DEFAULT_EDGE_VOICE_ID } from './edgeVoices';

/**
 * 阅读器朗读。
 *
 * 支持三种引擎：
 * - 系统语音：逐段调用 expo-speech；
 * - Edge 在线语音：按段请求微软 Edge 合成 mp3，写入缓存后播放；
 * - HTTP 接口：把段落文本套进用户模板，取回音频后逐段播放。
 *
 * 段落由阅读页从格式化后的章节里提供，按段依次朗读：
 * 一段结束后自动播下一段，本章读完交给调用方续读下一章。
 * 暂停采用「停止 + 记住当前段」的方式，兼容系统语音不支持暂停的情况；
 * HTTP 音频暂停后可以从原位置继续。
 */

export interface ReaderTtsParagraph {
  text: string;
  /** 段落在章节中的起始字符，用于定位所在页 */
  startChar: number;
  /** 段落在章节 blocks 中的下标，用于正文高亮 */
  blockIndex?: number;
  /** 段内起始偏移：跨页段落从本页剩余内容开始读时使用 */
  startOffset?: number;
}

export interface ReaderTtsVoice {
  id: string;
  name: string;
  language: string;
  /** 'Enhanced' 表示已下载增强音质；同名音色优先保留增强版 */
  quality?: string;
}

interface TtsState {
  active: boolean;
  paused: boolean;
  index: number;
  total: number;
}

interface UseReaderTtsOptions {
  /** 朗读引擎，默认系统语音 */
  engine?: SpeechEngine;
  /** 选中的系统音色标识，空串表示自动选择中文音色 */
  voiceId?: string;
  /** Edge 在线语音音色标识 */
  edgeVoiceId?: string;
  /** HTTP TTS 接口配置 */
  httpTts?: HttpTtsRequestConfig;
  /** 每段开始朗读时通知调用方（用于分页模式自动定位所在页） */
  onParagraph?: (paragraph: ReaderTtsParagraph, index: number) => void;
  /** 朗读无法开始或中途失败时通知调用方（用于给用户可见提示） */
  onError?: (message: string) => void;
  /** 本章队列读完后取下一章的段落，返回空表示没有更多内容 */
  onQueueEnd?: () => Promise<ReaderTtsParagraph[] | null> | ReaderTtsParagraph[] | null;
}

const initialState: TtsState = {
  active: false,
  paused: false,
  index: 0,
  total: 0,
};

/** speak 之后多久没收到 onStart 就认为系统没有发声 */
const START_TIMEOUT_MS = 4000;

/** 缓存当前段与预取段的音频，避免重复请求 */
const AUDIO_CACHE_LIMIT = 4;

const EMPTY_HTTP_TTS: HttpTtsRequestConfig = {
  url: '',
  method: 'GET',
  headers: '',
  body: '',
};

/**
 * expo-speech 在 Android 上用 Locale.Builder#setLanguage 解析 language，
 * 只接受语言码本身；传 "zh-CN" 会被判为非法并回退到系统默认语言，
 * 系统默认不是中文时会用英文音色读中文，听起来接近无声。
 */
function defaultLanguage(): string {
  return Platform.OS === 'android' ? 'zh' : 'zh-CN';
}

/** 读取系统音色，中文排在最前，供朗读面板展示 */
export async function listReaderTtsVoices(): Promise<ReaderTtsVoice[]> {
  if (Platform.OS === 'web') {
    return [];
  }

  try {
    const voices = await Speech.getAvailableVoicesAsync();
    const unique = new Map<string, ReaderTtsVoice>();

    for (const voice of voices) {
      if (!unique.has(voice.identifier)) {
        unique.set(voice.identifier, {
          id: voice.identifier,
          name: voice.name,
          language: voice.language ?? '',
          quality: voice.quality,
        });
      }
    }

    return [...unique.values()].sort((left, right) => {
      const leftChinese = /^zh(?:[-_]|$)/i.test(left.language) ? 0 : 1;
      const rightChinese = /^zh(?:[-_]|$)/i.test(right.language) ? 0 : 1;

      if (leftChinese !== rightChinese) {
        return leftChinese - rightChinese;
      }

      const leftEnhanced = left.quality === 'Enhanced' ? 0 : 1;
      const rightEnhanced = right.quality === 'Enhanced' ? 0 : 1;

      if (leftEnhanced !== rightEnhanced) {
        return leftEnhanced - rightEnhanced;
      }

      return left.name.localeCompare(right.name);
    });
  } catch {
    return [];
  }
}

/**
 * 优先使用用户选中的音色；未选择时挑系统里的中文音色，
 * 拿不到语音列表时回退到 language。
 * Web 的 getVoices 可能一直不返回，而且 speak 必须在用户手势内调用，直接跳过。
 */
async function resolveSpeechVoice(voiceId: string): Promise<{ language: string; voice?: string }> {
  const fallback = { language: defaultLanguage() };

  if (Platform.OS === 'web') {
    return fallback;
  }

  try {
    const voices = await Speech.getAvailableVoicesAsync();

    if (voiceId) {
      const chosen = voices.find((voice) => voice.identifier === voiceId);

      if (chosen) {
        // Android 只接受语言码本身，音色由 identifier 决定，固定传 zh 避免回退到系统默认语言
        return {
          language: defaultLanguage(),
          voice: chosen.identifier,
        };
      }
    }

    const chinese = voices.filter((voice) => /^zh(?:[-_]|$)/i.test(voice.language));
    const mainlandChinese = chinese.filter((voice) => /^zh[-_](CN|Hans)/i.test(voice.language));
    const preferred =
      mainlandChinese.find((voice) => voice.quality === 'Enhanced') ??
      mainlandChinese[0] ??
      chinese.find((voice) => voice.quality === 'Enhanced') ??
      chinese[0];

    return preferred ? { language: fallback.language, voice: preferred.identifier } : fallback;
  } catch {
    return fallback;
  }
}

/** 朗读在全局音频会话里的持有者标识 */
const TTS_AUDIO_SESSION_OWNER = 'reader-tts';

/**
 * 朗读期间把音频会话切成后台播放模式并激活：
 * - iOS 需要播放类别与后台音频权限，锁屏/熄屏后才不会中止朗读；
 * - expo-audio 在 shouldPlayInBackground 为 true 时不会在退后台时暂停播放器；
 * - 系统语音（expo-speech）也共用同一音频会话，因此同样受益。
 */
async function enableBackgroundSpeechAudio(): Promise<void> {
  if (Platform.OS === 'web') {
    return;
  }

  try {
    await holdBackgroundAudioMode(TTS_AUDIO_SESSION_OWNER);
  } catch {
    // 平台不支持或参数校验失败时忽略，朗读仍按前台模式运行
    return;
  }

  try {
    await setIsAudioActiveAsync(true);
  } catch {
    // 同上，激活失败不影响前台朗读
  }
}

export function useReaderTts(rate: number, options?: UseReaderTtsOptions) {
  const [state, setState] = useState<TtsState>(initialState);
  const [current, setCurrent] = useState<ReaderTtsParagraph | null>(null);
  const paragraphsRef = useRef<ReaderTtsParagraph[]>([]);
  const indexRef = useRef(0);
  const rateRef = useRef(rate);
  const stoppedRef = useRef(true);
  const speakRef = useRef<(index: number) => void>(() => undefined);
  const onParagraphRef = useRef(options?.onParagraph);
  const onErrorRef = useRef(options?.onError);
  const onQueueEndRef = useRef(options?.onQueueEnd);
  const continueQueueRef = useRef<() => Promise<void>>(async () => undefined);
  const voiceRef = useRef<{ language: string; voice?: string }>({ language: defaultLanguage() });
  /** 已经解析到 voiceRef 的 voiceId，避免语速变化时重复读取系统音色列表 */
  const resolvedVoiceIdRef = useRef<string | null>(null);
  const engineRef = useRef<SpeechEngine>(options?.engine ?? 'system');
  const voiceIdRef = useRef(options?.voiceId ?? '');
  const edgeVoiceIdRef = useRef(options?.edgeVoiceId ?? DEFAULT_EDGE_VOICE_ID);
  const httpTtsRef = useRef<HttpTtsRequestConfig>(options?.httpTts ?? EMPTY_HTTP_TTS);
  const startedRef = useRef(false);
  const startTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorReportedRef = useRef(false);
  const generationRef = useRef(0);

  // 朗读逐段衔接时保持音频会话激活，在线引擎在锁屏/后台也能继续取下一段
  const player = useAudioPlayer(null, { updateInterval: 250, keepAudioSessionActive: true });
  /**
   * Android 后台连续朗读依赖媒体播放前台服务：开启后熄屏/退到后台不会被系统在几分钟内切断；
   * iOS 由后台音频权限与音频会话保证，不需要锁屏控件。
   */
  const setLockScreenPlayback = useCallback(
    (active: boolean) => {
      if (Platform.OS !== 'android') {
        return;
      }

      try {
        if (active) {
          player.setActiveForLockScreen(true, { title: '正在朗读' }, { isLiveStream: true });
        } else {
          player.clearLockScreenControls();
        }
      } catch {
        // 缺少前台服务或权限时忽略，仍按普通后台模式播放
      }
    },
    [player],
  );
  /** HTTP 音频播放完成后的推进回调 */
  const audioDoneRef = useRef<(() => void) | null>(null);
  /** 暂停时音频是否停在原位，恢复时可以直接继续播放 */
  const audioPausedRef = useRef(false);
  const audioCacheRef = useRef<Map<string, Promise<string>>>(new Map());

  useEffect(() => {
    rateRef.current = rate;
  }, [rate]);

  useEffect(() => {
    engineRef.current = options?.engine ?? 'system';
    voiceIdRef.current = options?.voiceId ?? '';
    edgeVoiceIdRef.current = options?.edgeVoiceId ?? DEFAULT_EDGE_VOICE_ID;
    httpTtsRef.current = options?.httpTts ?? EMPTY_HTTP_TTS;
  }, [options?.edgeVoiceId, options?.engine, options?.voiceId, options?.httpTts]);

  useEffect(() => {
    onParagraphRef.current = options?.onParagraph;
    onErrorRef.current = options?.onError;
    onQueueEndRef.current = options?.onQueueEnd;
  }, [options?.onParagraph, options?.onError, options?.onQueueEnd]);

  const clearStartTimer = useCallback(() => {
    if (startTimerRef.current !== null) {
      clearTimeout(startTimerRef.current);
      startTimerRef.current = null;
    }
  }, []);

  const reportError = useCallback((message: string) => {
    if (errorReportedRef.current) {
      return;
    }

    errorReportedRef.current = true;
    onErrorRef.current?.(message);
  }, []);

  const finish = useCallback(() => {
    stoppedRef.current = true;
    clearStartTimer();
    audioDoneRef.current = null;
    audioPausedRef.current = false;
    setLockScreenPlayback(false);
    releaseBackgroundAudioMode(TTS_AUDIO_SESSION_OWNER);
    setCurrent(null);
    setState(initialState);
  }, [clearStartTimer, setLockScreenPlayback]);

  /** 个别设备会静默忽略 speak，不触发任何回调，用超时兜底给出提示 */
  const guardStart = useCallback(() => {
    if (Platform.OS === 'web' || engineRef.current !== 'system') {
      return;
    }

    clearStartTimer();
    startedRef.current = false;
    startTimerRef.current = setTimeout(() => {
      startTimerRef.current = null;

      if (!startedRef.current && !stoppedRef.current) {
        reportError('系统没有返回朗读声音。请检查媒体音量，并在系统设置中安装中文文字转语音引擎。');
        finish();
      }
    }, START_TIMEOUT_MS);
  }, [clearStartTimer, finish, reportError]);

  /** 请求音频并缓存当前段与预取段，失败时移出缓存便于重试 */
  const getHttpAudio = useCallback((config: HttpTtsRequestConfig, text: string, speed: number) => {
    const key = [config.method, config.url, config.headers, config.body, speed, text].join(
      '\u0000',
    );
    const cached = audioCacheRef.current.get(key);

    if (cached) {
      return cached;
    }

    const promise = requestHttpTtsAudio(config, text, speed).catch((error: unknown) => {
      audioCacheRef.current.delete(key);
      throw error;
    });

    audioCacheRef.current.set(key, promise);

    if (audioCacheRef.current.size > AUDIO_CACHE_LIMIT) {
      const oldest = audioCacheRef.current.keys().next().value;

      if (oldest && oldest !== key) {
        audioCacheRef.current.delete(oldest);
      }
    }

    return promise;
  }, []);

  /** Edge 在线语音的缓存取用，与 HTTP 音频共用缓存表，key 带引擎前缀区分 */
  const getEdgeAudio = useCallback((text: string, speed: number) => {
    const voiceId = edgeVoiceIdRef.current || DEFAULT_EDGE_VOICE_ID;
    const key = ['edge', voiceId, speed, text].join('\u0000');
    const cached = audioCacheRef.current.get(key);

    if (cached) {
      return cached;
    }

    const promise = requestEdgeTtsAudio(voiceId, text, speed).catch((error: unknown) => {
      audioCacheRef.current.delete(key);
      throw error;
    });

    audioCacheRef.current.set(key, promise);

    if (audioCacheRef.current.size > AUDIO_CACHE_LIMIT) {
      const oldest = audioCacheRef.current.keys().next().value;

      if (oldest && oldest !== key) {
        audioCacheRef.current.delete(oldest);
      }
    }

    return promise;
  }, []);

  const prefetchNextAudio = useCallback(
    (index: number) => {
      const engine = engineRef.current;

      if (engine === 'system') {
        return;
      }

      const next = paragraphsRef.current[index + 1];

      if (!next) {
        return;
      }

      if (engine === 'http') {
        const config = httpTtsRef.current;

        if (!config.url.trim()) {
          return;
        }

        void getHttpAudio(config, next.text, rateRef.current).catch(() => undefined);
        return;
      }

      void getEdgeAudio(next.text, rateRef.current).catch(() => undefined);
    },
    [getEdgeAudio, getHttpAudio],
  );

  const speakHttpAt = useCallback(
    async (paragraph: ReaderTtsParagraph, index: number, generation: number) => {
      const config = httpTtsRef.current;

      if (!config.url.trim()) {
        reportError('请先在朗读面板选择或配置 HTTP TTS 引擎。');
        finish();
        return;
      }

      let uri: string;

      try {
        uri = await getHttpAudio(config, paragraph.text, rateRef.current);
      } catch (error) {
        if (stoppedRef.current || generation !== generationRef.current) {
          return;
        }

        reportError(error instanceof Error ? error.message : 'HTTP 朗读请求失败。');
        finish();
        return;
      }

      if (stoppedRef.current || generation !== generationRef.current) {
        return;
      }

      audioPausedRef.current = false;
      audioDoneRef.current = () => {
        if (!stoppedRef.current) {
          speakRef.current(index + 1);
        }
      };

      try {
        player.replace({ uri });
        player.play();
      } catch {
        audioDoneRef.current = null;
        reportError('HTTP 朗读播放失败，请检查接口返回的音频格式。');
        finish();
        return;
      }

      prefetchNextAudio(index);
    },
    [finish, getHttpAudio, player, prefetchNextAudio, reportError],
  );

  const speakEdgeAt = useCallback(
    async (paragraph: ReaderTtsParagraph, index: number, generation: number) => {
      let uri: string;

      try {
        uri = await getEdgeAudio(paragraph.text, rateRef.current);
      } catch (error) {
        if (stoppedRef.current || generation !== generationRef.current) {
          return;
        }

        reportError(error instanceof Error ? error.message : 'Edge 在线语音合成失败。');
        finish();
        return;
      }

      if (stoppedRef.current || generation !== generationRef.current) {
        return;
      }

      audioPausedRef.current = false;
      audioDoneRef.current = () => {
        if (!stoppedRef.current) {
          speakRef.current(index + 1);
        }
      };

      try {
        player.replace({ uri });
        player.play();
      } catch {
        audioDoneRef.current = null;
        reportError('Edge 朗读播放失败，请检查音频输出。');
        finish();
        return;
      }

      prefetchNextAudio(index);
    },
    [finish, getEdgeAudio, player, prefetchNextAudio, reportError],
  );

  const speakAt = useCallback(
    (index: number) => {
      const paragraphs = paragraphsRef.current;
      const paragraph = paragraphs[index];

      if (!paragraph) {
        // 读完本章队列：交给调用方决定是否续读下一章
        if (!stoppedRef.current && onQueueEndRef.current) {
          void continueQueueRef.current();
          return;
        }

        finish();
        return;
      }

      indexRef.current = index;
      setLockScreenPlayback(true);
      setState({ active: true, paused: false, index, total: paragraphs.length });
      setCurrent(paragraph);
      onParagraphRef.current?.(paragraph, index);

      if (engineRef.current === 'http') {
        clearStartTimer();
        startedRef.current = true;
        void speakHttpAt(paragraph, index, generationRef.current);
        return;
      }

      if (engineRef.current === 'edge') {
        clearStartTimer();
        startedRef.current = true;
        void speakEdgeAt(paragraph, index, generationRef.current);
        return;
      }

      const speechOptions: SpeechOptions = {
        language: voiceRef.current.language,
        rate: rateRef.current,
        onStart: () => {
          startedRef.current = true;
          clearStartTimer();
        },
        onDone: () => {
          if (!stoppedRef.current) {
            speakRef.current(index + 1);
          }
        },
        onError: () => {
          if (!stoppedRef.current) {
            reportError('系统朗读失败，请检查系统文字转语音引擎是否可用。');
            finish();
          }
        },
      };

      if (voiceRef.current.voice) {
        speechOptions.voice = voiceRef.current.voice;
      }

      Speech.speak(paragraph.text, speechOptions);
    },
    [clearStartTimer, finish, reportError, setLockScreenPlayback, speakEdgeAt, speakHttpAt],
  );

  /** 队列读完后请求下一章，拿到新段落就接着读，否则收尾 */
  const continueQueue = useCallback(async () => {
    const provider = onQueueEndRef.current;

    if (!provider) {
      finish();
      return;
    }

    const generation = generationRef.current;
    let next: ReaderTtsParagraph[] | null = null;

    try {
      next = await provider();
    } catch {
      next = null;
    }

    // 等待期间被停止、暂停或换了队列：丢弃这次续读
    if (stoppedRef.current || generation !== generationRef.current) {
      return;
    }

    if (!next || next.length === 0) {
      finish();
      return;
    }

    paragraphsRef.current = next;
    indexRef.current = 0;
    setState({ active: true, paused: false, index: 0, total: next.length });
    guardStart();
    speakAt(0);
  }, [finish, guardStart, speakAt]);

  useEffect(() => {
    continueQueueRef.current = continueQueue;
  }, [continueQueue]);

  useEffect(() => {
    speakRef.current = speakAt;
  }, [speakAt]);

  // 在线音频（HTTP / Edge）播放完成或出错时推进队列
  useEffect(() => {
    const subscription = player.addListener('playbackStatusUpdate', (status) => {
      if (stoppedRef.current) {
        return;
      }

      if (status.error) {
        if (engineRef.current !== 'system') {
          reportError(
            engineRef.current === 'edge'
              ? 'Edge 朗读播放失败，请检查音频输出。'
              : 'HTTP 朗读播放失败，请检查接口返回的音频格式。',
          );
          finish();
        }

        return;
      }

      if (status.didJustFinish) {
        const done = audioDoneRef.current;
        audioDoneRef.current = null;
        done?.();
      }
    });

    return () => subscription.remove();
  }, [finish, player, reportError]);

  const start = useCallback(
    async (paragraphs: ReaderTtsParagraph[], fromIndex = 0) => {
      if (paragraphs.length === 0) {
        return;
      }

      const target = Math.min(Math.max(fromIndex, 0), paragraphs.length - 1);
      const generation = generationRef.current + 1;
      generationRef.current = generation;
      errorReportedRef.current = false;
      stoppedRef.current = false;
      paragraphsRef.current = paragraphs;
      indexRef.current = target;
      audioDoneRef.current = null;
      audioPausedRef.current = false;
      audioCacheRef.current.clear();

      if (engineRef.current !== 'system') {
        cleanupHttpTtsCache();
      }

      // 先点亮控制条，等 stop 完成后再发声
      setState({ active: true, paused: false, index: target, total: paragraphs.length });
      onParagraphRef.current?.(paragraphs[target], target);

      if (Platform.OS === 'web' && engineRef.current === 'system') {
        // Web 的 speak 必须在用户手势内触发，不能经过 await
        speakAt(target);
        return;
      }

      await enableBackgroundSpeechAudio();

      // Android 上 stop 是异步的，紧接着 speak 会互相竞争，第一段容易被取消
      await Speech.stop().catch(() => undefined);

      if (stoppedRef.current || generation !== generationRef.current) {
        return;
      }

      if (engineRef.current === 'system') {
        voiceRef.current = await resolveSpeechVoice(voiceIdRef.current);
        resolvedVoiceIdRef.current = voiceIdRef.current;

        if (stoppedRef.current || generation !== generationRef.current) {
          return;
        }
      }

      guardStart();
      speakAt(target);
    },
    [guardStart, speakAt],
  );

  const stop = useCallback(() => {
    stoppedRef.current = true;
    generationRef.current += 1;
    clearStartTimer();
    audioDoneRef.current = null;
    audioPausedRef.current = false;
    setLockScreenPlayback(false);

    try {
      player.pause();
      player.replace(null);
    } catch {
      // 播放器可能已被释放，忽略
    }

    void Speech.stop();
    releaseBackgroundAudioMode(TTS_AUDIO_SESSION_OWNER);
    setCurrent(null);
    setState(initialState);
  }, [clearStartTimer, player, setLockScreenPlayback]);

  const pause = useCallback(() => {
    if (stoppedRef.current) {
      return;
    }

    stoppedRef.current = true;
    generationRef.current += 1;
    clearStartTimer();
    audioDoneRef.current = null;
    setLockScreenPlayback(false);

    if (engineRef.current !== 'system' && player.playing) {
      try {
        player.pause();
        audioPausedRef.current = true;
      } catch {
        audioPausedRef.current = false;
      }
    } else {
      audioPausedRef.current = false;
    }

    void Speech.stop();
    setState((previous) => ({ ...previous, paused: true }));
  }, [clearStartTimer, player, setLockScreenPlayback]);

  const resume = useCallback(() => {
    if (paragraphsRef.current.length === 0) {
      return;
    }

    // 恢复朗读前重新确认后台音频会话（可能因来电等打断被系统收回）
    void enableBackgroundSpeechAudio();

    // HTTP 音频暂停在原位：直接继续播放，避免重新请求
    if (audioPausedRef.current) {
      const index = indexRef.current;
      audioPausedRef.current = false;
      stoppedRef.current = false;
      audioDoneRef.current = () => {
        if (!stoppedRef.current) {
          speakRef.current(index + 1);
        }
      };

      try {
        setLockScreenPlayback(true);
        player.play();
        setState((previous) => ({ ...previous, paused: false }));
        return;
      } catch {
        audioDoneRef.current = null;
      }
    }

    stoppedRef.current = false;
    guardStart();
    speakAt(indexRef.current);
  }, [guardStart, player, setLockScreenPlayback, speakAt]);

  const next = useCallback(async () => {
    const total = paragraphsRef.current.length;

    if (total === 0) {
      return;
    }

    const target = Math.min(indexRef.current + 1, total - 1);
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    stoppedRef.current = false;
    audioDoneRef.current = null;
    audioPausedRef.current = false;
    clearStartTimer();
    try {
      player.pause();
    } catch {
      // 播放器可能已被释放，忽略
    }
    await Speech.stop().catch(() => undefined);

    if (stoppedRef.current || generation !== generationRef.current) {
      return;
    }

    speakAt(target);
  }, [clearStartTimer, player, speakAt]);

  const previous = useCallback(async () => {
    if (paragraphsRef.current.length === 0) {
      return;
    }

    const target = Math.max(indexRef.current - 1, 0);
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    stoppedRef.current = false;
    audioDoneRef.current = null;
    audioPausedRef.current = false;
    clearStartTimer();
    try {
      player.pause();
    } catch {
      // 播放器可能已被释放，忽略
    }
    await Speech.stop().catch(() => undefined);

    if (stoppedRef.current || generation !== generationRef.current) {
      return;
    }

    speakAt(target);
  }, [clearStartTimer, player, speakAt]);

  /** 语速或音色变化后重读当前段，让新设置立即生效 */
  const restart = useCallback(async () => {
    if (paragraphsRef.current.length === 0) {
      return;
    }

    const target = indexRef.current;
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    stoppedRef.current = false;
    audioDoneRef.current = null;
    audioPausedRef.current = false;
    clearStartTimer();
    try {
      player.pause();
    } catch {
      // 播放器可能已被释放，忽略
    }
    await Speech.stop().catch(() => undefined);

    if (stoppedRef.current || generation !== generationRef.current) {
      return;
    }

    // 音色可能在朗读期间被修改，重读前重新解析，否则会一直用开始朗读时的音色
    if (engineRef.current === 'system' && resolvedVoiceIdRef.current !== voiceIdRef.current) {
      voiceRef.current = await resolveSpeechVoice(voiceIdRef.current);
      resolvedVoiceIdRef.current = voiceIdRef.current;

      if (stoppedRef.current || generation !== generationRef.current) {
        return;
      }
    }

    speakAt(target);
  }, [clearStartTimer, player, speakAt]);

  useEffect(() => {
    return () => {
      stoppedRef.current = true;
      generationRef.current += 1;
      clearStartTimer();
      audioDoneRef.current = null;
      setLockScreenPlayback(false);

      try {
        player.pause();
      } catch {
        // 播放器可能已被释放，忽略
      }

      void Speech.stop();
      releaseBackgroundAudioMode(TTS_AUDIO_SESSION_OWNER);
    };
  }, [clearStartTimer, player, setLockScreenPlayback]);

  return {
    ...state,
    current,
    start,
    stop,
    pause,
    resume,
    next,
    previous,
    restart,
  };
}
