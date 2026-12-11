import * as Speech from 'expo-speech';
import { useCallback, useEffect, useRef, useState } from 'react';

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
}

const initialState: TtsState = {
  active: false,
  paused: false,
  index: 0,
  total: 0,
};

export function useReaderTts(rate: number, options?: UseReaderTtsOptions) {
  const [state, setState] = useState<TtsState>(initialState);
  const paragraphsRef = useRef<ReaderTtsParagraph[]>([]);
  const indexRef = useRef(0);
  const rateRef = useRef(rate);
  const stoppedRef = useRef(true);
  const speakRef = useRef<(index: number) => void>(() => undefined);
  const onParagraphRef = useRef(options?.onParagraph);

  useEffect(() => {
    rateRef.current = rate;
  }, [rate]);

  useEffect(() => {
    onParagraphRef.current = options?.onParagraph;
  }, [options?.onParagraph]);

  const finish = useCallback(() => {
    stoppedRef.current = true;
    setState(initialState);
  }, []);

  const speakAt = useCallback(
    (index: number) => {
      const paragraphs = paragraphsRef.current;
      const paragraph = paragraphs[index];

      if (!paragraph) {
        finish();
        return;
      }

      indexRef.current = index;
      setState({ active: true, paused: false, index, total: paragraphs.length });
      onParagraphRef.current?.(paragraph, index);

      Speech.speak(paragraph.text, {
        language: 'zh-CN',
        rate: rateRef.current,
        onDone: () => {
          if (!stoppedRef.current) {
            speakRef.current(index + 1);
          }
        },
        onError: () => {
          if (!stoppedRef.current) {
            finish();
          }
        },
      });
    },
    [finish],
  );

  useEffect(() => {
    speakRef.current = speakAt;
  }, [speakAt]);

  const start = useCallback(
    (paragraphs: ReaderTtsParagraph[], fromIndex = 0) => {
      if (paragraphs.length === 0) {
        return;
      }

      void Speech.stop();
      paragraphsRef.current = paragraphs;
      stoppedRef.current = false;
      indexRef.current = fromIndex;

      speakAt(Math.min(Math.max(fromIndex, 0), paragraphs.length - 1));
    },
    [speakAt],
  );

  const stop = useCallback(() => {
    stoppedRef.current = true;
    void Speech.stop();
    setState(initialState);
  }, []);

  const pause = useCallback(() => {
    if (stoppedRef.current) {
      return;
    }

    stoppedRef.current = true;
    void Speech.stop();
    setState((previous) => ({ ...previous, paused: true }));
  }, []);

  const resume = useCallback(() => {
    if (paragraphsRef.current.length === 0) {
      return;
    }

    stoppedRef.current = false;
    speakAt(indexRef.current);
  }, [speakAt]);

  const next = useCallback(() => {
    const total = paragraphsRef.current.length;

    if (total === 0) {
      return;
    }

    stoppedRef.current = false;
    void Speech.stop();
    speakAt(Math.min(indexRef.current + 1, total - 1));
  }, [speakAt]);

  const previous = useCallback(() => {
    if (paragraphsRef.current.length === 0) {
      return;
    }

    stoppedRef.current = false;
    void Speech.stop();
    speakAt(Math.max(indexRef.current - 1, 0));
  }, [speakAt]);

  useEffect(() => {
    return () => {
      stoppedRef.current = true;
      void Speech.stop();
    };
  }, []);

  return {
    ...state,
    start,
    stop,
    pause,
    resume,
    next,
    previous,
  };
}
