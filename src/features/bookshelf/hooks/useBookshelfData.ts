import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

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

  return { ...state, reload: load };
}
