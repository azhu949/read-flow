import type { HighlightColor, HighlightStyle } from '@/domain';

export interface HighlightColorOption {
  value: HighlightColor;
  label: string;
  color: string;
}

export interface HighlightStyleOption {
  value: HighlightStyle;
  label: string;
}

/** 划线颜色预设：正文叠加层、编辑面板与列表色条共用同一套取值 */
export const HIGHLIGHT_COLOR_OPTIONS: readonly HighlightColorOption[] = [
  { value: 'yellow', label: '黄色', color: '#F2B01E' },
  { value: 'orange', label: '橙色', color: '#F97316' },
  { value: 'green', label: '绿色', color: '#22C55E' },
  { value: 'blue', label: '蓝色', color: '#3B82F6' },
  { value: 'purple', label: '紫色', color: '#A855F7' },
  { value: 'pink', label: '粉色', color: '#EC4899' },
];

/** 划线样式：底色铺满整行，其余为文字下沿或中线的线条标记 */
export const HIGHLIGHT_STYLE_OPTIONS: readonly HighlightStyleOption[] = [
  { value: 'background', label: '底色' },
  { value: 'underline', label: '下划线' },
  { value: 'wavy', label: '波浪线' },
  { value: 'strike', label: '删除线' },
];

export function getHighlightColorOption(color: HighlightColor): HighlightColorOption {
  return (
    HIGHLIGHT_COLOR_OPTIONS.find((option) => option.value === color) ?? HIGHLIGHT_COLOR_OPTIONS[0]
  );
}

export function getHighlightColorValue(color: HighlightColor): string {
  return getHighlightColorOption(color).color;
}

export function getHighlightStyleLabel(style: HighlightStyle): string {
  return HIGHLIGHT_STYLE_OPTIONS.find((option) => option.value === style)?.label ?? '底色';
}
