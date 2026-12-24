/**
 * 阅读页音频会话模式管理。
 *
 * 章节音频与朗读都需要后台播放与静默模式出声，但离开这些场景后必须恢复默认会话策略，
 * 否则全局音频会话会长期停留在 doNotMix，影响后续与其它应用的混音行为。
 * 这里按持有者计数，只有最后一个持有者释放时才恢复默认模式，并用队列串行化异步设置。
 */

import { setAudioModeAsync, type AudioMode } from 'expo-audio';
import { Platform } from 'react-native';

/** 章节音频与朗读共用的后台播放模式 */
const BACKGROUND_MODE: Partial<AudioMode> = {
  playsInSilentMode: true,
  shouldPlayInBackground: true,
  interruptionMode: 'doNotMix',
};

/** 默认会话策略：iOS 恢复静音键生效，Android 按原生默认允许出声，允许混音且不后台常驻 */
const DEFAULT_MODE: Partial<AudioMode> = {
  playsInSilentMode: Platform.OS !== 'ios',
  interruptionMode: 'mixWithOthers',
  allowsRecording: false,
  shouldPlayInBackground: false,
  shouldRouteThroughEarpiece: false,
  allowsBackgroundRecording: false,
};

const holders = new Set<string>();
let modeQueue: Promise<void> = Promise.resolve();
/** 最近一次申请后台模式的结果，重复申请者直接复用，避免重复调用 setAudioModeAsync */
let backgroundModeReady: Promise<void> = Promise.resolve();

function applyMode(mode: Partial<AudioMode>): Promise<void> {
  const run = modeQueue.then(() => setAudioModeAsync(mode));
  modeQueue = run.catch(() => undefined);
  return run;
}

/** 申请后台播放会话模式；已有持有者时只登记计数，不重复设置会话模式 */
export async function holdBackgroundAudioMode(owner: string): Promise<void> {
  if (holders.has(owner)) {
    return backgroundModeReady;
  }

  holders.add(owner);

  if (holders.size > 1) {
    return backgroundModeReady;
  }

  const run = applyMode(BACKGROUND_MODE);
  backgroundModeReady = run.catch(() => undefined);

  try {
    await run;
  } catch (error) {
    holders.delete(owner);
    throw error;
  }
}

/** 释放后台播放会话模式；最后一个持有者释放时恢复默认会话策略 */
export function releaseBackgroundAudioMode(owner: string): void {
  if (!holders.delete(owner) || holders.size > 0) {
    return;
  }

  void applyMode(DEFAULT_MODE).catch(() => undefined);
}
