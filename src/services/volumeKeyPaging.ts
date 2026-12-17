import { Platform } from 'react-native';
import {
  requireOptionalNativeModule,
  type EventSubscription,
  type NativeModule,
} from 'expo-modules-core';

import { isPageTurnSoundPlaying } from './readerPageFeedback';

/** 音量键事件：1 表示音量减（下一页），-1 表示音量加（上一页） */
export type VolumeKeyDirection = 1 | -1;

interface VolumeKeyEventPayload {
  direction: number;
}

declare class ReadFlowVolumeKeyModule extends NativeModule<{
  onVolumeKey: (event: VolumeKeyEventPayload) => void;
}> {
  start(): Promise<void>;
  stop(keepSessionActive: boolean): Promise<void>;
}

/**
 * 音量键翻页依赖 iOS 本地原生模块（MPVolumeView + AVAudioSession），
 * 只在 prebuild 后的安装包中存在；Expo Go、Android 与 Web 一律返回 null。
 */
const nativeModule =
  Platform.OS === 'ios'
    ? requireOptionalNativeModule<ReadFlowVolumeKeyModule>('ReadFlowVolumeKey')
    : null;

export const isVolumeKeyPagingSupported = nativeModule !== null;

/** 订阅音量键事件；原生模块不存在时返回 null */
export function subscribeVolumeKeyPaging(
  listener: (direction: VolumeKeyDirection) => void,
): EventSubscription | null {
  if (!nativeModule) {
    return null;
  }

  return nativeModule.addListener('onVolumeKey', (event) => {
    if (event.direction === 1 || event.direction === -1) {
      listener(event.direction);
    }
  });
}

/** 开始监听音量键；原生模块不存在或音频会话启动失败时返回 false */
export async function startVolumeKeyPaging(): Promise<boolean> {
  if (!nativeModule) {
    return false;
  }

  try {
    await nativeModule.start();
    return true;
  } catch {
    return false;
  }
}

/** 停止监听并恢复系统音量；有其他音频播放时保留共享音频会话 */
export async function stopVolumeKeyPaging(): Promise<void> {
  if (!nativeModule) {
    return;
  }

  try {
    await nativeModule.stop(isPageTurnSoundPlaying());
  } catch {
    // 停止监听失败不影响阅读
  }
}
