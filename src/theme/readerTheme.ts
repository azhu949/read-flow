/**
 * 阅读器配色。
 *
 * 阅读页与系统浅色/深色主题解耦，使用独立的四套配色，
 * 由 readerSettingsStore 记录用户选择。所有色值集中在此文件，
 * 页面只能通过 getReaderPalette 读取。
 */

export type ReaderThemeKey = 'paper' | 'sepia' | 'night' | 'green';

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

export const READER_THEME_LABELS: Record<ReaderThemeKey, string> = {
  paper: '纸张',
  sepia: '护眼',
  night: '夜间',
  green: '青绿',
};

export const READER_THEME_ORDER: readonly ReaderThemeKey[] = ['paper', 'sepia', 'night', 'green'];

export const readerPalettes: Record<ReaderThemeKey, ReaderPalette> = {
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
};

export function getReaderPalette(theme: ReaderThemeKey): ReaderPalette {
  return readerPalettes[theme];
}
