/**
 * 书源级并发工具（java.singleFlight / java.lock / java.tick）。
 *
 * 对齐 Legado 的 SourceLock 与 JsExtensions：
 * - 并发键统一为 `sourceKey@name`，name 不能为空且长度不超过 256；
 * - 等待超时限制在 0..300000ms；
 * - tick 使用上限 4096 的 LRU 计数器，计数到 Int.MAX_VALUE 后回绕到 0。
 *
 * React Native 侧脚本由内核的 runExclusive 串行执行，action 也是同步调用，
 * 同一时刻只有一个脚本在执行；这里的重入判断等价于 Legado 的
 * ReentrantLock.isHeldByCurrentThread 语义。
 */

/** 等待超时上限（毫秒），对应 SourceLock.MAX_WAIT_MS */
export const SOURCE_LOCK_MAX_WAIT_MS = 300000;

/** 未传超时时的默认值（毫秒），对应 JsExtensions 的 15_000L */
export const SOURCE_LOCK_DEFAULT_TIMEOUT_MS = 15000;

/** tick 计数器表容量上限，对应 SourceLock.MAX_COUNTERS */
export const SOURCE_LOCK_TICK_LIMIT = 4096;

/** Java Int.MAX_VALUE，tick 到该值后下一次回绕为 0 */
const SOURCE_LOCK_INT_MAX = 0x7fffffff;

/** 并发名称长度上限，对应 JsExtensions.sourceConcurrencyKey 的 256 */
const SOURCE_LOCK_NAME_MAX_LENGTH = 256;

/** singleFlight 正在执行的键（同一执行内重入直接跳过） */
const flights = new Set<string>();

/** lock 的递归深度表，值为同一个执行上下文内的重入层数 */
const locks = new Map<string, number>();

/** tick 计数器，Map 的插入顺序即 LRU 顺序 */
const tickCounters = new Map<string, number>();

/**
 * 校验书源与并发名称并生成 `sourceKey@name`。
 *
 * 校验顺序与错误文案对齐 Legado：先校验 name，再要求存在书源标识。
 */
export function buildSourceConcurrencyKey(sourceKey: unknown, name: unknown): string {
  const rawName = name === null || name === undefined ? '' : String(name);

  if (!rawName.trim() || rawName.length > SOURCE_LOCK_NAME_MAX_LENGTH) {
    throw new Error('name 不能为空且长度不能超过 256');
  }

  const source = typeof sourceKey === 'string' ? sourceKey.trim() : '';

  if (!source) {
    throw new Error('并发工具只能在书源、订阅源或朗读源中使用');
  }

  return `${source}@${rawName}`;
}

/** 解析并校验等待超时：未传时按 Legado 默认 15 秒，超出 0..300000 抛错 */
export function normalizeSourceLockTimeout(value: unknown): number {
  if (value === undefined || value === null) {
    return SOURCE_LOCK_DEFAULT_TIMEOUT_MS;
  }

  const numeric = typeof value === 'number' ? value : Number(value);

  if (!Number.isFinite(numeric)) {
    throw new Error(`timeoutMs 必须在 0..${SOURCE_LOCK_MAX_WAIT_MS} 之间`);
  }

  const waitMs = Math.trunc(numeric);

  if (waitMs < 0 || waitMs > SOURCE_LOCK_MAX_WAIT_MS) {
    throw new Error(`timeoutMs 必须在 0..${SOURCE_LOCK_MAX_WAIT_MS} 之间`);
  }

  return waitMs;
}

/**
 * 通过 singleFlight 执行动作。
 *
 * 同一执行内重入时直接跳过动作（对齐 Legado 的 isHeldByCurrentThread 判断），
 * 动作抛错时原样上抛并由 finally 释放占用。
 */
export function runSourceSingleFlight<T>(
  key: string,
  timeoutMs: number,
  action: () => T,
): T | undefined {
  normalizeSourceLockTimeout(timeoutMs);

  if (flights.has(key)) {
    return undefined;
  }

  flights.add(key);

  try {
    return action();
  } finally {
    flights.delete(key);
  }
}

/** 通过书源级锁执行可选动作；同一执行内允许递归进入，最外层退出时释放 */
export function runSourceLock<T>(key: string, timeoutMs: number, action?: () => T): T | undefined {
  normalizeSourceLockTimeout(timeoutMs);

  const depth = locks.get(key) ?? 0;
  locks.set(key, depth + 1);

  try {
    return action ? action() : undefined;
  } finally {
    if (depth === 0) {
      locks.delete(key);
    } else {
      locks.set(key, depth);
    }
  }
}

/**
 * 取当前计数并递增。
 *
 * 返回递增前的值（首次为 0），达到 Int.MAX_VALUE 后下一次归 0；
 * 计数表超过 4096 个键时按 LRU 淘汰最久未使用的键。
 */
export function nextSourceTick(key: string): number {
  const previous = tickCounters.get(key) ?? 0;

  if (tickCounters.has(key)) {
    tickCounters.delete(key);
  }

  tickCounters.set(key, previous === SOURCE_LOCK_INT_MAX ? 0 : previous + 1);

  while (tickCounters.size > SOURCE_LOCK_TICK_LIMIT) {
    const oldest = tickCounters.keys().next();

    if (oldest.done) {
      break;
    }

    tickCounters.delete(oldest.value);
  }

  return previous;
}
