import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import * as Haptics from 'expo-haptics';

import pageTurnSound from '../../assets/sounds/page-turn.wav';

export interface PageTurnFeedbackOptions {
  vibration: boolean;
  sound: boolean;
}

let pageTurnPlayer: AudioPlayer | null = null;
let pageTurnPlayerUnavailable = false;

function getPageTurnPlayer(): AudioPlayer | null {
  if (pageTurnPlayer) {
    return pageTurnPlayer;
  }

  if (pageTurnPlayerUnavailable) {
    return null;
  }

  try {
    const player = createAudioPlayer(pageTurnSound, {
      keepAudioSessionActive: false,
      updateInterval: 500,
    });
    player.volume = 0.7;
    pageTurnPlayer = player;
    return player;
  } catch {
    pageTurnPlayerUnavailable = true;
    return null;
  }
}

let pageTurnSoundBusy = false;
let pageTurnSoundQueued = false;

/** 等待 seek 完成后再播放，快速连续触发时合并为末尾一次重播 */
async function playPageTurnSound(player: AudioPlayer): Promise<void> {
  if (pageTurnSoundBusy) {
    pageTurnSoundQueued = true;
    return;
  }

  pageTurnSoundBusy = true;

  try {
    await player.seekTo(0);
    player.play();
  } catch {
    // 播放失败不影响阅读
  } finally {
    pageTurnSoundBusy = false;

    if (pageTurnSoundQueued) {
      pageTurnSoundQueued = false;
      void playPageTurnSound(player);
    }
  }
}

/** 翻页音效是否正在播放（含排队待播），用于避免音量键监听停止时误停共享音频会话 */
export function isPageTurnSoundPlaying(): boolean {
  return pageTurnSoundBusy || pageTurnSoundQueued || pageTurnPlayer?.playing === true;
}

/**
 * 用户主动翻页成功或滚动模式切章时触发翻页反馈。
 * 自动阅读与程序定位不要调用；震动与音效分别由对应开关控制。
 */
export function playPageTurnFeedback(options: PageTurnFeedbackOptions): void {
  if (options.vibration) {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
  }

  if (!options.sound) {
    return;
  }

  const player = getPageTurnPlayer();

  if (!player) {
    return;
  }

  void playPageTurnSound(player);
}
