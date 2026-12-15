import { createRepositories, getDatabase } from '@/database';
import {
  PRESERVE_LOCAL_SOURCE_STATE,
  importLegadoSourcesFromUrl,
  readSourceImportUrl,
  type SourceImportResult,
} from '@/services/bookSources';
import { AppError, getErrorMessage, isAppError, toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';

/**
 * 书源订阅（远程规则）。
 *
 * 一条订阅就是一个书源 JSON 地址：更新时下载整份规则，按书源地址增量写入，
 * 已存在的书源保留本地 id 与手动启停状态，只替换规则内容。
 * 订阅记录存 app_settings，不新增表。
 */

const SUBSCRIPTIONS_KEY = 'source.subscriptions';
/** 订阅条数上限，避免一次「全部更新」拉取过多文件 */
export const SOURCE_SUBSCRIPTION_LIMIT = 50;
/** 全量更新的下载并发上限，避免一次对几十条订阅同时发起请求 */
const SOURCE_REFRESH_CONCURRENCY = 3;
const NAME_LIMIT = 60;
const URL_LIMIT = 2000;
const MESSAGE_LIMIT = 200;

/**
 * 订阅列表的读-改-写必须串行执行。
 *
 * 所有变更都基于 app_settings 里的整份 JSON 列表，多个异步操作交错时
 * 后写入的旧快照会覆盖先写入的新状态；这里用模块级 Promise 队列保证
 * 「读取 → 修改 → 写入」一次只跑一个。
 */
let subscriptionWriteChain: Promise<void> = Promise.resolve();

function enqueueSubscriptionWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = subscriptionWriteChain.then(task);
  subscriptionWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export interface SourceSubscription {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  /** 展示顺序，升序 */
  order: number;
  /** 最近一次更新时间 */
  lastUpdatedAt: number | null;
  /** 最近一次更新的结果摘要 */
  lastMessage: string | null;
  lastFailed: boolean;
}

export interface SubscriptionRefreshOutcome {
  subscription: SourceSubscription;
  success: boolean;
  message: string;
  cancelled: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function readTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function normalizeSubscription(value: unknown, index: number): SourceSubscription | null {
  if (!isRecord(value)) {
    return null;
  }

  const url = readText(value.url, URL_LIMIT);
  const id = readText(value.id, 80);

  if (!url || !id) {
    return null;
  }

  return {
    id,
    name: readText(value.name, NAME_LIMIT) || hostOf(url),
    url,
    enabled: value.enabled !== false,
    order: typeof value.order === 'number' && Number.isFinite(value.order) ? value.order : index,
    lastUpdatedAt: readTimestamp(value.lastUpdatedAt),
    lastMessage: readText(value.lastMessage, MESSAGE_LIMIT) || null,
    lastFailed: value.lastFailed === true,
  };
}

function hostOf(url: string): string {
  const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(url);

  return match?.[1] ?? '未命名订阅';
}

function normalizeList(value: unknown): SourceSubscription[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .flatMap((item, index): SourceSubscription[] => {
      const record = normalizeSubscription(item, index);
      return record ? [record] : [];
    })
    .sort((left, right) => left.order - right.order)
    .slice(0, SOURCE_SUBSCRIPTION_LIMIT)
    .map((item, index) => ({ ...item, order: index }));
}

/**
 * 读取订阅列表。
 *
 * 只有「没有存过订阅」才算空列表；数据库异常与损坏数据必须抛出，
 * 否则所有「读 → 改 → 写」的操作都会把空表当成基线，用空表覆盖真实订阅。
 */
export async function loadSourceSubscriptions(): Promise<SourceSubscription[]> {
  let raw: string | null;

  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    raw = await repositories.settings.get(SUBSCRIPTIONS_KEY);
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取订阅失败');
  }

  if (!raw) {
    return [];
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new AppError('DATABASE_QUERY_FAILED', '订阅数据已损坏，已阻止读取与覆盖写入', error);
  }

  if (!Array.isArray(parsed)) {
    throw new AppError('DATABASE_QUERY_FAILED', '订阅数据格式异常，已阻止读取与覆盖写入');
  }

  return normalizeList(parsed);
}

async function saveSourceSubscriptions(
  subscriptions: readonly SourceSubscription[],
): Promise<void> {
  const db = await getDatabase();
  const repositories = createRepositories(db);

  await repositories.settings.set(
    SUBSCRIPTIONS_KEY,
    JSON.stringify(
      subscriptions.slice(0, SOURCE_SUBSCRIPTION_LIMIT).map((item, index) => ({
        id: item.id,
        name: item.name,
        url: item.url,
        enabled: item.enabled,
        order: index,
        lastUpdatedAt: item.lastUpdatedAt,
        lastMessage: item.lastMessage,
        lastFailed: item.lastFailed,
      })),
    ),
  );
}

export interface CreateSubscriptionInput {
  name: string;
  url: string;
}

export async function createSourceSubscription(
  input: CreateSubscriptionInput,
): Promise<SourceSubscription> {
  return enqueueSubscriptionWrite(async () => {
    const url = readSourceImportUrl(input.url);
    const subscriptions = await loadSourceSubscriptions();

    if (subscriptions.length >= SOURCE_SUBSCRIPTION_LIMIT) {
      throw new AppError('VALIDATION_FAILED', `最多支持 ${SOURCE_SUBSCRIPTION_LIMIT} 条订阅`);
    }

    if (subscriptions.some((item) => item.url === url)) {
      throw new AppError('VALIDATION_FAILED', '这个地址已经在订阅列表里了');
    }

    const subscription: SourceSubscription = {
      id: createId('sourcesub'),
      name: input.name.trim().slice(0, NAME_LIMIT) || hostOf(url),
      url,
      enabled: true,
      order: subscriptions.length,
      lastUpdatedAt: null,
      lastMessage: null,
      lastFailed: false,
    };

    await saveSourceSubscriptions([...subscriptions, subscription]);

    return subscription;
  });
}

export async function setSourceSubscriptionEnabled(id: string, enabled: boolean): Promise<void> {
  await enqueueSubscriptionWrite(async () => {
    const subscriptions = await loadSourceSubscriptions();
    const next = subscriptions.map((item) => (item.id === id ? { ...item, enabled } : item));

    await saveSourceSubscriptions(next);
  });
}

export async function renameSourceSubscription(id: string, name: string): Promise<void> {
  const trimmed = name.trim().slice(0, NAME_LIMIT);

  if (!trimmed) {
    throw new AppError('VALIDATION_FAILED', '订阅名称不能为空');
  }

  await enqueueSubscriptionWrite(async () => {
    const subscriptions = await loadSourceSubscriptions();

    await saveSourceSubscriptions(
      subscriptions.map((item) => (item.id === id ? { ...item, name: trimmed } : item)),
    );
  });
}

export async function removeSourceSubscription(id: string): Promise<void> {
  await enqueueSubscriptionWrite(async () => {
    const subscriptions = await loadSourceSubscriptions();

    await saveSourceSubscriptions(subscriptions.filter((item) => item.id !== id));
  });
}

function describeImportResult(result: SourceImportResult): string {
  const parts = [`新增 ${result.imported} 个`, `更新 ${result.updated} 个`];

  if (result.skipped > 0) {
    parts.push(`跳过 ${result.skipped} 个`);
  }

  if (result.groupsCreated > 0) {
    parts.push(`新建分组 ${result.groupsCreated} 个`);
  }

  return parts.join(' · ');
}

interface RefreshAttempt {
  next: SourceSubscription;
  success: boolean;
  message: string;
  cancelled: boolean;
}

async function applyRefresh(
  subscription: SourceSubscription,
  signal?: AbortSignal,
): Promise<RefreshAttempt> {
  const now = Date.now();

  try {
    const result = await importLegadoSourcesFromUrl(
      subscription.url,
      PRESERVE_LOCAL_SOURCE_STATE,
      signal,
    );
    const message = describeImportResult(result);

    return {
      next: { ...subscription, lastUpdatedAt: now, lastMessage: message, lastFailed: false },
      success: true,
      message,
      cancelled: false,
    };
  } catch (error) {
    // 用户主动停止导致的中止不记为失败，也不改动订阅记录
    if (isAppError(error) && error.code === 'CANCELLED') {
      return { next: subscription, success: false, message: '已停止更新', cancelled: true };
    }

    const message = getErrorMessage(error).slice(0, MESSAGE_LIMIT);

    return {
      next: { ...subscription, lastUpdatedAt: now, lastMessage: message, lastFailed: true },
      success: false,
      message,
      cancelled: false,
    };
  }
}

/**
 * 把一次刷新的结果合并进最新订阅列表。
 *
 * 刷新要等网络，期间用户可能已经切换开关、改名或删除订阅；用刷新开始时的快照
 * 整表写回会把那些改动一起回滚。这里重新读取最新列表，按 id 命中才写回
 * lastUpdatedAt / lastMessage / lastFailed，未命中（已被删除）时放弃写入，
 * 避免删掉的订阅复活。
 *
 * 返回落盘后的记录；订阅在刷新期间被删除时返回 null。
 */
async function mergeRefreshResult(
  refreshed: SourceSubscription,
): Promise<SourceSubscription | null> {
  return enqueueSubscriptionWrite(async () => {
    const subscriptions = await loadSourceSubscriptions();
    const current = subscriptions.find((item) => item.id === refreshed.id);

    if (!current) {
      return null;
    }

    const merged: SourceSubscription = {
      ...current,
      lastUpdatedAt: refreshed.lastUpdatedAt,
      lastMessage: refreshed.lastMessage,
      lastFailed: refreshed.lastFailed,
    };

    await saveSourceSubscriptions(
      subscriptions.map((item) => (item.id === merged.id ? merged : item)),
    );

    return merged;
  });
}

/** 更新单条订阅：无论成败都会把结果写回订阅记录；传 signal 时可在离开页面或停止时中止下载 */
export async function refreshSourceSubscription(
  id: string,
  signal?: AbortSignal,
): Promise<SubscriptionRefreshOutcome> {
  const subscriptions = await loadSourceSubscriptions();
  const subscription = subscriptions.find((item) => item.id === id);

  if (!subscription) {
    throw new AppError('NOT_FOUND', '订阅不存在或已被删除');
  }

  const { next, success, message, cancelled } = await applyRefresh(subscription, signal);

  // 中止不写回旧快照，避免覆盖刷新期间的开关切换、改名与删除
  if (cancelled) {
    return { subscription, success: false, message, cancelled: true };
  }

  const saved = await mergeRefreshResult(next);

  return { subscription: saved ?? next, success, message, cancelled: false };
}

export interface RefreshAllOptions {
  onProgress?: (subscription: SourceSubscription, done: number, total: number) => void;
  /** 并发数，默认 3 */
  concurrency?: number;
  /** 外部取消信号，abort 后不再启动新任务并中止在途下载 */
  signal?: AbortSignal;
}

export interface RefreshAllResult {
  outcomes: SubscriptionRefreshOutcome[];
  total: number;
  completed: number;
  cancelled: number;
  stopped: boolean;
}

/** 有限并发更新所有启用的订阅，返回每条的结果与停止状态 */
export async function refreshAllSourceSubscriptions(
  options: RefreshAllOptions = {},
): Promise<RefreshAllResult> {
  const subscriptions = await loadSourceSubscriptions();
  const targets = subscriptions.filter((item) => item.enabled);
  const total = targets.length;
  const signal = options.signal;
  const configured = options.concurrency ?? SOURCE_REFRESH_CONCURRENCY;
  const workerCount = Math.max(1, Math.min(configured, total));
  const outcomes: SubscriptionRefreshOutcome[] = [];
  let cursor = 0;
  let completed = 0;
  let cancelled = 0;

  const runWorker = async (): Promise<void> => {
    while (true) {
      if (signal?.aborted) {
        return;
      }

      const index = cursor;
      cursor += 1;

      if (index >= total) {
        return;
      }

      const target = targets[index];

      if (!target) {
        continue;
      }

      const {
        next,
        success,
        message,
        cancelled: attemptCancelled,
      } = await applyRefresh(target, signal);

      if (attemptCancelled) {
        cancelled += 1;
        continue;
      }

      // 每条都落盘，避免中途退出丢掉已完成的更新时间；写回前重新读取，
      // 只合并本次结果，不覆盖期间的开关切换、改名与删除
      const saved = await mergeRefreshResult(next);
      const outcome = saved ?? next;

      outcomes.push({ subscription: outcome, success, message, cancelled: false });
      completed += 1;
      options.onProgress?.(outcome, completed, total);
    }
  };

  const results = await Promise.allSettled(Array.from({ length: workerCount }, () => runWorker()));
  const failure = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  );

  if (failure) {
    throw failure.reason;
  }

  const order = new Map(targets.map((item, index) => [item.id, index]));

  outcomes.sort(
    (left, right) =>
      (order.get(left.subscription.id) ?? 0) - (order.get(right.subscription.id) ?? 0),
  );

  return {
    outcomes,
    total,
    completed,
    cancelled,
    stopped: Boolean(signal?.aborted) || cancelled > 0,
  };
}

/** 订阅最近更新时间文案，供列表展示 */
export function describeSubscriptionTime(subscription: SourceSubscription): string {
  if (!subscription.lastUpdatedAt) {
    return '尚未更新';
  }

  const date = new Date(subscription.lastUpdatedAt);
  const pad = (value: number) => String(value).padStart(2, '0');

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}
