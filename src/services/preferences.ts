import { createRepositories, getDatabase } from '@/database';
import { normalizeEdgeVoiceId } from '@/features/reader/tts/edgeVoices';
import {
  getBackgroundFileNameFromUri,
  resolveManagedBackgroundUri,
} from '@/services/readerBackgroundImage';
import {
  READER_BGM_DEFAULT_VOLUME,
  READER_BGM_TRACK_LIMIT,
  READER_BGM_VOLUME_RANGE,
  type ReaderBgmTrack,
} from '@/theme/readerBgm';
import {
  READER_FONT_LIMIT,
  READER_SYSTEM_FONT_ID,
  type ReaderFontRecord,
} from '@/theme/readerFonts';
import {
  READER_CUSTOM_COLORS_DEFAULT,
  READER_CUSTOM_THEMES_DEFAULT,
  READER_CUSTOM_THEME_LIMIT,
  type ReaderCustomThemeRecord,
} from '@/theme/readerTheme';
import { normalizeReaderClickActions, type ReaderClickAction } from '@/theme/readerClickActions';
import {
  normalizeReaderDoubleTapAction,
  normalizeReaderLongPressAction,
  type ReaderLongPressAction,
} from '@/theme/readerGestureActions';
import { normalizePageAnimationDuration } from '@/theme/readerPageAnimation';
import {
  normalizeSwipeDistanceRatio,
  normalizeSwipeVelocityThreshold,
} from '@/theme/readerGestureThresholds';
import {
  normalizeReaderScreenOrientation,
  type ReaderScreenOrientation,
} from '@/theme/readerScreenOrientation';
import {
  normalizeReaderBottomToolbarActions,
  normalizeReaderTopToolbarActions,
  type ReaderBottomToolbarAction,
  type ReaderTopToolbarAction,
} from '@/theme/readerToolbar';

/**
 * 用户偏好持久化。
 *
 * 阅读设置与书架偏好统一以 JSON 写入 app_settings，
 * 不新增表或字段，避免开发期升级数据库文件导致书架数据丢失。
 */

export type PersistedReaderMode = 'scroll' | 'slide' | 'simulation' | 'cover';
export type PersistedReaderTheme =
  'paper' | 'sepia' | 'night' | 'green' | 'wechat' | 'blue' | 'purple' | 'brown' | 'ink' | 'custom';
export type PersistedAutoReadMode = 'scroll' | 'cover' | 'direct';
export type PersistedSpeechEngine = 'system' | 'edge' | 'http';
export type PersistedHttpTtsMethod = 'GET' | 'POST';
export type PersistedFirstLineIndent = 0 | 2 | 4;
export type PersistedTitleWeight = 400 | 500 | 600 | 700;

/**
 * 阅读菜单的图片样式三档。
 * source：跟随书源（按 ruleContent.imageStyle 与图片参数渲染，行为与旧版本一致）；
 * FULL：铺满；SINGLE：单图独占一页。只作用于在线书源正文的图片块。
 */
export const READER_IMAGE_STYLES = ['source', 'FULL', 'SINGLE'] as const;
export type PersistedReaderImageStyle = (typeof READER_IMAGE_STYLES)[number];

/** 兼容旧数据与外部导入：无效图片样式回退为跟随书源 */
export function normalizeReaderImageStyle(value: unknown): PersistedReaderImageStyle {
  return typeof value === 'string' && (READER_IMAGE_STYLES as readonly string[]).includes(value)
    ? (value as PersistedReaderImageStyle)
    : 'source';
}

/** HTTP TTS 请求体默认模板：JSON 文本与语速 */
export const DEFAULT_HTTP_TTS_BODY = '{"text":"{jsonText}","speed":{speed}}';

/** 自定义 HTTP TTS 引擎条数上限 */
export const HTTP_TTS_ENGINE_LIMIT = 20;

/** 一条自定义 HTTP TTS 引擎 */
export interface PersistedHttpTtsEngine {
  id: string;
  name: string;
  /** 接口地址模板，支持 {text} / {rawText} / {jsonText} / {speed} */
  url: string;
  method: PersistedHttpTtsMethod;
  /** 请求头 JSON 文本 */
  headers: string;
  /** POST 请求体模板 */
  body: string;
}

/** 新建或编辑 HTTP TTS 引擎时的输入 */
export interface HttpTtsEngineDraft {
  name: string;
  url: string;
  method: PersistedHttpTtsMethod;
  headers: string;
  body: string;
}

export interface PersistedReaderSettings {
  mode: PersistedReaderMode;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  paddingHorizontal: number;
  /** 首行缩进字符数：0 / 2 / 4 */
  firstLineIndent: PersistedFirstLineIndent;
  /** 正文是否两端对齐 */
  fullJustify: boolean;
  /** 字距（em） */
  letterSpacing: number;
  /** 中文排版优化：标点规范化、分页与内嵌 HTML 特殊样式 */
  chineseTypography: boolean;
  /** 标题字号相对正文字号的倍率 */
  titleScale: number;
  /** 标题字重 */
  titleWeight: PersistedTitleWeight;
  /** 当前字体：'system' 或导入字体的 id */
  fontFamily: string;
  /** 用户导入的字体列表 */
  customFonts: ReaderFontRecord[];
  theme: PersistedReaderTheme;
  /** 用户保存的自定义主题列表 */
  customThemes: ReaderCustomThemeRecord[];
  /** 当前选中的自定义主题 id */
  activeCustomThemeId: string;
  /** 阅读配色是否跟随系统深浅色自动切换 */
  followSystemAppearance: boolean;
  /** 阅读背景图本地地址（持久化时仅保存文件名），空串表示未设置 */
  backgroundImageUri: string;
  /** 阅读菜单的图片样式：跟随书源 / 铺满 / 单图，只作用于在线书源正文 */
  imageStyle: PersistedReaderImageStyle;
  speechRate: number;
  /** 分页模式下按页切分朗读，读完当前页自动翻页并停顿一下 */
  readAloudByPage: boolean;
  /** 朗读时循环播放背景音乐 */
  bgmEnabled: boolean;
  /** 背景音乐音量 0~1 */
  bgmVolume: number;
  /** 用户导入的背景音乐列表 */
  bgmTracks: ReaderBgmTrack[];
  /** 当前选中的背景音乐 id，空串表示未选择 */
  bgmTrackId: string;
  autoCacheEnabled: boolean;
  autoCacheCount: number;
  /** 前向预读章数：读到当前章时向前补齐的章节数，0 表示不预读 */
  autoCachePreviousCount: number;
  autoReadMode: PersistedAutoReadMode;
  autoReadSeconds: number;
  /** 0 表示跟随系统亮度 */
  brightness: number;
  eyeCareStrength: number;
  /** 点击区域 3×3 九宫格动作，按 左上→右下 顺序 */
  clickActions: ReaderClickAction[];
  /** 双击动作，-1 表示无动作（不启用双击判定） */
  doubleTapAction: ReaderClickAction;
  /** 长按动作：'selection' 表示选词，其余复用点击动作编号 */
  longPressAction: ReaderLongPressAction;
  /** 翻页动画时长（毫秒），0 表示无动画 */
  animationDuration: number;
  /** 横向滑动翻页的位移阈值（屏宽比例） */
  swipeDistanceRatio: number;
  /** 横向滑动翻页的速度阈值（屏宽/秒） */
  swipeVelocityThreshold: number;
  /** 音量键翻页：iOS 原生监听，音量减下一页、音量加上一页 */
  volumeKeyPage: boolean;
  /** 阅读页屏幕方向：跟随系统 / 竖屏 / 横屏 / 反向竖屏 / 反向横屏 */
  screenOrientation: ReaderScreenOrientation;
  /** 沉浸阅读（工具栏隐藏）时隐藏状态栏 */
  hideStatusBar: boolean;
  /** 沉浸阅读时隐藏底部横条（iOS Home Indicator） */
  hideNavigationBar: boolean;
  /** 顶栏按钮显示与顺序 */
  toolbarTopActions: ReaderTopToolbarAction[];
  /** 底栏按钮显示与顺序（至少保留一个） */
  toolbarBottomActions: ReaderBottomToolbarAction[];
  /** 用户主动翻页成功时触发轻触震动反馈 */
  pageTurnVibration: boolean;
  /** 用户主动翻页成功时播放内置翻页音效 */
  pageTurnSound: boolean;
  /** 朗读引擎：系统语音、Edge 在线语音或自定义 HTTP 接口 */
  speechEngine: PersistedSpeechEngine;
  /** 选中的系统音色标识，空串表示自动选择中文音色 */
  speechVoiceId: string;
  /** Edge 在线语音音色标识 */
  edgeVoiceId: string;
  /** 自定义 HTTP TTS 引擎列表 */
  httpTtsEngines: PersistedHttpTtsEngine[];
  /** 当前选中的 HTTP TTS 引擎 id，空串表示未选择 */
  httpTtsEngineId: string;
}

export type PersistedShelfViewMode = 'grid' | 'list';
export type PersistedShelfSortKey = 'lastReadAt' | 'addedAt' | 'title' | 'author';

export interface PersistedBookshelfPreferences {
  viewMode: PersistedShelfViewMode;
  sortKey: PersistedShelfSortKey;
  favoriteOnly: boolean;
  /** 用户是否在书架手动切换过排序；为 false 时启动使用默认书架排序 */
  sortCustomized: boolean;
}

const READER_SETTINGS_KEY = 'preferences.reader';
const BOOKSHELF_PREFERENCES_KEY = 'preferences.bookshelf';
const WRITE_DEBOUNCE_MS = 250;

const READER_MODES: readonly PersistedReaderMode[] = ['scroll', 'slide', 'simulation', 'cover'];
const READER_THEMES: readonly PersistedReaderTheme[] = [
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
const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const READER_AUTO_READ_MODES: readonly PersistedAutoReadMode[] = ['scroll', 'cover', 'direct'];
const SPEECH_ENGINES: readonly PersistedSpeechEngine[] = ['system', 'edge', 'http'];
const HTTP_TTS_METHODS: readonly PersistedHttpTtsMethod[] = ['GET', 'POST'];
const SHELF_VIEW_MODES: readonly PersistedShelfViewMode[] = ['grid', 'list'];
const SHELF_SORT_KEYS: readonly PersistedShelfSortKey[] = [
  'lastReadAt',
  'addedAt',
  'title',
  'author',
];

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_PATTERN.test(value);
}

/**
 * 解析导入字体列表。
 * 旧版本只保存单款字体（customFontName / customFontUri），这里迁移为列表中的一条。
 */
function parseCustomFonts(value: Record<string, unknown>): ReaderFontRecord[] {
  if (Array.isArray(value.customFonts)) {
    return value.customFonts
      .flatMap((item): ReaderFontRecord[] => {
        const record = (item ?? {}) as Record<string, unknown>;

        if (
          typeof record.id !== 'string' ||
          typeof record.name !== 'string' ||
          typeof record.uri !== 'string' ||
          record.uri.length === 0
        ) {
          return [];
        }

        return [{ id: record.id, name: record.name, uri: record.uri }];
      })
      .slice(0, READER_FONT_LIMIT);
  }

  if (typeof value.customFontUri === 'string' && value.customFontUri.length > 0) {
    return [
      {
        id: 'font-migrated',
        name:
          typeof value.customFontName === 'string' && value.customFontName.length > 0
            ? value.customFontName
            : '自定义字体',
        uri: value.customFontUri,
      },
    ];
  }

  return [];
}

/**
 * 解析导入背景音乐列表；非法记录跳过，数量限制在上限内。
 */
function parseBgmTracks(value: Record<string, unknown>): ReaderBgmTrack[] {
  if (!Array.isArray(value.bgmTracks)) {
    return [];
  }

  return value.bgmTracks
    .flatMap((item): ReaderBgmTrack[] => {
      const record = (item ?? {}) as Record<string, unknown>;

      if (
        typeof record.id !== 'string' ||
        record.id.length === 0 ||
        typeof record.name !== 'string' ||
        typeof record.uri !== 'string' ||
        record.uri.length === 0
      ) {
        return [];
      }

      return [{ id: record.id, name: record.name.slice(0, 80), uri: record.uri }];
    })
    .slice(0, READER_BGM_TRACK_LIMIT);
}

/**
 * 解析自定义主题列表；没有记录时由旧版单背景色迁移为一条。
 */
function parseCustomThemes(value: Record<string, unknown>): ReaderCustomThemeRecord[] {
  if (Array.isArray(value.customThemes)) {
    const parsed = value.customThemes
      .flatMap((item): ReaderCustomThemeRecord[] => {
        const record = (item ?? {}) as Record<string, unknown>;

        if (
          typeof record.id !== 'string' ||
          record.id.length === 0 ||
          typeof record.name !== 'string' ||
          record.name.length === 0 ||
          !isHexColor(record.background)
        ) {
          return [];
        }

        return [
          {
            id: record.id,
            name: record.name.slice(0, 20),
            background: record.background,
          },
        ];
      })
      .slice(0, READER_CUSTOM_THEME_LIMIT);

    if (parsed.length > 0) {
      return parsed;
    }
  }

  const legacy = isHexColor(value.customBackground)
    ? value.customBackground
    : READER_CUSTOM_COLORS_DEFAULT.background;

  return [
    {
      id: READER_CUSTOM_THEMES_DEFAULT[0].id,
      name: READER_CUSTOM_THEMES_DEFAULT[0].name,
      background: legacy,
    },
  ];
}

/**
 * 解析 HTTP TTS 引擎列表。
 * 旧版只保存一条接口地址，这里迁移为列表中的第一条。
 */
function parseHttpTtsEngines(value: Record<string, unknown>): PersistedHttpTtsEngine[] {
  if (Array.isArray(value.httpTtsEngines)) {
    return value.httpTtsEngines
      .flatMap((item, index): PersistedHttpTtsEngine[] => {
        const record = (item ?? {}) as Record<string, unknown>;
        const url = typeof record.url === 'string' ? record.url.trim().slice(0, 2000) : '';

        if (!url) {
          return [];
        }

        return [
          {
            id: typeof record.id === 'string' && record.id.length > 0 ? record.id : `tts-${index}`,
            name: typeof record.name === 'string' ? record.name.slice(0, 40) : '',
            url,
            method: isOneOf(HTTP_TTS_METHODS, record.method) ? record.method : 'GET',
            headers: typeof record.headers === 'string' ? record.headers.slice(0, 4000) : '',
            body:
              typeof record.body === 'string' ? record.body.slice(0, 4000) : DEFAULT_HTTP_TTS_BODY,
          },
        ];
      })
      .slice(0, HTTP_TTS_ENGINE_LIMIT);
  }

  const legacyUrl =
    typeof value.httpTtsUrl === 'string' ? value.httpTtsUrl.trim().slice(0, 2000) : '';

  if (legacyUrl) {
    return [
      {
        id: 'tts-legacy',
        name: '默认接口',
        url: legacyUrl,
        method: isOneOf(HTTP_TTS_METHODS, value.httpTtsMethod) ? value.httpTtsMethod : 'GET',
        headers:
          typeof value.httpTtsHeaders === 'string' ? value.httpTtsHeaders.slice(0, 4000) : '',
        body:
          typeof value.httpTtsBody === 'string'
            ? value.httpTtsBody.slice(0, 4000)
            : DEFAULT_HTTP_TTS_BODY,
      },
    ];
  }

  return [];
}

function parseJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) {
    return null;
  }

  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * 解析背景图地址：持久化值为文件名，兼容旧版完整绝对路径，
 * 按文件名在当前 backgrounds/ 目录中找回。仅接受真实存在的文件，其余视为未设置。
 */
function parseBackgroundImageUri(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    return '';
  }

  const raw = value.slice(0, 1000);
  const fileName =
    raw.includes('/') || raw.includes('\\') ? getBackgroundFileNameFromUri(raw) : raw;

  return fileName ? resolveManagedBackgroundUri(fileName) : '';
}

/** 读取阅读设置；没有记录或数据损坏时返回 null，由 store 使用默认值 */
export async function loadReaderSettings(): Promise<PersistedReaderSettings | null> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const value = parseJson(await repositories.settings.get(READER_SETTINGS_KEY));

    if (!value) {
      return null;
    }

    const customThemes = parseCustomThemes(value);
    const activeCustomThemeId =
      typeof value.activeCustomThemeId === 'string' &&
      customThemes.some((item) => item.id === value.activeCustomThemeId)
        ? value.activeCustomThemeId
        : customThemes[0].id;
    const httpTtsEngines = parseHttpTtsEngines(value);
    const httpTtsEngineId =
      typeof value.httpTtsEngineId === 'string' &&
      httpTtsEngines.some((engine) => engine.id === value.httpTtsEngineId)
        ? value.httpTtsEngineId
        : (httpTtsEngines[0]?.id ?? '');
    const bgmTracks = parseBgmTracks(value);
    const bgmTrackId =
      typeof value.bgmTrackId === 'string' &&
      bgmTracks.some((track) => track.id === value.bgmTrackId)
        ? value.bgmTrackId
        : (bgmTracks[0]?.id ?? '');

    return {
      mode: isOneOf(READER_MODES, value.mode) ? value.mode : 'scroll',
      fontSize: Math.round(clampNumber(value.fontSize, 12, 32, 18)),
      lineHeight: clampNumber(value.lineHeight, 1.2, 2.4, 1.6),
      paragraphSpacing: clampNumber(value.paragraphSpacing, 0, 2, 0.6),
      paddingHorizontal: clampNumber(value.paddingHorizontal, 0, 60, 20),
      firstLineIndent:
        value.firstLineIndent === 0 || value.firstLineIndent === 2 || value.firstLineIndent === 4
          ? value.firstLineIndent
          : 2,
      fullJustify: typeof value.fullJustify === 'boolean' ? value.fullJustify : true,
      letterSpacing: Math.round(clampNumber(value.letterSpacing, -0.2, 0.4, 0) * 100) / 100,
      chineseTypography: value.chineseTypography === true,
      titleScale: Math.round(clampNumber(value.titleScale, 1, 1.6, 1.22) * 100) / 100,
      titleWeight:
        value.titleWeight === 400 ||
        value.titleWeight === 500 ||
        value.titleWeight === 600 ||
        value.titleWeight === 700
          ? value.titleWeight
          : 600,
      fontFamily: typeof value.fontFamily === 'string' ? value.fontFamily : READER_SYSTEM_FONT_ID,
      customFonts: parseCustomFonts(value),
      theme: isOneOf(READER_THEMES, value.theme) ? value.theme : 'paper',
      customThemes,
      activeCustomThemeId,
      followSystemAppearance: value.followSystemAppearance === true,
      backgroundImageUri: parseBackgroundImageUri(value.backgroundImageUri),
      // 旧记录没有该字段：回退跟随书源，不影响已有设置
      imageStyle: normalizeReaderImageStyle(value.imageStyle),
      speechRate: clampNumber(value.speechRate, 0.5, 2, 1),
      readAloudByPage: value.readAloudByPage === true,
      bgmEnabled: value.bgmEnabled === true,
      bgmVolume:
        Math.round(
          clampNumber(
            value.bgmVolume,
            READER_BGM_VOLUME_RANGE.min,
            READER_BGM_VOLUME_RANGE.max,
            READER_BGM_DEFAULT_VOLUME,
          ) * 100,
        ) / 100,
      bgmTracks,
      bgmTrackId,
      autoCacheEnabled: typeof value.autoCacheEnabled === 'boolean' ? value.autoCacheEnabled : true,
      autoCacheCount: Math.round(clampNumber(value.autoCacheCount, 0, 20, 5)),
      autoCachePreviousCount: Math.round(clampNumber(value.autoCachePreviousCount, 0, 20, 0)),
      autoReadMode: isOneOf(READER_AUTO_READ_MODES, value.autoReadMode)
        ? value.autoReadMode
        : 'scroll',
      autoReadSeconds: Math.round(clampNumber(value.autoReadSeconds, 1, 60, 10)),
      brightness: clampNumber(value.brightness, 0, 1, 0),
      eyeCareStrength: clampNumber(value.eyeCareStrength, 0, 0.6, 0),
      clickActions: normalizeReaderClickActions(value.clickActions),
      doubleTapAction: normalizeReaderDoubleTapAction(value.doubleTapAction),
      longPressAction: normalizeReaderLongPressAction(value.longPressAction),
      animationDuration: normalizePageAnimationDuration(value.animationDuration),
      swipeDistanceRatio: normalizeSwipeDistanceRatio(value.swipeDistanceRatio),
      swipeVelocityThreshold: normalizeSwipeVelocityThreshold(value.swipeVelocityThreshold),
      volumeKeyPage: value.volumeKeyPage === true,
      screenOrientation: normalizeReaderScreenOrientation(value.screenOrientation),
      hideStatusBar: typeof value.hideStatusBar === 'boolean' ? value.hideStatusBar : true,
      hideNavigationBar: value.hideNavigationBar === true,
      toolbarTopActions: normalizeReaderTopToolbarActions(value.toolbarTopActions),
      toolbarBottomActions: normalizeReaderBottomToolbarActions(value.toolbarBottomActions),
      pageTurnVibration: value.pageTurnVibration === true,
      pageTurnSound: value.pageTurnSound === true,
      speechEngine: isOneOf(SPEECH_ENGINES, value.speechEngine) ? value.speechEngine : 'system',
      speechVoiceId: typeof value.speechVoiceId === 'string' ? value.speechVoiceId : '',
      edgeVoiceId: normalizeEdgeVoiceId(value.edgeVoiceId),
      httpTtsEngines,
      httpTtsEngineId,
    };
  } catch {
    return null;
  }
}

export async function saveReaderSettings(settings: PersistedReaderSettings): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const persisted: PersistedReaderSettings = {
      ...settings,
      backgroundImageUri: getBackgroundFileNameFromUri(settings.backgroundImageUri) ?? '',
    };

    await repositories.settings.set(READER_SETTINGS_KEY, JSON.stringify(persisted));
  } catch {
    // 偏好保存失败不影响当前会话，下次修改会再次尝试
  }
}

let readerSaveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingReaderSettings: PersistedReaderSettings | null = null;

/** 阅读设置改动较频繁（字号、行距、语速），合并成一次写入 */
export function queueReaderSettingsSave(settings: PersistedReaderSettings): void {
  pendingReaderSettings = settings;

  if (readerSaveTimer) {
    return;
  }

  readerSaveTimer = setTimeout(() => {
    readerSaveTimer = null;
    const pending = pendingReaderSettings;
    pendingReaderSettings = null;

    if (pending) {
      void saveReaderSettings(pending);
    }
  }, WRITE_DEBOUNCE_MS);
}

async function loadBookshelfPreferencesInternal(): Promise<PersistedBookshelfPreferences | null> {
  const db = await getDatabase();
  const repositories = createRepositories(db);
  const value = parseJson(await repositories.settings.get(BOOKSHELF_PREFERENCES_KEY));

  if (!value) {
    return null;
  }

  const sortKey = isOneOf(SHELF_SORT_KEYS, value.sortKey) ? value.sortKey : 'lastReadAt';

  return {
    viewMode: isOneOf(SHELF_VIEW_MODES, value.viewMode) ? value.viewMode : 'grid',
    sortKey,
    favoriteOnly: typeof value.favoriteOnly === 'boolean' ? value.favoriteOnly : false,
    // 旧记录没有该标记：非默认排序视为用户手动切换过，避免升级后被默认排序覆盖
    sortCustomized:
      typeof value.sortCustomized === 'boolean' ? value.sortCustomized : sortKey !== 'lastReadAt',
  };
}

/** 读取书架偏好；没有记录或数据损坏时返回 null */
export async function loadBookshelfPreferences(): Promise<PersistedBookshelfPreferences | null> {
  try {
    return await loadBookshelfPreferencesInternal();
  } catch {
    return null;
  }
}

export async function saveBookshelfPreferences(
  preferences: PersistedBookshelfPreferences,
): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    await repositories.settings.set(BOOKSHELF_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // 同上，保存失败不阻断用户操作
  }
}

let shelfSaveChain: Promise<void> = Promise.resolve();
let shelfSaveGeneration = 0;

/**
 * 书架视图、排序与收藏筛选变化后立即排队写入。
 *
 * 数据很小且改动不频繁，不再做防抖：避免用户改完偏好后马上退出应用，
 * 定时器还没触发就丢失。按调用顺序串行写入，保证最后一次改动落盘。
 */
export function queueBookshelfPreferencesSave(preferences: PersistedBookshelfPreferences): void {
  const generation = shelfSaveGeneration;

  shelfSaveChain = shelfSaveChain.then(() => {
    if (generation !== shelfSaveGeneration) {
      return;
    }

    return saveBookshelfPreferences(preferences);
  });
}

/** 恢复备份前丢弃尚未落盘的旧设置快照，避免覆盖刚写入的偏好 */
export function cancelPendingPreferenceSaves(): void {
  if (readerSaveTimer) {
    clearTimeout(readerSaveTimer);
    readerSaveTimer = null;
  }

  pendingReaderSettings = null;

  // 队列中尚未执行的旧快照按代际丢弃
  shelfSaveGeneration += 1;
}
