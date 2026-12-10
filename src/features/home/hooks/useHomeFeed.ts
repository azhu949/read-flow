import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

import type { Book, BookWithProgress } from '@/domain';
import { loadHomeFeed } from '@/services/bookshelf';
import { useAppStore } from '@/stores/appStore';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

export interface HomeFeedState {
  status: AsyncStatus;
  continueReading: BookWithProgress | null;
  recentRead: BookWithProgress[];
  recentlyAdded: Book[];
  error: string | null;
}

const initialState: HomeFeedState = {
  status: 'idle',
  continueReading: null,
  recentRead: [],
  recentlyAdded: [],
  error: null,
};

/**
 * 加载首页需要的三组数据：继续阅读、最近阅读、最近添加。
 */
export function useHomeFeed() {
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);
  const [state, setState] = useState<HomeFeedState>(initialState);

  const load = useCallback(async () => {
    setState((previous) => ({ ...previous, status: 'loading', error: null }));

    try {
      const feed = await loadHomeFeed();
      setState({ status: 'success', ...feed, error: null });
    } catch (error) {
      setState((previous) => ({
        ...previous,
        status: 'error',
        error: getErrorMessage(error),
      }));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (bootstrapStatus !== 'ready') {
        return;
      }

      void load();
    }, [bootstrapStatus, load]),
  );

  return { ...state, reload: load };
}
