/** 阅读页屏幕方向选项；方向在两套参考实现中按“跟随系统 / 竖屏 / 横屏 / 反向”划分 */
export const READER_SCREEN_ORIENTATION_ORDER = [
  'system',
  'portrait',
  'landscape',
  'portraitReverse',
  'landscapeReverse',
] as const;

export type ReaderScreenOrientation = (typeof READER_SCREEN_ORIENTATION_ORDER)[number];

export const READER_SCREEN_ORIENTATION_DEFAULT: ReaderScreenOrientation = 'system';

export const READER_SCREEN_ORIENTATION_LABELS: Record<ReaderScreenOrientation, string> = {
  system: '跟随系统',
  portrait: '竖屏',
  landscape: '横屏',
  portraitReverse: '反向竖屏',
  landscapeReverse: '反向横屏',
};

export function normalizeReaderScreenOrientation(value: unknown): ReaderScreenOrientation {
  return (READER_SCREEN_ORIENTATION_ORDER as readonly string[]).includes(value as string)
    ? (value as ReaderScreenOrientation)
    : READER_SCREEN_ORIENTATION_DEFAULT;
}
