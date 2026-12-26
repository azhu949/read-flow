/**
 * java.getReadBookConfig 的配置来源。
 *
 * Legado 返回 `GSON.toJson(ReadBookConfig.durConfig)`（Config.toMap 的全部键）。
 * ReadFlow 没有同一套阅读配置结构，这里读取阅读设置 store 与当前主题配色，
 * 按 Legado 的键名输出近似配置，保证脚本能拿到完整字段。
 */

import { Appearance } from 'react-native';

import { useReaderSettingsStore } from '@/stores/readerSettingsStore';
import { useThemeStore, THEME_MODE_LABELS } from '@/stores/themeStore';
import { getColors } from '@/theme/colors';
import {
  isDarkReaderBackground,
  READER_CUSTOM_COLORS_DEFAULT,
  resolveReaderPalette,
  type ReaderPalette,
} from '@/theme/readerTheme';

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

function currentReaderPalette() {
  const settings = useReaderSettingsStore.getState();
  const customTheme =
    settings.customThemes.find((theme) => theme.id === settings.activeCustomThemeId) ??
    settings.customThemes[0];
  const customColors = customTheme
    ? { background: customTheme.background }
    : READER_CUSTOM_COLORS_DEFAULT;
  const theme =
    settings.followSystemAppearance && Appearance.getColorScheme() === 'dark'
      ? 'night'
      : settings.theme;
  return resolveReaderPalette(theme, customColors);
}

// 只用影响书源配色的字段。ReadFlow 目前只有纯色背景（bgType = 0）。
export function chapterThemeFingerprint(
  palette: Pick<ReaderPalette, 'background' | 'text'>,
): string {
  const background = normalizeHexColor(palette.background, '#FBF8F1');
  const text = normalizeHexColor(palette.text, '#2A2723');
  return `${isDarkReaderBackground(background) ? 'Night' : 'Day'}:0:${text}:${background}`;
}

export function isCurrentChapterTheme(fingerprint?: string): boolean {
  return !fingerprint || fingerprint === chapterThemeFingerprint(currentReaderPalette());
}

function readBookConfig(palette = currentReaderPalette()) {
  const settings = useReaderSettingsStore.getState();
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

  return config;
}

/** 每次返回独立快照。脚本可直接访问属性，Map 方法不进入 JSON。 */
function configMap(data: Record<string, unknown>) {
  const keys = Object.keys(data);
  const containsKey = (key: unknown) => keys.includes(String(key));
  const methods = {
    get: (key: unknown) => (containsKey(key) ? data[String(key)] : null),
    getOrDefault: (key: unknown, fallback: unknown) =>
      containsKey(key) ? data[String(key)] : fallback,
    containsKey,
    containsValue: (value: unknown) => Object.values(data).includes(value),
    keySet: () => keys.slice(),
    values: () => Object.values(data),
    size: () => keys.length,
    isEmpty: () => keys.length === 0,
  };
  for (const [name, value] of Object.entries(methods)) {
    Object.defineProperty(data, name, { value });
  }
  return Object.freeze(data);
}

export function getThemeMode(): string {
  const mode = useThemeStore.getState().mode;
  return mode === 'system' ? '0' : mode === 'light' ? '1' : '2';
}

function themeConfig() {
  const mode = useThemeStore.getState().mode;
  const scheme =
    mode === 'system' ? (Appearance.getColorScheme() === 'dark' ? 'dark' : 'light') : mode;
  const colors = getColors(scheme);
  const argb = (hex: string) => '#ff' + hex.slice(1).toLowerCase();
  return {
    themeName: THEME_MODE_LABELS[scheme],
    isNightTheme: scheme === 'dark',
    primaryColor: argb(colors.accent),
    accentColor: argb(colors.accent),
    backgroundColor: argb(colors.background),
    bottomBackground: argb(colors.tabBar),
    transparentNavBar: false,
    backgroundImgPath: null,
    backgroundImgBlur: 0,
  };
}

/** 一轮请求（含分页、登录补发和图片脚本）独享。避免把可变的全局配置暴露给脚本。 */
export function captureChapterTheme() {
  const palette = currentReaderPalette();
  return {
    fingerprint: chapterThemeFingerprint(palette),
    config: Object.freeze(readBookConfig(palette)),
  };
}

export type ChapterTheme = ReturnType<typeof captureChapterTheme>;

export const getReadBookConfig = (theme?: ChapterTheme) =>
  JSON.stringify(theme?.config ?? readBookConfig());
export const getReadBookConfigMap = (theme?: ChapterTheme) =>
  configMap(
    theme
      ? { ...theme.config, reviewIconSvgTemplates: [...theme.config.reviewIconSvgTemplates] }
      : readBookConfig(),
  );
export const getThemeConfig = () => JSON.stringify(themeConfig());
export const getThemeConfigMap = () => configMap(themeConfig());
