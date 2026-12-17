import * as ScreenOrientation from 'expo-screen-orientation';
import { Platform } from 'react-native';

import type { ReaderScreenOrientation } from '@/theme/readerScreenOrientation';

const READER_ORIENTATION_LOCKS: Record<
  Exclude<ReaderScreenOrientation, 'system'>,
  ScreenOrientation.OrientationLock
> = {
  portrait: ScreenOrientation.OrientationLock.PORTRAIT_UP,
  landscape: ScreenOrientation.OrientationLock.LANDSCAPE_RIGHT,
  portraitReverse: ScreenOrientation.OrientationLock.PORTRAIT_DOWN,
  landscapeReverse: ScreenOrientation.OrientationLock.LANDSCAPE_LEFT,
};

/** 应用默认竖屏：除阅读页外的页面与启动时保持竖屏 */
export async function lockPortraitOrientation(): Promise<void> {
  if (Platform.OS === 'web') {
    return;
  }

  try {
    await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
  } catch {
    // 方向锁定失败不影响页面使用
  }
}

/**
 * 应用阅读页的屏幕方向设置。
 * 跟随系统时恢复为应用支持的默认方向（不含倒置）；
 * 设备不支持所选方向（如带刘海设备的反向竖屏）时保持当前方向。
 */
export async function applyReaderScreenOrientation(
  orientation: ReaderScreenOrientation,
): Promise<void> {
  if (Platform.OS === 'web') {
    return;
  }

  try {
    if (orientation === 'system') {
      await ScreenOrientation.unlockAsync();
      return;
    }

    await ScreenOrientation.lockAsync(READER_ORIENTATION_LOCKS[orientation]);
  } catch {
    // 设备不支持所选方向时忽略，避免打断阅读
  }
}
