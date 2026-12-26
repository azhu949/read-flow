import { createRepositories, getDatabase } from '@/database';
import {
  cacheOnlineBookContent,
  checkBookshelfUpdates,
  type BookshelfUpdateSummary,
} from '@/services/onlineBook';
import { useBookshelfUpdateStore } from '@/stores/bookshelfUpdateStore';

/**
 * 书架启动自动更新设置与执行。
 *
 * 设置存 app_settings 的 preferences.bookshelfUpdate，随备份导出。
 * 应用每次冷启动、数据库就绪后在后台静默检查全部在线书的目录更新；
 * 发现新章后可按设置自动缓存正文，每本最多下载设定章数。
 */

export interface BookshelfUpdateSettings {
  /** 每次冷启动在后台检查在线书目录 */
  autoUpdateOnLaunch: boolean;
  /** 自动更新只检查已读至最新章的在线书 */
  onlyUpdateRead: boolean;
  /** 发现新章后自动缓存正文 */
  autoDownloadNewChapters: boolean;
  /** 每本书每次最多自动缓存的新章数（1-20） */
  autoDownloadCount: number;
}

export const BOOKSHELF_UPDATE_COUNT_MIN = 1;
export const BOOKSHELF_UPDATE_COUNT_MAX = 20;
export const BOOKSHELF_UPDATE_COUNT_DEFAULT = 5;

export const DEFAULT_BOOKSHELF_UPDATE_SETTINGS: BookshelfUpdateSettings = {
  autoUpdateOnLaunch: true,
  onlyUpdateRead: false,
  autoDownloadNewChapters: true,
  autoDownloadCount: BOOKSHELF_UPDATE_COUNT_DEFAULT,
};

/** 设置读取或解析失败时的安全兜底：关闭自动更新与自动下载，避免误发起后台请求 */
const SAFE_BOOKSHELF_UPDATE_SETTINGS: BookshelfUpdateSettings = {
  autoUpdateOnLaunch: false,
  onlyUpdateRead: false,
  autoDownloadNewChapters: false,
  autoDownloadCount: BOOKSHELF_UPDATE_COUNT_DEFAULT,
};

const BOOKSHELF_UPDATE_SETTINGS_KEY = 'preferences.bookshelfUpdate';

function clampCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return BOOKSHELF_UPDATE_COUNT_DEFAULT;
  }

  return Math.min(
    BOOKSHELF_UPDATE_COUNT_MAX,
    Math.max(BOOKSHELF_UPDATE_COUNT_MIN, Math.round(value)),
  );
}

function normalizeSettings(value: Partial<BookshelfUpdateSettings>): BookshelfUpdateSettings {
  return {
    autoUpdateOnLaunch:
      typeof value.autoUpdateOnLaunch === 'boolean'
        ? value.autoUpdateOnLaunch
        : DEFAULT_BOOKSHELF_UPDATE_SETTINGS.autoUpdateOnLaunch,
    onlyUpdateRead:
      typeof value.onlyUpdateRead === 'boolean'
        ? value.onlyUpdateRead
        : DEFAULT_BOOKSHELF_UPDATE_SETTINGS.onlyUpdateRead,
    autoDownloadNewChapters:
      typeof value.autoDownloadNewChapters === 'boolean'
        ? value.autoDownloadNewChapters
        : DEFAULT_BOOKSHELF_UPDATE_SETTINGS.autoDownloadNewChapters,
    autoDownloadCount: clampCount(value.autoDownloadCount),
  };
}

function parseSettings(raw: string | null): BookshelfUpdateSettings | null {
  if (raw === null) {
    return DEFAULT_BOOKSHELF_UPDATE_SETTINGS;
  }

  try {
    const value: unknown = JSON.parse(raw);

    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null;
    }

    return normalizeSettings(value as Partial<BookshelfUpdateSettings>);
  } catch {
    return null;
  }
}

export async function loadBookshelfUpdateSettings(): Promise<BookshelfUpdateSettings> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const parsed = parseSettings(await repositories.settings.get(BOOKSHELF_UPDATE_SETTINGS_KEY));
    return parsed ?? SAFE_BOOKSHELF_UPDATE_SETTINGS;
  } catch {
    return SAFE_BOOKSHELF_UPDATE_SETTINGS;
  }
}

export async function saveBookshelfUpdateSettings(
  settings: BookshelfUpdateSettings,
): Promise<BookshelfUpdateSettings> {
  const normalized = normalizeSettings(settings);
  const db = await getDatabase();
  const repositories = createRepositories(db);
  await repositories.settings.set(BOOKSHELF_UPDATE_SETTINGS_KEY, JSON.stringify(normalized));
  return normalized;
}

export interface StartupBookshelfUpdateResult extends BookshelfUpdateSummary {
  /** 自动缓存成功的章节数 */
  downloadedChapters: number;
}

export interface StartupBookshelfUpdateOptions {
  /** 返回 true 时停止后续目录检查与正文下载 */
  shouldCancel?: () => boolean;
}

interface PendingChapterDownload {
  bookId: string;
  chapterIds: string[];
}

let startupUpdatePromise: Promise<StartupBookshelfUpdateResult | null> | null = null;

async function runStartupBookshelfUpdateInternal(
  options: StartupBookshelfUpdateOptions = {},
): Promise<StartupBookshelfUpdateResult | null> {
  try {
    const settings = await loadBookshelfUpdateSettings();

    if (!settings.autoUpdateOnLaunch || options.shouldCancel?.()) {
      return null;
    }

    const pendingDownloads: PendingChapterDownload[] = [];

    // 先完成目录检查并立即刷新书架，正文下载放到第二阶段
    const summary = await checkBookshelfUpdates({
      shouldCancel: options.shouldCancel,
      onlyReadToLatest: settings.onlyUpdateRead,
      onBookUpdated: ({ bookId, addedChapterIds }) => {
        if (!settings.autoDownloadNewChapters || addedChapterIds.length === 0) {
          return;
        }

        pendingDownloads.push({
          bookId,
          chapterIds: addedChapterIds.slice(0, settings.autoDownloadCount),
        });
      },
    });

    if (summary.updated > 0) {
      useBookshelfUpdateStore.getState().bumpRefreshTick();
    }

    let downloadedChapters = 0;

    for (const pending of pendingDownloads) {
      if (options.shouldCancel?.()) {
        break;
      }

      try {
        const result = await cacheOnlineBookContent(pending.bookId, {
          shelfWarm: true,
          chapterIds: pending.chapterIds,
          shouldCancel: options.shouldCancel,
        });
        downloadedChapters += result.cached;
      } catch {
        // 单本自动下载失败不影响后续书籍与已完成的目录更新
      }
    }

    return { ...summary, downloadedChapters };
  } catch {
    // 后台自动更新失败不影响应用启动，下次启动或手动检查会重试
    return null;
  }
}

/**
 * 启动自动更新入口。同一时间只跑一轮，重复调用返回同一个任务。
 * 未开启启动更新时直接返回 null。
 */
export async function runStartupBookshelfUpdate(
  options: StartupBookshelfUpdateOptions = {},
): Promise<StartupBookshelfUpdateResult | null> {
  if (startupUpdatePromise) {
    return startupUpdatePromise;
  }

  const task = runStartupBookshelfUpdateInternal(options);
  startupUpdatePromise = task;

  try {
    return await task;
  } finally {
    if (startupUpdatePromise === task) {
      startupUpdatePromise = null;
    }
  }
}
