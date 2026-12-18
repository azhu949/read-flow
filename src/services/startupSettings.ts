import { createRepositories, getDatabase } from '@/database';
import { BOOKSHELF_SORT_ORDER, type BookshelfSortKey } from '@/stores/bookshelfStore';

/**
 * 启动行为设置。
 *
 * 与网络设置一致以 JSON 写入 app_settings（`preferences.startup`），
 * 不新增表、不改数据库版本；key 带 `preferences.` 前缀，会随本地备份一起导出。
 */
export type StartupHomePage = 'bookshelf' | 'bookstore' | 'sources' | 'profile';

export const STARTUP_HOME_PAGE_ORDER: readonly StartupHomePage[] = [
  'bookshelf',
  'bookstore',
  'sources',
  'profile',
];

export const STARTUP_HOME_PAGE_LABELS: Record<StartupHomePage, string> = {
  bookshelf: '书架',
  bookstore: '书城',
  sources: '书源',
  profile: '我的',
};

/** 各启动页对应的底部 Tab 路由 */
export const STARTUP_HOME_PAGE_ROUTES = {
  bookshelf: '/(tabs)/bookshelf',
  bookstore: '/(tabs)/bookstore',
  sources: '/(tabs)/sources',
  profile: '/(tabs)/profile',
} as const;

export interface StartupSettings {
  /** 冷启动进入的底部 Tab，默认书架 */
  defaultHomePage: StartupHomePage;
  /** 书架默认排序：仅在用户未在书架手动切换过排序时生效 */
  defaultBookshelfSortKey: BookshelfSortKey;
}

export const DEFAULT_STARTUP_SETTINGS: StartupSettings = {
  defaultHomePage: 'bookshelf',
  defaultBookshelfSortKey: 'lastReadAt',
};

const STARTUP_SETTINGS_KEY = 'preferences.startup';

function isHomePage(value: unknown): value is StartupHomePage {
  return (
    typeof value === 'string' && (STARTUP_HOME_PAGE_ORDER as readonly string[]).includes(value)
  );
}

function isBookshelfSortKey(value: unknown): value is BookshelfSortKey {
  return typeof value === 'string' && (BOOKSHELF_SORT_ORDER as readonly string[]).includes(value);
}

export function normalizeStartupSettings(settings: Partial<StartupSettings>): StartupSettings {
  return {
    defaultHomePage: isHomePage(settings.defaultHomePage)
      ? settings.defaultHomePage
      : DEFAULT_STARTUP_SETTINGS.defaultHomePage,
    defaultBookshelfSortKey: isBookshelfSortKey(settings.defaultBookshelfSortKey)
      ? settings.defaultBookshelfSortKey
      : DEFAULT_STARTUP_SETTINGS.defaultBookshelfSortKey,
  };
}

function parseStartupSettings(raw: string | null): StartupSettings {
  if (!raw) {
    return DEFAULT_STARTUP_SETTINGS;
  }

  let value: unknown;

  try {
    value = JSON.parse(raw);
  } catch {
    return DEFAULT_STARTUP_SETTINGS;
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return DEFAULT_STARTUP_SETTINGS;
  }

  return normalizeStartupSettings(value as Partial<StartupSettings>);
}

let cachedSettings: StartupSettings | null = null;
let loadPromise: Promise<StartupSettings> | null = null;

/**
 * 读取启动行为设置。
 *
 * 数据库启动流程会预热这份内存副本；读取失败时返回默认值且不写缓存，
 * 避免启动阶段的一次失败把用户配置永久压成默认值。
 */
export async function loadStartupSettings(): Promise<StartupSettings> {
  if (cachedSettings) {
    return cachedSettings;
  }

  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const db = await getDatabase();
        const repositories = createRepositories(db);
        const settings = parseStartupSettings(
          await repositories.settings.get(STARTUP_SETTINGS_KEY),
        );
        cachedSettings = settings;

        return settings;
      } catch {
        return DEFAULT_STARTUP_SETTINGS;
      } finally {
        loadPromise = null;
      }
    })();
  }

  return loadPromise;
}

/** 同步取当前生效的启动行为设置；未预热时回落到默认值 */
export function getStartupSettings(): StartupSettings {
  return cachedSettings ?? DEFAULT_STARTUP_SETTINGS;
}

/** 保存并立即更新内存副本；失败时抛出，由设置页提示用户 */
export async function saveStartupSettings(settings: StartupSettings): Promise<StartupSettings> {
  const normalized = normalizeStartupSettings(settings);
  const db = await getDatabase();
  const repositories = createRepositories(db);

  await repositories.settings.set(STARTUP_SETTINGS_KEY, JSON.stringify(normalized));
  cachedSettings = normalized;

  return normalized;
}

/** 恢复备份后丢弃内存副本，下次启动流程重新读取 app_settings */
export function clearCachedStartupSettings(): void {
  cachedSettings = null;
  loadPromise = null;
}

/** 启动页对应的路由地址 */
export function startupHomeHref(
  page: StartupHomePage,
): (typeof STARTUP_HOME_PAGE_ROUTES)[StartupHomePage] {
  return STARTUP_HOME_PAGE_ROUTES[page];
}

/**
 * 计算书架初始排序：用户在书架手动切换过排序时以手动选择为准，
 * 否则使用启动行为里的默认书架排序。
 */
export function resolveStartupShelfSortKey(
  shelfPreferences: { sortKey: BookshelfSortKey; sortCustomized: boolean } | null,
  startupSettings: StartupSettings,
): BookshelfSortKey {
  if (shelfPreferences?.sortCustomized) {
    return shelfPreferences.sortKey;
  }

  return startupSettings.defaultBookshelfSortKey;
}
