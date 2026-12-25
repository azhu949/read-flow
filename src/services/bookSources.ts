import { maskSensitiveResponse, maskSensitiveUrl } from '@/engine/legado-js/transport';
import { requestText } from '@/engine/network/client';
import {
  createRepositories,
  getDatabase,
  type BookSourceOption,
  type BookSourceQuery,
  type BookSourceSortDirection,
  type BookSourceSortKey,
  type Repositories,
} from '@/database';
import type { BookSource, BookSourceGroup } from '@/domain';
import { migrateLegadoSourceConfig } from '@/engine/source/legadoLegacy';
import { isJsSourceText, parseLegadoSources } from '@/features/sources/legado/importer';
import { enqueueBookSourceWrite } from '@/services/bookSourceWriteQueue';
import { importJsSourceText } from '@/services/jsSourceImport';
import {
  clearSourceHealth,
  readSourceHealth,
  SOURCE_HEALTH_AUTO_DISABLE_THRESHOLD,
  updateSourceHealth,
} from '@/services/sourceHealth';
import { AppError, toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';
import { normalizeRespondTime } from '@/utils/timestamp';

/** 书源选择列表的轻量投影类型，页面从服务层引用，避免直接依赖数据库层 */
export type { BookSourceOption, BookSourceSortDirection, BookSourceSortKey };

/**
 * 书源数据服务。
 *
 * 页面只调用这里，负责列表统计、Legado 导入、分组创建与开关更新。
 */

async function withRepositories<T>(task: (repositories: Repositories) => Promise<T>): Promise<T> {
  const db = await getDatabase();
  return task(createRepositories(db));
}

export interface SourcesData {
  sources: BookSource[];
  groups: BookSourceGroup[];
  /** 书源总数，不受搜索与分组筛选影响 */
  total: number;
  enabledCount: number;
}

export async function loadSources(query: BookSourceQuery = {}): Promise<SourcesData> {
  try {
    return await withRepositories(async (repositories) => {
      const [sources, groups, total, enabledCount] = await Promise.all([
        repositories.sources.list(query),
        repositories.sources.listGroups(),
        repositories.sources.count(),
        repositories.sources.countEnabled(),
      ]);

      return { sources, groups, total, enabledCount };
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书源失败');
  }
}

/**
 * 读取书源选择列表。
 *
 * 只取 id / name / url / enabled，不把 raw_config 规则全文读进内存，
 * 供批量测源这类需要一次展示全部书源的页面使用。
 */
export async function loadSourceOptions(query: BookSourceQuery = {}): Promise<BookSourceOption[]> {
  try {
    return await withRepositories((repositories) => repositories.sources.listOptions(query));
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书源失败');
  }
}

export interface BookSourceDetail {
  source: BookSource;
  groupName: string | null;
}

export async function loadBookSource(id: string): Promise<BookSourceDetail> {
  try {
    return await withRepositories(async (repositories) => {
      const source = await repositories.sources.getById(id);

      if (!source) {
        throw new AppError('NOT_FOUND', '书源不存在或已被删除');
      }

      const groupName = source.groupId
        ? ((await repositories.sources.listGroups()).find((group) => group.id === source.groupId)
            ?.name ?? null)
        : null;

      return { source, groupName };
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书源详情失败');
  }
}

export interface SourceImportResult {
  imported: number;
  updated: number;
  skipped: number;
  groupsCreated: number;
}

export interface SourceImportOptions {
  /**
   * 保留本地启停状态。
   *
   * 订阅更新只应该刷新远程规则，用户手动关掉的书源不该被远程配置重新打开。
   */
  preserveEnabled?: boolean;
  /**
   * 保留本地分组。
   *
   * 订阅更新只刷新远程规则，用户手工归类的分组不该被远程分组覆盖，也不该在
   * 远程未声明分组时被清空。
   */
  preserveGroup?: boolean;
  /**
   * 保留本地排序权重。
   *
   * 订阅刷新与重复导入只更新规则内容，用户在排序页手动调整的权重不该被远程
   * customOrder 覆盖；新增书源仍使用远程权重。
   */
  preserveWeight?: boolean;
}

/**
 * 用户主动导入书源时的统一选项。
 *
 * 与导入页的承诺一致：已存在相同地址的书源只更新规则内容，
 * 本地 id、手动启停状态、手工分组与排序权重保持不变。新增入口也应复用它，避免再次分叉。
 */
export const PRESERVE_LOCAL_SOURCE_STATE: SourceImportOptions = {
  preserveEnabled: true,
  preserveGroup: true,
  preserveWeight: true,
};

/**
 * 导入 Legado 书源 JSON。
 *
 * 按书源地址去重：已存在的书源更新字段并保留本地 id 与创建时间，
 * 不存在的书源新增；分组按名称复用，缺失时自动创建。
 */
export async function importLegadoSources(
  text: string,
  options: SourceImportOptions = {},
): Promise<SourceImportResult> {
  return importLegadoSourcesText(text, options, true);
}

async function importLegadoSourcesText(
  text: string,
  options: SourceImportOptions,
  enforceTextSizeLimit: boolean,
  signal?: AbortSignal,
): Promise<SourceImportResult> {
  // JS 单文件书源：交给 JS 源导入服务执行 mainJs 读取 config 并归一保存
  if (isJsSourceText(text)) {
    return importJsSourceText(text, options, { signal });
  }

  return enqueueBookSourceWrite(async () => {
    if (signal?.aborted) {
      throw new AppError('CANCELLED', '请求已取消');
    }

    return importLegadoSourcesTextUnsafe(text, options, enforceTextSizeLimit);
  });
}

async function importLegadoSourcesTextUnsafe(
  text: string,
  options: SourceImportOptions,
  enforceTextSizeLimit: boolean,
): Promise<SourceImportResult> {
  if (enforceTextSizeLimit && isSourceTextTooLarge(text)) {
    throw new AppError(
      'VALIDATION_FAILED',
      `书源文本超过 ${SOURCE_FILE_MAX_BYTES / 1024 / 1024}MB，请改用「从地址导入」`,
    );
  }

  const { drafts, skipped } = parseLegadoSources(text);

  if (drafts.length === 0) {
    throw new AppError('VALIDATION_FAILED', '没有找到可导入的书源，请检查文件内容');
  }

  try {
    const db = await getDatabase();
    const now = Date.now();
    let imported = 0;
    let updated = 0;
    let groupsCreated = 0;

    await db.withExclusiveTransactionAsync(async (tx) => {
      const repositories = createRepositories(tx);
      const groupIds = new Map<string, string>();
      const sourceByUrl = new Map<string, BookSource>();
      const existingGroups = await repositories.sources.listGroups();
      const existingSources = await repositories.sources.list({ limit: 5000 });

      existingGroups.forEach((group) => {
        groupIds.set(group.name, group.id);
      });

      existingSources.forEach((source) => {
        sourceByUrl.set(source.url, source);
      });

      let nextSortOrder = existingGroups.length;

      for (const draft of drafts) {
        const existing = sourceByUrl.get(draft.url);
        // 保留本地分组时，已存在的书源不再按远程分组名新建分组，避免留下空分组
        const keepsLocalGroup = Boolean(options.preserveGroup && existing);
        let groupId: string | null = null;

        if (draft.groupName && !keepsLocalGroup) {
          groupId = groupIds.get(draft.groupName) ?? null;

          if (!groupId) {
            groupId = createId('sourcegroup');
            nextSortOrder += 1;

            await repositories.sources.saveGroup({
              id: groupId,
              name: draft.groupName,
              sortOrder: nextSortOrder,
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
            groupId: options.preserveGroup ? existing.groupId : groupId,
            enabled: options.preserveEnabled ? existing.enabled : draft.enabled,
            enabledSearch: options.preserveEnabled ? existing.enabledSearch : draft.enabledSearch,
            enabledExplore: options.preserveEnabled
              ? existing.enabledExplore
              : draft.enabledExplore,
            weight: options.preserveWeight ? existing.weight : draft.weight,
            // 元数据字段随导入刷新；respondTime 是本地测源结果，重复导入保留本地值
            lastUpdateTime: draft.lastUpdateTime ?? existing.lastUpdateTime ?? null,
            bookSourceComment: draft.bookSourceComment ?? existing.bookSourceComment ?? null,
            rawConfig: draft.rawConfig,
            updatedAt: now,
          };

          await repositories.sources.save(next);
          sourceByUrl.set(draft.url, next);
          updated += 1;
        } else {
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
          sourceByUrl.set(draft.url, next);
          imported += 1;
        }
      }
    });

    return { imported, updated, skipped, groupsCreated };
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '导入书源失败');
  }
}

export interface SourceFlagsPatch {
  enabled?: boolean;
  enabledSearch?: boolean;
  enabledExplore?: boolean;
}

/** 更新书源的启用、搜索、发现开关 */
export async function updateSourceFlags(id: string, patch: SourceFlagsPatch): Promise<BookSource> {
  return enqueueBookSourceWrite(async () => {
    try {
      return await withRepositories(async (repositories) => {
        const source = await repositories.sources.getById(id);

        if (!source) {
          throw new AppError('NOT_FOUND', '书源不存在或已被删除');
        }

        const next: BookSource = { ...source, ...patch, updatedAt: Date.now() };
        await repositories.sources.save(next);

        // 手动重新启用书源时重置失败计数与自动停用标记
        if (patch.enabled === true) {
          await clearSourceHealth(repositories.settings, [id]);
        }

        return next;
      });
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '更新书源失败');
    }
  });
}

export async function loadSourceGroups(): Promise<BookSourceGroup[]> {
  try {
    return await withRepositories((repositories) => repositories.sources.listGroups());
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书源分组失败');
  }
}

export interface BookSourceUpdateInput {
  name: string;
  url: string;
  groupId: string | null;
  weight: number;
}

/** 合并原始配置中的对应字段，避免导出时仍是旧名称、旧地址与旧分组 */
function mergeRawConfig(rawConfig: string, updates: Record<string, unknown>): string {
  try {
    const parsed: unknown = JSON.parse(rawConfig);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return JSON.stringify({
        ...migrateLegadoSourceConfig(parsed as Record<string, unknown>),
        ...updates,
      });
    }
  } catch {
    // 原始配置不是合法 JSON 时保持原样，导出会以数据库字段覆盖
  }

  return rawConfig;
}

export async function updateBookSource(
  id: string,
  input: BookSourceUpdateInput,
): Promise<BookSource> {
  const name = input.name.trim();
  const url = input.url.trim();

  if (!name) {
    throw new AppError('VALIDATION_FAILED', '书源名称不能为空');
  }

  if (!url) {
    throw new AppError('VALIDATION_FAILED', '书源地址不能为空');
  }

  return enqueueBookSourceWrite(async () => {
    try {
      return await withRepositories(async (repositories) => {
        const source = await repositories.sources.getById(id);

        if (!source) {
          throw new AppError('NOT_FOUND', '书源不存在或已被删除');
        }

        const duplicate = await repositories.sources.getByUrl(url);

        if (duplicate && duplicate.id !== id) {
          throw new AppError('VALIDATION_FAILED', '已存在相同地址的书源');
        }

        const groups = await repositories.sources.listGroups();
        const groupName = input.groupId
          ? (groups.find((group) => group.id === input.groupId)?.name ?? '')
          : '';

        const rawUpdates: Record<string, unknown> = {
          bookSourceName: name,
          bookSourceUrl: url,
          customOrder: input.weight,
        };

        // 只有分组真正变化时才覆盖原始分组字段，避免把多分组压缩成单一分组
        if (source.groupId !== input.groupId) {
          rawUpdates.bookSourceGroup = groupName;
        }

        const next: BookSource = {
          ...source,
          name,
          url,
          groupId: input.groupId,
          weight: input.weight,
          rawConfig: mergeRawConfig(source.rawConfig, rawUpdates),
          updatedAt: Date.now(),
        };

        await repositories.sources.save(next);

        return next;
      });
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '更新书源失败');
    }
  });
}

export interface LegadoExportResult {
  json: string;
  count: number;
}

/** 以原始配置为基底，用本地字段覆盖可编辑项，构建单个 Legado 书源对象 */
function buildLegadoSourceItem(
  source: BookSource,
  groupName: string | null,
): Record<string, unknown> {
  let base: Record<string, unknown> = {};

  try {
    const parsed: unknown = JSON.parse(source.rawConfig);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      base = migrateLegadoSourceConfig(parsed as Record<string, unknown>);
    }
  } catch {
    base = {};
  }

  return {
    ...base,
    bookSourceName: source.name,
    bookSourceUrl: source.url,
    bookSourceGroup: groupName ?? '',
    enabled: source.enabled,
    enabledSearch: source.enabledSearch,
    enabledExplore: source.enabledExplore,
    customOrder: source.weight,
    // 重复导入会整体替换 raw_config 但保留数据库列，导出以列为准避免丢注释与更新时间
    ...(source.lastUpdateTime !== null && source.lastUpdateTime !== undefined
      ? { lastUpdateTime: source.lastUpdateTime }
      : {}),
    ...(source.bookSourceComment !== null && source.bookSourceComment !== undefined
      ? { bookSourceComment: source.bookSourceComment }
      : {}),
  };
}

/** 构建单本书源的 Legado JSON：默认格式化输出，二维码等紧凑场景可关闭缩进 */
export function buildLegadoSourceJson(
  source: BookSource,
  groupName: string | null,
  pretty = true,
): string {
  const item = buildLegadoSourceItem(source, groupName);

  return pretty ? JSON.stringify(item, null, 2) : JSON.stringify(item);
}

/** 构建 Legado 书源数组：以原始配置为基底，用本地字段覆盖可编辑项 */
export async function buildLegadoExport(): Promise<LegadoExportResult> {
  const data = await loadSources({ limit: 10000 });
  const groupNames = new Map<string, string>();

  data.groups.forEach((group) => {
    groupNames.set(group.id, group.name);
  });

  const items = data.sources.map((source) =>
    buildLegadoSourceItem(source, source.groupId ? (groupNames.get(source.groupId) ?? null) : null),
  );

  return { json: JSON.stringify(items, null, 2), count: items.length };
}

export async function createSourceGroup(name: string): Promise<BookSourceGroup> {
  const trimmed = name.trim();

  if (!trimmed) {
    throw new AppError('VALIDATION_FAILED', '分组名称不能为空');
  }

  return enqueueBookSourceWrite(async () => {
    try {
      return await withRepositories(async (repositories) => {
        const duplicate = await repositories.sources.getGroupByName(trimmed);

        if (duplicate) {
          throw new AppError('VALIDATION_FAILED', '已存在同名分组');
        }

        const groups = await repositories.sources.listGroups();
        const now = Date.now();
        const group: BookSourceGroup = {
          id: createId('sourcegroup'),
          name: trimmed,
          sortOrder: groups.length,
          createdAt: now,
          updatedAt: now,
        };

        await repositories.sources.saveGroup(group);

        return group;
      });
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '新建分组失败');
    }
  });
}

export async function renameSourceGroup(id: string, name: string): Promise<BookSourceGroup> {
  const trimmed = name.trim();

  if (!trimmed) {
    throw new AppError('VALIDATION_FAILED', '分组名称不能为空');
  }

  return enqueueBookSourceWrite(async () => {
    try {
      return await withRepositories(async (repositories) => {
        const groups = await repositories.sources.listGroups();
        const group = groups.find((item) => item.id === id);

        if (!group) {
          throw new AppError('NOT_FOUND', '分组不存在');
        }

        if (groups.some((item) => item.id !== id && item.name === trimmed)) {
          throw new AppError('VALIDATION_FAILED', '已存在同名分组');
        }

        const next: BookSourceGroup = { ...group, name: trimmed, updatedAt: Date.now() };
        await repositories.sources.saveGroup(next);

        return next;
      });
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '重命名分组失败');
    }
  });
}

/** 删除分组，分组下的书源移动到未分组，书源本身保留 */
export async function deleteSourceGroup(id: string): Promise<void> {
  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();
      const now = Date.now();

      await db.withExclusiveTransactionAsync(async (tx) => {
        await tx.runAsync(
          'UPDATE book_sources SET group_id = NULL, updated_at = ? WHERE group_id = ?',
          [now, id],
        );
        await tx.runAsync('DELETE FROM book_source_groups WHERE id = ?', [id]);
      });
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '删除分组失败');
    }
  });
}

const BATCH_SIZE = 500;

function toPlaceholders(count: number): string {
  return new Array(count).fill('?').join(', ');
}

/** 分批执行，避免单条 SQL 的参数数量超过 SQLite 上限 */
async function forEachChunk<T>(items: T[], task: (chunk: T[]) => Promise<void>): Promise<void> {
  for (let index = 0; index < items.length; index += BATCH_SIZE) {
    await task(items.slice(index, index + BATCH_SIZE));
  }
}

export async function setSourcesEnabled(ids: string[], enabled: boolean): Promise<void> {
  if (ids.length === 0) {
    return;
  }

  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();
      const now = Date.now();

      await db.withExclusiveTransactionAsync(async (tx) => {
        const repositories = createRepositories(tx);

        await forEachChunk(ids, async (chunk) => {
          await tx.runAsync(
            `UPDATE book_sources SET enabled = ?, updated_at = ? WHERE id IN (${toPlaceholders(chunk.length)})`,
            [enabled ? 1 : 0, now, ...chunk],
          );
        });

        // 批量重新启用时同样重置失败计数与自动停用标记
        if (enabled) {
          await clearSourceHealth(repositories.settings, ids);
        }
      });
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '批量更新书源失败');
    }
  });
}

export async function moveSourcesToGroup(ids: string[], groupId: string | null): Promise<void> {
  if (ids.length === 0) {
    return;
  }

  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();
      const now = Date.now();

      await db.withExclusiveTransactionAsync(async (tx) => {
        await forEachChunk(ids, async (chunk) => {
          await tx.runAsync(
            `UPDATE book_sources SET group_id = ?, updated_at = ? WHERE id IN (${toPlaceholders(chunk.length)})`,
            [groupId, now, ...chunk],
          );
        });
      });
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '移动书源分组失败');
    }
  });
}

export async function deleteSources(ids: string[]): Promise<void> {
  if (ids.length === 0) {
    return;
  }

  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();
      const now = Date.now();

      await db.withExclusiveTransactionAsync(async (tx) => {
        const repositories = createRepositories(tx);

        await forEachChunk(ids, async (chunk) => {
          const placeholders = toPlaceholders(chunk.length);

          // 解除书籍与书源的关联，避免留下悬空 source_id
          await tx.runAsync(
            `UPDATE books SET source_id = NULL, updated_at = ? WHERE source_id IN (${placeholders})`,
            [now, ...chunk],
          );
          await tx.runAsync(`DELETE FROM book_sources WHERE id IN (${placeholders})`, chunk);
        });

        await clearSourceHealth(repositories.settings, ids);
      });
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '删除书源失败');
    }
  });
}

export interface SourceOrderData {
  sources: BookSource[];
  groups: BookSourceGroup[];
}

/**
 * 读取用于手动排序的书源列表。
 *
 * 列表按 weight 倒序展示，但导入的书源 weight 通常全为 0，
 * 这种情况下先按当前顺序写入严格递减的连续权重，后续交换才有意义。
 */
export async function loadSourceOrder(): Promise<SourceOrderData> {
  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();
      const repositories = createRepositories(db);
      const [sources, groups] = await Promise.all([
        repositories.sources.list({ limit: 10000 }),
        repositories.sources.listGroups(),
      ]);

      const ordered = sources.every((source, index) => {
        const previous = sources[index - 1];
        return index === 0 || (previous !== undefined && previous.weight > source.weight);
      });

      if (ordered) {
        return { sources, groups };
      }

      const total = sources.length;

      await db.withExclusiveTransactionAsync(async (tx) => {
        for (let index = 0; index < sources.length; index += 1) {
          const source = sources[index];

          if (!source) {
            continue;
          }

          await tx.runAsync('UPDATE book_sources SET weight = ? WHERE id = ?', [
            total - index,
            source.id,
          ]);
        }
      });

      return {
        sources: sources.map((source, index) => ({ ...source, weight: total - index })),
        groups,
      };
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书源排序失败');
    }
  });
}

/** 批量写入书源权重，用于手动排序 */
export async function updateSourceWeights(
  entries: readonly { id: string; weight: number }[],
): Promise<void> {
  if (entries.length === 0) {
    return;
  }

  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();

      await db.withExclusiveTransactionAsync(async (tx) => {
        for (const entry of entries) {
          await tx.runAsync('UPDATE book_sources SET weight = ? WHERE id = ?', [
            entry.weight,
            entry.id,
          ]);
        }
      });
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '保存书源排序失败');
    }
  });
}

export interface RecordSourceErrorOptions {
  /** 是否允许连续失败达到阈值时自动停用书源，默认允许 */
  autoDisable?: boolean;
}

/**
 * 记录书源最近一次解析错误，成功时传 null 清空。
 *
 * 失败会在 app_settings（`source.health`）累计连续失败次数；书源启用中、允许自动停用且达到
 * SOURCE_HEALTH_AUTO_DISABLE_THRESHOLD 次时自动关闭 enabled 并保留错误信息，但故意不修改 group_id，
 * 不创建、重命名或移动用户自建的「失效」分组。成功一次清空最近错误并把连续失败次数归零，
 * 自动停用标记保留到用户手动重新启用。
 */
export async function recordSourceError(
  sourceId: string,
  message: string | null,
  options: RecordSourceErrorOptions = {},
): Promise<void> {
  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();
      const now = Date.now();

      await db.withExclusiveTransactionAsync(async (tx) => {
        const repositories = createRepositories(tx);
        const source = await repositories.sources.getById(sourceId);

        if (!source) {
          return;
        }

        if (!message) {
          await tx.runAsync(
            'UPDATE book_sources SET last_error = NULL, last_error_at = NULL, updated_at = ? WHERE id = ?',
            [now, sourceId],
          );
          await updateSourceHealth(repositories.settings, sourceId, (previous) =>
            previous ? { ...previous, consecutiveFailures: 0 } : null,
          );
          return;
        }

        const safeMessage = sanitizeSourceErrorMessage(message);
        const health = await readSourceHealth(repositories.settings);
        const previous = health[sourceId];
        const consecutiveFailures = (previous?.consecutiveFailures ?? 0) + 1;
        const shouldAutoDisable =
          options.autoDisable !== false &&
          source.enabled &&
          consecutiveFailures >= SOURCE_HEALTH_AUTO_DISABLE_THRESHOLD;

        await tx.runAsync(
          shouldAutoDisable
            ? 'UPDATE book_sources SET last_error = ?, last_error_at = ?, enabled = 0, updated_at = ? WHERE id = ?'
            : 'UPDATE book_sources SET last_error = ?, last_error_at = ?, updated_at = ? WHERE id = ?',
          [safeMessage, now, now, sourceId],
        );

        await updateSourceHealth(repositories.settings, sourceId, () => ({
          consecutiveFailures,
          lastFailureAt: now,
          autoDisabled: previous?.autoDisabled === true || shouldAutoDisable,
        }));
      });
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '更新书源错误状态失败');
    }
  });
}

/**
 * 记录书源最近一次测源/调试搜索阶段成功且有结果的耗时（毫秒）。
 *
 * 口径统一为搜索阶段（含书源加载/运行时初始化与结果解析），不含详情、目录与正文；
 * 搜索阶段无结果或抛错时不写入、也不更新已有值；
 * 只写 respond_time，不参与 weight 排序，也不改动 last_error / last_error_at 与 rawConfig；
 * 写入点：testSourceSearch 与 sourceDebug / debugJsSourceRuntime 搜索阶段解析到结果后。
 */
export async function recordSourceRespondTime(
  sourceId: string,
  respondTimeMs: number,
): Promise<void> {
  const value = normalizeRespondTime(respondTimeMs);

  if (value === null) {
    return;
  }

  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();
      await db.runAsync('UPDATE book_sources SET respond_time = ?, updated_at = ? WHERE id = ?', [
        value,
        Date.now(),
        sourceId,
      ]);
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '更新书源响应时间失败');
    }
  });
}

/** 错误注释段前缀，对齐 Legado BookSource.addErrorComment */
const SOURCE_ERROR_COMMENT_PREFIX = '// Error: ';

/** 单条错误注释的最大长度，避免响应文本或堆栈把注释撑得过大 */
const SOURCE_ERROR_COMMENT_MAX_LENGTH = 500;

/** 书源注释总长度上限：手写注释与错误段合计不超过该值 */
const SOURCE_COMMENT_MAX_LENGTH = 2000;

/** 错误消息入库前脱敏：URL 查询参数与常见敏感键值统一替换为 *** */
function sanitizeSourceErrorMessage(message: string): string {
  const maskedUrls = message.replace(/https?:\/\/[^\s"'<>]+/gi, (url) => maskSensitiveUrl(url));

  return maskSensitiveResponse(maskedUrls);
}

/** 从 raw_config 读取书源注释；列为空（未回填）时作为手写注释来源，避免首次测源失败改写丢注释 */
function readRawConfigComment(rawConfig: string): string | null {
  try {
    const parsed: unknown = JSON.parse(rawConfig);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const comment = (parsed as Record<string, unknown>).bookSourceComment;

      if (typeof comment === 'string' && comment.trim().length > 0) {
        return comment;
      }
    }
  } catch {
    // 原始配置不是合法 JSON 时按无注释处理
  }

  return null;
}

/** 归一错误消息：压缩换行与连续空白并截断，空消息返回空串 */
export function normalizeSourceErrorCommentMessage(message: string): string {
  return message.replace(/\s+/g, ' ').trim().slice(0, SOURCE_ERROR_COMMENT_MAX_LENGTH);
}

/**
 * 写入最新一段 `// Error: ...`，对齐 Legado BookSource.addErrorComment 的追加语义：
 * 旧注释为空时只保留错误段，否则错误段在前、旧注释在后，段之间空行分隔；空消息不修改注释。
 *
 * 为避免反复失败时无限累积，写入前先移除既有 `// Error: ` 段（同一消息天然去重），
 * 手写注释原样保留；整段注释超过总上限时优先保留手写注释并截断错误段，
 * 手写注释自身已超过总上限时原样返回，不截断用户原文。
 */
export function appendSourceErrorComment(
  comment: string | null | undefined,
  message: string,
): string | null {
  const text = normalizeSourceErrorCommentMessage(message);

  if (!text) {
    return comment ?? null;
  }

  const manual = removeErrorCommentSegments(comment) ?? '';

  // 手写注释自身已超过总上限：原样返回，不改写用户原文也不写入错误段
  if (manual.length > SOURCE_COMMENT_MAX_LENGTH) {
    return comment ?? null;
  }

  const errorSegment = `${SOURCE_ERROR_COMMENT_PREFIX}${text}`;
  const separator = manual.length > 0 ? '\n\n' : '';
  const budget = SOURCE_COMMENT_MAX_LENGTH - manual.length - separator.length;

  // 余量放不下错误段前缀：保留手写注释原样，错误段不写入
  if (budget <= SOURCE_ERROR_COMMENT_PREFIX.length) {
    return manual.length > 0 ? manual : (comment ?? null);
  }

  const clippedError = errorSegment.slice(0, budget).trimEnd();
  const next = manual.length > 0 ? `${clippedError}${separator}${manual}` : clippedError;

  return next.length > 0 ? next : null;
}

/**
 * 移除注释中所有以 `// Error: ` 开头的段（按空行拆分后过滤再拼回），
 * 用户手写的注释原样保留；过滤后为空返回 null。
 */
export function removeErrorCommentSegments(comment: string | null | undefined): string | null {
  if (!comment) {
    return null;
  }

  const rest = comment
    .split('\n\n')
    .filter((segment) => !segment.trimStart().startsWith(SOURCE_ERROR_COMMENT_PREFIX))
    .join('\n\n')
    .trim();

  return rest.length > 0 ? rest : null;
}

/** 把注释同步进 raw_config 的 bookSourceComment 键；无注释时删除该键，导出不会残留旧错误 */
function syncRawConfigComment(rawConfig: string, comment: string | null): string {
  try {
    const parsed: unknown = JSON.parse(rawConfig);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const next: Record<string, unknown> = {
        ...migrateLegadoSourceConfig(parsed as Record<string, unknown>),
      };

      if (comment) {
        next.bookSourceComment = comment;
      } else {
        delete next.bookSourceComment;
      }

      return JSON.stringify(next);
    }
  } catch {
    // 原始配置不是合法 JSON 时保持原样，数据库注释列仍生效
  }

  return rawConfig;
}

/**
 * 写回书源错误注释：在注释前追加 `// Error: ...` 段，并同步 raw_config 的 bookSourceComment。
 *
 * 不改动 last_error / last_error_at、weight 与分组；空消息直接忽略。
 */
export async function addSourceErrorComment(sourceId: string, message: string): Promise<void> {
  const safeMessage = sanitizeSourceErrorMessage(message);

  if (!normalizeSourceErrorCommentMessage(safeMessage)) {
    return;
  }

  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();

      await db.withExclusiveTransactionAsync(async (tx) => {
        const repositories = createRepositories(tx);
        const source = await repositories.sources.getById(sourceId);

        if (!source) {
          return;
        }

        const manualComment = source.bookSourceComment ?? readRawConfigComment(source.rawConfig);
        const nextComment = appendSourceErrorComment(manualComment, safeMessage);

        if (!nextComment || nextComment === (source.bookSourceComment ?? null)) {
          return;
        }

        const rawConfig = syncRawConfigComment(source.rawConfig, nextComment);

        await tx.runAsync(
          'UPDATE book_sources SET book_source_comment = ?, raw_config = ?, updated_at = ? WHERE id = ?',
          [nextComment, rawConfig, Date.now(), sourceId],
        );
      });
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '写回书源错误注释失败');
    }
  });
}

/**
 * 清除书源错误注释：只移除 `// Error: ` 开头的段，用户手写注释保留，并同步 raw_config。
 * 注释里没有错误段时不写库，避免无意义刷新 updated_at。
 */
export async function removeSourceErrorComment(sourceId: string): Promise<void> {
  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();

      await db.withExclusiveTransactionAsync(async (tx) => {
        const repositories = createRepositories(tx);
        const source = await repositories.sources.getById(sourceId);

        if (!source) {
          return;
        }

        const existing = source.bookSourceComment ?? null;
        const nextComment = removeErrorCommentSegments(existing);

        if (nextComment === existing) {
          return;
        }

        const rawConfig = syncRawConfigComment(source.rawConfig, nextComment);

        await tx.runAsync(
          'UPDATE book_sources SET book_source_comment = ?, raw_config = ?, updated_at = ? WHERE id = ?',
          [nextComment, rawConfig, Date.now(), sourceId],
        );
      });
    } catch (error) {
      throw toAppError(error, 'DATABASE_QUERY_FAILED', '清除书源错误注释失败');
    }
  });
}

/** 远程书源文件大小上限：规则集合通常 1~4MB，超过直接拒绝 */
export const SOURCE_FILE_MAX_BYTES = 8 * 1024 * 1024;

/** 书源地址长度上限，与订阅记录保存地址的长度保持一致 */
const SOURCE_IMPORT_URL_MAX_LENGTH = 2000;

/** 按 UTF-8 估算文本字节数，用于和下载链路的 8MB 上限对齐 */
function utf8ByteLength(text: string): number {
  let bytes = 0;

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);

    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // 代理对共 4 字节，跳过紧随的低位代理
      bytes += 4;
      index += 1;
    } else {
      bytes += 3;
    }
  }

  return bytes;
}

/**
 * 书源文本是否超过大小上限。
 *
 * 粘贴与剪贴板链路没有下载时的 maxBytes 保护，几 MB 的合集塞进受控输入框再同步
 * JSON.parse，在 Android 上容易卡住主线程；入口据此提前拦下并引导改用地址导入。
 */
export function isSourceTextTooLarge(text: string): boolean {
  return utf8ByteLength(text) > SOURCE_FILE_MAX_BYTES;
}

/**
 * 是否为明文 http 的远程书源地址。
 *
 * 下载的书源规则可能含 @js / jsLib，会在本地脚本引擎里执行并可能带着 Cookie 发请求，
 * 明文 http 下整份规则都可能被中间人替换，导入、扫码与订阅入口需要用户显式确认。
 */
export function isInsecureSourceUrl(url: string): boolean {
  return /^http:\/\//i.test(url.trim());
}

/** 校验并返回可下载的书源地址 */
export function readSourceImportUrl(url: string): string {
  const target = url.trim();

  if (target.length > SOURCE_IMPORT_URL_MAX_LENGTH) {
    throw new AppError(
      'VALIDATION_FAILED',
      `地址过长（最多 ${SOURCE_IMPORT_URL_MAX_LENGTH} 个字符）`,
    );
  }

  if (!/^https?:\/\//i.test(target)) {
    throw new AppError('VALIDATION_FAILED', '请填写 http 或 https 地址');
  }

  return target;
}

/** 下载远程书源 JSON 文本，UA 与超时跟随「网络设置」 */
export async function fetchLegadoSourcesText(url: string, signal?: AbortSignal): Promise<string> {
  const target = readSourceImportUrl(url);

  try {
    const response = await requestText(target, { maxBytes: SOURCE_FILE_MAX_BYTES, signal });

    // 初始 https 被重定向到明文 http 时拒绝下载，避免绕过导入前的确认
    if (!isInsecureSourceUrl(target) && isInsecureSourceUrl(response.url)) {
      throw new AppError(
        'NETWORK_ERROR',
        '书源地址重定向到不安全的明文 http，已拒绝下载，请改用 https 地址',
      );
    }

    return response.text;
  } catch (error) {
    throw toAppError(error, 'NETWORK_ERROR', '下载书源文件失败');
  }
}

/** 从地址导入书源：下载后按地址去重写入 */
export async function importLegadoSourcesFromUrl(
  url: string,
  options: SourceImportOptions = {},
  signal?: AbortSignal,
): Promise<SourceImportResult> {
  const text = await fetchLegadoSourcesText(url, signal);

  // 下载链路已按原始字节限制上限，解码后按 UTF-8 再估算会让 GBK/UTF-16
  // 文件膨胀误判，这里跳过文本体积复检。
  return importLegadoSourcesText(text, options, false, signal);
}
