/**
 * 阅读器点击区域（3×3 九宫格）动作定义。
 *
 * 动作编号沿用 Legado / legado-ios 的约定，方便后续导入导出与对照：
 * -1 无动作、0 菜单、1 下一页、2 上一页、3 下一章、4 上一章、
 * 5 朗读上一段、6 朗读下一段、7 添加书签、10 目录、11 搜索正文、13 暂停/继续朗读。
 * 其它编号（正文编辑、替换开关、同步进度）当前应用不支持，不列入可选项。
 */

export const READER_CLICK_ACTION_IDS = [-1, 0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 13] as const;

export type ReaderClickAction = (typeof READER_CLICK_ACTION_IDS)[number];

export const READER_CLICK_ACTION_LABELS: Record<ReaderClickAction, string> = {
  '-1': '无动作',
  '0': '菜单',
  '1': '下一页',
  '2': '上一页',
  '3': '下一章',
  '4': '上一章',
  '5': '朗读上一段',
  '6': '朗读下一段',
  '7': '添加书签',
  '10': '目录',
  '11': '搜索正文',
  '13': '暂停/继续朗读',
};

/** 九宫格区域名称，顺序为 左上 → 右下 */
export const READER_CLICK_ZONE_LABELS = [
  '左上',
  '上中',
  '右上',
  '左中',
  '中央',
  '右中',
  '左下',
  '下中',
  '右下',
] as const;

/** 默认沿用旧行为：左列上一页、中列菜单、右列下一页 */
export const READER_CLICK_ACTION_DEFAULT: readonly ReaderClickAction[] = [
  2, 0, 1, 2, 0, 1, 2, 0, 1,
];

export const READER_CLICK_ZONE_COUNT = READER_CLICK_ZONE_LABELS.length;

export function isReaderClickAction(value: unknown): value is ReaderClickAction {
  return (
    typeof value === 'number' && (READER_CLICK_ACTION_IDS as readonly number[]).includes(value)
  );
}

/** 把持久化或外部传入的值规范成 9 项有效动作；缺项与非法值回退为默认值 */
export function normalizeReaderClickActions(value: unknown): ReaderClickAction[] {
  const raw = Array.isArray(value) ? value : [];

  return READER_CLICK_ACTION_DEFAULT.map((fallback, index) => {
    const item = raw[index];

    return isReaderClickAction(item) ? item : fallback;
  });
}
