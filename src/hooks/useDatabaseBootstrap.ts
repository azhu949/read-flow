import { useCallback, useEffect, useRef } from 'react';

import { bootstrapDatabase } from '@/services/database';
import { useAppStore } from '@/stores/appStore';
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

  const run = useCallback(async () => {
    setStatus('initializing');
    setError(null);

    try {
      const result = await bootstrapDatabase();
      setDatabaseInfo({ version: result.toVersion, tableCount: result.tables.length });
      setStatus('ready');
    } catch (unknownError) {
      setError(getErrorMessage(unknownError));
      setStatus('error');
    }
  }, [setDatabaseInfo, setError, setStatus]);

  useEffect(() => {
    if (startedRef.current) {
      return;
    }

    startedRef.current = true;
    void run();
  }, [run]);

  return { status, error, retry: run };
}
