/**
 * 弹幕偏好持久化。
 *
 * 与阅读设置一样写入 app_settings 的 JSON 值，不新增表或字段。
 * 键名 `preferences.danmaku`，内容为 DanmakuSettings 的 JSON。
 */

import { createRepositories, getDatabase } from '@/database';
import { normalizeDanmakuSettings, type DanmakuSettings } from '@/features/reader/danmakuSettings';

const DANMAKU_SETTINGS_KEY = 'preferences.danmaku';
const WRITE_DEBOUNCE_MS = 250;

/** 读取弹幕偏好；没有记录或数据损坏时返回 null，由调用方使用默认值 */
export async function loadDanmakuSettings(): Promise<DanmakuSettings | null> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const raw = await repositories.settings.get(DANMAKU_SETTINGS_KEY);

    if (!raw) {
      return null;
    }

    return normalizeDanmakuSettings(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

async function saveDanmakuSettings(settings: DanmakuSettings): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);

    await repositories.settings.set(DANMAKU_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // 偏好保存失败不影响当前播放，下次修改会再次尝试
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSettings: DanmakuSettings | null = null;

/** 弹幕设置改动频率低，但仍合并 250ms 内的连续修改（拖动步进器）为一次写入 */
export function queueDanmakuSettingsSave(settings: DanmakuSettings): void {
  pendingSettings = settings;

  if (saveTimer) {
    return;
  }

  saveTimer = setTimeout(() => {
    saveTimer = null;
    const pending = pendingSettings;
    pendingSettings = null;

    if (pending) {
      void saveDanmakuSettings(pending);
    }
  }, WRITE_DEBOUNCE_MS);
}
