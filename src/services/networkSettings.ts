import { createRepositories, getDatabase } from '@/database';

/**
 * 网络设置。
 *
 * 与阅读设置一致以 JSON 写入 app_settings（`preferences.network`），
 * 不新增表、不改数据库版本；key 带 `preferences.` 前缀，会随本地备份一起导出。
 *
 * 这里只收纳能在 JS 网络层真正生效的三项：
 * - 全局 User-Agent：补到每个书源请求上，书源自己写的 UA 仍然优先
 * - 请求超时：网络层默认值，调用方显式传入的 timeoutMs 仍然优先
 * - 多书源搜索并发数
 *
 * 全局代理、自定义 Hosts 与忽略证书错误改的是系统网络栈（原生模块），
 * 当前 Expo 托管工程无法在应用内生效，因此不进入设置模型。
 */

/** 内置 UA：与安卓 Legado 的 WebView 一致 */
export const NETWORK_DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

export const NETWORK_TIMEOUT_MIN_SECONDS = 5;
export const NETWORK_TIMEOUT_MAX_SECONDS = 300;
export const NETWORK_TIMEOUT_DEFAULT_SECONDS = 15;

export const NETWORK_CONCURRENCY_MIN = 1;
export const NETWORK_CONCURRENCY_MAX = 64;
export const NETWORK_CONCURRENCY_DEFAULT = 4;

export interface NetworkSettings {
  /** 自定义 UA；空串表示使用内置的安卓 Chrome UA */
  userAgent: string;
  requestTimeoutSeconds: number;
  searchConcurrency: number;
}

const NETWORK_SETTINGS_KEY = 'preferences.network';
const USER_AGENT_MAX_LENGTH = 500;

export function createDefaultNetworkSettings(): NetworkSettings {
  return {
    userAgent: '',
    requestTimeoutSeconds: NETWORK_TIMEOUT_DEFAULT_SECONDS,
    searchConcurrency: NETWORK_CONCURRENCY_DEFAULT,
  };
}

function clampInteger(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }

  return Math.round(Math.min(max, Math.max(min, value)));
}

/**
 * 规范化设置。
 *
 * UA 去掉换行（避免把两行内容拼成非法的请求头），长度上限 500；
 * 超时与并发越界时夹到合法区间，数值缺失时回落到默认值。
 */
export function normalizeNetworkSettings(settings: NetworkSettings): NetworkSettings {
  return {
    userAgent: settings.userAgent
      .replace(/[\r\n]+/g, ' ')
      .trim()
      .slice(0, USER_AGENT_MAX_LENGTH),
    requestTimeoutSeconds: clampInteger(
      settings.requestTimeoutSeconds,
      NETWORK_TIMEOUT_MIN_SECONDS,
      NETWORK_TIMEOUT_MAX_SECONDS,
      NETWORK_TIMEOUT_DEFAULT_SECONDS,
    ),
    searchConcurrency: clampInteger(
      settings.searchConcurrency,
      NETWORK_CONCURRENCY_MIN,
      NETWORK_CONCURRENCY_MAX,
      NETWORK_CONCURRENCY_DEFAULT,
    ),
  };
}

function parseNetworkSettings(raw: string | null): NetworkSettings {
  if (!raw) {
    return createDefaultNetworkSettings();
  }

  let value: unknown;

  try {
    value = JSON.parse(raw);
  } catch {
    return createDefaultNetworkSettings();
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return createDefaultNetworkSettings();
  }

  const record = value as Record<string, unknown>;

  return normalizeNetworkSettings({
    userAgent: typeof record.userAgent === 'string' ? record.userAgent : '',
    requestTimeoutSeconds:
      typeof record.requestTimeoutSeconds === 'number'
        ? record.requestTimeoutSeconds
        : NETWORK_TIMEOUT_DEFAULT_SECONDS,
    searchConcurrency:
      typeof record.searchConcurrency === 'number'
        ? record.searchConcurrency
        : NETWORK_CONCURRENCY_DEFAULT,
  });
}

let cachedSettings: NetworkSettings | null = null;
let loadPromise: Promise<NetworkSettings> | null = null;

/**
 * 读取网络设置。
 *
 * 请求层与搜索层都从这里取同一个缓存副本：读一次 app_settings 后常驻内存，
 * 设置页保存时原地更新。数据库尚未就绪（或当前平台没有数据库）时返回默认值，
 * 且不写缓存，避免启动阶段的一次失败把用户配置永久压成默认值。
 */
export async function loadNetworkSettings(): Promise<NetworkSettings> {
  if (cachedSettings) {
    return cachedSettings;
  }

  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const db = await getDatabase();
        const repositories = createRepositories(db);
        const settings = parseNetworkSettings(
          await repositories.settings.get(NETWORK_SETTINGS_KEY),
        );
        cachedSettings = settings;

        return settings;
      } catch {
        return createDefaultNetworkSettings();
      } finally {
        loadPromise = null;
      }
    })();
  }

  return loadPromise;
}

/**
 * 同步取当前生效的网络设置。
 *
 * 只用于只能同步取值的调用点（例如书源脚本里的 `java.getWebViewUA()`）：
 * 启动阶段已经预热过缓存，未预热时回落到默认值，下一次异步读取会补齐。
 */
export function getNetworkSettings(): NetworkSettings {
  return cachedSettings ?? createDefaultNetworkSettings();
}

/** 保存并立即生效；失败时抛出，由设置页提示用户 */
export async function saveNetworkSettings(settings: NetworkSettings): Promise<NetworkSettings> {
  const normalized = normalizeNetworkSettings(settings);
  const db = await getDatabase();
  const repositories = createRepositories(db);

  await repositories.settings.set(NETWORK_SETTINGS_KEY, JSON.stringify(normalized));
  cachedSettings = normalized;

  return normalized;
}

/** 请求头上实际使用的 UA：留空时回落到内置 UA */
export function resolveUserAgent(settings: NetworkSettings): string {
  return settings.userAgent || NETWORK_DEFAULT_USER_AGENT;
}

/** 恢复备份后丢弃内存副本，下次请求重新读取 app_settings */
export function clearCachedNetworkSettings(): void {
  cachedSettings = null;
  loadPromise = null;
}
