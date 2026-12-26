import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { BookSource } from '@/domain';
import { exploreEntryId, type ExploreEntry } from '@/engine/source/legadoExplore';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
import { loadSources } from '@/services/bookSources';
import { changeExploreEntry, loadExploreBooks, loadExploreState } from '@/services/sourceExplore';
import { useAppStore } from '@/stores/appStore';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

import { classifyExploreEntry, exploreEntryLabel } from './exploreFilterBar';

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
  selectSource: (id: string | null, reload?: boolean) => void;
  entries: ExploreEntry[];
  categoryStatus: AsyncStatus;
  categoryError: string | null;
  activeEntry: ExploreEntry | null;
  activeEntryUrl: string | null;
  activeEntryTitle: string;
  /** 发现页筛选值（书源会话 InfoMap；筛选写入进行中时叠加乐观值） */
  infoMap: Record<string, string>;
  /** 筛选写入进行中：胶囊已乐观选中，等待写库与脚本执行 */
  filterPending: boolean;
  /** 按钮动作脚本执行中 */
  actionPending: boolean;
  books: SourceSearchBook[];
  booksStatus: AsyncStatus;
  booksError: string | null;
  /** 当前分类已加载到的页码（从 1 开始） */
  page: number;
  /** 当前页之后是否还有下一页（成功返回空列表即视为末页） */
  hasNext: boolean;
  selectEntry: (entry: ExploreEntry) => void;
  /** 写入筛选值（含默认值），刷新动态标题并重载当前分类；声明 action 时先保存再执行 */
  applyFilter: (entry: ExploreEntry, value: string) => Promise<string>;
  /** 执行按钮/筛选条目的 action 脚本，返回脚本提示信息 */
  runEntryAction: (entry: ExploreEntry) => Promise<string>;
  prevPage: () => void;
  nextPage: () => void;
  refresh: (options?: { reloadCategories?: boolean }) => Promise<BookSource[] | null>;
  retryCategories: () => void;
  retryBooks: () => void;
}

function selectAvailableCategory(entries: ExploreEntry[], preferredUrl?: string | null) {
  const categories = entries.filter((entry) => classifyExploreEntry(entry) === 'category');
  return categories.find((entry) => exploreEntryId(entry) === preferredUrl) ?? categories[0];
}

/** 合集内容流实际消费的字段签名，内容未变时避免替换 sources 引用触发重载。 */
function sourceListSignature(sources: readonly BookSource[]): string {
  return sources
    .map(
      (source) =>
        `${source.id}:${source.name}:${source.enabled ? 1 : 0}:${source.enabledExplore ? 1 : 0}`,
    )
    .join('|');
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
  const [activeEntry, setActiveEntry] = useState<ExploreEntry | null>(null);
  const activeEntryUrl = activeEntry ? exploreEntryId(activeEntry) : null;
  const activeEntryTitle = activeEntry ? exploreEntryLabel(activeEntry) : '';
  const [infoMap, setInfoMap] = useState<Record<string, string>>({});
  /** 筛选写入进行中的键值：胶囊据此乐观选中，并显示 pending 态 */
  const [pendingFilter, setPendingFilter] = useState<{ key: string; value: string } | null>(null);
  /** 按钮动作脚本是否正在执行 */
  const [actionPending, setActionPending] = useState(false);

  const [books, setBooks] = useState<SourceSearchBook[]>([]);
  const [booksStatus, setBooksStatus] = useState<AsyncStatus>('idle');
  const [booksError, setBooksError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(true);

  /**
   * 对外暴露的筛选值：筛选写入进行中叠加乐观值，
   * 让胶囊立即停在新值上，而不是等写库与脚本执行完才更新。
   */
  const displayInfoMap = useMemo(() => {
    if (!pendingFilter) {
      return infoMap;
    }

    return { ...infoMap, [pendingFilter.key]: pendingFilter.value };
  }, [infoMap, pendingFilter]);

  /** 分类与书籍请求各自递增，切换过快时丢弃过期结果 */
  const categoryRequestRef = useRef(0);
  const booksRequestRef = useRef(0);
  /** 写入与动作共享一把锁；切源、重载后不再接收旧脚本结果。 */
  const changeRef = useRef<AbortController | null>(null);
  /** 与 activeSourceId 同步的引用，供异步回调判断当前书源 */
  const activeSourceIdRef = useRef<string | null>(null);
  const sourcesSignatureRef = useRef('');
  const booksAbortRef = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      changeRef.current?.abort();
      booksAbortRef.current?.abort();
    },
    [],
  );

  const loadBooks = useCallback(async (sourceId: string, entry: ExploreEntry, pageNumber = 1) => {
    // 旧书源的迟到请求直接丢弃，避免把结果写给新书源视图
    if (activeSourceIdRef.current !== sourceId) {
      return;
    }

    const requestId = booksRequestRef.current + 1;
    booksRequestRef.current = requestId;
    booksAbortRef.current?.abort();
    const controller = new AbortController();
    booksAbortRef.current = controller;
    const safePage = Number.isFinite(pageNumber) && pageNumber >= 1 ? Math.floor(pageNumber) : 1;

    setPage(safePage);
    setBooksStatus('loading');
    setBooksError(null);
    setBooks([]);

    try {
      const { books: list, canPaginate } = await loadExploreBooks(
        sourceId,
        entry,
        controller.signal,
        safePage,
      );

      if (
        controller.signal.aborted ||
        booksRequestRef.current !== requestId ||
        activeSourceIdRef.current !== sourceId
      ) {
        return;
      }

      setBooks(list);
      setBooksStatus('success');
      setHasNext(canPaginate && list.length > 0);
    } catch (error) {
      if (
        controller.signal.aborted ||
        booksRequestRef.current !== requestId ||
        activeSourceIdRef.current !== sourceId
      ) {
        return;
      }

      setBooksStatus('error');
      setBooksError(getErrorMessage(error));
    }
  }, []);

  const loadCategories = useCallback(
    async (sourceId: string, preferredUrl?: string | null) => {
      const requestId = categoryRequestRef.current + 1;
      categoryRequestRef.current = requestId;

      // 重拉分类时使旧书籍和筛选动作失效。
      booksRequestRef.current += 1;
      booksAbortRef.current?.abort();
      changeRef.current?.abort();
      changeRef.current = null;
      setPendingFilter(null);
      setActionPending(false);

      setCategoryStatus('loading');
      setCategoryError(null);
      setEntries([]);
      setActiveEntry(null);
      setBooks([]);
      setBooksStatus('idle');
      setBooksError(null);
      setPage(1);
      setHasNext(true);

      try {
        const state = await loadExploreState(sourceId);
        if (categoryRequestRef.current !== requestId) return;

        setEntries(state.entries);
        setInfoMap(state.infoMap);
        setCategoryStatus('success');
        const selected = selectAvailableCategory(state.entries, preferredUrl);
        if (selected?.url) {
          setActiveEntry(selected);
          void loadBooks(sourceId, selected, 1);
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
    booksAbortRef.current?.abort();
    changeRef.current?.abort();
    changeRef.current = null;
    setPendingFilter(null);
    setActionPending(false);
    setEntries([]);
    setCategoryStatus('idle');
    setCategoryError(null);
    setActiveEntry(null);
    setInfoMap({});
    setBooks([]);
    setBooksStatus('idle');
    setBooksError(null);
    setPage(1);
    setHasNext(true);
  }, []);

  const selectSource = useCallback(
    (id: string | null, reload = false) => {
      if (activeSourceIdRef.current === id) {
        if (id && reload) void loadCategories(id, activeEntryUrl);
        return;
      }

      activeSourceIdRef.current = id;
      resetFeed();
      setActiveSourceId(id);

      if (id) {
        void loadCategories(id);
      }
    },
    [activeEntryUrl, loadCategories, resetFeed],
  );

  const loadSourceList = useCallback(
    async (force = false): Promise<BookSource[] | null> => {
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
        const signature = sourceListSignature(list);

        if (force || signature !== sourcesSignatureRef.current) {
          sourcesSignatureRef.current = signature;
          setSources(list);
        }
        setSourceStatus('success');

        if (nextId !== previousId) {
          // 切源时同时取消旧源的筛选与按钮动作。
          resetFeed();
          activeSourceIdRef.current = nextId;
          setActiveSourceId(nextId);

          if (nextId) {
            void loadCategories(nextId);
          }
        }

        return list;
      } catch (error) {
        sourcesSignatureRef.current = '';
        setSources([]);
        setSourceStatus('error');
        setSourceError(getErrorMessage(error));
        return null;
      }
    },
    [loadCategories, resetFeed],
  );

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

      setActiveEntry(entry);
      void loadBooks(activeSourceId, entry, 1);
    },
    [activeSourceId, loadBooks],
  );

  /** 筛选与按钮都按当前来源处理；动作重建分类后优先留在原分类。 */
  const changeEntry = useCallback(
    async (entry: ExploreEntry, value?: string) => {
      if (!activeSourceId || activeSourceIdRef.current !== activeSourceId || changeRef.current)
        return '';
      const controller = new AbortController();
      changeRef.current = controller;
      if (value === undefined) setActionPending(true);
      else setPendingFilter({ key: entry.title, value });

      try {
        const next = await changeExploreEntry(activeSourceId, entries, entry, value, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return '';

        setEntries(next.entries);
        setInfoMap(next.infoMap);
        const selected = selectAvailableCategory(next.entries, activeEntryUrl);
        setActiveEntry(selected ?? null);
        if (selected?.url) {
          void loadBooks(activeSourceId, selected, 1);
        } else {
          booksRequestRef.current += 1;
          setBooks([]);
          setBooksStatus('idle');
          setPage(1);
        }
        return next.output;
      } finally {
        if (changeRef.current === controller) {
          changeRef.current = null;
          setPendingFilter(null);
          setActionPending(false);
        }
      }
    },
    [activeEntryUrl, activeSourceId, entries, loadBooks],
  );

  const prevPage = useCallback(() => {
    if (activeSourceId && activeEntry && page > 1) {
      void loadBooks(activeSourceId, activeEntry, page - 1);
    }
  }, [activeEntry, activeSourceId, loadBooks, page]);

  const nextPage = useCallback(() => {
    if (activeSourceId && activeEntry && hasNext) {
      void loadBooks(activeSourceId, activeEntry, page + 1);
    }
  }, [activeEntry, activeSourceId, hasNext, loadBooks, page]);

  const refresh = useCallback(
    async (options?: { reloadCategories?: boolean }): Promise<BookSource[] | null> => {
      const reloadCategories = options?.reloadCategories !== false;
      const before = activeSourceIdRef.current;
      const list = await loadSourceList(true);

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
    if (activeSourceId && activeEntry) {
      void loadBooks(activeSourceId, activeEntry, page);
    }
  }, [activeEntry, activeSourceId, loadBooks, page]);

  return {
    sources,
    sourceStatus,
    sourceError,
    activeSourceId,
    selectSource,
    entries,
    categoryStatus,
    categoryError,
    activeEntry,
    activeEntryUrl,
    activeEntryTitle,
    infoMap: displayInfoMap,
    filterPending: pendingFilter !== null,
    actionPending,
    books,
    booksStatus,
    booksError,
    page,
    hasNext,
    selectEntry,
    applyFilter: changeEntry,
    runEntryAction: changeEntry,
    prevPage,
    nextPage,
    refresh,
    retryCategories,
    retryBooks,
  };
}
