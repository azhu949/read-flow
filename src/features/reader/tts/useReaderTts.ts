import * as Speech from 'expo-speech';
import type { SpeechOptions } from 'expo-speech';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

/**
 * 阅读器朗读（系统 TTS）。
 *
 * 段落由阅读页从格式化后的章节里提供，按段依次朗读：
 * 一段结束后自动播下一段，停止或出错时收起控制条。
 * 暂停采用「停止 + 记住当前段」的方式，兼容 Android 不支持暂停的情况。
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

interface TtsState {
  active: boolean;
  paused: boolean;
  index: number;
  total: number;
}

interface UseReaderTtsOptions {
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

/**
 * expo-speech 在 Android 上用 Locale.Builder#setLanguage 解析 language，
 * 只接受语言码本身；传 "zh-CN" 会被判为非法并回退到系统默认语言，
 * 系统默认不是中文时会用英文音色读中文，听起来接近无声。
 */
function defaultLanguage(): string {
  return Platform.OS === 'android' ? 'zh' : 'zh-CN';
}

/**
 * 优先选系统里的中文音色；拿不到语音列表时回退到 language。
 * Web 的 getVoices 可能一直不返回，而且 speak 必须在用户手势内调用，直接跳过。
 */
async function resolveSpeechVoice(): Promise<{ language: string; voice?: string }> {
  const fallback = { language: defaultLanguage() };

  if (Platform.OS === 'web') {
    return fallback;
  }

  try {
    const voices = await Speech.getAvailableVoicesAsync();
    const chinese = voices.filter((voice) => /^zh(?:[-_]|$)/i.test(voice.language));
    const preferred =
      chinese.find((voice) => /^zh[-_](CN|Hans)/i.test(voice.language)) ?? chinese[0];

    return preferred ? { language: fallback.language, voice: preferred.identifier } : fallback;
  } catch {
    return fallback;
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
  const startedRef = useRef(false);
  const startTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorReportedRef = useRef(false);
  const generationRef = useRef(0);

  useEffect(() => {
    rateRef.current = rate;
  }, [rate]);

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
    setCurrent(null);
    setState(initialState);
  }, [clearStartTimer]);

  /** 个别设备会静默忽略 speak，不触发任何回调，用超时兜底给出提示 */
  const guardStart = useCallback(() => {
    if (Platform.OS === 'web') {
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
      setState({ active: true, paused: false, index, total: paragraphs.length });
      setCurrent(paragraph);
      onParagraphRef.current?.(paragraph, index);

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
    [clearStartTimer, finish, reportError],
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
      // 先点亮控制条，等 stop 完成后再发声
      setState({ active: true, paused: false, index: target, total: paragraphs.length });
      onParagraphRef.current?.(paragraphs[target], target);

      if (Platform.OS === 'web') {
        // Web 的 speak 必须在用户手势内触发，不能经过 await
        speakAt(target);
        return;
      }

      // Android 上 stop 是异步的，紧接着 speak 会互相竞争，第一段容易被取消
      await Speech.stop().catch(() => undefined);

      if (stoppedRef.current || generation !== generationRef.current) {
        return;
      }

      voiceRef.current = await resolveSpeechVoice();

      if (stoppedRef.current || generation !== generationRef.current) {
        return;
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
    void Speech.stop();
    setCurrent(null);
    setState(initialState);
  }, [clearStartTimer]);

  const pause = useCallback(() => {
    if (stoppedRef.current) {
      return;
    }

    stoppedRef.current = true;
    generationRef.current += 1;
    clearStartTimer();
    void Speech.stop();
    setState((previous) => ({ ...previous, paused: true }));
  }, [clearStartTimer]);

  const resume = useCallback(() => {
    if (paragraphsRef.current.length === 0) {
      return;
    }

    stoppedRef.current = false;
    guardStart();
    speakAt(indexRef.current);
  }, [guardStart, speakAt]);

  const next = useCallback(async () => {
    const total = paragraphsRef.current.length;

    if (total === 0) {
      return;
    }

    const target = Math.min(indexRef.current + 1, total - 1);
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    stoppedRef.current = false;
    clearStartTimer();
    await Speech.stop().catch(() => undefined);

    if (stoppedRef.current || generation !== generationRef.current) {
      return;
    }

    speakAt(target);
  }, [clearStartTimer, speakAt]);

  const previous = useCallback(async () => {
    if (paragraphsRef.current.length === 0) {
      return;
    }

    const target = Math.max(indexRef.current - 1, 0);
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    stoppedRef.current = false;
    clearStartTimer();
    await Speech.stop().catch(() => undefined);

    if (stoppedRef.current || generation !== generationRef.current) {
      return;
    }

    speakAt(target);
  }, [clearStartTimer, speakAt]);

  /** 语速变化后重读当前段，让新语速立即生效 */
  const restart = useCallback(async () => {
    if (paragraphsRef.current.length === 0) {
      return;
    }

    const target = indexRef.current;
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    stoppedRef.current = false;
    clearStartTimer();
    await Speech.stop().catch(() => undefined);

    if (stoppedRef.current || generation !== generationRef.current) {
      return;
    }

    speakAt(target);
  }, [clearStartTimer, speakAt]);

  useEffect(() => {
    return () => {
      stoppedRef.current = true;
      generationRef.current += 1;
      clearStartTimer();
      void Speech.stop();
    };
  }, [clearStartTimer]);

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
