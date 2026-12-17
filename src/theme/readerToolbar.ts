/**
 * 阅读页工具栏配置：悬浮底栏开关与顶栏/底栏按钮的显示、排序。
 * 按钮池只包含阅读页现有按钮，配置随阅读设置持久化。
 */

export type ReaderToolbarGroup = 'top' | 'bottom';
export type ReaderTopToolbarAction = 'refresh' | 'switchSource' | 'favorite' | 'bookmark';
export type ReaderBottomToolbarAction = 'catalog' | 'tts' | 'typesetting' | 'autoRead' | 'replace';
export type ReaderToolbarAction = ReaderTopToolbarAction | ReaderBottomToolbarAction;

export const READER_TOP_TOOLBAR_ACTIONS: readonly ReaderTopToolbarAction[] = [
  'refresh',
  'switchSource',
  'favorite',
  'bookmark',
];

export const READER_BOTTOM_TOOLBAR_ACTIONS: readonly ReaderBottomToolbarAction[] = [
  'catalog',
  'tts',
  'typesetting',
  'autoRead',
  'replace',
];

export const READER_TOOLBAR_ACTION_LABELS: Record<ReaderToolbarAction, string> = {
  refresh: '刷新',
  switchSource: '换源',
  favorite: '收藏',
  bookmark: '书签',
  catalog: '目录',
  tts: '朗读',
  typesetting: '排版',
  autoRead: '自动',
  replace: '净化',
};

export const READER_TOP_TOOLBAR_DEFAULT: readonly ReaderTopToolbarAction[] =
  READER_TOP_TOOLBAR_ACTIONS;

export const READER_BOTTOM_TOOLBAR_DEFAULT: readonly ReaderBottomToolbarAction[] =
  READER_BOTTOM_TOOLBAR_ACTIONS;

export function isReaderTopToolbarAction(value: unknown): value is ReaderTopToolbarAction {
  return (
    typeof value === 'string' && (READER_TOP_TOOLBAR_ACTIONS as readonly string[]).includes(value)
  );
}

export function isReaderBottomToolbarAction(value: unknown): value is ReaderBottomToolbarAction {
  return (
    typeof value === 'string' &&
    (READER_BOTTOM_TOOLBAR_ACTIONS as readonly string[]).includes(value)
  );
}

function uniqueValid<T extends string>(value: unknown, pool: readonly T[]): T[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set<T>();
  const result: T[] = [];

  for (const item of value) {
    if (
      typeof item === 'string' &&
      (pool as readonly string[]).includes(item) &&
      !seen.has(item as T)
    ) {
      seen.add(item as T);
      result.push(item as T);
    }
  }

  return result;
}

/** 顶栏按钮配置：未配置或数据损坏时回退默认顺序；允许全部隐藏（返回按钮固定保留） */
export function normalizeReaderTopToolbarActions(value: unknown): ReaderTopToolbarAction[] {
  if (!Array.isArray(value)) {
    return [...READER_TOP_TOOLBAR_DEFAULT];
  }

  return uniqueValid(value, READER_TOP_TOOLBAR_ACTIONS);
}

/** 底栏固定保留的按钮：排版是阅读设置的唯一入口，不允许隐藏 */
export const READER_FIXED_BOTTOM_TOOLBAR_ACTIONS: readonly ReaderBottomToolbarAction[] = [
  'typesetting',
];

/** 底栏按钮配置：未配置或数据损坏时回退默认顺序；至少保留一个按钮且排版固定保留 */
export function normalizeReaderBottomToolbarActions(value: unknown): ReaderBottomToolbarAction[] {
  if (!Array.isArray(value)) {
    return [...READER_BOTTOM_TOOLBAR_DEFAULT];
  }

  const result = uniqueValid(value, READER_BOTTOM_TOOLBAR_ACTIONS);

  if (result.length === 0) {
    return [...READER_BOTTOM_TOOLBAR_DEFAULT];
  }

  for (const fixed of READER_FIXED_BOTTOM_TOOLBAR_ACTIONS) {
    if (!result.includes(fixed)) {
      result.push(fixed);
    }
  }

  return result;
}
