/**
 * 音频播放进度订阅（缺口 83）。
 *
 * 订阅 expo-audio 的 playbackStatusUpdate（500ms）取 currentTime / duration。
 * 由底栏进度条与歌词 / 弹幕面板各自订阅，避免把 500ms 一次的状态提升到阅读页引起整页重渲染。
 */

import type { AudioPlayer } from 'expo-audio';
import { useEffect, useState } from 'react';

export interface AudioProgressSnapshot {
  currentTime: number;
  duration: number;
}

export function useAudioProgress(player: AudioPlayer | null): AudioProgressSnapshot {
  const [progress, setProgress] = useState<{
    player: AudioPlayer | null;
    currentTime: number;
    duration: number;
  }>({ player: null, currentTime: 0, duration: 0 });

  useEffect(() => {
    if (!player) {
      return;
    }

    let active = true;
    const subscription = player.addListener('playbackStatusUpdate', (status) => {
      if (!active) {
        return;
      }

      setProgress({ player, currentTime: status.currentTime, duration: status.duration });
    });

    // 订阅晚于播放器创建（底栏重新展开 / 面板打开）时先取一次当前快照
    void Promise.resolve()
      .then(() => {
        if (!active) {
          return;
        }

        try {
          setProgress({
            player,
            currentTime: player.currentTime,
            duration: player.duration,
          });
        } catch {
          // 播放器已释放：跳过初始快照，后续由状态推送或新播放器接管
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
      subscription.remove();
    };
  }, [player]);

  if (!player || progress.player !== player) {
    return { currentTime: 0, duration: 0 };
  }

  return { currentTime: progress.currentTime, duration: progress.duration };
}
