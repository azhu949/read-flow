import { AppError } from '@/utils/errors';

/**
 * 书源级并发限速（concurrentRate）。
 *
 * 语义对齐 Legado 的 ConcurrentRateLimiter：
 * - 空、`0`：不限制。
 * - `N/间隔ms`：从窗口起点开始，间隔毫秒内最多允许 N 次访问；超出后等待窗口结束。
 * - 单个数字 ms：等价于 `1/ms`（相邻两次访问至少间隔该毫秒数）。
 * - 解析异常视为不限制。
 *
 * 同一书源（按 bookSourceUrl）在同一进程内共享一份访问记录，
 * 批量搜索、整书离线与脚本请求都会经过这里排队。
 */

export interface ConcurrentRate {
  accessLimit: number;
  interval: number;
}

interface ConcurrentRateRecord extends ConcurrentRate {
  /** 当前窗口起点（毫秒时间戳） */
  time: number;
  /** 当前窗口内已放行的访问次数 */
  frequency: number;
}

/**
 * 限速记录容量上限。
 *
 * 记录以书源地址为键常驻内存：书源仓库动辄数百上千条，改地址还会留下旧键，
 * 不设上限时只增不减。512 覆盖常见并发面，超出后按最久未使用淘汰。
 */
const MAX_RECORDS = 512;

const records = new Map<string, ConcurrentRateRecord>();

/** 收敛到上限：新键总在末尾，淘汰从最早插入的键开始 */
function pruneRecords(): void {
  while (records.size > MAX_RECORDS) {
    const oldest = records.keys().next().value;

    if (oldest === undefined) {
      return;
    }

    records.delete(oldest);
  }
}

function parsePositiveInt(text: string): number {
  const trimmed = text.trim();

  if (!/^\d+$/.test(trimmed)) {
    return Number.NaN;
  }

  return Number.parseInt(trimmed, 10);
}

export function parseConcurrentRate(
  rate: string | number | null | undefined,
): ConcurrentRate | null {
  if (rate === null || rate === undefined) {
    return null;
  }

  const text = String(rate).trim();

  if (!text || text === '0') {
    return null;
  }

  const slash = text.indexOf('/');

  if (slash > 0) {
    const accessLimit = parsePositiveInt(text.slice(0, slash));
    const interval = parsePositiveInt(text.slice(slash + 1));

    if (
      !Number.isFinite(accessLimit) ||
      !Number.isFinite(interval) ||
      accessLimit <= 0 ||
      interval <= 0
    ) {
      return null;
    }

    return { accessLimit, interval };
  }

  const interval = parsePositiveInt(text);

  if (!Number.isFinite(interval) || interval <= 0) {
    return null;
  }

  return { accessLimit: 1, interval };
}

/**
 * 尝试占用一次访问额度。
 *
 * 返回值大于 0 表示需要等待的毫秒数；正常返回 0 表示本次可以立即访问。
 * 额度占用与检查同步完成，多个并发请求不会同时拿到超额名额。
 */
function tryAcquire(key: string, parsed: ConcurrentRate): number {
  const now = Date.now();
  const record = records.get(key);

  if (!record) {
    records.set(key, {
      time: now,
      accessLimit: parsed.accessLimit,
      interval: parsed.interval,
      frequency: 1,
    });
    pruneRecords();
    return 0;
  }

  // 命中后重新插入，让最近请求的书源排到末尾：淘汰从最久未用的键开始。
  // 传入同一个对象引用，窗口起点与已用次数都保留，不会因此放宽限速。
  records.delete(key);
  records.set(key, record);

  // 书源配置被修改时同步限速参数，保留窗口起点与已用次数（对应 Legado updateConcurrentRate）
  record.accessLimit = parsed.accessLimit;
  record.interval = parsed.interval;

  const nextTime = record.time + record.interval;

  if (now >= nextTime) {
    record.time = now;
    record.frequency = 1;
    return 0;
  }

  if (record.frequency < record.accessLimit) {
    record.frequency += 1;
    return 0;
  }

  return nextTime - now;
}

function waitForNextSlot(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new AppError('CANCELLED', '已停止测试'));
  }

  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;

    const onAbort = () => {
      clearTimeout(timer);
      reject(new AppError('CANCELLED', '已停止测试'));
    };

    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 等待到可以访问该书源为止。
 *
 * key 为空或 concurrentRate 无法解析时不限速；等待期间支持通过 signal 取消。
 */
export async function waitForSourceRateLimit(
  key: string | null | undefined,
  rate: string | number | null | undefined,
  signal?: AbortSignal,
): Promise<void> {
  const sourceKey = String(key ?? '').trim();
  const parsed = parseConcurrentRate(rate);

  if (!sourceKey || !parsed) {
    return;
  }

  if (signal?.aborted) {
    throw new AppError('CANCELLED', '已停止测试');
  }

  for (;;) {
    const waitMs = tryAcquire(sourceKey, parsed);

    if (waitMs <= 0) {
      return;
    }

    await waitForNextSlot(waitMs, signal);
  }
}

/**
 * 清空全部书源限速记录。
 *
 * 容量已由 MAX_RECORDS 兜底，日常无需调用；保留该出口用于备份恢复、
 * 书源整表替换等需要让所有限速窗口立即失效的场景。
 */
export function resetSourceRateLimits(): void {
  records.clear();
}

interface PendingRequest {
  limit: number;
  start: () => void;
}

interface RequestQueue {
  running: number;
  pending: PendingRequest[];
}

const queues = new Map<string, RequestQueue>();

function drainQueue(key: string, queue: RequestQueue) {
  while (queue.pending.length && queue.running < queue.pending[0]!.limit) {
    queue.running++;
    queue.pending.shift()!.start();
  }
  if (!queue.running && !queue.pending.length) queues.delete(key);
}

/** 先排队再按发起时间限速。只包住单次传输，响应脚本内的嵌套请求不占用外层名额。 */
export async function runSourceRequest<T>(
  options: {
    sourceUrl?: string;
    concurrencyLimit?: number;
    concurrentRate?: string;
    signal?: AbortSignal;
  },
  send: () => Promise<T>,
): Promise<T> {
  const { signal, concurrencyLimit = 0, concurrentRate } = options;
  const key = options.sourceUrl?.trim() ?? '';
  if (signal?.aborted) throw new AppError('CANCELLED', '已取消书源请求');
  let queue: RequestQueue | undefined;
  if (key && Number.isSafeInteger(concurrencyLimit) && concurrencyLimit > 0) {
    const current = queues.get(key) ?? { running: 0, pending: [] };
    queues.set(key, current);
    queue = current;
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        const index = current.pending.indexOf(item);
        if (index < 0) return;
        current.pending.splice(index, 1);
        reject(new AppError('CANCELLED', '已取消书源请求'));
        drainQueue(key, current);
      };
      const item = {
        limit: concurrencyLimit,
        start: () => {
          signal?.removeEventListener('abort', cancel);
          resolve();
        },
      };
      current.pending.push(item);
      signal?.addEventListener('abort', cancel, { once: true });
      drainQueue(key, current);
    });
  }
  try {
    if (concurrentRate) await waitForSourceRateLimit(key, concurrentRate, signal);
    if (signal?.aborted) throw new AppError('CANCELLED', '已取消书源请求');
    return await send();
  } finally {
    if (queue) {
      queue.running--;
      drainQueue(key, queue);
    }
  }
}
