import {
  classifyExploreEntry,
  defaultExploreFilterValue,
  exploreEntryId,
  initialExploreFilterValues,
  readStoredExploreFilterValue,
  type ExploreBarKind,
  type ExploreEntry,
} from '@/engine/source/legadoExplore';

/** 分类和默认值与服务层共用，保留原有筛选条的导出接口。 */
export {
  classifyExploreEntry,
  defaultExploreFilterValue,
  initialExploreFilterValues,
  type ExploreBarKind,
};

export interface ExploreBarItemBase {
  /** 稳定键：条目在 exploreUrl 结果里的下标 + 类型 */
  key: string;
  /** 在 exploreUrl 结果数组里的下标 */
  index: number;
  kind: ExploreBarKind;
  /** 书源声明的条目类型（url / button / toggle / select / text），缺省为 null */
  type: string | null;
  /** 展示文本：viewName 求值结果优先，其次 title */
  label: string;
  /** 原始条目 */
  entry: ExploreEntry;
}

export interface ExploreCategoryItem extends ExploreBarItemBase {
  kind: 'category';
  url: string;
  selected: boolean;
}

export interface ExploreFilterOption {
  key: string;
  value: string;
  label: string;
  /** char 值的选中态 */
  selected: boolean;
}

export interface ExploreFilterItem extends ExploreBarItemBase {
  kind: 'filter';
  /** InfoMap 键（ExploreKind.title） */
  infoMapKey: string;
  /** 当前选中值（InfoMap 值，缺省回落到默认值） */
  value: string;
  /** text 仅使用显式默认值，选项类缺省取第一个候选值 */
  defaultValue: string;
  chars: string[];
  /** 每个候选 char 的选中态（toggle / select 共用） */
  options: ExploreFilterOption[];
  action: string | null;
}

export interface ExploreButtonItem extends ExploreBarItemBase {
  kind: 'button';
  action: string;
}

export interface ExploreFilterBar {
  categories: ExploreCategoryItem[];
  filters: ExploreFilterItem[];
  buttons: ExploreButtonItem[];
}

/** 条目展示文本：viewName 求值结果优先，求值失败或未声明时回落 title */
export function exploreEntryLabel(entry: ExploreEntry): string {
  return (entry.viewText ?? '').trim() || entry.title;
}

/**
 * 构建发现页筛选条模型。
 *
 * @param entries exploreUrl 解析出的全部条目
 * @param infoMap 书源会话里的 InfoMap（筛选条选中值）
 * @param activeEntryUrl 当前选中分类的地址，用于标记分类选中态
 */
export function buildExploreFilterBar(
  entries: readonly ExploreEntry[],
  infoMap: Record<string, string> | null | undefined,
  activeEntryUrl?: string | null,
): ExploreFilterBar {
  const categories: ExploreCategoryItem[] = [];
  const filters: ExploreFilterItem[] = [];
  const buttons: ExploreButtonItem[] = [];
  const activeUrl = (activeEntryUrl ?? '').trim();

  entries.forEach((entry, index) => {
    const kind = classifyExploreEntry(entry);

    if (!kind) {
      return;
    }

    const base: ExploreBarItemBase = {
      key: `${index}:${kind}:${entry.title}`,
      index,
      kind,
      type: entry.type,
      label: exploreEntryLabel(entry),
      entry,
    };

    if (kind === 'filter') {
      const defaultValue = defaultExploreFilterValue(entry);
      const value = readStoredExploreFilterValue(entry, infoMap) ?? defaultValue;
      const chars =
        entry.type?.toLowerCase() === 'text'
          ? []
          : entry.chars.length > 0 || !defaultValue
            ? entry.chars
            : [defaultValue];

      filters.push({
        ...base,
        kind: 'filter',
        infoMapKey: entry.title,
        value,
        defaultValue,
        chars,
        options: chars.map((char) => ({
          key: `${base.key}:${char}`,
          value: char,
          label: char,
          selected: char === value,
        })),
        action: entry.action,
      });
      return;
    }

    if (kind === 'category') {
      if (entry.url) {
        categories.push({
          ...base,
          kind: 'category',
          url: entry.url,
          selected: exploreEntryId(entry) === activeUrl,
        });
      }
      return;
    }

    if (entry.action) {
      buttons.push({ ...base, kind: 'button', action: entry.action });
    }
  });

  return { categories, filters, buttons };
}

/**
 * toggle 条目点击后的下一个值：两个候选值即取非，多个候选值按 chars 顺序循环（对齐 LT toggle）。
 * 当前值不在候选列表里时从第一个开始。
 */
export function nextExploreFilterChar(
  entry: ExploreEntry,
  current: string | null | undefined,
): string {
  const chars = entry.chars.length > 0 ? entry.chars : entry.default ? [entry.default] : [];

  if (chars.length === 0) {
    return '';
  }

  const index = current ? chars.indexOf(current) : -1;

  return chars[(index + 1) % chars.length] ?? '';
}
