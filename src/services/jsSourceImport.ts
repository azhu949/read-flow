import { createRepositories, getDatabase } from '@/database';
import type { BookSource } from '@/domain';
import {
  createEmptySessionState,
  resetSourceScriptScope,
  runLegadoScript,
} from '@/engine/legado-js/interpreter';
import type { LegadoHttpSender } from '@/engine/legado-js/types';
import { buildJsSourceConfigScript } from '@/engine/source/jsSource';
import {
  buildJsSourceConfigRecord,
  validateJsSourceText,
  type ExtractedJsSource,
} from '@/engine/source/jsSourceImport';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';
import { normalizeLastUpdateTimeMs, normalizeRespondTime } from '@/utils/timestamp';

import { enqueueBookSourceWrite } from './bookSourceWriteQueue';

/**
 * JS 单文件书源导入/保存服务。
 *
 * 对齐 JsSourceUpsert：先执行 mainJs 读取 config 并归一为书源 JSON，
 * 再按书源地址写入（保留已有书源的启停、分组与权重），写操作复用 bookSourceWriteQueue。
 */

export interface JsSourceImportOptions {
  preserveEnabled?: boolean;
  preserveGroup?: boolean;
  preserveWeight?: boolean;
}

export interface JsSourceImportResult {
  imported: number;
  updated: number;
  skipped: number;
  groupsCreated: number;
}

export interface JsSourceImportDraft {
  name: string;
  url: string;
  groupName: string | null;
  groups: string[];
  enabled: boolean;
  enabledSearch: boolean;
  enabledExplore: boolean;
  weight: number;
  /** 书源 config 的 lastUpdateTime，缺失或非法为 null */
  lastUpdateTime: number | null;
  /** 书源 config 的 respondTime，缺失、占位或非法为 null */
  respondTime: number | null;
  /** 书源 config 的 bookSourceComment 原文，缺失或空白为 null */
  bookSourceComment: string | null;
  rawConfig: string;
}

const GROUP_SEPARATOR = /[,，]/;
let importScopeSeq = 0;

/** 导入阶段只提取 config，缩短脚本超时并关闭网络与网页加载能力 */
const IMPORT_SCRIPT_TIMEOUT_MS = 10000;

const rejectImportHttpRequest: LegadoHttpSender = async (request) => ({
  url: request.url,
  status: 0,
  text: '',
  error: 'JS源导入阶段不执行网络请求',
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  return null;
}

function readGroups(value: unknown): string[] {
  const unique = new Set<string>();
  const add = (item: unknown) => {
    const text = readText(item);

    if (text) {
      unique.add(text);
    }
  };

  if (Array.isArray(value)) {
    value.forEach(add);
  } else {
    const text = readText(value);

    if (text) {
      text.split(GROUP_SEPARATOR).forEach(add);
    }
  }

  return [...unique];
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    return value !== 0;
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();

    if (normalized === 'false' || normalized === '0') {
      return false;
    }

    if (normalized === 'true' || normalized === '1') {
      return true;
    }
  }

  return fallback;
}

function readInteger(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);

    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed);
    }
  }

  return 0;
}

function readOptionalNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);

    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed);
    }
  }

  return null;
}

function readOptionalComment(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.trim().length > 0 ? value : null;
  }

  return readText(value);
}

function toJsSourceDraft(source: Record<string, unknown>): JsSourceImportDraft {
  const url = readText(source.bookSourceUrl) ?? '';
  const name = readText(source.bookSourceName) ?? '';
  const groups = readGroups(source.bookSourceGroup);

  if (!url) {
    throw new AppError('VALIDATION_FAILED', 'JS源 config.bookSourceUrl 不能为空');
  }

  return {
    name: name || url,
    url,
    groupName: groups[0] ?? null,
    groups,
    enabled: readBoolean(source.enabled, true),
    enabledSearch: readBoolean(source.enabledSearch, true),
    enabledExplore: readBoolean(source.enabledExplore, true),
    weight: readInteger(source.customOrder ?? source.weight),
    lastUpdateTime: normalizeLastUpdateTimeMs(readOptionalNumber(source.lastUpdateTime)),
    respondTime: normalizeRespondTime(readOptionalNumber(source.respondTime)),
    bookSourceComment: readOptionalComment(source.bookSourceComment),
    rawConfig: JSON.stringify(source),
  };
}

/**
 * 执行 mainJs 顶层代码读取 config，归一为书源配置对象并写入时间戳。
 * 不访问数据库，可单独用于预览导入结果。
 */
export async function extractJsSourceText(
  text: string,
  options: { stamp?: number; signal?: AbortSignal } = {},
): Promise<ExtractedJsSource & { text: string }> {
  const script = validateJsSourceText(text);
  const stamp = options.stamp ?? Date.now();
  const scopeUrl = `__js_source_import__:${stamp}:${importScopeSeq}`;
  importScopeSeq += 1;

  let value: unknown;

  try {
    const result = await runLegadoScript({
      input: {
        lib: '',
        code: buildJsSourceConfigScript(script),
        values: { baseUrl: '' },
        sourceName: '',
        sourceUrl: scopeUrl,
        loginUi: '',
      },
      state: createEmptySessionState(),
      send: rejectImportHttpRequest,
      runWebView: async () => {
        throw new AppError('VALIDATION_FAILED', 'JS源导入阶段不执行网页加载');
      },
      enabledCookieJar: false,
      // 解释器只在宿主桥接调用与重放轮次边界检查超时/取消，无法中断纯同步死循环；
      // 明显的恒真无出口死循环已在 validateJsSourceText 导入前拦截
      timeoutMs: IMPORT_SCRIPT_TIMEOUT_MS,
      signal: options.signal,
      // 导入执行使用真实时间，避免 Date.now() 被冻结后时间条件循环永远无法退出
      deterministic: false,
    });
    value = result.value;
  } catch (error) {
    if (
      error instanceof AppError &&
      (error.code === 'CANCELLED' || error.code === 'SCRIPT_TIMEOUT')
    ) {
      throw error;
    }

    throw new AppError('VALIDATION_FAILED', `JS源脚本执行失败：${getErrorMessage(error)}`);
  } finally {
    resetSourceScriptScope(scopeUrl);
  }

  const extracted = buildJsSourceConfigRecord(value, script, stamp);

  return { ...extracted, text: script };
}

/** 解析 JS 单文件书源文本为导入草稿（不写库） */
export async function parseJsSourceText(
  text: string,
  options: { stamp?: number } = {},
): Promise<JsSourceImportDraft> {
  const extracted = await extractJsSourceText(text, options);
  return toJsSourceDraft(extracted.source);
}

/**
 * 导入 JS 单文件书源。
 *
 * 按书源地址去重；已存在的书源默认保留本地 enabled/enabledSearch/enabledExplore、
 * 分组与权重（对齐 JsSourceUpsert.preserveUserState）。
 */
export async function importJsSourceText(
  text: string,
  options: JsSourceImportOptions = {},
  extra: { signal?: AbortSignal } = {},
): Promise<JsSourceImportResult> {
  return enqueueBookSourceWrite(async () => {
    if (extra.signal?.aborted) {
      throw new AppError('CANCELLED', '请求已取消');
    }

    const extracted = await extractJsSourceText(text, { signal: extra.signal });
    const draft = toJsSourceDraft(extracted.source);
    const preserveEnabled = options.preserveEnabled !== false;
    const preserveGroup = options.preserveGroup !== false;
    const preserveWeight = options.preserveWeight !== false;

    try {
      const db = await getDatabase();
      const now = Date.now();
      let imported = 0;
      let updated = 0;
      let groupsCreated = 0;

      await db.withExclusiveTransactionAsync(async (tx) => {
        const repositories = createRepositories(tx);
        const groupIds = new Map<string, string>();
        const existingGroups = await repositories.sources.listGroups();
        const existing = await repositories.sources.getByUrl(draft.url);

        existingGroups.forEach((group) => {
          groupIds.set(group.name, group.id);
        });

        let groupId: string | null = null;
        const keepsLocalGroup = Boolean(preserveGroup && existing);

        if (draft.groupName && !keepsLocalGroup) {
          groupId = groupIds.get(draft.groupName) ?? null;

          if (!groupId) {
            groupId = createId('sourcegroup');
            const sortOrder = existingGroups.length + 1;

            await repositories.sources.saveGroup({
              id: groupId,
              name: draft.groupName,
              sortOrder,
              createdAt: now,
              updatedAt: now,
            });

            groupIds.set(draft.groupName, groupId);
            groupsCreated += 1;
          }
        }

        if (existing) {
          const next: BookSource = {
            ...existing,
            name: draft.name,
            groupId: preserveGroup ? existing.groupId : groupId,
            enabled: preserveEnabled ? existing.enabled : draft.enabled,
            enabledSearch: preserveEnabled ? existing.enabledSearch : draft.enabledSearch,
            enabledExplore: preserveEnabled ? existing.enabledExplore : draft.enabledExplore,
            weight: preserveWeight ? existing.weight : draft.weight,
            lastUpdateTime: draft.lastUpdateTime ?? existing.lastUpdateTime ?? null,
            bookSourceComment: draft.bookSourceComment ?? existing.bookSourceComment ?? null,
            rawConfig: draft.rawConfig,
            updatedAt: now,
          };

          await repositories.sources.save(next);
          updated += 1;
          return;
        }

        const next: BookSource = {
          id: createId('source'),
          name: draft.name,
          url: draft.url,
          groupId,
          enabled: draft.enabled,
          enabledSearch: draft.enabledSearch,
          enabledExplore: draft.enabledExplore,
          weight: draft.weight,
          lastUpdateTime: draft.lastUpdateTime,
          respondTime: draft.respondTime,
          bookSourceComment: draft.bookSourceComment,
          rawConfig: draft.rawConfig,
          lastError: null,
          lastErrorAt: null,
          createdAt: now,
          updatedAt: now,
        };

        await repositories.sources.save(next);
        imported += 1;
      });

      return { imported, updated, skipped: 0, groupsCreated };
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '导入书源失败');
    }
  });
}

/** 导出给其他调用方判断 config 字段是否完整的工具类型守卫（保留扩展点） */
export function isJsSourceRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value);
}
