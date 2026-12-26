import { createRepositories, getDatabase } from '@/database';
import { createId } from '@/utils/id';

/**
 * MD3 首页的用户合集。
 *
 * Legado 把合集和模块放在独立表中。ReadFlow 的书源配置仍以原始 JSON 保存，
 * 因此这里把合集元数据和模块引用存进 app_settings，引用使用书源 id + 模块 key，
 * 不改写用户导入的 homepageModules 原文。
 */
const HOMEPAGE_CUSTOM_SETS_KEY = 'homepage.customSets';
const MAX_SETS = 100;
const MAX_MODULES_PER_SET = 500;
const MAX_NAME_LENGTH = 80;

export interface HomepageCustomModuleRef {
  sourceId: string;
  moduleKey: string;
  /** 保存时的显示名，仅在还没有拿到最新分类或书源失效时使用。 */
  title?: string;
  /** 用户在该合集中的标题覆盖，空值表示使用源标题 */
  customTitle?: string;
}

export interface HomepageCustomSet {
  id: string;
  name: string;
  sortOrder: number;
  modules: HomepageCustomModuleRef[];
}

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function normalizeRef(value: unknown): HomepageCustomModuleRef | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const sourceId = text(record.sourceId, 200);
  const moduleKey = text(record.moduleKey, 200);
  if (!sourceId || !moduleKey) return null;
  const title = text(record.title, MAX_NAME_LENGTH);
  const customTitle = text(record.customTitle, MAX_NAME_LENGTH);
  return {
    sourceId,
    moduleKey,
    ...(title ? { title } : {}),
    ...(customTitle ? { customTitle } : {}),
  };
}

export function homepageModuleId(ref: HomepageCustomModuleRef): string {
  return JSON.stringify([ref.sourceId, ref.moduleKey]);
}

function normalizeSet(value: unknown, index: number): HomepageCustomSet | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const name = text(record.name, MAX_NAME_LENGTH);
  if (!name) return null;
  const id = text(record.id, 200) || createId('set');
  const modules = Array.isArray(record.modules)
    ? record.modules.flatMap((item) => {
        const ref = normalizeRef(item);
        return ref ? [ref] : [];
      })
    : [];
  const seen = new Set<string>();
  return {
    id,
    name,
    sortOrder:
      typeof record.sortOrder === 'number' && Number.isFinite(record.sortOrder)
        ? Math.max(0, Math.floor(record.sortOrder))
        : index,
    modules: modules
      .filter((ref) => {
        const key = homepageModuleId(ref);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, MAX_MODULES_PER_SET),
  };
}

async function readSets(): Promise<HomepageCustomSet[]> {
  const db = await getDatabase();
  const repositories = createRepositories(db);
  const raw = await repositories.settings.get(HOMEPAGE_CUSTOM_SETS_KEY);
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('首页合集数据已损坏，已阻止覆盖写入');
  }
  if (!Array.isArray(parsed)) throw new Error('首页合集数据格式异常，已阻止覆盖写入');
  const seen = new Set<string>();
  return parsed
    .flatMap((item, index) => {
      const set = normalizeSet(item, index);
      if (!set || seen.has(set.id)) return [];
      seen.add(set.id);
      return [set];
    })
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .slice(0, MAX_SETS)
    .map((set, index) => ({ ...set, sortOrder: index, modules: [...set.modules] }));
}

async function writeSets(sets: readonly HomepageCustomSet[]): Promise<void> {
  const db = await getDatabase();
  const repositories = createRepositories(db);
  await repositories.settings.set(
    HOMEPAGE_CUSTOM_SETS_KEY,
    JSON.stringify(
      sets.slice(0, MAX_SETS).map((set, index) => ({
        id: set.id,
        name: text(set.name, MAX_NAME_LENGTH),
        sortOrder: index,
        modules: set.modules.slice(0, MAX_MODULES_PER_SET),
      })),
    ),
  );
}

// 管理器的多个操作共用同一条设置。让每次读、改、写在上一次写入结束后开始。
let pending = Promise.resolve();
function updateSets<T>(edit: (sets: HomepageCustomSet[]) => T): Promise<T> {
  const result = pending.then(async () => {
    const sets = await readSets();
    const value = edit(sets);
    await writeSets(sets);
    return value;
  });
  pending = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function requireSet(sets: HomepageCustomSet[], id: string): HomepageCustomSet {
  const target = sets.find((set) => set.id === id);
  if (!target) throw new Error('合集不存在');
  return target;
}

function checkedName(sets: HomepageCustomSet[], name: string, id?: string) {
  const normalized = text(name, MAX_NAME_LENGTH);
  if (!normalized) throw new Error('合集名称不能为空');
  if (sets.some((set) => set.id !== id && set.name === normalized))
    throw new Error('已存在同名合集');
  return normalized;
}

/** 只重排仍存在的引用，忽略重复项，新加入的项留在末尾。 */
function reorder<T>(items: T[], ids: readonly string[], key: (item: T) => string) {
  const remaining = new Map(items.map((item) => [key(item), item]));
  const ordered: T[] = [];
  for (const id of ids) {
    const item = remaining.get(id);
    if (item !== undefined) ordered.push(item);
    remaining.delete(id);
  }
  return [...ordered, ...remaining.values()];
}

export async function loadHomepageCustomSets(): Promise<HomepageCustomSet[]> {
  await pending;
  return readSets();
}

export function createHomepageCustomSet(name: string): Promise<HomepageCustomSet> {
  return updateSets((sets) => {
    if (sets.length >= MAX_SETS) throw new Error(`最多创建 ${MAX_SETS} 个合集`);
    const set = {
      id: createId('set'),
      name: checkedName(sets, name),
      sortOrder: sets.length,
      modules: [],
    };
    sets.push(set);
    return set;
  });
}

export function renameHomepageCustomSet(id: string, name: string): Promise<void> {
  return updateSets((sets) => {
    requireSet(sets, id).name = checkedName(sets, name, id);
  });
}

export function deleteHomepageCustomSet(id: string): Promise<void> {
  return updateSets((sets) => {
    const index = sets.findIndex((set) => set.id === id);
    if (index >= 0) sets.splice(index, 1);
  });
}

export function reorderHomepageCustomSets(orderedIds: readonly string[]): Promise<void> {
  return updateSets((sets) => {
    sets.splice(0, sets.length, ...reorder(sets, orderedIds, (set) => set.id));
  });
}

export function reorderHomepageModules(
  setId: string,
  orderedIds: readonly string[],
): Promise<void> {
  return updateSets((sets) => {
    const set = requireSet(sets, setId);
    set.modules = reorder(set.modules, orderedIds, homepageModuleId);
  });
}

export function assignHomepageModuleToSet(
  setId: string,
  module: HomepageCustomModuleRef,
): Promise<void> {
  return updateSets((sets) => {
    const ref = normalizeRef(module);
    if (
      !ref ||
      ref.sourceId !== module.sourceId.trim() ||
      ref.moduleKey !== module.moduleKey.trim()
    ) {
      throw new Error('首页模块引用无效或过长');
    }
    const { modules } = requireSet(sets, setId);
    if (modules.some((item) => homepageModuleId(item) === homepageModuleId(ref))) return;
    if (modules.length >= MAX_MODULES_PER_SET)
      throw new Error(`每个合集最多 ${MAX_MODULES_PER_SET} 个模块`);
    modules.push(ref);
  });
}

export function removeHomepageModuleFromSet(
  setId: string,
  module: HomepageCustomModuleRef,
): Promise<void> {
  return updateSets((sets) => {
    const set = requireSet(sets, setId);
    const id = homepageModuleId(module);
    set.modules = set.modules.filter((item) => homepageModuleId(item) !== id);
  });
}

export function setHomepageModuleCustomTitle(
  setId: string,
  module: HomepageCustomModuleRef,
  title: string | null,
): Promise<void> {
  return updateSets((sets) => {
    const id = homepageModuleId(module);
    const ref = requireSet(sets, setId).modules.find((item) => homepageModuleId(item) === id);
    if (!ref) throw new Error('模块已移除');
    ref.customTitle = text(title, MAX_NAME_LENGTH) || undefined;
  });
}

export function homepageCustomSetUrl(id: string): string {
  return `readflow://homepage-set/${encodeURIComponent(id)}`;
}

export function homepageCustomSetIdFromUrl(url: string): string {
  const prefix = 'readflow://homepage-set/';
  return url.startsWith(prefix) ? decodeURIComponent(url.slice(prefix.length)) : '';
}
