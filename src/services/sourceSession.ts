import { createRepositories, getDatabase } from '@/database';
import { AppError, toAppError } from '@/utils/errors';

import { cloneSessionState, createEmptySessionState } from '@/engine/legado-js/interpreter';
import type { LegadoSessionState } from '@/engine/legado-js/types';

/**
 * 书源运行时状态的持久化。
 *
 * 变量、登录信息、Cookie 与 java.put 的临时数据都存在 app_settings 中，
 * 以 source.session.<书源 id> 为键，避免为了脚本运行时再扩一张表。
 */

const KEY_PREFIX = 'source.session.';

function settingKey(sourceId: string): string {
  return `${KEY_PREFIX}${sourceId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringMap(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};

  if (!isRecord(value)) {
    return result;
  }

  Object.entries(value).forEach(([key, item]) => {
    if (typeof item === 'string') {
      result[key] = item;
    } else if (typeof item === 'number' || typeof item === 'boolean') {
      result[key] = String(item);
    }
  });

  return result;
}

export function parseSessionState(text: string | null): LegadoSessionState {
  const base = createEmptySessionState();

  if (!text) {
    return base;
  }

  try {
    const parsed: unknown = JSON.parse(text);

    if (!isRecord(parsed)) {
      return base;
    }

    return {
      variables: isRecord(parsed.variables) ? parsed.variables : {},
      loginInfo: toStringMap(parsed.loginInfo),
      cookies: toStringMap(parsed.cookies),
      locals: isRecord(parsed.locals) ? parsed.locals : {},
      deviceId:
        typeof parsed.deviceId === 'string' && parsed.deviceId ? parsed.deviceId : base.deviceId,
    };
  } catch {
    return base;
  }
}

export async function loadSourceSession(sourceId: string): Promise<LegadoSessionState> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const value = await repositories.settings.get(settingKey(sourceId));

    return parseSessionState(value);
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书源登录状态失败');
  }
}

export async function saveSourceSession(
  sourceId: string,
  state: LegadoSessionState,
): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);

    await repositories.settings.set(settingKey(sourceId), JSON.stringify(cloneSessionState(state)));
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '保存书源登录状态失败');
  }
}

export async function resetSourceSession(sourceId: string): Promise<LegadoSessionState> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const state = createEmptySessionState();

    await repositories.settings.set(settingKey(sourceId), JSON.stringify(state));

    return state;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'DATABASE_QUERY_FAILED', '清除书源登录状态失败');
  }
}

/** 登录信息为空意味着用户还没有填写过登录表单 */
export function hasLoginInfo(state: LegadoSessionState): boolean {
  return Object.keys(state.loginInfo).length > 0;
}
