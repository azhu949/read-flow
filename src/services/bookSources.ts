import {
  createRepositories,
  getDatabase,
  type BookSourceQuery,
  type Repositories,
} from '@/database';
import type { BookSource, BookSourceGroup } from '@/domain';
import { parseLegadoSources } from '@/features/sources/legado/importer';
import { AppError, toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';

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

/**
 * 导入 Legado 书源 JSON。
 *
 * 按书源地址去重：已存在的书源更新字段并保留本地 id 与创建时间，
 * 不存在的书源新增；分组按名称复用，缺失时自动创建。
 */
export async function importLegadoSources(text: string): Promise<SourceImportResult> {
  const { drafts, skipped } = parseLegadoSources(text);

  if (drafts.length === 0) {
    throw new AppError('VALIDATION_FAILED', '没有找到可导入的书源，请检查文件内容');
  }

  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const now = Date.now();
    let imported = 0;
    let updated = 0;
    let groupsCreated = 0;

    await db.withTransactionAsync(async () => {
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
        let groupId: string | null = null;

        if (draft.groupName) {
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

        const existing = sourceByUrl.get(draft.url);

        if (existing) {
          const next: BookSource = {
            ...existing,
            name: draft.name,
            groupId,
            enabled: draft.enabled,
            enabledSearch: draft.enabledSearch,
            enabledExplore: draft.enabledExplore,
            weight: draft.weight,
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
  try {
    return await withRepositories(async (repositories) => {
      const source = await repositories.sources.getById(id);

      if (!source) {
        throw new AppError('NOT_FOUND', '书源不存在或已被删除');
      }

      const next: BookSource = { ...source, ...patch, updatedAt: Date.now() };
      await repositories.sources.save(next);

      return next;
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '更新书源失败');
  }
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
      return JSON.stringify({ ...(parsed as Record<string, unknown>), ...updates });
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
}

export interface LegadoExportResult {
  json: string;
  count: number;
}

/** 构建 Legado 书源数组：以原始配置为基底，用本地字段覆盖可编辑项 */
export async function buildLegadoExport(): Promise<LegadoExportResult> {
  const data = await loadSources({ limit: 10000 });
  const groupNames = new Map<string, string>();

  data.groups.forEach((group) => {
    groupNames.set(group.id, group.name);
  });

  const items = data.sources.map((source) => {
    let base: Record<string, unknown> = {};

    try {
      const parsed: unknown = JSON.parse(source.rawConfig);

      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = parsed as Record<string, unknown>;
      }
    } catch {
      base = {};
    }

    return {
      ...base,
      bookSourceName: source.name,
      bookSourceUrl: source.url,
      bookSourceGroup: source.groupId ? (groupNames.get(source.groupId) ?? '') : '',
      enabled: source.enabled,
      enabledSearch: source.enabledSearch,
      enabledExplore: source.enabledExplore,
      customOrder: source.weight,
    };
  });

  return { json: JSON.stringify(items, null, 2), count: items.length };
}
