import { useCallback, useEffect, useRef, useState } from 'react';

import type { BookSource } from '@/domain';
import {
  collectRankingEntries,
  loadAggregateCategories,
  loadAggregatedBooks,
  type ExploreAggregateCategory,
  type ExploreAggregatedBook,
} from '@/services/exploreAggregate';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

/**
 * 书城发现页的多源聚合数据。
 *
 * 只在发现页切到「聚合」入口时加载：先汇总所有发现书源的分类并同名合并，
 * 默认选中榜单聚合（没有任何榜单类分类时选中第一个分类），
 * 切换分类时再并发拉取该分类下各书源的书籍并同书合并。
 */

export type ExploreAggregateSelection = { kind: 'ranking' } | { kind: 'category'; key: string };

export interface ExploreAggregateFeed {
  categories: ExploreAggregateCategory[];
  /** 是否存在榜单类分类（标题含排行/榜/热门/最新） */
  hasRanking: boolean;
  categoryStatus: AsyncStatus;
  categoryError: string | null;
  selection: ExploreAggregateSelection | null;
  selectRanking: () => void;
  selectCategory: (category: ExploreAggregateCategory) => void;
  books: ExploreAggregatedBook[];
  booksStatus: AsyncStatus;
  booksError: string | null;
  /** 用最新书源列表重新加载分类与当前分类书籍 */
  reload: (nextSources?: readonly BookSource[]) => void;
  retryCategories: () => void;
  retryBooks: () => void;
}

function sourceSignatureOf(sources: readonly BookSource[]): string {
  return sources.map((source) => `${source.id}:${source.name}`).join('|');
}

export function useExploreAggregate(
  active: boolean,
  sources: BookSource[],
  sourceStatus: AsyncStatus,
): ExploreAggregateFeed {
  const [categories, setCategories] = useState<ExploreAggregateCategory[]>([]);
  const [categoryStatus, setCategoryStatus] = useState<AsyncStatus>('idle');
  const [categoryError, setCategoryError] = useState<string | null>(null);
  const [selection, setSelection] = useState<ExploreAggregateSelection | null>(null);
  const [books, setBooks] = useState<ExploreAggregatedBook[]>([]);
  const [booksStatus, setBooksStatus] = useState<AsyncStatus>('idle');
  const [booksError, setBooksError] = useState<string | null>(null);

  /** 最新书源列表，供重试与刷新回调读取 */
  const sourcesRef = useRef(sources);
  /** 分类与书籍请求各自递增，切换过快时丢弃过期结果 */
  const categoryRequestRef = useRef(0);
  const booksRequestRef = useRef(0);
  /** 最近一次加载对应的书源签名，避免同一批书源重复聚合 */
  const loadedSignatureRef = useRef<string | null>(null);
  const categoryAbortRef = useRef<AbortController | null>(null);
  const booksAbortRef = useRef<AbortController | null>(null);
  const categoryInFlightRef = useRef(false);
  const booksInFlightRef = useRef(false);

  useEffect(() => {
    sourcesRef.current = sources;
  }, [sources]);

  const loadBooksFor = useCallback(
    async (next: ExploreAggregateSelection, list: ExploreAggregateCategory[]) => {
      const entries =
        next.kind === 'ranking'
          ? collectRankingEntries(list)
          : (list.find((category) => category.key === next.key)?.entries ?? []);
      const requestId = booksRequestRef.current + 1;
      booksRequestRef.current = requestId;
      booksAbortRef.current?.abort();

      if (entries.length === 0) {
        setBooks([]);
        setBooksStatus('success');
        setBooksError(null);
        return;
      }

      const controller = new AbortController();
      booksAbortRef.current = controller;
      booksInFlightRef.current = true;

      setBooksStatus('loading');
      setBooksError(null);
      setBooks([]);

      try {
        const merged = await loadAggregatedBooks(entries, { signal: controller.signal });

        if (booksRequestRef.current !== requestId) {
          return;
        }

        setBooks(merged);
        setBooksStatus('success');
      } catch (error) {
        if (controller.signal.aborted || booksRequestRef.current !== requestId) {
          return;
        }

        setBooksStatus('error');
        setBooksError(getErrorMessage(error));
      } finally {
        if (booksAbortRef.current === controller) {
          booksInFlightRef.current = false;
        }
      }
    },
    [],
  );

  const loadCategories = useCallback(
    async (list: readonly BookSource[]) => {
      const requestId = categoryRequestRef.current + 1;
      categoryRequestRef.current = requestId;
      booksRequestRef.current += 1;
      categoryAbortRef.current?.abort();
      booksAbortRef.current?.abort();

      setCategoryStatus('loading');
      setCategoryError(null);
      setCategories([]);
      setSelection(null);
      setBooks([]);
      setBooksStatus('idle');
      setBooksError(null);

      if (list.length === 0) {
        setCategoryStatus('success');
        return;
      }

      const controller = new AbortController();
      categoryAbortRef.current = controller;
      categoryInFlightRef.current = true;

      try {
        const nextCategories = await loadAggregateCategories(list, { signal: controller.signal });

        if (categoryRequestRef.current !== requestId) {
          return;
        }

        setCategories(nextCategories);
        setCategoryStatus('success');

        // 榜单类分类统一汇入榜单入口，有榜单时默认先展示榜单
        const hasRanking = collectRankingEntries(nextCategories).length > 0;
        const firstCategory = nextCategories[0];
        const nextSelection: ExploreAggregateSelection | null = hasRanking
          ? { kind: 'ranking' }
          : firstCategory
            ? { kind: 'category', key: firstCategory.key }
            : null;

        if (nextSelection) {
          setSelection(nextSelection);
          void loadBooksFor(nextSelection, nextCategories);
        }
      } catch (error) {
        if (controller.signal.aborted || categoryRequestRef.current !== requestId) {
          return;
        }

        setCategoryStatus('error');
        setCategoryError(getErrorMessage(error));
      } finally {
        if (categoryAbortRef.current === controller) {
          categoryInFlightRef.current = false;
        }
      }
    },
    [loadBooksFor],
  );

  // 离开聚合入口或卸载时中止在途请求；只有确实中断了加载才清除签名，下次进入时重新加载
  useEffect(() => {
    if (!active) {
      categoryAbortRef.current?.abort();
      booksAbortRef.current?.abort();

      if (categoryInFlightRef.current || booksInFlightRef.current) {
        loadedSignatureRef.current = null;
      }

      return;
    }

    return () => {
      categoryAbortRef.current?.abort();
      booksAbortRef.current?.abort();
    };
  }, [active]);

  // 进入聚合入口且书源列表就绪后加载；切到其他入口或书源未就绪时不发请求
  useEffect(() => {
    if (!active || sourceStatus !== 'success') {
      return;
    }

    const signature = sourceSignatureOf(sources);

    if (loadedSignatureRef.current === signature) {
      return;
    }

    // 放到定时器里执行，避免 effect 同步触发状态更新；签名在真正发起加载时再写入，
    // 这样定时器被清理时不会留下已匹配但未加载的签名
    const timer = setTimeout(() => {
      loadedSignatureRef.current = signature;
      void loadCategories(sources);
    }, 0);

    return () => clearTimeout(timer);
  }, [active, loadCategories, sourceStatus, sources]);

  const selectSelection = useCallback(
    (next: ExploreAggregateSelection) => {
      if (
        selection &&
        selection.kind === next.kind &&
        (selection.kind === 'ranking' || (next.kind === 'category' && selection.key === next.key))
      ) {
        return;
      }

      setSelection(next);
      void loadBooksFor(next, categories);
    },
    [categories, loadBooksFor, selection],
  );

  const selectRanking = useCallback(() => {
    selectSelection({ kind: 'ranking' });
  }, [selectSelection]);

  const selectCategory = useCallback(
    (category: ExploreAggregateCategory) => {
      selectSelection({ kind: 'category', key: category.key });
    },
    [selectSelection],
  );

  const reload = useCallback(
    (nextSources?: readonly BookSource[]) => {
      const list = nextSources ?? sourcesRef.current;
      loadedSignatureRef.current = sourceSignatureOf(list);
      void loadCategories(list);
    },
    [loadCategories],
  );

  const retryCategories = useCallback(() => {
    void loadCategories(sourcesRef.current);
  }, [loadCategories]);

  const retryBooks = useCallback(() => {
    if (selection) {
      void loadBooksFor(selection, categories);
    }
  }, [categories, loadBooksFor, selection]);

  return {
    categories,
    hasRanking: categories.some((category) => category.ranking),
    categoryStatus,
    categoryError,
    selection,
    selectRanking,
    selectCategory,
    books,
    booksStatus,
    booksError,
    reload,
    retryCategories,
    retryBooks,
  };
}
