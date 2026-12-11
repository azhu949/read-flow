import { Platform } from 'react-native';

/**
 * 阅读字体族。
 *
 * 不内置字体文件，直接使用系统自带中文字体：
 * 宋体对应 Songti SC，黑体对应 PingFang SC，圆体对应 Yuanti SC。
 * system 表示不指定 fontFamily，由系统按语言自动选择。
 */

export type ReaderFontFamily = 'system' | 'serif' | 'sans' | 'rounded';

export const READER_FONT_LABELS: Record<ReaderFontFamily, string> = {
  system: '系统',
  serif: '宋体',
  sans: '黑体',
  rounded: '圆体',
};

export const READER_FONT_ORDER: readonly ReaderFontFamily[] = [
  'system',
  'serif',
  'sans',
  'rounded',
];

export function getReaderFontFamily(fontFamily: ReaderFontFamily): string | undefined {
  switch (fontFamily) {
    case 'serif':
      return Platform.select({ ios: 'Songti SC', android: 'serif', default: 'Georgia' });
    case 'sans':
      return Platform.select({
        ios: 'PingFang SC',
        android: 'sans-serif',
        default: 'Helvetica Neue',
      });
    case 'rounded':
      return Platform.select({
        ios: 'Yuanti SC',
        android: 'sans-serif-medium',
        default: 'Verdana',
      });
    default:
      return undefined;
  }
}
