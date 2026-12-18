import { useCallback, useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';

import { runStartupBookshelfUpdate } from '@/services/bookshelfUpdate';
import { bootstrapDatabase } from '@/services/database';
import { loadNetworkSettings } from '@/services/networkSettings';
import { loadBookshelfPreferences, loadReaderSettings } from '@/services/preferences';
import { loadStartupSettings, resolveStartupShelfSortKey } from '@/services/startupSettings';
import { useAppStore } from '@/stores/appStore';
import { useBookshelfStore } from '@/stores/bookshelfStore';
import { useNetworkSettingsStore } from '@/stores/networkSettingsStore';
import { useReaderSettingsStore } from '@/stores/readerSettingsStore';
import { getErrorMessage } from '@/utils/errors';

/**
 * 驱动数据库初始化，并把状态写入 appStore 供全局读取。
 */
export function useDatabaseBootstrap() {
  const status = useAppStore((state) => state.bootstrapStatus);
  const error = useAppStore((state) => state.bootstrapError);
  const setStatus = useAppStore((state) => state.setBootstrapStatus);
  const setError = useAppStore((state) => state.setBootstrapError);
  const setDatabaseInfo = useAppStore((state) => state.setDatabaseInfo);
  const startedRef = useRef(false);
  const startupUpdateCanceledRef = useRef(false);

  const run = useCallback(async () => {
    setStatus('initializing');
    setError(null);

    // Web 仅用于界面布局预览，SQLite 的 WASM 实现不作为第一阶段交付目标。
    if (Platform.OS === 'web') {
      setDatabaseInfo(null);
      setStatus('ready');
      return;
    }

    try {
      const result = await bootstrapDatabase();
      const [readerSettings, shelfPreferences, networkSettings, startupSettings] =
        await Promise.all([
          loadReaderSettings(),
          loadBookshelfPreferences(),
          // 预热网络设置：书源请求与脚本里的 java.getWebViewUA() 都读这份内存副本
          loadNetworkSettings(),
          // 预热启动行为设置：根路径重定向在启动阶段就要决定进入哪个 Tab
          loadStartupSettings(),
        ]);

      if (readerSettings) {
        useReaderSettingsStore.setState(readerSettings);
      }

      const initialSortKey = resolveStartupShelfSortKey(shelfPreferences, startupSettings);

      useBookshelfStore.setState({
        ...(shelfPreferences ?? {}),
        sortKey: initialSortKey,
        sortCustomized: shelfPreferences?.sortCustomized ?? false,
      });

      useNetworkSettingsStore.setState({ settings: networkSettings, loaded: true });

      setDatabaseInfo({ version: result.toVersion, tableCount: result.tables.length });
      setStatus('ready');

      // 冷启动后后台静默检查在线书更新；未开启时 runStartupBookshelfUpdate 会直接返回
      startupUpdateCanceledRef.current = false;
      void runStartupBookshelfUpdate({
        shouldCancel: () => startupUpdateCanceledRef.current,
      });
    } catch (unknownError) {
      setError(getErrorMessage(unknownError));
      setStatus('error');
    }
  }, [setDatabaseInfo, setError, setStatus]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') {
        startupUpdateCanceledRef.current = true;
      }
    });

    return () => {
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (startedRef.current) {
      return;
    }

    startedRef.current = true;
    void run();
  }, [run]);

  return { status, error, retry: run };
}
