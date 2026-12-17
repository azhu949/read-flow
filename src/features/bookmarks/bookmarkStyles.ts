import type { BookmarkStyle } from '@/domain';

export interface BookmarkStyleOption {
  value: BookmarkStyle;
  label: string;
  color: string;
}

/** 书签颜色预设：用于列表样式标记与阅读页书签角标 */
export const BOOKMARK_STYLE_OPTIONS: readonly BookmarkStyleOption[] = [
  { value: 'yellow', label: '黄色', color: '#F2B01E' },
  { value: 'orange', label: '橙色', color: '#F97316' },
  { value: 'green', label: '绿色', color: '#22C55E' },
  { value: 'blue', label: '蓝色', color: '#3B82F6' },
  { value: 'purple', label: '紫色', color: '#A855F7' },
  { value: 'pink', label: '粉色', color: '#EC4899' },
];

export function getBookmarkStyleColor(style: BookmarkStyle): string {
  return BOOKMARK_STYLE_OPTIONS.find((option) => option.value === style)?.color ?? '#F2B01E';
}
