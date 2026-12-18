import { Directory, File, Paths } from 'expo-file-system';

/**
 * 轻量日志封装与运行日志持久化。
 *
 * 控制台输出保持原有约定：开发环境输出全部级别，生产环境只保留警告与错误。
 * info / warn / error 同时追加到文档目录的 logs/readflow.log，
 * 超过条数或体积上限时丢弃最旧记录；文件读写失败不影响业务运行。
 */

type LogPayload = unknown[];

export type RuntimeLogLevel = 'INFO' | 'WARN' | 'ERROR';

export const RUNTIME_LOG_DIRECTORY = 'logs';
export const RUNTIME_LOG_FILE_NAME = 'readflow.log';
export const RUNTIME_LOG_MAX_LINES = 500;
export const RUNTIME_LOG_MAX_BYTES = 512 * 1024;

const RUNTIME_LOG_LINE_MAX_CHARS = 4000;
const prefix = '[ReadFlow]';

interface RuntimeLogLine {
  text: string;
  /** UTF-8 字节数，含行尾换行 */
  bytes: number;
}

export interface RuntimeLogSnapshot {
  entries: string[];
  bytes: number;
  text: string;
}

const LOG_FLUSH_DEBOUNCE_MS = 800;
const LOG_FLUSH_MAX_WAIT_MS = 3000;

let runtimeLogLines: RuntimeLogLine[] | null = null;
let logsHydrated = false;
let hydratePromise: Promise<void> | null = null;
let runtimeLogVersion = 0;
let runtimeLogDirty = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
let flushPromise: Promise<void> | null = null;
let flushRequested = false;
let clearEpoch = 0;
let globalErrorLoggingInstalled = false;

function getRuntimeLogDirectory(): Directory {
  return new Directory(Paths.document, RUNTIME_LOG_DIRECTORY);
}

function getRuntimeLogFile(): File {
  return new File(getRuntimeLogDirectory(), RUNTIME_LOG_FILE_NAME);
}

function utf8ByteLength(text: string): number {
  let bytes = 0;

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);

    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);

      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }

  return bytes;
}

function padNumber(value: number, length = 2): string {
  return `${value}`.padStart(length, '0');
}

function formatLogTimestamp(date: Date): string {
  return `${date.getFullYear()}-${padNumber(date.getMonth() + 1)}-${padNumber(date.getDate())} ${padNumber(
    date.getHours(),
  )}:${padNumber(date.getMinutes())}:${padNumber(date.getSeconds())}.${padNumber(
    date.getMilliseconds(),
    3,
  )}`;
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function formatLogArg(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (value instanceof Error) {
    return value.stack ?? `${value.name}: ${value.message}`;
  }

  if (value === undefined) {
    return 'undefined';
  }

  if (value === null) {
    return 'null';
  }

  if (typeof value === 'object') {
    return safeJsonStringify(value);
  }

  return String(value);
}

function truncateLogLine(text: string): string {
  return text.length > RUNTIME_LOG_LINE_MAX_CHARS
    ? `${text.slice(0, RUNTIME_LOG_LINE_MAX_CHARS)}...（已截断）`
    : text;
}

function parseRuntimeLogLines(raw: string): RuntimeLogLine[] {
  return raw
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => ({ text: line, bytes: utf8ByteLength(line) + 1 }));
}

function trimRuntimeLogLines(lines: RuntimeLogLine[]): void {
  while (lines.length > RUNTIME_LOG_MAX_LINES) {
    lines.shift();
  }

  let totalBytes = lines.reduce((total, line) => total + line.bytes, 0);

  while (lines.length > 1 && totalBytes > RUNTIME_LOG_MAX_BYTES) {
    const removed = lines.shift();
    totalBytes -= removed?.bytes ?? 0;
  }
}

async function hydrateRuntimeLogs(): Promise<void> {
  if (logsHydrated) {
    return;
  }

  if (!hydratePromise) {
    const epoch = clearEpoch;

    hydratePromise = (async () => {
      let diskLines: RuntimeLogLine[] = [];

      try {
        const file = getRuntimeLogFile();

        if (file.exists) {
          diskLines = parseRuntimeLogLines(await file.text());
        }
      } catch {
        diskLines = [];
      }

      if (epoch !== clearEpoch) {
        return;
      }

      // 首次落盘前把磁盘旧日志与内存里刚写入的新日志合并后统一裁剪
      const merged = [...diskLines, ...(runtimeLogLines ?? [])];
      trimRuntimeLogLines(merged);
      runtimeLogLines = merged;
      logsHydrated = true;
    })().finally(() => {
      hydratePromise = null;
    });
  }

  await hydratePromise;
}

async function writeRuntimeLogLines(lines: readonly RuntimeLogLine[]): Promise<void> {
  const directory = getRuntimeLogDirectory();

  if (!directory.exists) {
    directory.create({ intermediates: true, idempotent: true });
  }

  const file = getRuntimeLogFile();

  if (!file.exists) {
    file.create({ intermediates: true, overwrite: true });
  }

  await file.write(lines.map((line) => line.text).join('\n'));
}

function writeRuntimeLogLinesSync(lines: readonly RuntimeLogLine[]): void {
  const directory = getRuntimeLogDirectory();

  if (!directory.exists) {
    directory.create({ intermediates: true, idempotent: true });
  }

  const file = getRuntimeLogFile();

  if (!file.exists) {
    file.create({ intermediates: true, overwrite: true });
  }

  file.writeSync(lines.map((line) => line.text).join('\n'));
}

function clearFlushTimers(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }

  if (maxWaitTimer !== null) {
    clearTimeout(maxWaitTimer);
    maxWaitTimer = null;
  }
}

function scheduleFlush(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
  }

  flushTimer = setTimeout(() => {
    flushTimer = null;
    void requestFlush();
  }, LOG_FLUSH_DEBOUNCE_MS);

  if (maxWaitTimer === null) {
    maxWaitTimer = setTimeout(() => {
      maxWaitTimer = null;
      void requestFlush();
    }, LOG_FLUSH_MAX_WAIT_MS);
  }
}

function requestFlush(): Promise<void> {
  if (flushPromise !== null) {
    flushRequested = true;
    return flushPromise;
  }

  clearFlushTimers();
  const epoch = clearEpoch;

  const task = (async () => {
    try {
      await hydrateRuntimeLogs();

      if (epoch !== clearEpoch || !runtimeLogDirty) {
        return;
      }

      const version = runtimeLogVersion;

      await writeRuntimeLogLines(runtimeLogLines ?? []);

      if (runtimeLogVersion === version) {
        runtimeLogDirty = false;
        clearFlushTimers();
      }
    } catch {
      // 日志落盘失败不能影响业务运行
    }
  })();

  flushPromise = task;

  void task.finally(() => {
    if (flushPromise === task) {
      flushPromise = null;
    }

    if (flushRequested) {
      flushRequested = false;

      if (epoch === clearEpoch) {
        scheduleFlush();
      }
    }
  });

  return task;
}

async function flushRuntimeLogs(): Promise<void> {
  // 两轮保证等待期间新增的日志也能接着落盘
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await requestFlush();
  }
}

function toRuntimeLogSnapshot(lines: readonly RuntimeLogLine[]): RuntimeLogSnapshot {
  const entries = lines.map((line) => line.text);

  return {
    entries,
    bytes: lines.reduce((total, line) => total + line.bytes, 0),
    text: entries.join('\n'),
  };
}

function appendRuntimeLog(level: RuntimeLogLevel, args: LogPayload): void {
  try {
    const timestamp = formatLogTimestamp(new Date());
    const message = args.map(formatLogArg).join(' ');
    const messageLines = message.split(/\r?\n/);

    if (runtimeLogLines === null) {
      runtimeLogLines = [];
    }

    const lines = runtimeLogLines;

    messageLines.forEach((messageLine, index) => {
      const rawText = `${index === 0 ? `[${timestamp}] [${level}] ` : '  '}${messageLine}`;
      const text = truncateLogLine(rawText);

      lines.push({ text, bytes: utf8ByteLength(text) + 1 });
    });

    trimRuntimeLogLines(lines);
    runtimeLogVersion += 1;
    runtimeLogDirty = true;
    scheduleFlush();
  } catch {
    // 日志落盘失败不能影响业务运行
  }
}

/** 读取最近运行日志：先落盘未写入的内存日志，再按需读取磁盘文件 */
export async function readRuntimeLogs(): Promise<RuntimeLogSnapshot> {
  try {
    await flushRuntimeLogs();
  } catch {
    // 落盘失败时仍尽量返回磁盘与内存里已有内容
  }

  try {
    const file = getRuntimeLogFile();

    if (file.exists) {
      return toRuntimeLogSnapshot(parseRuntimeLogLines(await file.text()));
    }
  } catch {
    // 读盘失败时回退内存副本
  }

  return toRuntimeLogSnapshot(runtimeLogLines ?? []);
}

/** 清空运行日志文件与内存副本；等待在途写入结束，避免旧日志被写回 */
export async function clearRuntimeLogs(): Promise<void> {
  clearEpoch += 1;
  clearFlushTimers();
  flushRequested = false;
  runtimeLogLines = [];
  runtimeLogDirty = false;
  logsHydrated = true;
  runtimeLogVersion += 1;

  if (flushPromise !== null) {
    await flushPromise;
  }

  try {
    const file = getRuntimeLogFile();

    if (file.exists) {
      file.delete();
    }
  } catch {
    // 删除失败时下次写入会覆盖该文件
  }
}

interface GlobalErrorUtils {
  getGlobalHandler?: () => (error: Error, isFatal?: boolean) => void;
  setGlobalHandler?: (handler: (error: Error, isFatal?: boolean) => void) => void;
}

interface GlobalRuntimeHandlers {
  ErrorUtils?: GlobalErrorUtils;
  addEventListener?: (type: string, listener: (event: unknown) => void) => void;
}

/** 接管未捕获异常与未处理的 Promise 拒绝，写入运行日志后继续交给原有处理逻辑 */
export function installGlobalErrorLogging(): void {
  if (globalErrorLoggingInstalled) {
    return;
  }

  globalErrorLoggingInstalled = true;

  const runtime = globalThis as unknown as GlobalRuntimeHandlers;

  try {
    const errorUtils = runtime.ErrorUtils;

    if (errorUtils?.setGlobalHandler) {
      const previousHandler = errorUtils.getGlobalHandler?.();

      errorUtils.setGlobalHandler((error, isFatal) => {
        appendRuntimeLog('ERROR', [`未捕获异常（${isFatal ? '致命' : '非致命'}）`, error]);

        if (isFatal) {
          // 致命异常继续交给原处理器前同步兜底，尽量保留崩溃现场
          try {
            writeRuntimeLogLinesSync(runtimeLogLines ?? []);
          } catch {
            // 日志落盘失败不能影响错误处理
          }
        } else {
          void requestFlush();
        }

        if (previousHandler) {
          previousHandler(error, isFatal);
          return;
        }

        console.error(prefix, error);
      });
    }
  } catch {
    // 无法接管全局错误处理时忽略
  }

  try {
    runtime.addEventListener?.('unhandledrejection', (event) => {
      const reason =
        event && typeof event === 'object' && 'reason' in event
          ? (event as { reason?: unknown }).reason
          : event;

      appendRuntimeLog('ERROR', ['未处理的 Promise 拒绝', reason]);
      void requestFlush();
    });
  } catch {
    // 当前运行时不支持该事件时忽略
  }
}

export const logger = {
  debug(...args: LogPayload): void {
    if (__DEV__) {
      console.log(prefix, ...args);
    }
  },
  info(...args: LogPayload): void {
    if (__DEV__) {
      console.info(prefix, ...args);
    }

    appendRuntimeLog('INFO', args);
  },
  warn(...args: LogPayload): void {
    console.warn(prefix, ...args);
    appendRuntimeLog('WARN', args);
  },
  error(...args: LogPayload): void {
    console.error(prefix, ...args);
    appendRuntimeLog('ERROR', args);
  },
};
