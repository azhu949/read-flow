/**
 * java.getReadBookConfig 的配置来源。
 *
 * Legado 返回 `GSON.toJson(ReadBookConfig.durConfig)`（Config.toMap 的全部键）。
 * ReadFlow 没有同一套阅读配置结构，这里读取阅读设置 store 与当前主题配色，
 * 按 Legado 的键名输出近似配置，保证脚本能拿到完整字段。
 */

import { useReaderSettingsStore } from '@/stores/readerSettingsStore';
import { READER_CUSTOM_COLORS_DEFAULT, resolveReaderPalette } from '@/theme/readerTheme';

const DEFAULT_BG_NIGHT = '#121212';
const DEFAULT_TEXT_NIGHT = '#B9B9B9';
const DEFAULT_BG_EINK = '#FFFFFF';
const DEFAULT_TEXT_EINK = '#000000';
const DEFAULT_ACCENT = '#E53935';
const DEFAULT_ACCENT_NIGHT = '#FE4D55';
const DEFAULT_ACCENT_EINK = '#000000';

function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function normalizeHexColor(value: string, fallback: string): string {
  const trimmed = value.trim();
  const hexMatch = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(trimmed);

  if (hexMatch) {
    const raw = hexMatch[1] ?? '';

    if (raw.length === 3) {
      return `#${raw
        .split('')
        .map((char) => char + char)
        .join('')
        .toUpperCase()}`;
    }

    return `#${raw.toUpperCase()}`;
  }

  const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(trimmed);

  if (rgbMatch) {
    const toHex = (part: string | undefined) =>
      clampChannel(Number(part ?? 0))
        .toString(16)
        .padStart(2, '0')
        .toUpperCase();

    return `#${toHex(rgbMatch[1])}${toHex(rgbMatch[2])}${toHex(rgbMatch[3])}`;
  }

  return fallback;
}

/** 对齐 Android Color.parseColor 的 ARGB 有符号整数 */
function colorToInt(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const argb = (0xff000000 | value) >>> 0;

  return argb > 0x7fffffff ? argb - 0x100000000 : argb;
}

function pageAnimOf(mode: string): number {
  switch (mode) {
    case 'scroll':
      return 3;
    case 'slide':
      return 1;
    case 'simulation':
      return 2;
    case 'cover':
      return 0;
    default:
      return 0;
  }
}

export function getReadBookConfig(): string {
  const settings = useReaderSettingsStore.getState();
  const customTheme =
    settings.customThemes.find((theme) => theme.id === settings.activeCustomThemeId) ??
    settings.customThemes[0];
  const customColors = customTheme
    ? { background: customTheme.background }
    : READER_CUSTOM_COLORS_DEFAULT;
  const palette = resolveReaderPalette(settings.theme, customColors);
  const bgStr = normalizeHexColor(palette.background, '#FBF8F1');
  const textColor = normalizeHexColor(palette.text, '#2A2723');
  const font = settings.customFonts.find((item) => item.id === settings.fontFamily);
  const fontSize = settings.fontSize;
  const paddingHorizontal = Math.round(settings.paddingHorizontal);

  const config = {
    name: '',
    bgStr,
    bgStrNight: DEFAULT_BG_NIGHT,
    bgStrEInk: DEFAULT_BG_EINK,
    bgAlpha: 100,
    bgType: 0,
    bgTypeNight: 0,
    bgTypeEInk: 0,
    darkStatusIcon: true,
    darkStatusIconNight: false,
    darkStatusIconEInk: true,
    textColor,
    textColorNight: DEFAULT_TEXT_NIGHT,
    textColorEInk: DEFAULT_TEXT_EINK,
    textColorInt: colorToInt(textColor),
    textColorIntNight: colorToInt(DEFAULT_TEXT_NIGHT),
    textColorIntEInk: colorToInt(DEFAULT_TEXT_EINK),
    textAccentColor: DEFAULT_ACCENT,
    textAccentColorNight: DEFAULT_ACCENT_NIGHT,
    textAccentColorEInk: DEFAULT_ACCENT_EINK,
    textAccentColorInt: colorToInt(DEFAULT_ACCENT),
    textAccentColorIntNight: colorToInt(DEFAULT_ACCENT_NIGHT),
    textAccentColorIntEInk: colorToInt(DEFAULT_ACCENT_EINK),
    pageAnim: pageAnimOf(settings.mode),
    pageAnimEInk: 4,
    textFont: font?.uri ?? '',
    titleFont: '',
    titleBold: settings.titleWeight >= 600 ? 1 : 0,
    textBold: 0,
    textSize: Math.round(fontSize),
    letterSpacing: settings.letterSpacing,
    lineSpacingExtra: Math.max(0, Math.round((settings.lineHeight - 1) * fontSize)),
    titleLineSpacingExtra: 0,
    paragraphSpacing: Math.max(0, Math.round(settings.paragraphSpacing * fontSize)),
    titleMode: 0,
    titleSize: 0,
    titleColor: 0,
    splitChapterTitle: false,
    titleNumberSize: 0,
    titleNumberColor: 0,
    titleNumberSpacing: 0,
    titleTopSpacing: 0,
    titleBottomSpacing: 0,
    paragraphIndent: '　'.repeat(settings.firstLineIndent),
    underlineMode: 0,
    underlineColor: 0,
    underlineColorSet: false,
    underlineWidth: 1,
    underlineDistance: 4,
    underlineBodyEnabled: true,
    underlineTitleEnabled: true,
    underlineConfigVersion: 0,
    reviewIconColor: 0,
    reviewIconSvg: '',
    reviewIconSvgTemplates: [],
    reviewIconScale: 100,
    paddingBottom: 6,
    paddingLeft: paddingHorizontal,
    paddingRight: paddingHorizontal,
    paddingTop: 6,
    paddingTopBottomLinked: false,
    headerPaddingBottom: 0,
    headerPaddingLeft: 16,
    headerPaddingRight: 16,
    headerPaddingTop: 0,
    footerPaddingBottom: 6,
    footerPaddingLeft: 16,
    footerPaddingRight: 16,
    footerPaddingTop: 6,
    showHeaderLine: false,
    showFooterLine: true,
    tipHeaderLeft: 2,
    tipHeaderMiddle: 0,
    tipHeaderRight: 3,
    tipFooterLeft: 1,
    tipFooterMiddle: 0,
    tipFooterRight: 6,
    tipTextSize: 12,
    tipColor: 0,
    tipDividerColor: -1,
    headerMode: 0,
    footerMode: 0,
  };

  return JSON.stringify(config);
}
