import { create } from 'zustand';

import {
  createDefaultNetworkSettings,
  loadNetworkSettings,
  saveNetworkSettings,
  type NetworkSettings,
} from '@/services/networkSettings';

/**
 * 网络设置。
 *
 * 设置页负责编辑，「我的」页展示当前取值；真正发请求的网络层与搜索层
 * 直接读 services/networkSettings 的缓存副本，store 不参与请求。
 */

export interface NetworkSettingsState {
  settings: NetworkSettings;
  loaded: boolean;
  load: () => Promise<void>;
  /** 保存并立即生效；失败时抛出，由调用方提示用户 */
  save: (settings: NetworkSettings) => Promise<NetworkSettings>;
}

export const useNetworkSettingsStore = create<NetworkSettingsState>((set, get) => ({
  settings: createDefaultNetworkSettings(),
  loaded: false,

  load: async () => {
    if (get().loaded) {
      return;
    }

    const settings = await loadNetworkSettings();
    set({ settings, loaded: true });
  },

  save: async (settings) => {
    const saved = await saveNetworkSettings(settings);
    set({ settings: saved, loaded: true });

    return saved;
  },
}));
