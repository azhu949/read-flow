import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { useEffect, useRef } from 'react';

/**
 * 朗读背景音乐播放。
 *
 * 独立于朗读播放器的第二条音轨：开启背景音乐且有所选曲目时，
 * 随朗读开始循环播放；朗读暂停时暂停配乐并从原位置恢复；
 * 朗读停止或关闭背景音乐时暂停并回到曲目开头。
 */

interface UseReaderBgmOptions {
  /** 背景音乐开关 */
  enabled: boolean;
  /** 当前选中曲目的本地地址，空串表示未选择 */
  uri: string;
  /** 音量 0~1 */
  volume: number;
  /** 朗读会话是否激活（含暂停） */
  active: boolean;
  /** 朗读是否正在播放（激活且未暂停） */
  speaking: boolean;
  onError?: (message: string) => void;
}

export function useReaderBgm({
  enabled,
  uri,
  volume,
  active,
  speaking,
  onError,
}: UseReaderBgmOptions): void {
  const playerRef = useRef<AudioPlayer | null>(null);
  const loadedUriRef = useRef('');
  const errorReportedRef = useRef(false);

  // 创建独立播放器；离开阅读页时释放
  useEffect(() => {
    let player: AudioPlayer | null = null;

    try {
      player = createAudioPlayer(null, { updateInterval: 1000, keepAudioSessionActive: true });
      player.loop = true;
    } catch {
      player = null;
    }

    playerRef.current = player;

    return () => {
      playerRef.current = null;

      if (player) {
        try {
          player.pause();
          player.remove();
        } catch {
          // 播放器可能已被释放
        }
      }
    };
  }, []);

  // 切换曲目：重新加载音频，从头循环播放
  useEffect(() => {
    const player = playerRef.current;

    if (!player || loadedUriRef.current === uri) {
      return;
    }

    loadedUriRef.current = uri;
    errorReportedRef.current = false;

    try {
      player.pause();
      player.replace(uri.length > 0 ? { uri } : null);
      player.loop = true;
    } catch {
      // 文件不可用时保留朗读，由状态回调或下一次切换处理
    }
  }, [uri]);

  useEffect(() => {
    const player = playerRef.current;

    if (!player) {
      return;
    }

    try {
      player.volume = Math.min(1, Math.max(0, volume));
    } catch {
      // 播放器已释放时忽略
    }
  }, [volume]);

  // 跟随朗读状态播放 / 暂停；停止朗读或关闭背景音乐时回到开头
  useEffect(() => {
    const player = playerRef.current;

    if (!player) {
      return;
    }

    try {
      if (enabled && uri.length > 0 && speaking) {
        player.loop = true;
        player.play();
        return;
      }

      player.pause();

      if (!active || !enabled) {
        void player.seekTo(0).catch(() => undefined);
      }
    } catch {
      // 播放失败不影响朗读
    }
  }, [active, enabled, speaking, uri]);

  // 音频解码或文件读取失败时提示一次
  useEffect(() => {
    const player = playerRef.current;

    if (!player) {
      return;
    }

    const subscription = player.addListener('playbackStatusUpdate', (status) => {
      if (!status.error || errorReportedRef.current) {
        return;
      }

      errorReportedRef.current = true;

      try {
        player.pause();
      } catch {
        // 忽略
      }

      onError?.('背景音乐播放失败，请检查音频文件格式或重新导入。');
    });

    return () => subscription.remove();
  }, [onError]);
}
