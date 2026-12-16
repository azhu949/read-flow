import { AppError } from '@/utils/errors';

import { loadSourceSession, updateSourceSession } from './sourceSession';

/**
 * 书源变量管理。
 *
 * 变量由书源脚本通过 source.getVariable() / source.setVariable() 读写，
 * 存在会话状态的 variables 字段里（app_settings 的 source.session.<书源 id>）。
 * 这里提供界面需要的查看、单项清除与清空全部，只改动 variables，
 * 不改动登录信息、Cookie 与 java.put 的临时数据。
 */

export type SourceVariableType = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null';

export interface SourceVariableEntry {
  key: string;
  /** 变量原始值，保持脚本写入时的类型 */
  value: unknown;
  type: SourceVariableType;
  /** 展示文本：字符串原样，对象与数组按缩进 JSON 输出 */
  displayValue: string;
}

function describeValue(value: unknown): { type: SourceVariableType; displayValue: string } {
  if (value === null || value === undefined) {
    return { type: 'null', displayValue: value === undefined ? 'undefined' : 'null' };
  }

  if (typeof value === 'string') {
    return { type: 'string', displayValue: value };
  }

  if (typeof value === 'number') {
    return { type: 'number', displayValue: String(value) };
  }

  if (typeof value === 'boolean') {
    return { type: 'boolean', displayValue: String(value) };
  }

  if (Array.isArray(value)) {
    try {
      return { type: 'array', displayValue: JSON.stringify(value, null, 2) };
    } catch {
      return { type: 'array', displayValue: '[]' };
    }
  }

  if (typeof value === 'object') {
    try {
      return { type: 'object', displayValue: JSON.stringify(value, null, 2) };
    } catch {
      return { type: 'object', displayValue: '{}' };
    }
  }

  return { type: 'string', displayValue: String(value) };
}

function toEntries(variables: Record<string, unknown>): SourceVariableEntry[] {
  return Object.keys(variables)
    .sort()
    .map((key) => {
      const value = variables[key];

      return {
        key,
        value,
        ...describeValue(value),
      };
    });
}

export async function loadSourceVariables(sourceId: string): Promise<SourceVariableEntry[]> {
  try {
    const state = await loadSourceSession(sourceId);

    return toEntries(state.variables);
  } catch (error) {
    throw new AppError('DATABASE_QUERY_FAILED', '读取书源变量失败', error);
  }
}

async function persistVariables(
  sourceId: string,
  update: (variables: Record<string, unknown>) => Record<string, unknown>,
  failureMessage: string,
): Promise<SourceVariableEntry[]> {
  try {
    const next = await updateSourceSession(sourceId, (state) => ({
      ...state,
      variables: update(state.variables),
    }));

    return toEntries(next.variables);
  } catch (error) {
    throw new AppError('DATABASE_QUERY_FAILED', failureMessage, error);
  }
}

export async function removeSourceVariable(
  sourceId: string,
  key: string,
): Promise<SourceVariableEntry[]> {
  return persistVariables(
    sourceId,
    (variables) => {
      const next = { ...variables };

      delete next[key];

      return next;
    },
    '清除书源变量失败',
  );
}

export async function clearSourceVariables(sourceId: string): Promise<SourceVariableEntry[]> {
  return persistVariables(sourceId, () => ({}), '清空书源变量失败');
}
