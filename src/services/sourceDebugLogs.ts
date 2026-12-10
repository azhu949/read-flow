import { createRepositories, getDatabase } from '@/database';
import type { SourceDebugLog, SourceDebugLogLevel } from '@/domain';
import { toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';

/**
 * 书源调试日志。
 *
 * 搜索、目录、正文等解析过程都通过这里记录结果与错误，
 * 供书源详情与调试界面排查问题。
 */

export interface AppendSourceDebugLogInput {
  sourceId: string | null;
  level: SourceDebugLogLevel;
  message: string;
  detail?: string | null;
}

export async function appendSourceDebugLog(input: AppendSourceDebugLogInput): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);

    await repositories.sourceLogs.append({
      id: createId('source-log'),
      sourceId: input.sourceId,
      level: input.level,
      message: input.message,
      detail: input.detail ?? null,
      createdAt: Date.now(),
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '写入书源日志失败');
  }
}

export async function loadSourceDebugLogs(sourceId: string, limit = 50): Promise<SourceDebugLog[]> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);

    return await repositories.sourceLogs.listBySource(sourceId, limit);
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书源日志失败');
  }
}

export async function clearSourceDebugLogs(sourceId: string): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);

    await repositories.sourceLogs.clear(sourceId);
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '清空书源日志失败');
  }
}
