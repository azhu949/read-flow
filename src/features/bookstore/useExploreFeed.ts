import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { BookSource } from '@/domain';
import type { ExploreEntry } from '@/engine/source/legadoExplore';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
import { loadSources } from '@/services/bookSources';
import {
  loadExploreBooks,
  loadExploreEntries,
  loadExploreInfoMap,
  resolveExploreEntryViewTexts,
  runExploreAction,
  saveExploreInfoMap,
} from '@/services/sourceExplore';
import { useAppStore } from '@/stores/appStore';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

import {
  classifyExploreEntry,
  exploreEntryLabel,
  initialExploreFilterValues,
} from './exploreFilterBar';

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
  /** 筛选写入递增序号：并发时只允许最新一次写入、脚本、回读与重载落地 */
  const filterRequestRef = useRef(0);
  /** 动态标题求值递增序号：并发时只允许最新一次结果写入条目列表 */
  const entryViewRequestRef = useRef(0);
  /** 正在写入的筛选键值：同键同值的重复点击直接忽略 */
  const filterInFlightRef = useRef<string | null>(null);
  /** 动作脚本执行标记：执行期间忽略重复点击 */
  const actionInFlightRef = useRef(false);
  /** 动作脚本请求序号：切源后旧动作的 finally 不得清掉新动作的锁与 pending */
  const actionRequestRef = useRef(0);
  /** 与 activeSourceId 同步的引用，供异步回调判断当前书源 */
  const activeSourceIdRef = useRef<string | null>(null);
  /** 当前分类地址与条目列表的引用，供筛选写入后的异步刷新读取 */
  const activeEntryUrlRef = useRef<string | null>(null);
  const entriesRef = useRef<ExploreEntry[]>([]);

  useEffect(() => {
    activeEntryUrlRef.current = activeEntryUrl;
  }, [activeEntryUrl]);

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  const loadBooks = useCallback(async (sourceId: string, entryUrl: string, pageNumber = 1) => {
    // 旧书源的迟到请求直接丢弃，避免把结果写给新书源视图
    if (activeSourceIdRef.current !== sourceId) {
      return;
    }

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

      if (booksRequestRef.current !== requestId || activeSourceIdRef.current !== sourceId) {
        return;
      }

      setBooks(list);
      setBooksStatus('success');
      setHasNext(canPaginate && list.length > 0);
    } catch (error) {
      if (booksRequestRef.current !== requestId || activeSourceIdRef.current !== sourceId) {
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

      // 旧分类下的书籍与动态标题立即失效，避免切换书源时短暂显示上一本书源的内容
      booksRequestRef.current += 1;
      entryViewRequestRef.current += 1;

      setCategoryStatus('loading');
      setCategoryError(null);
      entriesRef.current = [];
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

        // 读取书源会话里的筛选值并补写缺失的默认值：分类 / 筛选 / 按钮三类都保留
        const storedInfoMap = await loadExploreInfoMap(sourceId).catch(
          (): Record<string, string> => ({}),
        );

        if (categoryRequestRef.current !== requestId) {
          return;
        }

        const defaults = initialExploreFilterValues(list, storedInfoMap);
        const hasDefaults = Object.keys(defaults).length > 0;
        const nextInfoMap = hasDefaults
          ? await saveExploreInfoMap(sourceId, defaults).catch((): Record<string, string> => ({
              ...storedInfoMap,
              ...defaults,
            }))
          : storedInfoMap;

        if (categoryRequestRef.current !== requestId) {
          return;
        }

        // 默认筛选值落库后重新求值 viewName，避免首次进入的动态标题取不到默认值
        const resolvedEntries = hasDefaults
          ? await resolveExploreEntryViewTexts(sourceId, list).catch(() => list)
          : list;

        if (categoryRequestRef.current !== requestId) {
          return;
        }

        // 新分类列表落地前先失效进行中的旧条目求值，并同步引用避免后续求值读到上一轮条目
        entryViewRequestRef.current += 1;
        entriesRef.current = resolvedEntries;
        setEntries(resolvedEntries);
        setInfoMap(nextInfoMap);
        setCategoryStatus('success');

        // 首个分类自动加载书籍；只有筛选/按钮条目的书源不自动请求书籍
        const first = resolvedEntries.find(
          (entry) => classifyExploreEntry(entry) === 'category' && Boolean(entry.url),
        );

        if (first?.url) {
          setActiveEntryUrl(first.url);
          setActiveEntryTitle(exploreEntryLabel(first));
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
    filterRequestRef.current += 1;
    entryViewRequestRef.current += 1;
    actionRequestRef.current += 1;
    filterInFlightRef.current = null;
    actionInFlightRef.current = false;
    setPendingFilter(null);
    setActionPending(false);
    entriesRef.current = [];
    setEntries([]);
    setCategoryStatus('idle');
    setCategoryError(null);
    setActiveEntryUrl(null);
    setActiveEntryTitle('');
    setInfoMap({});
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
        // 切源统一走 resetFeed：递增动作序号并释放动作锁，避免旧源动作 finally 清掉新源状态
        resetFeed();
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
      setActiveEntryTitle(exploreEntryLabel(entry));
      void loadBooks(activeSourceId, entry.url, 1);
    },
    [activeSourceId, loadBooks],
  );

  /** 按当前 InfoMap 重新求值条目 viewName（动态标题）；求值失败保留旧文本 */
  const refreshEntryViews = useCallback(async (sourceId: string) => {
    const current = entriesRef.current;

    if (current.length === 0) {
      return;
    }

    const requestId = entryViewRequestRef.current + 1;
    entryViewRequestRef.current = requestId;

    try {
      const next = await resolveExploreEntryViewTexts(sourceId, current);

      // 只允许最新一次求值落地，且条目列表未在等待期间被分类刷新替换
      if (
        activeSourceIdRef.current === sourceId &&
        entryViewRequestRef.current === requestId &&
        entriesRef.current === current
      ) {
        entriesRef.current = next;
        setEntries(next);

        // 动态 viewName 已更新：当前分类的列表头同步为最新条目文本，与分类胶囊保持一致
        const activeUrl = activeEntryUrlRef.current;
        const activeEntry = activeUrl ? next.find((entry) => entry.url === activeUrl) : undefined;

        if (activeEntry) {
          setActiveEntryTitle(exploreEntryLabel(activeEntry));
        }
      }
    } catch {
      // 标题求值失败不影响筛选与书籍加载，保留上一次的展示文本
    }
  }, []);

  /** 筛选条选中值变化：写入会话 InfoMap，刷新动态标题并回到第一页重载当前分类 */
  const applyFilter = useCallback(
    async (entry: ExploreEntry, value: string): Promise<string> => {
      const sourceId = activeSourceIdRef.current;

      if (!sourceId) {
        return '';
      }

      // 同键同值的重复点击直接忽略；不同值按序号串行，只有最新一次允许落地
      const inFlightToken = `${entry.title}\u0000${value}`;

      if (filterInFlightRef.current === inFlightToken) {
        return '';
      }

      const requestId = filterRequestRef.current + 1;
      filterRequestRef.current = requestId;
      filterInFlightRef.current = inFlightToken;
      setPendingFilter({ key: entry.title, value });

      // 被更新的一次写入取代，或已切换书源：后续步骤不再落地
      const stale = (): boolean =>
        activeSourceIdRef.current !== sourceId || filterRequestRef.current !== requestId;

      const action = entry.action;

      try {
        const nextInfoMap = await saveExploreInfoMap(sourceId, { [entry.title]: value });

        if (stale()) {
          return '';
        }

        // 写库成功后立即同步本地 InfoMap，避免后续动作脚本失败导致界面与持久化结果不一致
        setInfoMap(nextInfoMap);

        let output = '';

        if (action) {
          let refreshRequested = false;
          output = await runExploreAction(sourceId, action, undefined, undefined, {
            onSourceAction: (next) => {
              if (next.type === 'refreshExplore') {
                refreshRequested = true;
              }
            },
          });

          if (stale()) {
            return output;
          }

          if (refreshRequested) {
            await loadCategories(sourceId);
            return output;
          }
        }

        // 脚本可能改写 InfoMap（模板变量等），执行后回读最新值
        const latestInfoMap = action ? await loadExploreInfoMap(sourceId).catch(() => null) : null;

        if (stale()) {
          return output;
        }

        setInfoMap(latestInfoMap ?? nextInfoMap);
        await refreshEntryViews(sourceId);

        if (stale()) {
          return output;
        }

        const url = activeEntryUrlRef.current;

        if (url) {
          await loadBooks(sourceId, url, 1);
        }

        return output;
      } catch (error) {
        if (!stale()) {
          const syncedInfoMap = await loadExploreInfoMap(sourceId).catch(() => null);

          if (syncedInfoMap && !stale()) {
            setInfoMap(syncedInfoMap);
          }
        }

        throw error;
      } finally {
        // 只有仍是最新一次写入时才解除 pending，被取代的那次交给后来者收尾
        if (filterRequestRef.current === requestId) {
          filterInFlightRef.current = null;
          setPendingFilter(null);
        }
      }
    },
    [loadBooks, loadCategories, refreshEntryViews],
  );

  /** 按钮 / 筛选条目的 action：先求值模板再执行脚本，随后回读 InfoMap 并刷新分类书籍 */
  const runEntryAction = useCallback(
    async (entry: ExploreEntry) => {
      const sourceId = activeSourceIdRef.current;
      const action = entry.action;

      // 同一时间只允许一个动作脚本：等待期间的重入点击直接忽略
      if (!sourceId || !action || actionInFlightRef.current) {
        return '';
      }

      const actionRequestId = actionRequestRef.current + 1;
      actionRequestRef.current = actionRequestId;
      actionInFlightRef.current = true;
      setActionPending(true);

      try {
        let refreshRequested = false;
        const output = await runExploreAction(sourceId, action, undefined, undefined, {
          onSourceAction: (next) => {
            if (next.type === 'refreshExplore') {
              refreshRequested = true;
            }
          },
        });

        if (activeSourceIdRef.current !== sourceId) {
          return output;
        }

        // 脚本调用 java.refreshExplore()：按最新脚本重拉分类与首个分类书籍
        if (refreshRequested) {
          await loadCategories(sourceId);
          return output;
        }

        const latestInfoMap = await loadExploreInfoMap(sourceId).catch(() => null);

        if (activeSourceIdRef.current !== sourceId) {
          return output;
        }

        if (latestInfoMap) {
          setInfoMap(latestInfoMap);
        }

        await refreshEntryViews(sourceId);

        if (activeSourceIdRef.current !== sourceId) {
          return output;
        }

        const url = activeEntryUrlRef.current;

        if (url) {
          await loadBooks(sourceId, url, 1);
        }

        return output;
      } finally {
        // 切书源后 resetFeed 已递增序号并释放锁；旧动作收尾不得清掉新动作的锁与 pending
        if (
          actionRequestRef.current === actionRequestId &&
          activeSourceIdRef.current === sourceId
        ) {
          actionInFlightRef.current = false;
          setActionPending(false);
        }
      }
    },
    [loadBooks, loadCategories, refreshEntryViews],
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
    infoMap: displayInfoMap,
    filterPending: pendingFilter !== null,
    actionPending,
    books,
    booksStatus,
    booksError,
    page,
    hasNext,
    selectEntry,
    applyFilter,
    runEntryAction,
    prevPage,
    nextPage,
    refresh,
    retryCategories,
    retryBooks,
  };
}
