/**
 * 阅读器配色。
 *
 * 阅读页与系统浅色/深色主题解耦，使用多套预设配色外加一套用户自定义配色，
 * 由 readerSettingsStore 记录用户选择。所有色值集中在此文件，
 * 页面只能通过 resolveReaderPalette 读取。
 */

export type ReaderThemeKey =
  'paper' | 'sepia' | 'night' | 'green' | 'wechat' | 'blue' | 'purple' | 'brown' | 'ink' | 'custom';

export interface ReaderPalette {
  /** 正文区域背景 */
  background: string;
  /** 正文文字 */
  text: string;
  /** 次要文字：章节序号、提示 */
  mutedText: string;
  /** 顶部与底部工具栏背景，保留轻微透明以透出正文 */
  toolbar: string;
  /** 工具栏分隔线 */
  separator: string;
  /** 翻页过程中叠加在纸面上的半透明阴影 */
  shadow: string;
  /** 设置面板背后的遮罩 */
  scrim: string;
}

/** 自定义主题只让用户选择背景色，正文颜色按背景明暗自动适配 */
export interface ReaderCustomColors {
  /** 正文区域背景色，十六进制 */
  background: string;
}

export const READER_CUSTOM_COLORS_DEFAULT: ReaderCustomColors = {
  background: '#EFE5D3',
};

/** 用户保存的自定义主题 */
export interface ReaderCustomThemeRecord {
  id: string;
  name: string;
  /** 正文区域背景色，十六进制 */
  background: string;
}

/** 自定义主题最多保存数量 */
export const READER_CUSTOM_THEME_LIMIT = 10;

export const READER_CUSTOM_THEMES_DEFAULT: readonly ReaderCustomThemeRecord[] = [
  {
    id: 'custom-default',
    name: '自定义 1',
    background: READER_CUSTOM_COLORS_DEFAULT.background,
  },
];

/** 自定义主题的背景候选色 */
export const READER_BACKGROUND_SWATCHES: readonly string[] = [
  '#FBF8F1',
  '#F5EFE2',
  '#EFE5D3',
  '#E8DFC9',
  '#E3E7DA',
  '#DCE8DC',
  '#DEE3EA',
  '#E7E4EE',
  '#22252A',
  '#2C2620',
  '#1C1C1C',
  '#000000',
];

export const READER_THEME_LABELS: Record<ReaderThemeKey, string> = {
  paper: '纸张',
  sepia: '护眼',
  night: '夜间',
  green: '青绿',
  wechat: '微信读书',
  blue: '淡蓝',
  purple: '淡紫',
  brown: '浅褐',
  ink: '墨黑',
  custom: '自定义',
};

export const READER_THEME_ORDER: readonly ReaderThemeKey[] = [
  'paper',
  'sepia',
  'night',
  'green',
  'wechat',
  'blue',
  'purple',
  'brown',
  'ink',
  'custom',
];

export const readerPalettes: Record<Exclude<ReaderThemeKey, 'custom'>, ReaderPalette> = {
  paper: {
    background: '#FBF8F1',
    text: '#2A2723',
    mutedText: '#8A8378',
    toolbar: 'rgba(251, 248, 241, 0.96)',
    separator: 'rgba(42, 39, 35, 0.12)',
    shadow: 'rgba(0, 0, 0, 0.18)',
    scrim: 'rgba(0, 0, 0, 0.4)',
  },
  sepia: {
    background: '#F3E7D3',
    text: '#4A3A28',
    mutedText: '#8C7861',
    toolbar: 'rgba(243, 231, 211, 0.96)',
    separator: 'rgba(74, 58, 40, 0.14)',
    shadow: 'rgba(0, 0, 0, 0.18)',
    scrim: 'rgba(0, 0, 0, 0.4)',
  },
  night: {
    background: '#121212',
    text: '#B9B9B9',
    mutedText: '#6E6E6E',
    toolbar: 'rgba(18, 18, 18, 0.96)',
    separator: 'rgba(185, 185, 185, 0.14)',
    shadow: 'rgba(0, 0, 0, 0.45)',
    scrim: 'rgba(0, 0, 0, 0.5)',
  },
  green: {
    background: '#DCE8DC',
    text: '#26332A',
    mutedText: '#6B7B6F',
    toolbar: 'rgba(220, 232, 220, 0.96)',
    separator: 'rgba(38, 51, 42, 0.14)',
    shadow: 'rgba(0, 0, 0, 0.18)',
    scrim: 'rgba(0, 0, 0, 0.4)',
  },
  wechat: {
    background: '#C0EDC6',
    text: '#0B0B0B',
    mutedText: '#6F8772',
    toolbar: 'rgba(192, 237, 198, 0.96)',
    separator: 'rgba(11, 11, 11, 0.14)',
    shadow: 'rgba(0, 0, 0, 0.18)',
    scrim: 'rgba(0, 0, 0, 0.4)',
  },
  blue: {
    background: '#ABCEE0',
    text: '#3D4C54',
    mutedText: '#7A94A1',
    toolbar: 'rgba(171, 206, 224, 0.96)',
    separator: 'rgba(61, 76, 84, 0.14)',
    shadow: 'rgba(0, 0, 0, 0.18)',
    scrim: 'rgba(0, 0, 0, 0.4)',
  },
  purple: {
    background: '#DBB8E2',
    text: '#68516C',
    mutedText: '#A78AAD',
    toolbar: 'rgba(219, 184, 226, 0.96)',
    separator: 'rgba(104, 81, 108, 0.14)',
    shadow: 'rgba(0, 0, 0, 0.18)',
    scrim: 'rgba(0, 0, 0, 0.4)',
  },
  brown: {
    background: '#DDC090',
    text: '#3E3422',
    mutedText: '#95815F',
    toolbar: 'rgba(221, 192, 144, 0.96)',
    separator: 'rgba(62, 52, 34, 0.14)',
    shadow: 'rgba(0, 0, 0, 0.18)',
    scrim: 'rgba(0, 0, 0, 0.4)',
  },
  ink: {
    background: '#000000',
    text: '#ADADAD',
    mutedText: '#666666',
    toolbar: 'rgba(0, 0, 0, 0.96)',
    separator: 'rgba(173, 173, 173, 0.14)',
    shadow: 'rgba(0, 0, 0, 0.45)',
    scrim: 'rgba(0, 0, 0, 0.5)',
  },
};

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

const FALLBACK_BACKGROUND: RgbColor = { r: 0xef, g: 0xe5, b: 0xd3 };

/** 浅色背景固定用深色正文，深色背景固定用浅色正文，避免人工选色造成低对比 */
const TEXT_ON_LIGHT_BACKGROUND: RgbColor = { r: 0x2a, g: 0x27, b: 0x23 };
const TEXT_ON_DARK_BACKGROUND: RgbColor = { r: 0xe4, g: 0xe1, b: 0xdb };

/** 解析 #rgb / #rrggbb，失败返回 null */
function parseHexColor(value: string): RgbColor | null {
  const hex = value.trim().replace(/^#/, '');

  if (!/^[0-9a-fA-F]{3}$/.test(hex) && !/^[0-9a-fA-F]{6}$/.test(hex)) {
    return null;
  }

  const full = hex.length === 3 ? hex.replace(/./g, (part) => part + part) : hex;

  return {
    r: Number.parseInt(full.slice(0, 2), 16),
    g: Number.parseInt(full.slice(2, 4), 16),
    b: Number.parseInt(full.slice(4, 6), 16),
  };
}

function toRgba(color: RgbColor, alpha: number): string {
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha})`;
}

/** 以底色为底混入覆盖色，ratio 为覆盖色占比 */
function mixColor(base: RgbColor, overlay: RgbColor, ratio: number): RgbColor {
  const weight = Math.min(1, Math.max(0, ratio));

  return {
    r: Math.round(base.r * (1 - weight) + overlay.r * weight),
    g: Math.round(base.g * (1 - weight) + overlay.g * weight),
    b: Math.round(base.b * (1 - weight) + overlay.b * weight),
  };
}

function normalizeHex(value: string, fallback: string): string {
  return parseHexColor(value) ? value.trim() : fallback;
}

/**
 * 由背景色派生完整配色：
 * 背景偏暗时正文切换为浅色字，次要文字按对比度混合，
 * 工具栏沿用背景色，分隔线与正文同色但降低透明度。
 */
export function buildCustomReaderPalette(colors: ReaderCustomColors): ReaderPalette {
  const background = parseHexColor(colors.background) ?? FALLBACK_BACKGROUND;
  const backgroundIsDark = background.r * 0.299 + background.g * 0.587 + background.b * 0.114 < 128;
  const text = backgroundIsDark ? TEXT_ON_DARK_BACKGROUND : TEXT_ON_LIGHT_BACKGROUND;
  const muted = mixColor(background, text, backgroundIsDark ? 0.6 : 0.45);

  return {
    background: normalizeHex(colors.background, READER_CUSTOM_COLORS_DEFAULT.background),
    text: toRgba(text, 1),
    mutedText: toRgba(muted, 1),
    toolbar: toRgba(background, 0.96),
    separator: toRgba(text, 0.14),
    shadow: 'rgba(0, 0, 0, 0.18)',
    scrim: 'rgba(0, 0, 0, 0.4)',
  };
}

/** 判断背景色是否为深色，用于毛玻璃材质等按背景明暗二选一的场景 */
export function isDarkReaderBackground(background: string): boolean {
  const rgb = parseHexColor(background);

  if (!rgb) {
    return false;
  }

  return rgb.r * 0.299 + rgb.g * 0.587 + rgb.b * 0.114 < 128;
}

/** 毛玻璃工具栏上叠加的主题色半透明遮罩，让文字颜色与主题保持一致 */
export function buildReaderToolbarVeil(background: string, alpha = 0.6): string {
  const rgb = parseHexColor(background) ?? FALLBACK_BACKGROUND;
  return toRgba(rgb, alpha);
}

/** 解析 rgb() / rgba() 颜色串，失败返回 null；自定义配色的正文色就是这种格式 */
function parseRgbFunction(value: string): RgbColor | null {
  const match =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+\s*)?\)$/i.exec(
      value.trim(),
    );

  if (!match) {
    return null;
  }

  return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]) };
}

/**
 * 把配色中的颜色换成指定不透明度，原色自带的透明度会被覆盖；无法解析时原样返回。
 * 阅读设置面板用它从正文色派生分组底板、控件轨道等填充色，让面板随阅读主题变化。
 */
export function withReaderColorAlpha(color: string, alpha: number): string {
  const rgb = parseHexColor(color) ?? parseRgbFunction(color);
  return rgb ? toRgba(rgb, alpha) : color;
}

/**
 * 朗读高亮只染文字，颜色按背景明暗二选一：
 * 浅色背景用深琥珀，深色背景用浅琥珀，保证在预设与自定义配色下都有对比。
 */
export function resolveReadingHighlightColor(background: string): string {
  const rgb = parseHexColor(background);

  if (!rgb) {
    return '#B45309';
  }

  const luminance = (rgb.r * 0.299 + rgb.g * 0.587 + rgb.b * 0.114) / 255;
  return luminance < 0.5 ? '#F0B85A' : '#B45309';
}

/** 读取主题配色；自定义主题按当前配色实时派生 */
export function resolveReaderPalette(
  theme: ReaderThemeKey,
  customColors: ReaderCustomColors = READER_CUSTOM_COLORS_DEFAULT,
): ReaderPalette {
  if (theme === 'custom') {
    return buildCustomReaderPalette(customColors);
  }

  return readerPalettes[theme] ?? readerPalettes.paper;
}
