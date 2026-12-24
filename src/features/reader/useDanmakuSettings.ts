/**
 * 弹幕偏好状态：阅读页持有并下发给视频播放器与歌词/弹幕面板，
 * 保证两处设置始终一致；改动即时生效并异步落盘。
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { DEFAULT_DANMAKU_SETTINGS, type DanmakuSettings } from '@/features/reader/danmakuSettings';
import { loadDanmakuSettings, queueDanmakuSettingsSave } from '@/services/danmakuPreferences';

export interface DanmakuSettingsController {
  settings: DanmakuSettings;
  /** 合并式更新（只传要改的字段），并排队持久化 */
  update: (patch: Partial<DanmakuSettings>) => void;
}

function sameBlockedKeywords(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

export function useDanmakuSettings(): DanmakuSettingsController {
  const [settings, setSettings] = useState<DanmakuSettings>(() => ({
    ...DEFAULT_DANMAKU_SETTINGS,
    blockedKeywords: [],
  }));
  const settingsRef = useRef(settings);
  const loadGenerationRef = useRef(0);
  const loadedRef = useRef(false);
  /** 加载完成前用户改动过的字段（只记录真正变化的字段），加载完成后与已存值合并 */
  const pendingPatchRef = useRef<Partial<DanmakuSettings>>({});

  useEffect(() => {
    let active = true;
    const generation = (loadGenerationRef.current += 1);

    loadDanmakuSettings()
      .then((loaded) => {
        if (!active || generation !== loadGenerationRef.current) {
          return;
        }

        loadedRef.current = true;

        if (!loaded) {
          return;
        }

        const pending = pendingPatchRef.current;

        if (Object.keys(pending).length === 0) {
          settingsRef.current = loaded;
          setSettings(loaded);
          return;
        }

        // 加载完成前已有用户修改：以已存值为底合并用户改动，
        // 并重新排队落盘，覆盖此前基于默认值排入的旧快照
        const merged: DanmakuSettings = {
          ...loaded,
          ...pending,
          blockedKeywords: [...(pending.blockedKeywords ?? loaded.blockedKeywords)],
        };

        pendingPatchRef.current = {};
        settingsRef.current = merged;
        setSettings(merged);
        queueDanmakuSettingsSave(merged);
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, []);

  const update = useCallback((patch: Partial<DanmakuSettings>) => {
    const current = settingsRef.current;
    const next: DanmakuSettings = {
      ...current,
      ...patch,
      blockedKeywords: [...(patch.blockedKeywords ?? current.blockedKeywords)],
    };

    if (!loadedRef.current) {
      const pending = pendingPatchRef.current;

      if (patch.enabled !== undefined && patch.enabled !== current.enabled) {
        pending.enabled = patch.enabled;
      }

      if (patch.fontSize !== undefined && patch.fontSize !== current.fontSize) {
        pending.fontSize = patch.fontSize;
      }

      if (patch.opacity !== undefined && patch.opacity !== current.opacity) {
        pending.opacity = patch.opacity;
      }

      if (patch.speed !== undefined && patch.speed !== current.speed) {
        pending.speed = patch.speed;
      }

      if (
        patch.blockedKeywords !== undefined &&
        !sameBlockedKeywords(patch.blockedKeywords, current.blockedKeywords)
      ) {
        pending.blockedKeywords = [...patch.blockedKeywords];
      }
    }

    settingsRef.current = next;
    setSettings(next);
    queueDanmakuSettingsSave(next);
  }, []);

  return { settings, update };
}
