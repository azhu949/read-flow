import type { ExploreEntry } from '@/engine/source/legadoExplore';

/**
 * 发现页筛选条模型（对齐 LT ExploreKind / ExploreAdapter）。
 *
 * exploreUrl 返回的条目按用途分成三类：
 * - 分类（category）：带地址、无候选值，点击加载该分类的书籍列表
 * - 筛选（filter）：带 chars 候选值（toggle / select），选中值写入书源会话 InfoMap
 * - 按钮（button）：带 action 脚本，点击执行动作（例如刷新云端配置）
 *
 * 这里只做纯数据推导，不依赖 React Native 运行时，便于单测脚本直接校验。
 */

export type ExploreBarKind = 'category' | 'filter' | 'button';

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
  /** 默认值（ExploreKind.default，缺省取第一个候选值） */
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

/** 条目的默认筛选值：优先 ExploreKind.default，其次第一个候选值 */
export function defaultExploreFilterValue(entry: ExploreEntry): string {
  return (entry.default ?? '').trim() || entry.chars[0] || '';
}

/**
 * 判定条目的展示类别。
 *
 * 书源 JSON 里除 button 外的条目未写 type 时解析结果都是 'url'，
 * 所以筛选条目以 chars 为准而不是只认 toggle / select；只有 action + chars 的条目归筛选，
 * 保证在书城发现页可点。
 */
export function classifyExploreEntry(entry: ExploreEntry): ExploreBarKind | null {
  const type = (entry.type || 'url').toLowerCase();

  if (type === 'button') {
    return 'button';
  }

  if (entry.chars.length > 0 || type === 'toggle' || type === 'select') {
    return 'filter';
  }

  if (type === 'text') {
    // 无候选值的自由输入框暂不渲染输入控件，有动作时按按钮执行
    return entry.action ? 'button' : null;
  }

  if (entry.url) {
    return 'category';
  }

  if (entry.action) {
    return 'button';
  }

  return null;
}

/** 条目展示文本：viewName 求值结果优先，求值失败或未声明时回落 title */
export function exploreEntryLabel(entry: ExploreEntry): string {
  return (entry.viewText ?? '').trim() || entry.title;
}

/**
 * 读取 InfoMap 里的筛选值。
 *
 * 只认自有属性且值为字符串：筛选条目的标题可能是 constructor / __proto__ 等原型链键，
 * 直接下标取值会拿到继承成员，再调用 trim 会抛 TypeError 让发现页渲染失败。
 */
function readInfoMapString(
  infoMap: Record<string, string> | null | undefined,
  key: string,
): string {
  if (!infoMap || !Object.prototype.hasOwnProperty.call(infoMap, key)) {
    return '';
  }

  const stored: unknown = infoMap[key];

  return typeof stored === 'string' ? stored : '';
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
  const map = infoMap ?? {};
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
      const stored = readInfoMapString(map, entry.title).trim();
      const value = stored || defaultValue;
      const chars = entry.chars.length > 0 ? entry.chars : defaultValue ? [defaultValue] : [];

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
          selected: entry.url === activeUrl,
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
 * 筛选条初始化：筛选条目在 InfoMap 里没有值时写入默认值（ExploreKind.default，缺省第一个 char）。
 * 返回需要补写的键值对，调用方写入书源会话 InfoMap。
 */
export function initialExploreFilterValues(
  entries: readonly ExploreEntry[],
  infoMap: Record<string, string> | null | undefined,
): Record<string, string> {
  const map = infoMap ?? {};
  // 无原型对象：__proto__ 等键名写入后仍是自有属性，不会被原型 setter 吞掉
  const values: Record<string, string> = Object.create(null) as Record<string, string>;

  entries.forEach((entry) => {
    if (classifyExploreEntry(entry) !== 'filter') {
      return;
    }

    if (readInfoMapString(map, entry.title).trim()) {
      return;
    }

    const fallback = defaultExploreFilterValue(entry);

    if (fallback) {
      values[entry.title] = fallback;
    }
  });

  return values;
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
