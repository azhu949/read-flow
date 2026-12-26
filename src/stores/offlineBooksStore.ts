import { create } from 'zustand';

import { enforceChapterCacheLimit, suspendChapterCacheLimit } from '@/services/chapterCacheLimit';
import {
  clearAllOfflineCaches,
  clearOfflineBookCache,
  loadOnlineBookOfflineStats,
} from '@/services/offlineBooks';
import { cacheOnlineBookContent, type ClearOnlineBookContentResult } from '@/services/onlineBook';
import { invalidateStorageOverview } from '@/services/storage';
import { AppError, getErrorMessage } from '@/utils/errors';

/**
 * 整书离线任务状态。
 *
 * 任务在模块级队列里逐本串行执行（复用 onlineBook.cacheOnlineBookContent 的全局缓存队列），
 * 离开页面后仍会继续；页面订阅 tasks 展示进度，revision 递增时重新读取统计数据。
 */

export interface OfflineBookTask {
  bookId: string;
  status: 'queued' | 'running';
  /** 已请求取消，等待当前章节请求结束后停止 */
  canceling: boolean;
  totalChapters: number;
  /** 任务开始前已缓存的章节数 */
  baseCached: number;
  /** 本次待下载的章节数 */
  pendingTotal: number;
  /** 本次已处理章节数（含失败） */
  done: number;
  queuedAt: number;
}

export interface OfflineTaskResult {
  bookId: string;
  cached: number;
  failed: number;
  canceled: boolean;
  error: string | null;
}

export interface OfflineBooksState {
  tasks: Record<string, OfflineBookTask>;
  /** 缓存数据变化后递增，订阅方据此重新读取统计 */
  revision: number;
  /** 将若干本书加入离线队列，全部结束（完成/取消/失败）后返回各自结果 */
  startOffline: (bookIds: string[]) => Promise<OfflineTaskResult[]>;
  /** 取消单本：排队中的直接移除，运行中的在下一章之前停止 */
  cancelBook: (bookId: string) => void;
  /** 取消全部排队与运行中的任务 */
  cancelAll: () => void;
  clearBookCache: (bookId: string) => Promise<ClearOnlineBookContentResult>;
  clearAllCaches: () => Promise<number>;
  bumpRevision: () => void;
}

type TaskWaiter = (result: OfflineTaskResult) => void;

const waiters = new Map<string, TaskWaiter[]>();
const cancelRequested = new Set<string>();
let workerPromise: Promise<void> | null = null;

function addWaiter(bookId: string, waiter: TaskWaiter): void {
  const list = waiters.get(bookId);

  if (list) {
    list.push(waiter);
    return;
  }

  waiters.set(bookId, [waiter]);
}

export const useOfflineBooksStore = create<OfflineBooksState>((set, get) => {
  const finishTask = (bookId: string, result: OfflineTaskResult) => {
    const hadTask = Boolean(get().tasks[bookId]);

    set((state) => {
      const nextTasks = { ...state.tasks };

      if (hadTask) {
        delete nextTasks[bookId];
      }

      return { tasks: nextTasks, revision: state.revision + 1 };
    });

    const list = waiters.get(bookId);
    waiters.delete(bookId);
    list?.forEach((resolve) => resolve(result));
  };

  const runQueue = async () => {
    while (true) {
      const next = Object.values(get().tasks)
        .filter((task) => task.status === 'queued')
        .sort((left, right) => left.queuedAt - right.queuedAt)[0];

      if (!next) {
        break;
      }

      const bookId = next.bookId;

      if (cancelRequested.has(bookId)) {
        cancelRequested.delete(bookId);
        finishTask(bookId, { bookId, cached: 0, failed: 0, canceled: true, error: null });
        continue;
      }

      set((state) => {
        const current = state.tasks[bookId];

        if (!current) {
          return state;
        }

        return {
          tasks: { ...state.tasks, [bookId]: { ...current, status: 'running' } },
        };
      });

      let result: OfflineTaskResult;
      const releaseCacheLimitSuspend = suspendChapterCacheLimit();

      try {
        const cacheResult = await cacheOnlineBookContent(bookId, {
          onProgress: (done, total) => {
            set((state) => {
              const current = state.tasks[bookId];

              if (!current) {
                return state;
              }

              return {
                tasks: {
                  ...state.tasks,
                  [bookId]: { ...current, done, pendingTotal: total },
                },
              };
            });
          },
          shouldCancel: () => cancelRequested.has(bookId),
        });

        result = {
          bookId,
          cached: cacheResult.cached,
          failed: cacheResult.failed,
          canceled: cacheResult.canceled,
          error: null,
        };
      } catch (error) {
        result = {
          bookId,
          cached: 0,
          failed: 0,
          canceled: false,
          error: getErrorMessage(error),
        };
      } finally {
        releaseCacheLimitSuspend();
        invalidateStorageOverview();
      }

      cancelRequested.delete(bookId);
      finishTask(bookId, result);
    }

    void enforceChapterCacheLimit();
  };

  const hasQueuedTask = () => Object.values(get().tasks).some((task) => task.status === 'queued');

  const ensureWorker = () => {
    if (workerPromise) {
      return;
    }

    workerPromise = runQueue().finally(() => {
      workerPromise = null;

      if (hasQueuedTask()) {
        ensureWorker();
      }
    });
  };

  return {
    tasks: {},
    revision: 0,

    startOffline: async (bookIds) => {
      const uniqueIds = Array.from(new Set(bookIds));

      if (uniqueIds.length === 0) {
        return [];
      }

      const immediate = new Map<string, OfflineTaskResult>();
      const waitPromises = new Map<string, Promise<OfflineTaskResult>>();
      const existingIds = new Set(Object.keys(get().tasks));

      for (const bookId of uniqueIds) {
        if (existingIds.has(bookId)) {
          waitPromises.set(
            bookId,
            new Promise<OfflineTaskResult>((resolve) => addWaiter(bookId, resolve)),
          );
        }
      }

      const missingIds = uniqueIds.filter((bookId) => !existingIds.has(bookId));

      if (missingIds.length > 0) {
        const loaded = await Promise.all(
          missingIds.map(async (bookId) => {
            try {
              const stats = await loadOnlineBookOfflineStats(bookId);
              return { bookId, stats, error: null as string | null };
            } catch (error) {
              return { bookId, stats: null, error: getErrorMessage(error) };
            }
          }),
        );

        const now = Date.now();
        const newTasks: Record<string, OfflineBookTask> = {};

        loaded.forEach((entry, index) => {
          if (!entry.stats) {
            immediate.set(entry.bookId, {
              bookId: entry.bookId,
              cached: 0,
              failed: 0,
              canceled: false,
              error: entry.error ?? '读取离线状态失败',
            });
            return;
          }

          if (entry.stats.pendingChapters === 0) {
            immediate.set(entry.bookId, {
              bookId: entry.bookId,
              cached: 0,
              failed: 0,
              canceled: false,
              error: null,
            });
            return;
          }

          newTasks[entry.bookId] = {
            bookId: entry.bookId,
            status: 'queued',
            canceling: false,
            totalChapters: entry.stats.totalChapters,
            baseCached: entry.stats.cachedChapters - entry.stats.outdatedChapters,
            pendingTotal: entry.stats.pendingChapters,
            done: 0,
            queuedAt: now + index,
          };
          waitPromises.set(
            entry.bookId,
            new Promise<OfflineTaskResult>((resolve) => addWaiter(entry.bookId, resolve)),
          );
        });

        if (Object.keys(newTasks).length > 0) {
          set((state) => ({ tasks: { ...state.tasks, ...newTasks } }));
        }
      }

      if (waitPromises.size > 0) {
        ensureWorker();
      }

      return Promise.all(
        uniqueIds.map((bookId) => {
          const immediateResult = immediate.get(bookId);

          if (immediateResult) {
            return Promise.resolve(immediateResult);
          }

          const promise = waitPromises.get(bookId);

          if (promise) {
            return promise;
          }

          return Promise.resolve<OfflineTaskResult>({
            bookId,
            cached: 0,
            failed: 0,
            canceled: false,
            error: '离线任务未能启动',
          });
        }),
      );
    },

    cancelBook: (bookId) => {
      const task = get().tasks[bookId];

      if (!task) {
        return;
      }

      if (task.status === 'queued') {
        cancelRequested.delete(bookId);
        finishTask(bookId, { bookId, cached: 0, failed: 0, canceled: true, error: null });
        return;
      }

      cancelRequested.add(bookId);

      if (task.canceling) {
        return;
      }

      set((state) => {
        const current = state.tasks[bookId];

        if (!current) {
          return state;
        }

        return {
          tasks: { ...state.tasks, [bookId]: { ...current, canceling: true } },
        };
      });
    },

    cancelAll: () => {
      const tasks = Object.values(get().tasks);
      const queuedIds: string[] = [];
      const runningIds: string[] = [];

      tasks.forEach((task) => {
        if (task.status === 'queued') {
          queuedIds.push(task.bookId);
        } else {
          runningIds.push(task.bookId);
        }
      });

      queuedIds.forEach((bookId) => {
        cancelRequested.delete(bookId);
        finishTask(bookId, { bookId, cached: 0, failed: 0, canceled: true, error: null });
      });

      if (runningIds.length === 0) {
        return;
      }

      runningIds.forEach((bookId) => cancelRequested.add(bookId));

      set((state) => {
        const nextTasks = { ...state.tasks };

        runningIds.forEach((bookId) => {
          const current = nextTasks[bookId];

          if (current) {
            nextTasks[bookId] = { ...current, canceling: true };
          }
        });

        return { tasks: nextTasks };
      });
    },

    clearBookCache: async (bookId) => {
      if (get().tasks[bookId]) {
        throw new AppError('VALIDATION_FAILED', '该书正在离线，请先取消任务');
      }

      const result = await clearOfflineBookCache(bookId);
      set((state) => ({ revision: state.revision + 1 }));
      return result;
    },

    clearAllCaches: async () => {
      if (Object.keys(get().tasks).length > 0) {
        throw new AppError('VALIDATION_FAILED', '有离线任务正在进行，请先取消全部任务');
      }

      const removed = await clearAllOfflineCaches();
      set((state) => ({ revision: state.revision + 1 }));
      return removed;
    },

    bumpRevision: () => set((state) => ({ revision: state.revision + 1 })),
  };
});
