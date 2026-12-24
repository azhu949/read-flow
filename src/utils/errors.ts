/**
 * 统一错误类型与错误转换工具。
 * 所有跨层抛出的错误都应包装为 AppError，便于上层区分处理。
 */

export type AppErrorCode =
  | 'DATABASE_INIT_FAILED'
  | 'DATABASE_MIGRATION_FAILED'
  | 'DATABASE_QUERY_FAILED'
  | 'STORAGE_OVERVIEW_FAILED'
  | 'STORAGE_CLEAR_FAILED'
  | 'STORAGE_VACUUM_FAILED'
  | 'VALIDATION_FAILED'
  | 'TOC_EMPTY'
  | 'NOT_FOUND'
  | 'NETWORK_ERROR'
  | 'CANCELLED'
  | 'RULE_UNSUPPORTED'
  | 'SCRIPT_TIMEOUT'
  | 'UNKNOWN';

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly originalError: unknown;

  constructor(code: AppErrorCode, message: string, originalError?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.originalError = originalError;
  }
}

/**
 * 把任意抛出物转换为 AppError。
 */
export function toAppError(
  error: unknown,
  code: AppErrorCode = 'UNKNOWN',
  message?: string,
): AppError {
  if (error instanceof AppError) {
    return error;
  }

  return new AppError(code, message ?? getErrorMessage(error), error);
}

/**
 * 提取可展示给用户的错误文案。
 */
export function getErrorMessage(error: unknown): string {
  if (error instanceof AppError) {
    return error.message;
  }

  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  return '发生未知错误';
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

/** 脚本取消或超时属于引擎控制流错误，字段容错 catch 不能吞掉 */
export function isScriptAbortError(error: unknown): boolean {
  return (
    error instanceof AppError && (error.code === 'CANCELLED' || error.code === 'SCRIPT_TIMEOUT')
  );
}
