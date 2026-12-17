/**
 * 阅读器双击与长按动作定义。
 * 双击直接复用点击动作池；长按额外保留 'selection'，表示维持原有的长按选词/复制/词典行为。
 */

import {
  READER_CLICK_ACTION_IDS,
  READER_CLICK_ACTION_LABELS,
  isReaderClickAction,
  type ReaderClickAction,
} from '@/theme/readerClickActions';

export type ReaderLongPressAction = ReaderClickAction | 'selection';

/** 双击默认无动作：不启用双击判定，单击立即执行 */
export const READER_DOUBLE_TAP_ACTION_DEFAULT: ReaderClickAction = -1;

/** 长按默认选词，维持原有长按选词、复制与词典行为 */
export const READER_LONG_PRESS_ACTION_DEFAULT: ReaderLongPressAction = 'selection';

export const READER_LONG_PRESS_ACTION_OPTIONS: readonly ReaderLongPressAction[] = [
  'selection',
  ...READER_CLICK_ACTION_IDS,
];

export function getReaderLongPressActionLabel(action: ReaderLongPressAction): string {
  return action === 'selection' ? '选词' : READER_CLICK_ACTION_LABELS[action];
}

export function isReaderLongPressAction(value: unknown): value is ReaderLongPressAction {
  return value === 'selection' || isReaderClickAction(value);
}

export function normalizeReaderDoubleTapAction(value: unknown): ReaderClickAction {
  return isReaderClickAction(value) ? value : READER_DOUBLE_TAP_ACTION_DEFAULT;
}

export function normalizeReaderLongPressAction(value: unknown): ReaderLongPressAction {
  return isReaderLongPressAction(value) ? value : READER_LONG_PRESS_ACTION_DEFAULT;
}
