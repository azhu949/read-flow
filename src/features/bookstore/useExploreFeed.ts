import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

import type { BookSource } from '@/domain';
import type { ExploreEntry } from '@/engine/source/legadoExplore';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
import { loadSources } from '@/services/bookSources';
import { loadExploreBooks, loadExploreEntries } from '@/services/sourceExplore';
import { useAppStore } from '@/stores/appStore';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

/**
 * 书城发现流的数据加载。
 *
 * 发现流 = 启用了发现能力的书源 + 书源内的分类 + 分类下的书籍。
 * 切换书源会重新读取 exploreUrl 生成的分类，并自动加载第一个分类；
 * 切换分类只重新拉取该分类的书籍。
 */

const MAX_EXPLORE_SOURCES = 2000;

export interface ExploreFeed {
  sources: BookSource[];
  sourceStatus: AsyncStatus;
  sourceError: string | null;
  activeSourceId: string | null;
  selectSource: (id: string | null) => void;
  entries: ExploreEntry[];
  categoryStatus: AsyncStatus;
  categoryError: string | null;
  activeEntryUrl: string | null;
  activeEntryTitle: string;
  books: SourceSearchBook[];
  booksStatus: AsyncStatus;
  booksError: string | null;
  /** 当前分类已加载到的页码（从 1 开始） */
  page: number;
  /** 当前页之后是否还有下一页（成功返回空列表即视为末页） */
  hasNext: boolean;
  selectEntry: (entry: ExploreEntry) => void;
  prevPage: () => void;
  nextPage: () => void;
  refresh: (options?: { reloadCategories?: boolean }) => Promise<BookSource[] | null>;
  retryCategories: () => void;
  retryBooks: () => void;
}

export function useExploreFeed(active: boolean): ExploreFeed {
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);

  const [sources, setSources] = useState<BookSource[]>([]);
  const [sourceStatus, setSourceStatus] = useState<AsyncStatus>('idle');
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);

  const [entries, setEntries] = useState<ExploreEntry[]>([]);
  const [categoryStatus, setCategoryStatus] = useState<AsyncStatus>('idle');
  const [categoryError, setCategoryError] = useState<string | null>(null);
  const [activeEntryUrl, setActiveEntryUrl] = useState<string | null>(null);
  const [activeEntryTitle, setActiveEntryTitle] = useState('');

  const [books, setBooks] = useState<SourceSearchBook[]>([]);
  const [booksStatus, setBooksStatus] = useState<AsyncStatus>('idle');
  const [booksError, setBooksError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(true);

  /** 分类与书籍请求各自递增，切换过快时丢弃过期结果 */
  const categoryRequestRef = useRef(0);
  const booksRequestRef = useRef(0);
  /** 与 activeSourceId 同步的引用，供异步回调判断当前书源 */
  const activeSourceIdRef = useRef<string | null>(null);

  const loadBooks = useCallback(async (sourceId: string, entryUrl: string, pageNumber = 1) => {
    const requestId = booksRequestRef.current + 1;
    booksRequestRef.current = requestId;
    const safePage = Number.isFinite(pageNumber) && pageNumber >= 1 ? Math.floor(pageNumber) : 1;

    setPage(safePage);
    setBooksStatus('loading');
    setBooksError(null);
    setBooks([]);

    try {
      const { books: list, canPaginate } = await loadExploreBooks(
        sourceId,
        entryUrl,
        undefined,
        safePage,
      );

      if (booksRequestRef.current !== requestId) {
        return;
      }

      setBooks(list);
      setBooksStatus('success');
      setHasNext(canPaginate && list.length > 0);
    } catch (error) {
      if (booksRequestRef.current !== requestId) {
        return;
      }

      setBooksStatus('error');
      setBooksError(getErrorMessage(error));
    }
  }, []);

  const loadCategories = useCallback(
    async (sourceId: string) => {
      const requestId = categoryRequestRef.current + 1;
      categoryRequestRef.current = requestId;

      // 旧分类下的书籍立即失效，避免切换书源时短暂显示上一本书源的内容
      booksRequestRef.current += 1;

      setCategoryStatus('loading');
      setCategoryError(null);
      setEntries([]);
      setActiveEntryUrl(null);
      setActiveEntryTitle('');
      setBooks([]);
      setBooksStatus('idle');
      setBooksError(null);
      setPage(1);
      setHasNext(true);

      try {
        const list = await loadExploreEntries(sourceId);

        if (categoryRequestRef.current !== requestId) {
          return;
        }

        // 只保留能解析书籍的分类；按钮类条目需要浏览器交互，不在发现流里展开
        const categories = list.filter((entry) => Boolean(entry.url));

        setEntries(categories);
        setCategoryStatus('success');

        const first = categories[0];

        if (first?.url) {
          setActiveEntryUrl(first.url);
          setActiveEntryTitle(first.title);
          void loadBooks(sourceId, first.url, 1);
        }
      } catch (error) {
        if (categoryRequestRef.current !== requestId) {
          return;
        }

        setCategoryStatus('error');
        setCategoryError(getErrorMessage(error));
      }
    },
    [loadBooks],
  );

  const resetFeed = useCallback(() => {
    categoryRequestRef.current += 1;
    booksRequestRef.current += 1;
    setEntries([]);
    setCategoryStatus('idle');
    setCategoryError(null);
    setActiveEntryUrl(null);
    setActiveEntryTitle('');
    setBooks([]);
    setBooksStatus('idle');
    setBooksError(null);
    setPage(1);
    setHasNext(true);
  }, []);

  const selectSource = useCallback(
    (id: string | null) => {
      if (activeSourceIdRef.current === id) {
        return;
      }

      activeSourceIdRef.current = id;
      resetFeed();
      setActiveSourceId(id);

      if (id) {
        void loadCategories(id);
      }
    },
    [loadCategories, resetFeed],
  );

  const loadSourceList = useCallback(async (): Promise<BookSource[] | null> => {
    setSourceStatus('loading');
    setSourceError(null);

    try {
      const data = await loadSources({ enabledOnly: true, limit: MAX_EXPLORE_SOURCES });
      const list = data.sources.filter((source) => source.enabledExplore);
      const previousId = activeSourceIdRef.current;
      const nextId =
        previousId && list.some((source) => source.id === previousId)
          ? previousId
          : (list[0]?.id ?? null);

      setSources(list);
      setSourceStatus('success');

      if (nextId !== previousId) {
        if (!nextId) {
          resetFeed();
        }

        activeSourceIdRef.current = nextId;
        setActiveSourceId(nextId);

        if (nextId) {
          void loadCategories(nextId);
        }
      }

      return list;
    } catch (error) {
      setSources([]);
      setSourceStatus('error');
      setSourceError(getErrorMessage(error));
      return null;
    }
  }, [loadCategories, resetFeed]);

  // 进入发现页时才读取书源；切回书城或重新聚焦时刷新一次书源状态
  useFocusEffect(
    useCallback(() => {
      if (!active || bootstrapStatus !== 'ready') {
        return;
      }

      void loadSourceList();
    }, [active, bootstrapStatus, loadSourceList]),
  );

  const selectEntry = useCallback(
    (entry: ExploreEntry) => {
      if (!activeSourceId || !entry.url) {
        return;
      }

      setActiveEntryUrl(entry.url);
      setActiveEntryTitle(entry.title);
      void loadBooks(activeSourceId, entry.url, 1);
    },
    [activeSourceId, loadBooks],
  );

  const prevPage = useCallback(() => {
    if (activeSourceId && activeEntryUrl && page > 1) {
      void loadBooks(activeSourceId, activeEntryUrl, page - 1);
    }
  }, [activeEntryUrl, activeSourceId, loadBooks, page]);

  const nextPage = useCallback(() => {
    if (activeSourceId && activeEntryUrl && hasNext) {
      void loadBooks(activeSourceId, activeEntryUrl, page + 1);
    }
  }, [activeEntryUrl, activeSourceId, hasNext, loadBooks, page]);

  const refresh = useCallback(
    async (options?: { reloadCategories?: boolean }): Promise<BookSource[] | null> => {
      const reloadCategories = options?.reloadCategories !== false;
      const before = activeSourceIdRef.current;
      const list = await loadSourceList();

      if (!list) {
        return null;
      }

      // 书源未变化时手动重载分类；书源变化会由 activeSourceId 的副作用接管
      if (reloadCategories && before && activeSourceIdRef.current === before) {
        void loadCategories(before);
      }

      return list;
    },
    [loadCategories, loadSourceList],
  );

  const retryCategories = useCallback(() => {
    if (activeSourceId) {
      void loadCategories(activeSourceId);
    }
  }, [activeSourceId, loadCategories]);

  const retryBooks = useCallback(() => {
    if (activeSourceId && activeEntryUrl) {
      void loadBooks(activeSourceId, activeEntryUrl, page);
    }
  }, [activeEntryUrl, activeSourceId, loadBooks, page]);

  return {
    sources,
    sourceStatus,
    sourceError,
    activeSourceId,
    selectSource,
    entries,
    categoryStatus,
    categoryError,
    activeEntryUrl,
    activeEntryTitle,
    books,
    booksStatus,
    booksError,
    page,
    hasNext,
    selectEntry,
    prevPage,
    nextPage,
    refresh,
    retryCategories,
    retryBooks,
  };
}
