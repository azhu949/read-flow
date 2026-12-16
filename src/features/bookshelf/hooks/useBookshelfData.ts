import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { BookGroup, BookWithProgress } from '@/domain';
import { loadBookshelf } from '@/services/bookshelf';
import { useAppStore } from '@/stores/appStore';
import type { BookshelfSortKey } from '@/stores/bookshelfStore';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

export interface UseBookshelfDataInput {
  keyword: string;
  /** undefined 表示全部，null 表示未分组 */
  groupId: string | null | undefined;
  sortKey: BookshelfSortKey;
  favoriteOnly: boolean;
  /** 后台自动更新等外部刷新信号，变化时重新查询书架 */
  refreshKey?: number;
}

export interface BookshelfDataState {
  status: AsyncStatus;
  books: BookWithProgress[];
  groups: BookGroup[];
  error: string | null;
}

const initialState: BookshelfDataState = {
  status: 'idle',
  books: [],
  groups: [],
  error: null,
};

/**
 * 按筛选条件加载书架数据。筛选条件变化会重新查询数据库。
 */
export function useBookshelfData({
  keyword,
  groupId,
  sortKey,
  favoriteOnly,
  refreshKey = 0,
}: UseBookshelfDataInput) {
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);
  const [state, setState] = useState<BookshelfDataState>(initialState);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;

    setState((previous) => ({ ...previous, status: 'loading', error: null }));

    try {
      const data = await loadBookshelf({
        keyword: keyword.trim() || undefined,
        groupId,
        sortKey,
        favoriteOnly,
      });

      if (requestRef.current !== requestId) {
        return;
      }

      setState({ status: 'success', books: data.books, groups: data.groups, error: null });
    } catch (error) {
      if (requestRef.current !== requestId) {
        return;
      }

      setState((previous) => ({
        ...previous,
        status: 'error',
        books: [],
        error: getErrorMessage(error),
      }));
    }
  }, [favoriteOnly, groupId, keyword, sortKey]);

  useFocusEffect(
    useCallback(() => {
      if (bootstrapStatus !== 'ready') {
        return;
      }

      void load();
    }, [bootstrapStatus, load]),
  );

  // 始终持有最新的 load，避免刷新 effect 依赖 load 而在筛选变化时重复触发
  const loadRef = useRef(load);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  // refreshKey 初始为 0，启动自动更新完成后递增，仅在其真正变化时触发一次后台刷新
  const lastRefreshKeyRef = useRef(refreshKey);

  useEffect(() => {
    if (lastRefreshKeyRef.current === refreshKey) {
      return;
    }

    lastRefreshKeyRef.current = refreshKey;

    if (refreshKey === 0 || bootstrapStatus !== 'ready') {
      return;
    }

    void loadRef.current();
  }, [bootstrapStatus, refreshKey]);

  return { ...state, reload: load };
}
