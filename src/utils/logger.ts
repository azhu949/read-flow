/**
 * 轻量日志封装。生产环境只保留警告与错误。
 */

type LogPayload = unknown[];

const prefix = '[ReadFlow]';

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
  },
  warn(...args: LogPayload): void {
    console.warn(prefix, ...args);
  },
  error(...args: LogPayload): void {
    console.error(prefix, ...args);
  },
};
