import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

import type { BookSource, BookSourceGroup } from '@/domain';
import type { BookSourceSortDirection, BookSourceSortKey } from '@/services/bookSources';
import { loadSources } from '@/services/bookSources';
import { loadSourceHealth, type SourceHealthMap } from '@/services/sourceHealth';
import { useAppStore } from '@/stores/appStore';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

export interface UseSourcesDataInput {
  keyword: string;
  /** undefined 表示全部，null 表示未分组 */
  groupId: string | null | undefined;
  /** 排序方式，默认 weight（手工自定义顺序） */
  sort?: BookSourceSortKey;
  /** 排序方向；未传时由数据库按排序方式采用默认方向 */
  sortDirection?: BookSourceSortDirection;
}

export interface SourcesDataState {
  status: AsyncStatus;
  sources: BookSource[];
  groups: BookSourceGroup[];
  total: number;
  enabledCount: number;
  /** 按书源 id 索引的连续失败次数与自动停用标记 */
  health: SourceHealthMap;
  error: string | null;
}

const initialState: SourcesDataState = {
  status: 'idle',
  sources: [],
  groups: [],
  total: 0,
  enabledCount: 0,
  health: {},
  error: null,
};

/**
 * 按筛选条件加载书源。数据库初始化完成后才发起查询，页面聚焦时自动刷新。
 */
export function useSourcesData({ keyword, groupId, sort, sortDirection }: UseSourcesDataInput) {
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);
  const [state, setState] = useState<SourcesDataState>(initialState);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;

    setState((previous) => ({ ...previous, status: 'loading', error: null }));

    try {
      const [data, health] = await Promise.all([
        loadSources({
          keyword: keyword.trim() || undefined,
          groupId,
          sort,
          sortDirection,
        }),
        loadSourceHealth(),
      ]);

      if (requestRef.current !== requestId) {
        return;
      }

      setState({
        status: 'success',
        sources: data.sources,
        groups: data.groups,
        total: data.total,
        enabledCount: data.enabledCount,
        health,
        error: null,
      });
    } catch (error) {
      if (requestRef.current !== requestId) {
        return;
      }

      setState((previous) => ({
        ...previous,
        status: 'error',
        sources: [],
        health: {},
        error: getErrorMessage(error),
      }));
    }
  }, [groupId, keyword, sort, sortDirection]);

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
