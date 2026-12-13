import { create } from 'zustand';

import {
  DEFAULT_HTTP_TTS_BODY,
  queueReaderSettingsSave,
  type PersistedHttpTtsMethod,
  type PersistedSpeechEngine,
} from '@/services/preferences';
import {
  READER_FONT_LIMIT,
  READER_SYSTEM_FONT_ID,
  type ReaderFontRecord,
} from '@/theme/readerFonts';
import {
  READER_CUSTOM_COLORS_DEFAULT,
  type ReaderCustomColors,
  type ReaderThemeKey,
} from '@/theme/readerTheme';

/**
 * 阅读器设置。字段与架构文档中的 ReaderConfig 保持一致，
 * Phase 2 起接入阅读器渲染层，Phase 6 增加字体、行距与朗读语速。
 */

export type ReaderMode = 'scroll' | 'slide' | 'simulation' | 'cover';

export type { ReaderFontRecord } from '@/theme/readerFonts';
export type { ReaderThemeKey } from '@/theme/readerTheme';
export { READER_THEME_LABELS, READER_THEME_ORDER } from '@/theme/readerTheme';

export const READER_MODE_LABELS: Record<ReaderMode, string> = {
  scroll: '上下滚动',
  slide: '普通翻页',
  simulation: '仿真翻页',
  cover: '覆盖翻页',
};

export const READER_MODE_ORDER: readonly ReaderMode[] = ['scroll', 'slide', 'simulation', 'cover'];

export const FONT_SIZE_RANGE = { min: 12, max: 32 } as const;
export const LINE_HEIGHT_RANGE = { min: 1.2, max: 2.4 } as const;
/** 朗读语速滑块范围 */
export const SPEECH_RATE_RANGE = { min: 0.5, max: 2, step: 0.05 } as const;

export type SpeechEngine = PersistedSpeechEngine;
export type HttpTtsMethod = PersistedHttpTtsMethod;

export const SPEECH_ENGINE_ORDER: readonly SpeechEngine[] = ['system', 'http'];

export const SPEECH_ENGINE_LABELS: Record<SpeechEngine, string> = {
  system: '系统语音',
  http: 'HTTP 接口',
};

export const HTTP_TTS_METHOD_ORDER: readonly HttpTtsMethod[] = ['GET', 'POST'];
/** 自动缓存后续章节时可选的数量 */
export const AUTO_CACHE_COUNT_OPTIONS = [1, 3, 5, 10] as const;

export type AutoReadMode = 'scroll' | 'cover' | 'direct';

export const AUTO_READ_MODE_ORDER: readonly AutoReadMode[] = ['scroll', 'cover', 'direct'];

export const AUTO_READ_MODE_LABELS: Record<AutoReadMode, string> = {
  scroll: '滚动',
  cover: '覆盖',
  direct: '直接翻页',
};

/** 自动翻页间隔（秒），也是滚动方式下滚完一屏所需的秒数 */
export const AUTO_READ_SECONDS_RANGE = { min: 1, max: 60, step: 1 } as const;

export const AUTO_READ_DEFAULT_SECONDS = 10;

/** 亮度调节范围；store 里 0 表示跟随系统 */
export const BRIGHTNESS_RANGE = { min: 0.2, max: 1, step: 0.05 } as const;

/** 护眼遮罩强度上限，0 表示关闭 */
export const EYE_CARE_RANGE = { min: 0, max: 0.6, step: 0.05 } as const;

/** 睡眠定时可选分钟数 */
export const SLEEP_TIMER_OPTIONS = [15, 30, 60] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function roundTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface ReaderSettingsState {
  mode: ReaderMode;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  paddingHorizontal: number;
  /** 当前字体：'system' 或导入字体的 id */
  fontFamily: string;
  /** 用户导入的字体列表 */
  customFonts: ReaderFontRecord[];
  theme: ReaderThemeKey;
  /** 自定义主题的正文背景色，文字色按背景明暗自动适配 */
  customBackground: string;
  speechRate: number;
  /** 朗读引擎：系统语音或用户配置的 HTTP 接口 */
  speechEngine: SpeechEngine;
  /** 选中的系统音色标识，空串表示自动选择中文音色 */
  speechVoiceId: string;
  /** HTTP TTS 接口地址模板 */
  httpTtsUrl: string;
  httpTtsMethod: HttpTtsMethod;
  /** 请求头 JSON 文本 */
  httpTtsHeaders: string;
  /** POST 请求体模板 */
  httpTtsBody: string;
  /** 阅读时自动缓存后续章节 */
  autoCacheEnabled: boolean;
  /** 自动缓存的后文章节数 */
  autoCacheCount: number;
  autoReadMode: AutoReadMode;
  autoReadSeconds: number;
  /** 0 表示跟随系统亮度 */
  brightness: number;
  /** 护眼遮罩强度，0 表示关闭 */
  eyeCareStrength: number;
  setMode: (mode: ReaderMode) => void;
  setFontSize: (size: number) => void;
  increaseFontSize: () => void;
  decreaseFontSize: () => void;
  setLineHeight: (value: number) => void;
  increaseLineHeight: () => void;
  decreaseLineHeight: () => void;
  setFontFamily: (fontFamily: string) => void;
  /** 追加导入字体并立即选中 */
  addCustomFont: (font: ReaderFontRecord) => void;
  /** 移除导入字体；若正在使用则回到系统字体 */
  removeCustomFont: (id: string) => void;
  setTheme: (theme: ReaderThemeKey) => void;
  /** 只更新背景色，正文颜色由配色派生 */
  setCustomColors: (colors: Partial<ReaderCustomColors>) => void;
  setSpeechRate: (rate: number) => void;
  setSpeechEngine: (engine: SpeechEngine) => void;
  setSpeechVoiceId: (voiceId: string) => void;
  setHttpTtsUrl: (url: string) => void;
  setHttpTtsMethod: (method: HttpTtsMethod) => void;
  setHttpTtsHeaders: (headers: string) => void;
  setHttpTtsBody: (body: string) => void;
  setAutoCacheEnabled: (enabled: boolean) => void;
  setAutoCacheCount: (count: number) => void;
  setAutoReadMode: (mode: AutoReadMode) => void;
  setAutoReadSeconds: (seconds: number) => void;
  setBrightness: (value: number) => void;
  setEyeCareStrength: (value: number) => void;
  reset: () => void;
}

const defaultSettings = {
  mode: 'scroll' as ReaderMode,
  fontSize: 18,
  lineHeight: 1.6,
  paragraphSpacing: 0.6,
  paddingHorizontal: 20,
  fontFamily: READER_SYSTEM_FONT_ID,
  customFonts: [] as ReaderFontRecord[],
  theme: 'paper' as ReaderThemeKey,
  customBackground: READER_CUSTOM_COLORS_DEFAULT.background,
  speechRate: 1,
  speechEngine: 'system' as SpeechEngine,
  speechVoiceId: '',
  httpTtsUrl: '',
  httpTtsMethod: 'GET' as HttpTtsMethod,
  httpTtsHeaders: '',
  httpTtsBody: DEFAULT_HTTP_TTS_BODY,
  autoCacheEnabled: true,
  autoCacheCount: 5,
  autoReadMode: 'scroll' as AutoReadMode,
  autoReadSeconds: AUTO_READ_DEFAULT_SECONDS,
  brightness: 0,
  eyeCareStrength: 0,
};

export const useReaderSettingsStore = create<ReaderSettingsState>((set) => ({
  ...defaultSettings,

  setMode: (mode) => set({ mode }),

  setFontSize: (fontSize) =>
    set({ fontSize: clamp(Math.round(fontSize), FONT_SIZE_RANGE.min, FONT_SIZE_RANGE.max) }),

  increaseFontSize: () =>
    set((state) => ({
      fontSize: clamp(state.fontSize + 1, FONT_SIZE_RANGE.min, FONT_SIZE_RANGE.max),
    })),

  decreaseFontSize: () =>
    set((state) => ({
      fontSize: clamp(state.fontSize - 1, FONT_SIZE_RANGE.min, FONT_SIZE_RANGE.max),
    })),

  setLineHeight: (lineHeight) =>
    set({
      lineHeight: clamp(roundOneDecimal(lineHeight), LINE_HEIGHT_RANGE.min, LINE_HEIGHT_RANGE.max),
    }),

  increaseLineHeight: () =>
    set((state) => ({
      lineHeight: clamp(
        roundOneDecimal(state.lineHeight + 0.1),
        LINE_HEIGHT_RANGE.min,
        LINE_HEIGHT_RANGE.max,
      ),
    })),

  decreaseLineHeight: () =>
    set((state) => ({
      lineHeight: clamp(
        roundOneDecimal(state.lineHeight - 0.1),
        LINE_HEIGHT_RANGE.min,
        LINE_HEIGHT_RANGE.max,
      ),
    })),

  setFontFamily: (fontFamily) => set({ fontFamily }),

  addCustomFont: (font) =>
    set((state) => ({
      customFonts: [...state.customFonts.filter((item) => item.id !== font.id), font].slice(
        -READER_FONT_LIMIT,
      ),
      fontFamily: font.id,
    })),

  removeCustomFont: (id) =>
    set((state) => ({
      customFonts: state.customFonts.filter((item) => item.id !== id),
      fontFamily: state.fontFamily === id ? READER_SYSTEM_FONT_ID : state.fontFamily,
    })),

  setTheme: (theme) => set({ theme }),

  setCustomColors: (colors) =>
    set((state) => ({
      customBackground: colors.background ?? state.customBackground,
    })),

  setSpeechRate: (speechRate) =>
    set({
      speechRate: clamp(roundTwoDecimals(speechRate), SPEECH_RATE_RANGE.min, SPEECH_RATE_RANGE.max),
    }),

  setSpeechEngine: (speechEngine) => set({ speechEngine }),

  setSpeechVoiceId: (speechVoiceId) => set({ speechVoiceId }),

  setHttpTtsUrl: (httpTtsUrl) => set({ httpTtsUrl: httpTtsUrl.slice(0, 2000) }),

  setHttpTtsMethod: (httpTtsMethod) => set({ httpTtsMethod }),

  setHttpTtsHeaders: (httpTtsHeaders) => set({ httpTtsHeaders: httpTtsHeaders.slice(0, 4000) }),

  setHttpTtsBody: (httpTtsBody) => set({ httpTtsBody: httpTtsBody.slice(0, 4000) }),

  setAutoCacheEnabled: (autoCacheEnabled) => set({ autoCacheEnabled }),

  setAutoCacheCount: (autoCacheCount) =>
    set({
      autoCacheCount: clamp(
        Math.round(autoCacheCount),
        AUTO_CACHE_COUNT_OPTIONS[0],
        AUTO_CACHE_COUNT_OPTIONS[AUTO_CACHE_COUNT_OPTIONS.length - 1],
      ),
    }),

  setAutoReadMode: (autoReadMode) => set({ autoReadMode }),

  setAutoReadSeconds: (autoReadSeconds) =>
    set({
      autoReadSeconds: clamp(
        Math.round(autoReadSeconds),
        AUTO_READ_SECONDS_RANGE.min,
        AUTO_READ_SECONDS_RANGE.max,
      ),
    }),

  /** 0 表示恢复跟随系统，其余值限制在可调范围内 */
  setBrightness: (brightness) =>
    set({
      brightness:
        brightness <= 0
          ? 0
          : clamp(roundTwoDecimals(brightness), BRIGHTNESS_RANGE.min, BRIGHTNESS_RANGE.max),
    }),

  setEyeCareStrength: (eyeCareStrength) =>
    set({
      eyeCareStrength: clamp(
        roundTwoDecimals(eyeCareStrength),
        EYE_CARE_RANGE.min,
        EYE_CARE_RANGE.max,
      ),
    }),

  reset: () => set({ ...defaultSettings }),
}));

/**
 * 任一可持久化字段变化后合并写入数据库。
 * 只比较设置字段，避免 actions 引用变化触发无意义写入。
 */
useReaderSettingsStore.subscribe((state, previous) => {
  if (
    state.mode === previous.mode &&
    state.fontSize === previous.fontSize &&
    state.lineHeight === previous.lineHeight &&
    state.paragraphSpacing === previous.paragraphSpacing &&
    state.paddingHorizontal === previous.paddingHorizontal &&
    state.fontFamily === previous.fontFamily &&
    state.theme === previous.theme &&
    state.customBackground === previous.customBackground &&
    state.customFonts === previous.customFonts &&
    state.speechRate === previous.speechRate &&
    state.speechEngine === previous.speechEngine &&
    state.speechVoiceId === previous.speechVoiceId &&
    state.httpTtsUrl === previous.httpTtsUrl &&
    state.httpTtsMethod === previous.httpTtsMethod &&
    state.httpTtsHeaders === previous.httpTtsHeaders &&
    state.httpTtsBody === previous.httpTtsBody &&
    state.autoCacheEnabled === previous.autoCacheEnabled &&
    state.autoCacheCount === previous.autoCacheCount &&
    state.autoReadMode === previous.autoReadMode &&
    state.autoReadSeconds === previous.autoReadSeconds &&
    state.brightness === previous.brightness &&
    state.eyeCareStrength === previous.eyeCareStrength
  ) {
    return;
  }

  queueReaderSettingsSave({
    mode: state.mode,
    fontSize: state.fontSize,
    lineHeight: state.lineHeight,
    paragraphSpacing: state.paragraphSpacing,
    paddingHorizontal: state.paddingHorizontal,
    fontFamily: state.fontFamily,
    theme: state.theme,
    customBackground: state.customBackground,
    customFonts: state.customFonts,
    speechRate: state.speechRate,
    speechEngine: state.speechEngine,
    speechVoiceId: state.speechVoiceId,
    httpTtsUrl: state.httpTtsUrl,
    httpTtsMethod: state.httpTtsMethod,
    httpTtsHeaders: state.httpTtsHeaders,
    httpTtsBody: state.httpTtsBody,
    autoCacheEnabled: state.autoCacheEnabled,
    autoCacheCount: state.autoCacheCount,
    autoReadMode: state.autoReadMode,
    autoReadSeconds: state.autoReadSeconds,
    brightness: state.brightness,
    eyeCareStrength: state.eyeCareStrength,
  });
});
