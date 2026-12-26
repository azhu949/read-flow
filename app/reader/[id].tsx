import * as Brightness from 'expo-brightness';
import * as Clipboard from 'expo-clipboard';
import { useKeepAwake } from 'expo-keep-awake';
import { Image } from 'expo-image';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import {
  BookOpen,
  Bookmark as BookmarkIcon,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Copy,
  Headphones,
  Highlighter,
  MoreVertical,
  Pencil,
  RotateCcw,
  Search,
  Trash,
  User,
  X,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  FlatList,
  Linking,
  Modal,
  Pressable,
  StatusBar as RNStatusBar,
  StyleSheet,
  TextInput,
  useColorScheme,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ActionSheet } from '@/components/ui/ActionSheet';
import { AppText } from '@/components/ui/AppText';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { CatalogDisclosure } from '@/features/reader/components/CatalogDisclosure';
import {
  buildCatalogItems,
  filterCatalogItems,
  toggleCatalogBranch,
  type CatalogListItem,
} from '@/features/reader/utils/chapterCatalog';
import type { ChapterContentPatch } from '@/database';
import type { Bookmark, Chapter, ChapterHighlight } from '@/domain';
import type { LegadoChapterUpdate, LegadoJsAction } from '@/engine/legado-js/types';
import { parseLegadoImageParams } from '@/engine/source/legadoImageParams';
import { chapterThemeFingerprint, isCurrentChapterTheme } from '@/engine/legado-js/readBookConfig';
import { isMediaManifestText } from '@/engine/source/legadoMediaSource';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { BookmarkEditPanel } from '@/features/bookmarks/BookmarkEditPanel';
import { getBookmarkStyleColor } from '@/features/bookmarks/bookmarkStyles';
import {
  HighlightEditPanel,
  type HighlightEditInput,
} from '@/features/highlights/HighlightEditPanel';
import {
  getHighlightColorValue,
  getHighlightStyleLabel,
} from '@/features/highlights/highlightStyles';
import { AutoReadPanel } from '@/features/reader/components/AutoReadPanel';
import { AutoReadProgressBar } from '@/features/reader/components/AutoReadProgressBar';
import { ChapterAudioBar, useChapterAudio } from '@/features/reader/components/ChapterAudioBar';
import {
  ChapterVideoPlayer,
  VideoPlayerOverlay,
  type ChapterVideoPlayerHandle,
} from '@/features/reader/components/ChapterVideoPlayer';
import { ChapterCommentsPanel } from '@/features/reader/components/ChapterCommentsPanel';
import { ChapterContentEditor } from '@/features/reader/components/ChapterContentEditor';
import {
  ChapterExtrasSheet,
  hasChapterExtras,
} from '@/features/reader/components/ChapterExtrasSheet';
import { ChapterProgressBar } from '@/features/reader/components/ChapterProgressBar';
import { useDanmakuSettings } from '@/features/reader/useDanmakuSettings';
import {
  READER_GLASS_CONTROL_SIZE,
  ReaderEdgeFade,
  ReaderGlass,
  ReaderGlassButton,
} from '@/features/reader/components/ReaderGlass';
import { ReaderPageStatus } from '@/features/reader/components/ReaderPageStatus';
import { ReaderImageViewer } from '@/features/reader/components/ReaderImageViewer';
import { ReaderSettingsPanel } from '@/features/reader/components/ReaderSettingsPanel';
import { ReplaceHitsPanel } from '@/features/reader/components/ReplaceHitsPanel';
import { TtsBar } from '@/features/reader/components/TtsBar';
import { TtsFullscreen } from '@/features/reader/components/TtsFullscreen';
import { TtsPanel } from '@/features/reader/components/TtsPanel';
import {
  WebReaderView,
  type ReaderLayoutInfo,
  type ReaderReviewContext,
  type ReaderReviewKind,
  type ReaderSearchInfo,
  type ReaderSelectionInfo,
  type ReaderTagMark,
  type WebPageTurnMode,
  type WebReaderHandle,
  type WebScrollInfo,
  type WebUserTurnInfo,
} from '@/features/reader/components/WebReaderView';
import { useReaderBgm } from '@/features/reader/tts/useReaderBgm';
import { useReaderTts, type ReaderTtsParagraph } from '@/features/reader/tts/useReaderTts';
import {
  buildSpeechPageQueue,
  buildSpeechPageQueueFromPosition,
  type ReaderPageStart,
} from '@/features/reader/tts/pageSpeech';
import {
  formatChapterContent,
  type FormattedChapterText,
} from '@/features/reader/utils/formatChapter';
import {
  createHighlightResolver,
  resolveHighlightAnchor,
} from '@/features/reader/utils/highlightAnchor';
import { matchTagRule, toMarkColor } from '@/features/reader/utils/tagMarks';
import { computeTocScrollRuler } from '@/features/reader/utils/tocScrollRuler';
import {
  chapterPlaybackFallback,
  isHttpVideoUrl,
  parsePlayUrlSource,
  playbackUrlLine,
  PLAYBACK_HEADER_ERROR,
} from '@/features/reader/utils/videoSource';
import { addChapterBookmark, loadBookmarks, removeBookmark } from '@/services/bookmarks';
import { setBookFavorite } from '@/services/bookshelf';
import {
  canEditChapterContent,
  isChapterContentEdited,
  restoreChapterContent,
  saveChapterEdit,
} from '@/services/chapterEdit';
import { loadChapterCommentSummary, type ChapterCommentSummary } from '@/services/chapterComments';
import { buildDictQueryUrl, type DictRule } from '@/services/dictRules';
import {
  clearOnlineBookContent,
  cacheOnlineBookContent,
  formatRelocationNotice,
  refreshOnlineBook,
  refreshOnlineCatalog,
} from '@/services/onlineBook';
import {
  dispatchSourceCallback,
  hasSourceCustomButton,
  hasSourcePayAction,
  runSourcePayAction,
  SOURCE_CALLBACK_EVENTS,
} from '@/services/sourceCallback';
import { consumeBookSourceSwitch } from '@/services/sourceSwitch';
import { openSourceBrowserPage } from '@/services/sourceBrowser';
import { runSourceImageAction } from '@/services/sourceImageAction';
import { appendSourceDebugLog } from '@/services/sourceDebugLogs';
import {
  applyCatalogChapterUpdates,
  applySourceChapterUpdate,
  loadChapterContent,
  loadReaderSession,
  loadVideoPlaybackHeaders,
  saveReadingProgress,
  type ReaderSession,
} from '@/services/reader';
import {
  searchCachedChapterContents,
  type BookSearchResult,
  type ChapterSearchHit,
} from '@/services/readerSearch';
import {
  addHighlight,
  loadBookHighlights,
  loadChapterHighlights,
  removeHighlight,
  updateHighlight,
} from '@/services/readerHighlights';
import { readReaderFontDataUrl } from '@/services/readerFonts';
import { readReaderBackgroundDataUrl } from '@/services/readerBackgroundImage';
import { playPageTurnFeedback } from '@/services/readerPageFeedback';
import { applyReplaceRulesToFormatted } from '@/services/replaceRules';
import {
  applyReaderScreenOrientation,
  lockPortraitOrientation,
} from '@/services/screenOrientation';
import {
  isVolumeKeyPagingSupported,
  startVolumeKeyPaging,
  stopVolumeKeyPaging,
  subscribeVolumeKeyPaging,
} from '@/services/volumeKeyPaging';
import {
  SPEECH_ENGINE_LABELS,
  useReaderSettingsStore,
  type AutoReadMode,
  type SpeechEngine,
} from '@/stores/readerSettingsStore';
import { useDictRulesStore } from '@/stores/dictRulesStore';
import { useHighlightTagRulesStore } from '@/stores/highlightTagRulesStore';
import { useReplaceRulesStore } from '@/stores/replaceRulesStore';
import {
  READER_CUSTOM_COLORS_DEFAULT,
  buildReaderToolbarVeil,
  getReaderFontStack,
  isDarkReaderBackground,
  resolveReadingHighlightColor,
  resolveReaderPalette,
  useAppTheme,
} from '@/theme';
import type { ReaderClickAction } from '@/theme/readerClickActions';
import type { AsyncStatus } from '@/types';
import { getErrorMessage, InvalidRequestHeaderError } from '@/utils/errors';
import { formatPercent, formatRelativeTime } from '@/utils/format';
import { logger } from '@/utils/logger';

const CATALOG_ROW_HEIGHT = 62;
const CATALOG_VOLUME_ROW_HEIGHT = 44;
/** 参考预下载批量避开当前章前后两章，邻近章节仍由阅读触发的单章链路处理 */
const AUTO_CACHE_NEIGHBOR_GUARD = 2;

/** 正文与安全区的固定间距；工具栏是浮层，不参与布局 */
const PAGE_EDGE_GAP = 4;
/** 页脚允许贴近屏幕底部，按这个值收缩底部安全区 */
const PAGE_FOOTER_INSET = 12;
/** 页脚状态栏高度，自动阅读进度条要停在它上方 */
const PAGE_STATUS_HEIGHT = 26;
/** 按页朗读自动翻页时的停顿时间，让视觉与听觉都能感知到换页 */
const PAGE_SPEECH_TURN_PAUSE_MS = 320;
/** 顶栏按钮下方的渐隐过渡高度，标题与正文之间靠它自然衔接 */
const TOP_BAR_FADE_HEIGHT = 20;
/** 底部悬浮玻璃面板的圆角 */
const BOTTOM_BAR_RADIUS = 28;
/** 视频播放请求头的空表常量：不随渲染新建对象，避免播放器重复解析请求头 */
const EMPTY_VIDEO_HEADERS: Record<string, string> = {};

/** 音频、视频和小窗共用。只接受当前书源和纯地址的结果，切章时丢弃旧回调。 */
function usePlaybackHeaders(sourceId: string | null, rawUrl: string | null, chapterId?: string) {
  const parsed = useMemo(() => parsePlayUrlSource(rawUrl), [rawUrl]);
  const url = parsed?.uri ?? null;
  const parseError = parsed?.uri === null ? parsed.error : null;
  const [state, setState] = useState<{
    sourceId: string;
    chapterId?: string;
    url: string | null;
    headers: Record<string, string>;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    if (!sourceId || parseError) {
      return;
    }

    let active = true;
    loadVideoPlaybackHeaders(sourceId, url)
      .then((headers) => {
        if (active) {
          setState({ sourceId, chapterId, url, headers, error: null });
        }
      })
      .catch((error) => {
        if (active) {
          setState({
            sourceId,
            chapterId,
            url,
            headers: EMPTY_VIDEO_HEADERS,
            error: error instanceof InvalidRequestHeaderError ? PLAYBACK_HEADER_ERROR : null,
          });
        }
      });

    return () => {
      active = false;
    };
  }, [chapterId, parseError, sourceId, url]);

  const matched =
    state && state.sourceId === sourceId && state.chapterId === chapterId && state.url === url
      ? state
      : null;
  return {
    url,
    headers: matched?.headers ?? EMPTY_VIDEO_HEADERS,
    pending: Boolean(sourceId) && !parseError && !matched,
    error: parseError ?? matched?.error ?? null,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 按文档顺序比较两个位置：负数表示前者在前 */
function comparePosition(aBlock: number, aOffset: number, bBlock: number, bOffset: number): number {
  if (aBlock !== bBlock) {
    return aBlock < bBlock ? -1 : 1;
  }

  if (aOffset !== bOffset) {
    return aOffset < bOffset ? -1 : 1;
  }

  return 0;
}

/** 单段划线是否与跨段选区有交集 */
function highlightOverlapsSelection(
  highlight: ChapterHighlight,
  selection: ReaderSelectionInfo,
): boolean {
  return (
    comparePosition(
      highlight.blockIndex,
      highlight.startOffset,
      selection.endBlock,
      selection.endOffset,
    ) < 0 &&
    comparePosition(
      highlight.blockIndex,
      highlight.endOffset,
      selection.startBlock,
      selection.startOffset,
    ) > 0
  );
}

/** 划线在当前排版或正文中无法定位时的统一提示 */
function showHighlightMissingAlert(): void {
  Alert.alert('无法定位划线', '该划线在当前排版或正文中已不存在，可删除后重新划线。');
}

/** 正在编辑的划线：新建来自当前选区，编辑可来自选区或目录列表 */
type HighlightEditorState =
  | {
      mode: 'create';
      surface: 'reader';
      selection: ReaderSelectionInfo;
      chapterId: string;
      chapterIndex: number;
      chapterTitle: string;
    }
  | { mode: 'edit'; surface: 'reader' | 'catalog'; highlight: ChapterHighlight };

/** 比较两次排版的页首位置是否一致，避免未改变分页的重排打断朗读 */
function samePageStarts(
  left: readonly ReaderPageStart[],
  right: readonly ReaderPageStart[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }

  return left.every((item, index) => {
    const other = right[index];

    return other !== undefined && item.block === other.block && item.offset === other.offset;
  });
}

/** 从格式化后的章节生成朗读队列：只读正文，段首缩进不参与 */
function buildTtsParagraphs(formatted: FormattedChapterText): ReaderTtsParagraph[] {
  let cursor = 0;
  const paragraphs: ReaderTtsParagraph[] = [];

  formatted.blocks.forEach((block, blockIndex) => {
    const startChar = cursor;
    cursor += block.text.length;
    const text = block.text.trim();

    if (text.length > 0) {
      paragraphs.push({ text, startChar, blockIndex });
    }
  });

  return paragraphs;
}

export default function ReaderScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const systemScheme = useColorScheme();
  // 阅读期间保持屏幕常亮，离开页面自动释放
  useKeepAwake('reader');
  const params = useLocalSearchParams<{ id: string; chapter?: string }>();
  const bookId = typeof params.id === 'string' ? params.id : '';
  const requestedChapter = Number.parseInt(
    typeof params.chapter === 'string' ? params.chapter : '',
    10,
  );

  const mode = useReaderSettingsStore((state) => state.mode);
  const fontSize = useReaderSettingsStore((state) => state.fontSize);
  const lineHeight = useReaderSettingsStore((state) => state.lineHeight);
  const paddingHorizontal = useReaderSettingsStore((state) => state.paddingHorizontal);
  const paragraphSpacing = useReaderSettingsStore((state) => state.paragraphSpacing);
  const firstLineIndent = useReaderSettingsStore((state) => state.firstLineIndent);
  const fullJustify = useReaderSettingsStore((state) => state.fullJustify);
  const letterSpacing = useReaderSettingsStore((state) => state.letterSpacing);
  const chineseTypography = useReaderSettingsStore((state) => state.chineseTypography);
  const readerImageStyle = useReaderSettingsStore((state) => state.imageStyle);
  const titleScale = useReaderSettingsStore((state) => state.titleScale);
  const titleWeight = useReaderSettingsStore((state) => state.titleWeight);
  const readerTheme = useReaderSettingsStore((state) => state.theme);
  const followSystemAppearance = useReaderSettingsStore((state) => state.followSystemAppearance);
  const fontFamily = useReaderSettingsStore((state) => state.fontFamily);
  const customThemes = useReaderSettingsStore((state) => state.customThemes);
  const activeCustomThemeId = useReaderSettingsStore((state) => state.activeCustomThemeId);
  const backgroundImageUri = useReaderSettingsStore((state) => state.backgroundImageUri);
  const customFonts = useReaderSettingsStore((state) => state.customFonts);
  const speechRate = useReaderSettingsStore((state) => state.speechRate);
  const setSpeechRate = useReaderSettingsStore((state) => state.setSpeechRate);
  const readAloudByPage = useReaderSettingsStore((state) => state.readAloudByPage);
  const setReadAloudByPage = useReaderSettingsStore((state) => state.setReadAloudByPage);
  const bgmEnabled = useReaderSettingsStore((state) => state.bgmEnabled);
  const bgmVolume = useReaderSettingsStore((state) => state.bgmVolume);
  const bgmTracks = useReaderSettingsStore((state) => state.bgmTracks);
  const bgmTrackId = useReaderSettingsStore((state) => state.bgmTrackId);
  const speechEngine = useReaderSettingsStore((state) => state.speechEngine);
  const speechVoiceId = useReaderSettingsStore((state) => state.speechVoiceId);
  const edgeVoiceId = useReaderSettingsStore((state) => state.edgeVoiceId);
  const httpTtsEngines = useReaderSettingsStore((state) => state.httpTtsEngines);
  const httpTtsEngineId = useReaderSettingsStore((state) => state.httpTtsEngineId);
  const setSpeechEngine = useReaderSettingsStore((state) => state.setSpeechEngine);
  const setSpeechVoiceId = useReaderSettingsStore((state) => state.setSpeechVoiceId);
  const setEdgeVoiceId = useReaderSettingsStore((state) => state.setEdgeVoiceId);
  const setHttpTtsEngineId = useReaderSettingsStore((state) => state.setHttpTtsEngineId);
  const autoCacheEnabled = useReaderSettingsStore((state) => state.autoCacheEnabled);
  const autoCacheCount = useReaderSettingsStore((state) => state.autoCacheCount);
  const autoCachePreviousCount = useReaderSettingsStore((state) => state.autoCachePreviousCount);
  const autoReadMode = useReaderSettingsStore((state) => state.autoReadMode);
  const autoReadSeconds = useReaderSettingsStore((state) => state.autoReadSeconds);
  const setAutoReadMode = useReaderSettingsStore((state) => state.setAutoReadMode);
  const setAutoReadSeconds = useReaderSettingsStore((state) => state.setAutoReadSeconds);
  const setMode = useReaderSettingsStore((state) => state.setMode);
  const brightnessSetting = useReaderSettingsStore((state) => state.brightness);
  const setBrightnessSetting = useReaderSettingsStore((state) => state.setBrightness);
  const eyeCareStrength = useReaderSettingsStore((state) => state.eyeCareStrength);
  const setEyeCareStrength = useReaderSettingsStore((state) => state.setEyeCareStrength);
  const clickActions = useReaderSettingsStore((state) => state.clickActions);
  const doubleTapAction = useReaderSettingsStore((state) => state.doubleTapAction);
  const longPressAction = useReaderSettingsStore((state) => state.longPressAction);
  const pageTurnVibration = useReaderSettingsStore((state) => state.pageTurnVibration);
  const pageTurnSound = useReaderSettingsStore((state) => state.pageTurnSound);
  const animationDuration = useReaderSettingsStore((state) => state.animationDuration);
  const swipeDistanceRatio = useReaderSettingsStore((state) => state.swipeDistanceRatio);
  const swipeVelocityThreshold = useReaderSettingsStore((state) => state.swipeVelocityThreshold);
  const volumeKeyPage = useReaderSettingsStore((state) => state.volumeKeyPage);
  const screenOrientation = useReaderSettingsStore((state) => state.screenOrientation);
  const hideStatusBar = useReaderSettingsStore((state) => state.hideStatusBar);
  const hideNavigationBar = useReaderSettingsStore((state) => state.hideNavigationBar);
  const toolbarTopActions = useReaderSettingsStore((state) => state.toolbarTopActions);
  const toolbarBottomActions = useReaderSettingsStore((state) => state.toolbarBottomActions);

  const replaceRules = useReplaceRulesStore((state) => state.rules);
  const replaceDisabledMap = useReplaceRulesStore((state) => state.disabledByBook);
  const loadReplaceRules = useReplaceRulesStore((state) => state.load);
  const setReplaceRuleDisabled = useReplaceRulesStore((state) => state.setRuleDisabledForBook);
  const highlightTagRules = useHighlightTagRulesStore((state) => state.rules);
  const loadHighlightTagRules = useHighlightTagRulesStore((state) => state.load);
  const dictRules = useDictRulesStore((state) => state.rules);
  const loadDictRules = useDictRulesStore((state) => state.load);

  const activeFont = customFonts.find((font) => font.id === fontFamily) ?? null;
  const customFontUri = activeFont?.uri ?? '';

  const activeCustomTheme =
    customThemes.find((item) => item.id === activeCustomThemeId) ?? customThemes[0];
  const activeCustomBackground =
    activeCustomTheme?.background ?? READER_CUSTOM_COLORS_DEFAULT.background;
  // 跟随系统外观时，系统深色下统一使用夜间配色，切回浅色恢复所选主题
  const effectiveReaderTheme =
    followSystemAppearance && systemScheme === 'dark' ? 'night' : readerTheme;
  const palette = useMemo(
    () => resolveReaderPalette(effectiveReaderTheme, { background: activeCustomBackground }),
    [activeCustomBackground, effectiveReaderTheme],
  );
  /** iOS 26 以下工具栏回退为毛玻璃，上面叠这层主题色遮罩 */
  const toolbarVeil = useMemo(
    () => buildReaderToolbarVeil(palette.background, 0.6),
    [palette.background],
  );
  /** 工具栏玻璃按阅读背景明暗取深浅，与正文配色一致 */
  const toolbarDark = isDarkReaderBackground(palette.background);
  const fontFamilyStack = getReaderFontStack(Boolean(activeFont));
  const isPaged = mode !== 'scroll';

  const [sessionState, setSessionState] = useState<{ bookId: string; data: ReaderSession } | null>(
    null,
  );
  const [sessionError, setSessionError] = useState<{ bookId: string; message: string } | null>(
    null,
  );
  const [chapterIndex, setChapterIndex] = useState(0);
  const [chapterContent, setChapterContent] = useState<{
    chapterId: string;
    text: string | null;
    error: string | null;
  } | null>(null);
  const [sessionToken, setSessionToken] = useState(0);
  const [contentToken, setContentToken] = useState(0);
  const [customFontState, setCustomFontState] = useState<{ uri: string; data: string } | null>(
    null,
  );
  const [backgroundImageState, setBackgroundImageState] = useState<{
    uri: string;
    data: string;
  } | null>(null);
  const [reviewState, setReviewState] = useState<{
    uri: string;
    kind: ReaderReviewKind;
    paraIndex: number | null;
    paraData: string | null;
  } | null>(null);
  /** 当前章节的段评段落统计（用于正文逐段计数气泡）；带章节与书源标记，切换后旧结果自动失效 */
  const [chapterReviewSummary, setChapterReviewSummary] = useState<{
    chapterId: string;
    sourceId: string;
    summary: ChapterCommentSummary;
  } | null>(null);
  const [viewerImage, setViewerImage] = useState<{
    uri: string;
    themeFingerprint?: string;
    alt: string;
    referer: string | null;
  } | null>(null);
  /** 章节歌词与弹幕面板 */
  const [extrasOpen, setExtrasOpen] = useState(false);
  /** 音频切章自动播放标记（上下章 / 曲目列表 / 播完续章时置真，播放器启动后复位） */
  const [audioAutoPlay, setAudioAutoPlay] = useState(false);
  /** 视频切章自动播放标记（播完续章时置真，播放器消费后复位） */
  const [videoAutoPlay, setVideoAutoPlay] = useState(false);
  /** 音频播完后的续章动作：在 goToChapter 与章节边界就绪后经 effect 绑定 */
  const audioEndedRef = useRef<() => void>(() => undefined);
  /** 书源 openVideoPlayer 动作打开的内置视频播放器浮层 */
  const [videoOverlay, setVideoOverlay] = useState<{
    url: string;
    title: string;
    isFloat: boolean;
  } | null>(null);
  const imageActionAbortRef = useRef<AbortController | null>(null);
  const abortImageAction = useCallback(() => {
    imageActionAbortRef.current?.abort();
    imageActionAbortRef.current = null;
  }, []);
  /** 缺口 72：早期加载副作用通过 ref 调用阅读页统一的宿主动作分发器 */
  const dispatchReaderSourceActionRef = useRef<
    (action: LegadoJsAction, chapterId?: string | null) => void
  >(() => undefined);
  /** 已派发 startRead 的书籍，避免会话重载重复触发 */
  const startReadBookRef = useRef<string | null>(null);
  const [payActionSourceId, setPayActionSourceId] = useState<string | null>(null);
  /** 书源开启 customButton 时的来源 id；用于决定目录菜单是否显示「书源按钮」 */
  const [customButtonSourceId, setCustomButtonSourceId] = useState<string | null>(null);

  // 推入另一页时阅读器可能仍挂载，失焦也要撤回已经排队的图片弹层。
  useFocusEffect(useCallback(() => abortImageAction, [abortImageAction]));

  // 字体数据与文件地址绑定，地址一变旧数据自动失效，无需在 effect 里同步清空
  const customFontData =
    customFontState && customFontState.uri === customFontUri ? customFontState.data : null;

  // 背景图数据与文件地址绑定，地址一变旧数据即作废并释放，避免清除或更换后继续持有旧 base64
  if (backgroundImageState && backgroundImageState.uri !== backgroundImageUri) {
    setBackgroundImageState(null);
  }

  const backgroundImageData =
    backgroundImageState && backgroundImageState.uri === backgroundImageUri
      ? backgroundImageState.data
      : null;

  // 导入字体读成 data URL，交给 WebView 注册 @font-face
  useEffect(() => {
    if (!customFontUri) {
      return;
    }

    let active = true;

    void readReaderFontDataUrl(customFontUri)
      .then((data) => {
        if (active) {
          setCustomFontState({ uri: customFontUri, data });
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [customFontUri]);

  // 阅读背景图读成 data URL，交给 WebView 铺底
  useEffect(() => {
    if (!backgroundImageUri) {
      return;
    }

    let active = true;

    void readReaderBackgroundDataUrl(backgroundImageUri)
      .then((data) => {
        if (active) {
          setBackgroundImageState({ uri: backgroundImageUri, data });
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [backgroundImageUri]);

  // 替换规则一次读入内存，管理页改完后阅读页直接重排
  useEffect(() => {
    void loadReplaceRules();
  }, [loadReplaceRules]);

  // 高亮标签规则与词典同样一次读入内存
  useEffect(() => {
    void loadHighlightTagRules();
  }, [loadHighlightTagRules]);

  useEffect(() => {
    void loadDictRules();
  }, [loadDictRules]);

  const enabledDictRules = useMemo(() => dictRules.filter((rule) => rule.enabled), [dictRules]);
  const dictOptions = useMemo(
    () => enabledDictRules.map((rule) => ({ value: rule.id, label: rule.name || rule.urlRule })),
    [enabledDictRules],
  );

  const [catalogOpen, setCatalogOpen] = useState(false);
  const [collapsedBranches, setCollapsedBranches] = useState<Set<string>>(() => new Set());
  const positionedCatalog = useRef<number | null>(null);
  const [catalogTab, setCatalogTab] = useState<'catalog' | 'bookmarks' | 'highlights'>('catalog');
  /** 目录面板右上角「更多」菜单：缓存全部、更新目录、清除缓存 */
  const [catalogMenuOpen, setCatalogMenuOpen] = useState(false);
  /** 目录抽屉内的章节名过滤关键词 */
  const [catalogKeyword, setCatalogKeyword] = useState('');
  /** 正在编辑备注与样式的书签 */
  const [editingBookmark, setEditingBookmark] = useState<Bookmark | null>(null);
  /** 目录列表内容与视口高度，用于计算右侧滚动条滑块长度 */
  const [catalogContentHeight, setCatalogContentHeight] = useState(0);
  const [catalogViewportHeight, setCatalogViewportHeight] = useState(0);
  /** 目录列表滚动位置：交给 Animated 驱动滑块，避免逐帧 setState */
  const [catalogScrollY] = useState(() => new Animated.Value(0));
  const catalogOffsetRef = useRef(0);
  const catalogDragStartRef = useRef({ offset: 0, pageY: 0 });
  const [failedCoverUrl, setFailedCoverUrl] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [replacePanelOpen, setReplacePanelOpen] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(false);
  /** 视频章节全屏：由 ChapterVideoPlayer 的 onFullscreenChange 驱动，页面据此铺满正文区并隐藏其它覆盖层 */
  const [videoFullscreen, setVideoFullscreen] = useState(false);
  /** 仅在沉浸阅读（工具栏隐藏）且对应开关开启时隐藏系统栏；视频全屏时始终隐藏 */
  const statusBarHidden = (hideStatusBar && !chromeVisible) || videoFullscreen;
  const homeIndicatorHidden = (hideNavigationBar && !chromeVisible) || videoFullscreen;
  const screenOptions = useMemo(
    () => ({ autoHideHomeIndicator: homeIndicatorHidden }),
    [homeIndicatorHidden],
  );
  const [refreshing, setRefreshing] = useState(false);
  /** 正文编辑面板：打开时锁定当前章节与打开时的正文 */
  const [editorTarget, setEditorTarget] = useState<{
    chapterId: string;
    chapterTitle: string;
    content: string;
    editedByUser: boolean;
  } | null>(null);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorRestoring, setEditorRestoring] = useState(false);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheProgress, setCacheProgress] = useState<string | null>(null);
  const [autoCacheTick, setAutoCacheTick] = useState(0);
  const [pageIndex, setPageIndex] = useState(0);
  const [webLayout, setWebLayout] = useState<ReaderLayoutInfo>({
    total: 0,
    page: 0,
    startBlock: -1,
    startOffset: 0,
    user: false,
    pageStarts: [],
  });
  const [webStartPage, setWebStartPage] = useState<number | 'last'>(0);
  const [webStartRatio, setWebStartRatio] = useState(0);
  const [scrollPercent, setScrollPercent] = useState(0);
  const [bookmarkState, setBookmarkState] = useState<{
    bookId: string;
    items: Bookmark[];
  } | null>(null);
  const [bookmarkBusy, setBookmarkBusy] = useState(false);
  const [favoriteState, setFavoriteState] = useState<{ bookId: string; value: boolean } | null>(
    null,
  );
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchScope, setSearchScope] = useState<'chapter' | 'book'>('chapter');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [chapterSearch, setChapterSearch] = useState<ReaderSearchInfo | null>(null);
  const [bookSearch, setBookSearch] = useState<BookSearchResult | null>(null);
  const [bookSearching, setBookSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selection, setSelection] = useState<ReaderSelectionInfo | null>(null);
  /** 多词典时弹出的选择面板 */
  const [dictSheetOpen, setDictSheetOpen] = useState(false);
  const [dictKeyword, setDictKeyword] = useState('');
  const [highlightState, setHighlightState] = useState<{
    chapterId: string;
    items: ChapterHighlight[];
  } | null>(null);
  const [highlightEditor, setHighlightEditor] = useState<HighlightEditorState | null>(null);
  const [highlightListState, setHighlightListState] = useState<{
    bookId: string;
    items: ChapterHighlight[];
  } | null>(null);
  const [autoReading, setAutoReading] = useState(false);
  const [autoReadOpen, setAutoReadOpen] = useState(false);
  const [ttsOpen, setTtsOpen] = useState(false);
  const [ttsFullscreenOpen, setTtsFullscreenOpen] = useState(false);
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepUntil, setSleepUntil] = useState<number | null>(null);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const [systemBrightness, setSystemBrightness] = useState(1);
  /** 已拿到进入页面时的原亮度，之后才允许覆盖，避免退出时无法恢复 */
  const [brightnessReady, setBrightnessReady] = useState(false);

  const webReaderRef = useRef<WebReaderHandle>(null);
  /** 视频播放器句柄：打开歌词与弹幕面板时读取真实进度（暂停时没有 timeUpdate 事件） */
  const videoPlayerRef = useRef<ChapterVideoPlayerHandle>(null);
  /** 歌词与弹幕面板读取视频真实进度：面板打开期间由面板自身轮询，不再提升到阅读页状态 */
  const readExtrasVideoTime = useCallback(() => videoPlayerRef.current?.getCurrentTime() ?? 0, []);
  const sessionRef = useRef<ReaderSession | null>(null);
  // 同步锁覆盖目录请求、章节写回和由目录发起的正文刷新，防止脚本互相重入。
  const catalogRefreshRef = useRef<symbol | null>(null);
  const invalidateCatalogRefresh = useCallback(() => {
    if (catalogRefreshRef.current) {
      catalogRefreshRef.current = null;
      setCatalogBusy(false);
    }
  }, []);
  const chapterIndexRef = useRef(0);
  const pageIndexRef = useRef(0);
  const scrollRatioRef = useRef(0);
  /** 滚动模式视口顶部所在段落，用于朗读起点 */
  const scrollStartBlockRef = useRef(0);
  /** 跨章续读时新章正文尚未注入，首段定位交给 onReady */
  const skipSpeechLocateRef = useRef(false);
  /** 手动切章时朗读正在进行：新章正文就绪后从章首继续朗读 */
  const pendingChapterSpeechRef = useRef(false);
  /** 朗读指令代次：用户开始或停止朗读时推进，用于作废过期的切章续读意图 */
  const speechEpochRef = useRef(0);
  /** Web 排版回传的每页页首位置，按页朗读据此切分队列 */
  const pageStartsRef = useRef<ReaderPageStart[]>([]);
  /** 等待新章节排版回传页首位置的调用方 */
  const pageStartsWaitersRef = useRef<((starts: ReaderPageStart[]) => void)[]>([]);
  /** 当前朗读队列是否按页切分 */
  const speechPageModeRef = useRef(false);
  /** 按页朗读当前所在页码 */
  const speechPageIndexRef = useRef(0);
  const readAloudByPageRef = useRef(readAloudByPage);
  const isPagedRef = useRef(isPaged);
  const scrollPercentRef = useRef(0);
  const chapterLoadingRef = useRef(false);
  // 主题源只记预读标记（undefined），不在内存长期保留内联图片或离线回落的旧正文。
  // has() 用于防止重复预读，get() 返回 undefined 时，切章由仓储重新核对配色。
  const chapterCacheRef = useRef(new Map<string, string | null | undefined>());
  /** 从换源页返回后，等新会话加载完成再恢复正文 */
  const pendingSourceSwitchRef = useRef(false);
  const modeRef = useRef(mode);
  const autoReadingRef = useRef(autoReading);
  const catalogListRef = useRef<FlatList<CatalogListItem>>(null);
  /** 自动缓存已经尝试过的章节，避免失败章节被反复重试 */
  const autoCacheAttemptedRef = useRef<Set<string>>(new Set());
  /** 自动缓存同一时间只跑一个任务 */
  const autoCacheRunningRef = useRef(false);
  /** 跳章后等待正文注入完成再执行的本章搜索关键词 */
  const pendingChapterSearchRef = useRef<string | null>(null);
  /** 跳章后等待正文注入完成再定位的划线位置 */
  const pendingHighlightRef = useRef<{
    blockIndex: number;
    startOffset: number;
    endOffset: number;
    text: string;
  } | null>(null);
  /** 全书搜索请求序号，切换关键词时丢弃过期结果 */
  const bookSearchRequestRef = useRef(0);
  /** 分页总数，自动阅读的定时器里读取最新值 */
  const totalPagesRef = useRef(0);
  const sleepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 进入阅读页时的系统亮度，退出时恢复 */
  const originalBrightnessRef = useRef<number | null>(null);
  /** 阅读计时起点；null 表示当前没有在计时（失焦、后台或已结算） */
  const readingStartedAtRef = useRef<number | null>(null);
  /** 阅读页是否处于聚焦状态 */
  const isSceneFocusedRef = useRef(false);
  /** 应用是否处于前台 */
  const isAppActiveRef = useRef(AppState.currentState === 'active');
  /** 当前应隐藏的系统栏状态，供聚焦时立即应用 */
  const statusBarHiddenRef = useRef(statusBarHidden);
  /** 当前屏幕方向设置，供聚焦时立即应用 */
  const screenOrientationRef = useRef(screenOrientation);

  /** 清除当前章的页首位置；换章后等待新排版回传 */
  const clearPageStarts = useCallback(() => {
    pageStartsRef.current = [];
    setWebLayout((previous) => ({ ...previous, pageStarts: [] }));
  }, []);

  /** 等 Web 回传新章节的页首位置（超时返回空数组，由调用方回退段落朗读） */
  const waitForPageStarts = useCallback((): Promise<ReaderPageStart[]> => {
    if (pageStartsRef.current.length > 0) {
      return Promise.resolve(pageStartsRef.current);
    }

    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const finish = (starts: ReaderPageStart[]) => {
        if (settled) {
          return;
        }

        settled = true;

        if (timer !== null) {
          clearTimeout(timer);
        }

        pageStartsWaitersRef.current = pageStartsWaitersRef.current.filter(
          (item) => item !== finish,
        );
        resolve(starts);
      };

      timer = setTimeout(() => finish([]), 3000);
      pageStartsWaitersRef.current.push(finish);
    });
  }, []);

  /** 取走距上次结算的前台阅读秒数；pause 为 true 时停止计时 */
  const takeReadingSeconds = useCallback((pause: boolean): number => {
    const startedAt = readingStartedAtRef.current;

    if (startedAt === null) {
      return 0;
    }

    const now = Date.now();
    const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
    readingStartedAtRef.current = pause ? null : now;
    return seconds;
  }, []);

  const resumeReadingTimer = useCallback(() => {
    if (
      isSceneFocusedRef.current &&
      isAppActiveRef.current &&
      sessionRef.current &&
      readingStartedAtRef.current === null
    ) {
      readingStartedAtRef.current = Date.now();
    }
  }, []);

  /** 保存当前进度并结算本次前台阅读时长 */
  const persistReadingProgress = useCallback(
    (pauseTimer: boolean) => {
      const current = sessionRef.current;
      const chapter = current?.chapters[chapterIndexRef.current];

      if (!current || !chapter) {
        if (pauseTimer) {
          readingStartedAtRef.current = null;
        }
        return;
      }

      const readingSeconds = takeReadingSeconds(pauseTimer);

      void saveReadingProgress({
        bookId: current.book.id,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        chapterIndex: chapterIndexRef.current,
        totalChapters: current.chapters.length,
        paragraphIndex: modeRef.current === 'scroll' ? 0 : pageIndexRef.current,
        scrollRatio: modeRef.current === 'scroll' ? scrollRatioRef.current : 0,
        readingSeconds,
      }).catch(() => undefined);

      if (current.book.format === 'online' && current.book.sourceId) {
        void dispatchSourceCallback({
          sourceId: current.book.sourceId,
          event: SOURCE_CALLBACK_EVENTS.saveRead,
          book: current.book,
          chapter,
          result: String(readingSeconds),
        });
      }
    },
    [takeReadingSeconds],
  );

  // 阅读计时只在阅读页聚焦且应用处于前台时进行；失焦、切后台与离开页面时结算时长
  useFocusEffect(
    useCallback(() => {
      isSceneFocusedRef.current = true;
      resumeReadingTimer();

      return () => {
        isSceneFocusedRef.current = false;
        invalidateCatalogRefresh();
        persistReadingProgress(true);
      };
    }, [invalidateCatalogRefresh, persistReadingProgress, resumeReadingTimer]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      const nextActive = nextState === 'active';

      if (nextActive === isAppActiveRef.current) {
        return;
      }

      isAppActiveRef.current = nextActive;
      setAppActive(nextActive);

      if (nextActive) {
        resumeReadingTimer();
        return;
      }

      persistReadingProgress(true);
    });

    return () => {
      subscription.remove();
    };
  }, [persistReadingProgress, resumeReadingTimer]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    readAloudByPageRef.current = readAloudByPage;
  }, [readAloudByPage]);

  useEffect(() => {
    isPagedRef.current = isPaged;
  }, [isPaged]);

  // 进入阅读页记录系统亮度，退出时恢复；页面内的亮度设置单独生效
  useEffect(() => {
    let active = true;

    Brightness.getBrightnessAsync()
      .then((value) => {
        if (!active) {
          return;
        }

        originalBrightnessRef.current = value;
        setSystemBrightness(value);
        setBrightnessReady(true);
      })
      .catch(() => {
        if (active) {
          setBrightnessReady(true);
        }
      });

    return () => {
      active = false;
      const original = originalBrightnessRef.current;

      if (original !== null) {
        void Brightness.setBrightnessAsync(original).catch(() => undefined);
      }
    };
  }, []);

  useEffect(() => {
    if (!brightnessReady || brightnessSetting <= 0) {
      return;
    }

    void Brightness.setBrightnessAsync(clamp(brightnessSetting, 0.05, 1)).catch(() => undefined);
  }, [brightnessReady, brightnessSetting]);

  // 进入阅读页按沉浸状态管理状态栏，离开时恢复显示。
  // 用 useFocusEffect 而不是 useEffect：栈切换或返回时页面可能重新获得焦点，
  // 每次聚焦都要重新应用当前设置。
  useFocusEffect(
    useCallback(() => {
      RNStatusBar.setHidden(statusBarHiddenRef.current, 'fade');

      return () => {
        RNStatusBar.setHidden(false, 'fade');
      };
    }, []),
  );

  useEffect(() => {
    statusBarHiddenRef.current = statusBarHidden;

    if (isSceneFocusedRef.current) {
      RNStatusBar.setHidden(statusBarHidden, 'fade');
    }
  }, [statusBarHidden]);

  // 进入阅读页按当前设置应用屏幕方向，失焦或卸载时恢复竖屏
  useFocusEffect(
    useCallback(() => {
      void applyReaderScreenOrientation(screenOrientationRef.current);

      return () => {
        void lockPortraitOrientation();
      };
    }, []),
  );

  useEffect(() => {
    screenOrientationRef.current = screenOrientation;

    if (isSceneFocusedRef.current) {
      void applyReaderScreenOrientation(screenOrientation);
    }
  }, [screenOrientation]);

  // 从换源页返回：目录与书源都已变化，重新加载会话和正文
  useFocusEffect(
    useCallback(() => {
      if (!bookId) {
        return;
      }

      if (!consumeBookSourceSwitch(bookId)) {
        return;
      }

      pendingSourceSwitchRef.current = true;
      setCatalogOpen(false);
      setSessionToken((token) => token + 1);
    }, [bookId]),
  );

  useEffect(() => {
    if (!bookId) {
      return;
    }

    // 切换书籍/会话重载时中止仍在运行的图片点击脚本
    abortImageAction();

    let active = true;

    loadReaderSession(bookId)
      .then((data) => {
        if (!active) {
          return;
        }

        const lastIndex = Math.max(data.chapters.length - 1, 0);
        const switched = pendingSourceSwitchRef.current;
        const initialChapterIndex = switched
          ? data.initialChapterIndex
          : Number.isFinite(requestedChapter)
            ? clamp(requestedChapter, 0, lastIndex)
            : data.initialChapterIndex;

        const resumeScrollRatio =
          modeRef.current === 'scroll' && initialChapterIndex === data.initialChapterIndex
            ? data.initialScrollRatio
            : 0;

        sessionRef.current = data;
        chapterIndexRef.current = initialChapterIndex;
        setWebStartPage(data.initialParagraphIndex ?? 0);
        setWebStartRatio(resumeScrollRatio);
        scrollRatioRef.current = resumeScrollRatio;
        scrollPercentRef.current = Math.round(resumeScrollRatio * 100);
        setScrollPercent(scrollPercentRef.current);
        setSessionState({ bookId, data });
        setChapterIndex(initialChapterIndex);
        resumeReadingTimer();

        if (
          data.book.format === 'online' &&
          data.book.sourceId &&
          startReadBookRef.current !== data.book.id
        ) {
          startReadBookRef.current = data.book.id;
          void dispatchSourceCallback({
            sourceId: data.book.sourceId,
            event: SOURCE_CALLBACK_EVENTS.startRead,
            book: data.book,
            chapter: data.chapters[initialChapterIndex] ?? null,
          });
        }

        if (switched) {
          pendingSourceSwitchRef.current = false;
          chapterCacheRef.current.clear();
          setChapterContent(null);
          setContentToken((token) => token + 1);
        }
      })
      .catch((loadError) => {
        pendingSourceSwitchRef.current = false;
        if (!active) {
          return;
        }

        setSessionError({ bookId, message: getErrorMessage(loadError) });
      });

    return () => {
      active = false;
      invalidateCatalogRefresh();
    };
  }, [
    abortImageAction,
    bookId,
    invalidateCatalogRefresh,
    requestedChapter,
    resumeReadingTimer,
    sessionToken,
  ]);

  useEffect(() => {
    if (!bookId) {
      return;
    }

    let active = true;

    loadBookmarks(bookId)
      .then((items) => {
        if (active) {
          setBookmarkState({ bookId, items });
        }
      })
      .catch(() => {
        // 书签读取失败不阻塞阅读，后续仍可手动添加
      });

    return () => {
      active = false;
    };
  }, [bookId]);

  // 离开阅读页时派发 endRead 回调（对齐 SourceCallBack.END_READ）
  useEffect(() => {
    if (!bookId) {
      return;
    }

    return () => {
      const current = sessionRef.current;

      if (current?.book.format === 'online' && current.book.sourceId) {
        void dispatchSourceCallback({
          sourceId: current.book.sourceId,
          event: SOURCE_CALLBACK_EVENTS.endRead,
          book: current.book,
          chapter: current.chapters[chapterIndexRef.current] ?? null,
        });
      }
    };
  }, [bookId]);

  useEffect(() => {
    pageIndexRef.current = pageIndex;
  }, [pageIndex]);

  const session = sessionState?.bookId === bookId ? sessionState.data : null;
  const sessionTheme = session?.chapterThemeFingerprint;
  const readerThemeFingerprint = sessionTheme ? chapterThemeFingerprint(palette) : undefined;
  const changingChapterTheme = sessionTheme !== readerThemeFingerprint;
  const sessionErrorMessage = sessionError?.bookId === bookId ? sessionError.message : null;
  const sessionSourceId =
    session?.book.format === 'online' ? (session.book.sourceId ?? null) : null;
  const payActionAvailable = sessionSourceId !== null && payActionSourceId === sessionSourceId;
  const customButtonAvailable =
    sessionSourceId !== null && customButtonSourceId === sessionSourceId;

  // 书源配置了 payAction 时在目录菜单提供购买/解锁入口
  useEffect(() => {
    if (!sessionSourceId) {
      return;
    }

    let active = true;

    hasSourcePayAction(sessionSourceId)
      .then((available) => {
        if (active) {
          setPayActionSourceId(available ? sessionSourceId : null);
        }
      })
      .catch(() => {
        if (active) {
          setPayActionSourceId(null);
        }
      });

    return () => {
      active = false;
    };
  }, [sessionSourceId]);

  // 书源开启 customButton 时在目录菜单提供「书源按钮」入口
  useEffect(() => {
    if (!sessionSourceId) {
      return;
    }

    let active = true;

    hasSourceCustomButton(sessionSourceId)
      .then((available) => {
        if (active) {
          setCustomButtonSourceId(available ? sessionSourceId : null);
        }
      })
      .catch(() => {
        if (active) {
          setCustomButtonSourceId(null);
        }
      });

    return () => {
      active = false;
    };
  }, [sessionSourceId]);

  /** 正文和书源动作共用一次会话更新，避免分开更新标题、插图与段评时重复重排。 */
  const applyChapterUpdateToSession = useCallback(
    (chapterId: string, patch: ChapterContentPatch) => {
      const current = sessionRef.current;

      if (!current) {
        return;
      }

      const target = current.chapters.find((chapter) => chapter.id === chapterId);

      if (
        !target ||
        !Object.keys(patch).some((key) => {
          const field = key as keyof ChapterContentPatch;
          return patch[field] !== undefined && target[field] !== patch[field];
        })
      )
        return;

      const nextChapter: Chapter = { ...target, ...patch };
      const data: ReaderSession = {
        ...current,
        chapters: current.chapters.map((chapter) =>
          chapter.id === chapterId ? nextChapter : chapter,
        ),
      };

      sessionRef.current = data;
      setSessionState((prev) => (prev && prev.bookId === bookId ? { bookId, data } : prev));
    },
    [bookId],
  );

  const handleChapterUpdateAction = useCallback(
    async (chapterId: string, update: LegadoChapterUpdate) => {
      const applied = await applySourceChapterUpdate(chapterId, update);

      if (Object.keys(applied).length > 0) {
        applyChapterUpdateToSession(chapterId, applied);
      }
    },
    [applyChapterUpdateToSession],
  );

  // 0 章书（例如旧版本转出来的空订阅源书籍）没有可读章节，
  // 直接给出错误提示，否则正文分支永远停在加载指示器上。
  const sessionChapterEmpty = session !== null && session.chapters.length === 0;
  const loadErrorMessage = bookId
    ? (sessionErrorMessage ??
      (sessionChapterEmpty ? '这本书还没有章节，可能是订阅源没有解析到文章' : null))
    : '缺少书籍参数';
  const status: AsyncStatus =
    !bookId || loadErrorMessage ? 'error' : session ? 'success' : 'loading';

  const currentChapter = session?.chapters[chapterIndex] ?? null;
  /** 书籍类型位掩码（Legado BookType：video 4 / text 8 / audio 32 / image 64 / webFile 128，缺口 76 已落库） */
  const bookSourceType = session?.book.sourceType ?? 0;
  const isAudioBook = (bookSourceType & 32) !== 0;
  const isVideoBook = (bookSourceType & 4) !== 0;
  /** 音视频播放共用的在线书源 id：播放请求头按书源 + 目标地址匹配 */
  const videoBookSourceId =
    session?.book.format === 'online' ? (session.book.sourceId ?? null) : null;
  const activeContent =
    !changingChapterTheme && chapterContent?.chapterId === currentChapter?.id
      ? chapterContent
      : null;
  const contentText = activeContent?.text ?? null;
  const contentError = activeContent?.error ?? null;
  // 等本章正文（含批量回存缓存）加载结束，再决定是否回退到目录地址。
  const mediaFallback =
    currentChapter && (isAudioBook || isVideoBook) ? chapterPlaybackFallback(currentChapter) : null;
  // 空正文规则会把章节页本身作为正文写入旧缓存，此时仍优先取 resourceUrl。
  const mediaUrl =
    activeContent && (isAudioBook || isVideoBook)
      ? playbackUrlLine(
          contentText?.trim() === currentChapter?.url?.trim() ? null : contentText,
          mediaFallback,
        )
      : null;
  const chapterAudioSrc = isAudioBook ? mediaUrl : null;
  const audioPlayback = usePlaybackHeaders(
    chapterAudioSrc ? videoBookSourceId : null,
    chapterAudioSrc,
    currentChapter?.id,
  );
  const audioPlaybackUrl = audioPlayback.url;
  const playableAudioSrc = audioPlayback.error || !audioPlaybackUrl ? null : chapterAudioSrc;

  const reviewSummaryChapterId = currentChapter?.id ?? null;
  const reviewSummaryChapterTitle = currentChapter?.title ?? null;
  const reviewSummaryChapterUrl = currentChapter?.url ?? null;
  const reviewSummaryChapterIndex = currentChapter?.index ?? null;
  const reviewSummaryBookTitle = session?.book.title ?? null;
  const reviewSummaryBookAuthor = session?.book.author ?? null;
  const reviewSummaryBookUrl = session?.book.originUrl ?? null;
  const activeReviewSummary =
    chapterReviewSummary !== null &&
    chapterReviewSummary.chapterId === reviewSummaryChapterId &&
    chapterReviewSummary.sourceId === sessionSourceId
      ? chapterReviewSummary.summary
      : null;

  // 在线书源按当前章节加载段评段落统计，供正文 Web 视图渲染逐段评论计数气泡
  useEffect(() => {
    if (!sessionSourceId || !reviewSummaryChapterId) {
      return;
    }

    const sourceId = sessionSourceId;
    const chapterId = reviewSummaryChapterId;
    let active = true;

    loadChapterCommentSummary({
      sourceId,
      book: {
        title: reviewSummaryBookTitle,
        author: reviewSummaryBookAuthor,
        url: reviewSummaryBookUrl,
      },
      chapter: {
        title: reviewSummaryChapterTitle,
        url: reviewSummaryChapterUrl,
        index: reviewSummaryChapterIndex,
      },
    })
      .then((summary) => {
        if (active) {
          setChapterReviewSummary({ chapterId, sourceId, summary });
        }
      })
      .catch(() => {
        // 规则不完整或请求失败时不显示段落计数气泡，不影响正文阅读
        if (active) {
          setChapterReviewSummary(null);
        }
      });

    return () => {
      active = false;
    };
  }, [
    reviewSummaryBookAuthor,
    reviewSummaryBookTitle,
    reviewSummaryBookUrl,
    reviewSummaryChapterId,
    reviewSummaryChapterIndex,
    reviewSummaryChapterTitle,
    reviewSummaryChapterUrl,
    sessionSourceId,
  ]);

  const { headers: audioHeaders, pending: audioHeadersPending } = audioPlayback;
  // 弹幕设置：视频弹幕叠加与歌词 / 弹幕面板共用，改动即写入 app_settings
  const danmakuPrefs = useDanmakuSettings();
  const handleAudioEnded = useCallback(() => {
    audioEndedRef.current();
  }, []);
  const handleAudioAutoPlayConsumed = useCallback(() => {
    setAudioAutoPlay(false);
  }, []);
  const handleVideoAutoPlayConsumed = useCallback(() => {
    setVideoAutoPlay(false);
  }, []);
  // 播放器与播放状态提升到阅读页层持有，底栏隐藏或打开设置时不会卸载中断
  const chapterAudio = useChapterAudio(playableAudioSrc, {
    title: currentChapter?.title,
    autoPlay: audioAutoPlay,
    headers: audioHeaders,
    ready: !audioHeadersPending && (!isAudioBook || Boolean(activeContent)),
    onAutoPlayConsumed: handleAudioAutoPlayConsumed,
    onEnded: handleAudioEnded,
  });

  // 视频类型书籍由正文区内的 ChapterVideoPlayer 直接播放（缺口 83），不再弹一次性提示
  // 进入或切换章节时读取该章的划线
  useEffect(() => {
    const chapterId = currentChapter?.id ?? null;

    if (!chapterId) {
      return;
    }

    let active = true;

    loadChapterHighlights(chapterId)
      .then((items) => {
        if (active) {
          setHighlightState({ chapterId, items });
        }
      })
      .catch(() => {
        // 划线读取失败不阻塞阅读
      });

    return () => {
      active = false;
    };
  }, [currentChapter]);

  // 打开目录时刷新全书划线，保证列表与数据库一致
  useEffect(() => {
    if (!bookId || !catalogOpen) {
      return;
    }

    let active = true;

    loadBookHighlights(bookId)
      .then((items) => {
        if (active) {
          setHighlightListState({ bookId, items });
        }
      })
      .catch(() => {
        // 划线列表读取失败不影响目录使用
      });

    return () => {
      active = false;
    };
  }, [bookId, catalogOpen]);

  const isFavorite =
    favoriteState?.bookId === bookId ? favoriteState.value : Boolean(session?.book.isFavorite);

  const bookmarks = bookmarkState?.bookId === bookId ? bookmarkState.items : [];
  const currentBookmark =
    currentChapter === null
      ? null
      : (bookmarks.find(
          (bookmark) =>
            bookmark.chapterId === currentChapter.id && bookmark.chapterIndex === chapterIndex,
        ) ?? null);

  /** 当前章的划线；换章瞬间仍显示上一章数据时按空处理，避免画到错误位置 */
  const highlights = useMemo(
    () =>
      highlightState && highlightState.chapterId === (currentChapter?.id ?? null)
        ? highlightState.items
        : [],
    [currentChapter?.id, highlightState],
  );

  /** 全书划线，供目录里的「划线」列表展示 */
  const highlightList = highlightListState?.bookId === bookId ? highlightListState.items : [];

  const chapterTitles = useMemo(() => {
    const map = new Map<string, string>();

    session?.chapters.forEach((chapter) => map.set(chapter.id, chapter.title));

    return map;
  }, [session]);

  useEffect(() => {
    if (
      changingChapterTheme ||
      pendingSourceSwitchRef.current ||
      !currentChapter ||
      !session?.book
    ) {
      return;
    }

    // 预加载已经写入同一章的正文时不再重复请求
    if (chapterContent?.chapterId === currentChapter.id) {
      return;
    }

    const book = session.book;
    let active = true;

    loadChapterContent({
      book,
      chapter: currentChapter,
      isCurrent: () => active && isCurrentChapterTheme(sessionTheme),
      onChapterUpdate: (patch) => applyChapterUpdateToSession(currentChapter.id, patch),
      onSourceAction: (action) => dispatchReaderSourceActionRef.current(action, currentChapter.id),
    })
      .then((text) => {
        if (!active) {
          return;
        }

        setChapterContent({
          chapterId: currentChapter.id,
          text,
          error: text === null ? '本章正文尚未缓存' : null,
        });
      })
      .catch((loadError) => {
        if (!active) {
          return;
        }

        setChapterContent({
          chapterId: currentChapter.id,
          text: null,
          error: getErrorMessage(loadError),
        });
      });

    return () => {
      active = false;
    };
  }, [
    changingChapterTheme,
    sessionTheme,
    chapterContent,
    currentChapter,
    contentToken,
    applyChapterUpdateToSession,
    session,
  ]);

  // 始终预取紧邻章节，自动预读范围内的其余近章也走单章链路。
  useEffect(() => {
    if (
      changingChapterTheme ||
      pendingSourceSwitchRef.current ||
      !currentChapter ||
      !session ||
      !chapterContent?.text
    ) {
      return;
    }

    const book = session.book;
    const index = chapterIndexRef.current;
    const isCurrent = () =>
      sessionRef.current?.book.sourceId === book.sourceId &&
      sessionRef.current?.book.id === book.id &&
      !pendingSourceSwitchRef.current &&
      isCurrentChapterTheme(sessionTheme);
    const timer = setTimeout(() => {
      const neighbors = [index - 1, index + 1];
      if (autoCacheEnabled && !cacheBusy) {
        for (let offset = 2; offset <= AUTO_CACHE_NEIGHBOR_GUARD; offset += 1) {
          if (offset <= autoCacheCount) neighbors.push(index + offset);
          if (offset <= autoCachePreviousCount) neighbors.push(index - offset);
        }
      }

      neighbors.forEach((neighbor) => {
        const chapter = session.chapters[neighbor];

        if (!chapter || chapterCacheRef.current.has(chapter.id)) {
          return;
        }

        void loadChapterContent({
          book,
          chapter,
          isCurrent,
          onChapterUpdate: (patch) => applyChapterUpdateToSession(chapter.id, patch),
        })
          .then((text) => {
            if (isCurrent() && text !== null) {
              chapterCacheRef.current.set(chapter.id, sessionTheme ? undefined : text);
            }
          })
          .catch(() => undefined);
      });
    }, 900);

    return () => clearTimeout(timer);
  }, [
    autoCacheCount,
    autoCacheEnabled,
    autoCachePreviousCount,
    cacheBusy,
    changingChapterTheme,
    chapterContent,
    currentChapter,
    applyChapterUpdateToSession,
    session,
    sessionTheme,
  ]);

  const videoTarget =
    isVideoBook && contentText && isMediaManifestText(contentText) ? contentText : mediaUrl;
  const videoPlayback = usePlaybackHeaders(
    isVideoBook && videoTarget ? videoBookSourceId : null,
    isVideoBook && videoTarget === mediaUrl ? mediaUrl : null,
    currentChapter?.id,
  );
  const videoPlaybackUrl = videoPlayback.url;

  // openVideoPlayer 浮层也可能由文本书源打开，按浮层自己的目标地址加载请求头。
  const overlayPlayback = usePlaybackHeaders(
    videoOverlay?.url ? videoBookSourceId : null,
    isHttpVideoUrl(videoOverlay?.url) ? (videoOverlay?.url ?? null) : null,
  );

  const openVideoInBrowser = useCallback((url: string) => {
    const target = url.trim();

    if (!target) {
      return;
    }

    void Linking.openURL(target).catch(() => {
      Alert.alert('打开失败', '无法打开视频地址');
    });
  }, []);

  const handleVideoPlayerError = useCallback((message: string) => {
    logger.warn('[reader] 视频播放失败：', message);
  }, []);

  // 离开阅读页时保存当前章节与页码，并结算剩余的前台阅读时长
  useEffect(() => {
    return () => {
      persistReadingProgress(true);
    };
  }, [persistReadingProgress]);

  const bookName = session?.book.title ?? '';
  /**
   * 阅读菜单的图片样式覆盖只作用于在线书源正文：
   * 本地书籍（EPUB / TXT 等）不传覆盖，保持各自原有的图片渲染。
   */
  const imageStyleOverride =
    session?.book.format === 'online' &&
    (readerImageStyle === 'FULL' || readerImageStyle === 'SINGLE')
      ? readerImageStyle
      : undefined;

  const formatted = useMemo(
    () =>
      currentChapter && contentText !== null
        ? formatChapterContent(currentChapter.title, contentText, {
            chineseTypography,
            bookName,
            imageStyle: imageStyleOverride,
          })
        : null,
    [bookName, chineseTypography, currentChapter, contentText, imageStyleOverride],
  );

  /** 本书停用的替换规则；没有设置时为空 */
  const replaceDisabledIds = replaceDisabledMap[bookId];

  // 替换只作用在渲染副本上，改规则立即重排，不写回章节缓存
  const replaced = useMemo(
    () =>
      formatted
        ? applyReplaceRulesToFormatted(formatted, replaceRules, replaceDisabledIds ?? [])
        : null,
    [formatted, replaceDisabledIds, replaceRules],
  );

  const displayFormatted = replaced?.formatted ?? formatted;
  const replaceHits = replaced?.hits ?? [];
  const replaceTotalHits = replaced?.totalHits ?? 0;

  /**
   * 正文标签高亮：按启用规则匹配 block 上的标签区间。
   * 替换改写过的段落已丢弃原区间，这里不会再画错位置。
   */
  const tagMarks = useMemo<ReaderTagMark[]>(() => {
    if (!displayFormatted) {
      return [];
    }

    const activeRules = highlightTagRules.filter((rule) => rule.enabled);

    if (activeRules.length === 0) {
      return [];
    }

    const marks: ReaderTagMark[] = [];

    displayFormatted.blocks.forEach((block, blockIndex) => {
      block.tagMarks?.forEach((mark) => {
        const rule = activeRules.find((item) => matchTagRule(mark.tag, item.tag));

        if (rule) {
          marks.push({
            block: blockIndex,
            start: mark.start,
            end: mark.end,
            color: toMarkColor(rule.color),
          });
        }
      });
    });

    return marks;
  }, [displayFormatted, highlightTagRules]);

  const disabledReplaceRules = useMemo(() => {
    const ids = new Set(replaceDisabledIds ?? []);

    return replaceRules.filter((rule) => ids.has(rule.id));
  }, [replaceDisabledIds, replaceRules]);

  const pageTurnMode: WebPageTurnMode =
    mode === 'cover' ? 'cover' : mode === 'simulation' ? 'simulation' : 'slide';
  const readerMode: WebPageTurnMode = isPaged ? pageTurnMode : 'scroll';

  // 划线按当前排版重新解析锚点；切换中文排版、替换规则后仍可绘制与跳转
  const highlightResolution = useMemo(() => {
    const blocks = displayFormatted?.blocks ?? [];
    const resolved: ChapterHighlight[] = [];
    const resolvedById = new Map<string, ChapterHighlight>();
    const invalidIds = new Set<string>();

    if (displayFormatted) {
      const resolver = createHighlightResolver(blocks);

      highlights.forEach((item) => {
        const anchor = resolver.resolve(item);

        if (anchor) {
          const next: ChapterHighlight = {
            ...item,
            blockIndex: anchor.blockIndex,
            startOffset: anchor.startOffset,
            endOffset: anchor.endOffset,
            text: anchor.text,
          };

          resolved.push(next);
          resolvedById.set(next.id, next);
        } else {
          invalidIds.add(item.id);
        }
      });
    }

    return { resolved, resolvedById, invalidIds };
  }, [displayFormatted, highlights]);

  /** 当前选区命中的已有划线，操作条据此提供「取消划线」；命中判断使用重定位后的坐标 */
  const selectionHighlight = useMemo(
    () =>
      selection
        ? (highlightResolution.resolved.find((item) =>
            highlightOverlapsSelection(item, selection),
          ) ?? null)
        : null,
    [highlightResolution.resolved, selection],
  );

  // 划线列表变化后重绘；Web 端重建正文时会自动补发
  useEffect(() => {
    webReaderRef.current?.setHighlights(
      highlightResolution.resolved.map((item) => ({
        block: item.blockIndex,
        start: item.startOffset,
        end: item.endOffset,
        color: item.color,
        style: item.style,
        text: item.text,
      })),
    );
  }, [highlightResolution]);

  const ttsParagraphs = useMemo<ReaderTtsParagraph[]>(
    // 视频书章节正文是播放地址或 mpd 文本，不能生成朗读队列，避免把地址念出来
    () => (isVideoBook || !displayFormatted ? [] : buildTtsParagraphs(displayFormatted)),
    [displayFormatted, isVideoBook],
  );

  /** 朗读高亮只染文字，颜色跟随当前配色 */
  const ttsColor = useMemo(
    () => resolveReadingHighlightColor(palette.background),
    [palette.background],
  );

  const handleTtsParagraph = useCallback((paragraph: ReaderTtsParagraph) => {
    if (typeof paragraph.blockIndex !== 'number') {
      return;
    }

    // 跨章续读的第一段：新章正文还没注入，定位与高亮等 onReady 补发
    if (skipSpeechLocateRef.current) {
      skipSpeechLocateRef.current = false;
      return;
    }

    webReaderRef.current?.highlightParagraph(paragraph.blockIndex);
    webReaderRef.current?.goToParagraph(paragraph.blockIndex, paragraph.startOffset ?? 0);
  }, []);

  /** 从页首段落（含段内偏移）开始，拼出本次朗读的队列 */
  const buildSpeechQueue = useCallback(
    (blockIndex: number, offset: number) => {
      const target = ttsParagraphs.findIndex((paragraph) => paragraph.blockIndex === blockIndex);

      if (target < 0) {
        return null;
      }

      const paragraph = ttsParagraphs[target];
      const startOffset = clamp(offset, 0, paragraph.text.length);
      const rest = paragraph.text.slice(startOffset);

      if (rest.length === 0) {
        return ttsParagraphs.slice(target + 1);
      }

      return [{ ...paragraph, text: rest, startOffset }, ...ttsParagraphs.slice(target + 1)];
    },
    [ttsParagraphs],
  );

  /**
   * 朗读读完本章后自动续读下一章：
   * 直接取下一章正文并更新章节状态，再把新队列交给 useReaderTts 接着播，
   * 不走 goToChapter 的停止逻辑，滚动与分页两种模式都适用。
   */
  const handleTtsQueueEnd = useCallback(async (): Promise<ReaderTtsParagraph[] | null> => {
    // 按页朗读：先把当前页读完，再翻到下一页停顿一下继续读
    if (readAloudByPageRef.current && isPagedRef.current && speechPageModeRef.current) {
      const nextPage = buildSpeechPageQueue(
        ttsParagraphs,
        pageStartsRef.current,
        speechPageIndexRef.current + 1,
      );

      if (nextPage) {
        speechPageIndexRef.current = nextPage.pageIndex;
        webReaderRef.current?.goToPage(nextPage.pageIndex);
        await new Promise<void>((resolve) => setTimeout(resolve, PAGE_SPEECH_TURN_PAUSE_MS));
        return nextPage.paragraphs;
      }
    }

    const current = sessionRef.current;

    if (!current) {
      return null;
    }

    let baselineIndex = chapterIndexRef.current;
    let nextIndex = baselineIndex + 1;

    while (nextIndex < current.chapters.length) {
      const chapter = current.chapters[nextIndex];

      if (!chapter) {
        return null;
      }

      let text: string | null = null;

      try {
        const cached = chapterCacheRef.current.get(chapter.id);
        text =
          cached === undefined
            ? await loadChapterContent({
                book: current.book,
                chapter,
                isCurrent: () => isCurrentChapterTheme(current.chapterThemeFingerprint),
                onChapterUpdate: (patch) => applyChapterUpdateToSession(chapter.id, patch),
                onSourceAction: (action) =>
                  dispatchReaderSourceActionRef.current(action, chapter.id),
              })
            : cached;
        if (!isCurrentChapterTheme(current.chapterThemeFingerprint)) return null;
        chapterCacheRef.current.set(chapter.id, current.chapterThemeFingerprint ? undefined : text);
      } catch {
        return null;
      }

      // 加载期间用户自己换了章：放弃续读，避免覆盖当前正文
      if (chapterIndexRef.current !== baselineIndex) {
        return null;
      }

      if (text === null) {
        return null;
      }

      const nextFormatted = formatChapterContent(chapter.title, text, {
        chineseTypography,
        bookName: current.book.title,
      });
      const nextDisplay = applyReplaceRulesToFormatted(
        nextFormatted,
        replaceRules,
        replaceDisabledIds ?? [],
      ).formatted;
      const paragraphs = buildTtsParagraphs(nextDisplay);

      speechPageModeRef.current = false;
      clearPageStarts();
      setChapterContent({ chapterId: chapter.id, text, error: null });
      setWebStartPage(0);
      setWebStartRatio(0);
      scrollRatioRef.current = 0;
      scrollPercentRef.current = 0;
      setScrollPercent(0);
      // 朗读自动续读换章时中止仍在运行的图片点击脚本
      abortImageAction();
      chapterIndexRef.current = nextIndex;
      setChapterIndex(nextIndex);

      void saveReadingProgress({
        bookId: current.book.id,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        chapterIndex: nextIndex,
        totalChapters: current.chapters.length,
        paragraphIndex: 0,
        scrollRatio: 0,
        readingSeconds: takeReadingSeconds(false),
      }).catch(() => undefined);

      if (paragraphs.length > 0) {
        if (readAloudByPageRef.current && isPagedRef.current) {
          const starts = await waitForPageStarts();

          // 等排版期间用户又换了章，放弃这次续读
          if (chapterIndexRef.current !== nextIndex) {
            return null;
          }

          const firstPage = buildSpeechPageQueue(paragraphs, starts, 0);

          if (firstPage) {
            speechPageModeRef.current = true;
            speechPageIndexRef.current = firstPage.pageIndex;

            if (firstPage.pageIndex !== 0) {
              webReaderRef.current?.goToPage(firstPage.pageIndex);
            }

            return firstPage.paragraphs;
          }
        }

        speechPageModeRef.current = false;
        skipSpeechLocateRef.current = true;
        return paragraphs;
      }

      // 空章（只有图片或分隔线）继续往后找
      baselineIndex = nextIndex;
      nextIndex += 1;
    }

    return null;
  }, [
    abortImageAction,
    chineseTypography,
    clearPageStarts,
    applyChapterUpdateToSession,
    replaceDisabledIds,
    replaceRules,
    takeReadingSeconds,
    ttsParagraphs,
    waitForPageStarts,
  ]);

  const httpTtsConfig = useMemo(() => {
    const engine = httpTtsEngines.find((item) => item.id === httpTtsEngineId) ?? httpTtsEngines[0];

    return {
      url: engine?.url ?? '',
      method: engine?.method ?? ('GET' as const),
      headers: engine?.headers ?? '',
      body: engine?.body ?? '',
    };
  }, [httpTtsEngineId, httpTtsEngines]);

  const tts = useReaderTts(speechRate, {
    engine: speechEngine,
    voiceId: speechVoiceId,
    edgeVoiceId,
    httpTts: httpTtsConfig,
    onParagraph: handleTtsParagraph,
    onQueueEnd: handleTtsQueueEnd,
    onError: (message) => {
      Alert.alert('朗读不可用', message);
    },
  });
  const {
    start: startSpeech,
    stop: stopSpeechRaw,
    pause: pauseSpeech,
    resume: resumeSpeech,
    next: nextSpeech,
    previous: previousSpeech,
    restart: restartSpeech,
    current: currentSpeechParagraph,
  } = tts;

  /** 作废尚未执行的切章续读意图 */
  const invalidatePendingChapterSpeech = useCallback(() => {
    speechEpochRef.current += 1;
    pendingChapterSpeechRef.current = false;
  }, []);

  /** 用户停止朗读时一并作废等待中的切章续读并收起全屏听书 */
  const stopSpeech = useCallback(() => {
    invalidatePendingChapterSpeech();
    setTtsFullscreenOpen(false);
    stopSpeechRaw();
  }, [invalidatePendingChapterSpeech, stopSpeechRaw]);

  const chapterAudioPlaying = chapterAudio.playing;
  const chapterAudioToggle = chapterAudio.toggle;

  /** 开始章节音频前先停止朗读：避免章节音频与朗读同时出声 */
  const handleChapterAudioToggle = useCallback(() => {
    if (!chapterAudioPlaying) {
      stopSpeech();
    }

    chapterAudioToggle();
  }, [chapterAudioPlaying, chapterAudioToggle, stopSpeech]);

  /** 视频开始播放（手动播放或自动播放）时停止朗读并暂停章节音频：避免朗读、音频、视频同时出声 */
  const handleVideoPlayStart = useCallback(() => {
    if (tts.active) {
      stopSpeech();
    }

    if (chapterAudioPlaying) {
      chapterAudioToggle();
    }
  }, [chapterAudioPlaying, chapterAudioToggle, stopSpeech, tts.active]);

  // 朗读开始（含选区朗读、点击动作等入口）时暂停章节音频与视频，暂停保留进度
  useEffect(() => {
    if (!tts.active) {
      return;
    }

    if (chapterAudioPlaying) {
      chapterAudioToggle();
    }

    videoPlayerRef.current?.pause();
  }, [chapterAudioPlaying, chapterAudioToggle, tts.active]);

  const activeBgmTrack = bgmTracks.find((track) => track.id === bgmTrackId) ?? bgmTracks[0] ?? null;
  const handleBgmError = useCallback((message: string) => {
    Alert.alert('背景音乐不可用', message);
  }, []);

  // 朗读背景音乐：独立音轨，随朗读开始、暂停与停止
  useReaderBgm({
    enabled: bgmEnabled,
    uri: activeBgmTrack?.uri ?? '',
    volume: bgmVolume,
    active: tts.active,
    speaking: tts.active && !tts.paused,
    onError: handleBgmError,
  });

  // 语速变化后重读当前段，让滑块调整立刻生效
  const lastSpeechRateRef = useRef(speechRate);

  useEffect(() => {
    const previousRate = lastSpeechRateRef.current;
    lastSpeechRateRef.current = speechRate;

    if (previousRate === speechRate || !tts.active) {
      return;
    }

    void restartSpeech();
  }, [restartSpeech, speechRate, tts.active]);

  // 音色变化后重读当前段，让新音色立即生效（HTTP 引擎不使用音色）
  const lastSpeechVoiceKeyRef = useRef(`${speechVoiceId}|${edgeVoiceId}`);

  useEffect(() => {
    const nextKey = `${speechVoiceId}|${edgeVoiceId}`;
    const previousKey = lastSpeechVoiceKeyRef.current;
    lastSpeechVoiceKeyRef.current = nextKey;

    if (previousKey === nextKey || !tts.active || speechEngine === 'http') {
      return;
    }

    void restartSpeech();
  }, [edgeVoiceId, restartSpeech, speechEngine, speechVoiceId, tts.active]);

  // 停止朗读后清掉 Web 正文里的高亮
  useEffect(() => {
    if (tts.active) {
      return;
    }

    skipSpeechLocateRef.current = false;
    webReaderRef.current?.clearTtsHighlight();
  }, [tts.active]);

  // 音量键翻页：仅在阅读页聚焦、应用前台、设置开启且未朗读时监听；只含原生模块的 iOS 安装包可用
  const volumeKeyBlocked =
    settingsOpen ||
    catalogOpen ||
    catalogMenuOpen ||
    replacePanelOpen ||
    searchOpen ||
    dictSheetOpen ||
    autoReadOpen ||
    ttsOpen ||
    (ttsFullscreenOpen && tts.active) ||
    reviewState !== null ||
    viewerImage !== null ||
    extrasOpen ||
    editorTarget !== null ||
    highlightEditor !== null;

  useFocusEffect(
    useCallback(() => {
      if (
        !volumeKeyPage ||
        !isVolumeKeyPagingSupported ||
        !appActive ||
        tts.active ||
        volumeKeyBlocked
      ) {
        return;
      }

      const subscription = subscribeVolumeKeyPaging((direction) => {
        webReaderRef.current?.flipPage(direction);
      });

      void startVolumeKeyPaging();

      return () => {
        subscription?.remove();
        void stopVolumeKeyPaging();
      };
    }, [appActive, tts.active, volumeKeyBlocked, volumeKeyPage]),
  );

  const goToChapter = useCallback(
    async (index: number, targetPage?: number | 'last') => {
      const current = sessionRef.current;

      if (!current || current.chapters.length === 0) {
        // 无法切章：作废音频续章意图，避免残留到之后的手动切章
        setAudioAutoPlay(false);
        return;
      }

      const next = clamp(index, 0, current.chapters.length - 1);
      const chapter = current.chapters[next];

      setCatalogOpen(false);
      setChapterSearch(null);
      setSelection(null);
      setVideoFullscreen(false);

      if (next === chapterIndexRef.current) {
        // 目标就是当前章：本次不需要自动播放，复位音频续章意图
        setAudioAutoPlay(false);

        if (modeRef.current === 'scroll') {
          webReaderRef.current?.goToParagraph(0);
          scrollRatioRef.current = 0;
          scrollPercentRef.current = 0;
          setScrollPercent(0);
        } else if (typeof targetPage === 'number') {
          webReaderRef.current?.goToPage(targetPage);
        }
        return;
      }

      if (!chapter) {
        setAudioAutoPlay(false);
        return;
      }

      // 预加载期间重复触发（连续滑动、连点目录）直接忽略；同时作废本次自动播放意图
      if (chapterLoadingRef.current) {
        setAudioAutoPlay(false);
        return;
      }

      // 确认要切换章节后，中止旧章节仍在运行的图片点击脚本
      abortImageAction();
      chapterLoadingRef.current = true;
      // 朗读进行中手动切章：新章正文就绪后接着读，暂停状态则保持停止
      const resumeSpeech = tts.active && !tts.paused;
      stopSpeechRaw();
      setTtsFullscreenOpen(false);
      pendingChapterSpeechRef.current = false;
      speechEpochRef.current += 1;
      const speechEpoch = speechEpochRef.current;
      speechPageModeRef.current = false;
      clearPageStarts();

      // 先在旧章节仍显示时取回新章节正文，正文与章节序号一起更新，
      // 避免切章时先卸载正文再重新排版造成的闪屏
      let text: string | null = null;
      let error: string | null = null;

      try {
        const cached = chapterCacheRef.current.get(chapter.id);
        text =
          cached === undefined
            ? await loadChapterContent({
                book: current.book,
                chapter,
                isCurrent: () => isCurrentChapterTheme(current.chapterThemeFingerprint),
                onChapterUpdate: (patch) => applyChapterUpdateToSession(chapter.id, patch),
                onSourceAction: (action) =>
                  dispatchReaderSourceActionRef.current(action, chapter.id),
              })
            : cached;
        if (!isCurrentChapterTheme(current.chapterThemeFingerprint)) return;
        chapterCacheRef.current.set(chapter.id, current.chapterThemeFingerprint ? undefined : text);
        error = text === null ? '本章正文尚未缓存' : null;
      } catch (loadError) {
        error = getErrorMessage(loadError);
      } finally {
        chapterLoadingRef.current = false;
      }

      if (!isCurrentChapterTheme(current.chapterThemeFingerprint)) return;
      setChapterContent({ chapterId: chapter.id, text, error });

      if (text === null && !chapterPlaybackFallback(chapter)) {
        setVideoAutoPlay(false);
      }

      pendingChapterSpeechRef.current =
        speechEpochRef.current === speechEpoch && resumeSpeech && text !== null;
      // 滚动模式用比例定位：下一章从章首开始，上一章停在章末
      setWebStartPage(
        targetPage === 'last' ? 'last' : typeof targetPage === 'number' ? targetPage : 0,
      );
      setWebStartRatio(targetPage === 'last' ? 1 : 0);
      scrollRatioRef.current = targetPage === 'last' ? 1 : 0;
      const nextScrollPercent = targetPage === 'last' ? 100 : 0;
      scrollPercentRef.current = nextScrollPercent;
      setScrollPercent(nextScrollPercent);
      chapterIndexRef.current = next;
      setChapterIndex(next);

      void saveReadingProgress({
        bookId: current.book.id,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        chapterIndex: next,
        totalChapters: current.chapters.length,
        paragraphIndex: 0,
        scrollRatio: modeRef.current === 'scroll' && targetPage === 'last' ? 1 : 0,
        readingSeconds: takeReadingSeconds(false),
      }).catch(() => undefined);
    },
    [
      abortImageAction,
      applyChapterUpdateToSession,
      stopSpeechRaw,
      clearPageStarts,
      setCatalogOpen,
      setChapterContent,
      setChapterIndex,
      setWebStartPage,
      setWebStartRatio,
      setScrollPercent,
      takeReadingSeconds,
      tts.active,
      tts.paused,
    ],
  );

  /** 阅读页内换源：先落盘当前进度，换源完成后按章节序号迁移 */
  const openSwitchSource = async () => {
    if (!bookId) {
      return;
    }

    const current = sessionRef.current;
    const chapter = current?.chapters[chapterIndexRef.current];

    if (current && chapter) {
      await saveReadingProgress({
        bookId: current.book.id,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        chapterIndex: chapterIndexRef.current,
        totalChapters: current.chapters.length,
        paragraphIndex: modeRef.current === 'scroll' ? 0 : pageIndexRef.current,
        scrollRatio: modeRef.current === 'scroll' ? scrollRatioRef.current : 0,
        readingSeconds: takeReadingSeconds(false),
      }).catch(() => undefined);
    }

    stopSpeech();
    setCatalogOpen(false);
    router.push({ pathname: '/book/switch-source', params: { bookId, from: 'reader' } });
  };

  /** 滚动模式：Web 回传的进度与视口顶部段落 */
  const handleWebScroll = useCallback((info: WebScrollInfo) => {
    scrollRatioRef.current = info.ratio;

    if (info.startBlock >= 0) {
      scrollStartBlockRef.current = info.startBlock;
    }

    // 进度条要跟着滚动平滑推进，按 1% 粒度更新即可
    const percent = Math.min(100, Math.round(info.ratio * 100));

    if (percent !== scrollPercentRef.current) {
      scrollPercentRef.current = percent;
      setScrollPercent(percent);
    }
  }, []);

  useEffect(() => {
    autoReadingRef.current = autoReading;
  }, [autoReading]);

  const triggerPageTurnFeedback = useCallback(() => {
    playPageTurnFeedback({ vibration: pageTurnVibration, sound: pageTurnSound });
  }, [pageTurnSound, pageTurnVibration]);

  const handleWebLayout = useCallback(
    (info: ReaderLayoutInfo) => {
      const nextStarts = info.pageStarts;
      const startsChanged =
        nextStarts !== undefined && !samePageStarts(pageStartsRef.current, nextStarts);

      if (nextStarts !== undefined) {
        pageStartsRef.current = nextStarts;
        const waiters = pageStartsWaitersRef.current;
        pageStartsWaitersRef.current = [];
        waiters.forEach((resolve) => resolve(nextStarts));
      }

      setWebLayout((previous) => ({
        ...info,
        pageStarts: info.pageStarts ?? previous.pageStarts,
      }));
      setPageIndex(info.page);
      pageIndexRef.current = info.page;
      totalPagesRef.current = info.total;

      // 用户手动翻页时清除点击命中留下的高亮，并暂停自动阅读
      if (info.user) {
        triggerPageTurnFeedback();
        setAutoReading(false);
        webReaderRef.current?.clearSearch();
        setChapterSearch(null);
      }

      // 非用户翻页的排版变化（字号、行距、横竖屏等）：按新页首重新定位当前页并重建剩余队列
      if (startsChanged && !info.user && nextStarts && tts.active) {
        if (readAloudByPageRef.current && isPagedRef.current && speechPageModeRef.current) {
          const current = currentSpeechParagraph;

          if (current && typeof current.blockIndex === 'number') {
            const built = buildSpeechPageQueueFromPosition(
              ttsParagraphs,
              nextStarts,
              current.blockIndex,
              current.startOffset ?? 0,
            );

            if (built) {
              speechPageModeRef.current = true;
              speechPageIndexRef.current = built.pageIndex;
              skipSpeechLocateRef.current = false;
              const keepPaused = tts.paused;
              void startSpeech(built.paragraphs, 0);

              if (keepPaused) {
                pauseSpeech();
              }

              return;
            }
          }
        }
      }

      if (!info.user || !tts.active) {
        return;
      }

      // 按页朗读：手动翻页后从新页页首开始读，读完继续自动翻页
      if (readAloudByPageRef.current && isPaged) {
        const built = buildSpeechPageQueue(
          ttsParagraphs,
          pageStartsRef.current,
          pageIndexRef.current,
        );

        if (built) {
          speechPageModeRef.current = true;
          speechPageIndexRef.current = built.pageIndex;
          skipSpeechLocateRef.current = false;
          void startSpeech(built.paragraphs, 0);
          return;
        }
      }

      speechPageModeRef.current = false;
      // 用户手动翻页：从新页顶部的剩余内容开始读，而不是继续上一页
      const queue = buildSpeechQueue(info.startBlock, info.startOffset);

      if (!queue) {
        return;
      }

      if (queue.length === 0) {
        stopSpeech();
        return;
      }

      void startSpeech(queue, 0);
    },
    [
      buildSpeechQueue,
      currentSpeechParagraph,
      isPaged,
      pauseSpeech,
      startSpeech,
      stopSpeech,
      triggerPageTurnFeedback,
      tts.active,
      tts.paused,
      ttsParagraphs,
    ],
  );

  /** 滚动模式用户翻屏：停自动阅读、清搜索，朗读中从新视口顶部重排队列 */
  const handleWebUserTurn = useCallback(
    (info: WebUserTurnInfo) => {
      triggerPageTurnFeedback();
      setAutoReading(false);
      webReaderRef.current?.clearSearch();
      setChapterSearch(null);

      if (info.startBlock < 0) {
        return;
      }

      scrollStartBlockRef.current = info.startBlock;

      if (!tts.active) {
        return;
      }

      speechPageModeRef.current = false;
      const queue = buildSpeechQueue(info.startBlock, info.startOffset);

      if (!queue) {
        return;
      }

      if (queue.length === 0) {
        stopSpeech();
        return;
      }

      void startSpeech(queue, 0);
    },
    [buildSpeechQueue, startSpeech, stopSpeech, triggerPageTurnFeedback, tts.active],
  );

  /** 页脚进度条拖动结束：分页按页数、滚动按章内比例定位 */
  const handleSeekProgress = useCallback(
    (target: number) => {
      const value = clamp(target, 0, 1);

      webReaderRef.current?.clearSearch();
      setChapterSearch(null);
      setAutoReading(false);

      if (modeRef.current === 'scroll') {
        webReaderRef.current?.goToRatio(value);
        return;
      }

      if (webLayout.total <= 1) {
        return;
      }

      webReaderRef.current?.goToPage(Math.round(value * (webLayout.total - 1)));
    },
    [webLayout.total],
  );

  const formatProgressLabel = useCallback(
    (value: number) => {
      const ratioValue = clamp(value, 0, 1);

      if (modeRef.current === 'scroll') {
        return `${Math.round(ratioValue * 100)}%`;
      }

      if (webLayout.total <= 0) {
        return '';
      }

      const page = Math.round(ratioValue * (webLayout.total - 1)) + 1;
      return `第 ${page} / ${webLayout.total} 页`;
    },
    [webLayout.total],
  );

  const handleWebBoundary = useCallback(
    (direction: 1 | -1) => {
      const index = chapterIndexRef.current;
      const current = sessionRef.current;

      if (direction === 1) {
        if (current && index < current.chapters.length - 1) {
          if (!autoReadingRef.current) {
            triggerPageTurnFeedback();
          }

          void goToChapter(index + 1, 0);
        } else {
          // 全书最后一章读完，停止自动阅读
          setAutoReading(false);
        }
        return;
      }

      if (index > 0) {
        if (!autoReadingRef.current) {
          triggerPageTurnFeedback();
        }

        void goToChapter(index - 1, 'last');
      }
    },
    [goToChapter, triggerPageTurnFeedback],
  );

  const handleToggleBookmark = useCallback(async () => {
    if (!session || !currentChapter || bookmarkBusy) {
      return;
    }

    setBookmarkBusy(true);

    try {
      if (currentBookmark) {
        await removeBookmark(currentBookmark.id);
        setBookmarkState((previous) => ({
          bookId,
          items: (previous?.bookId === bookId ? previous.items : []).filter(
            (item) => item.id !== currentBookmark.id,
          ),
        }));
      } else {
        const excerpt = contentText
          ? contentText
              .replace(/\{\{[^}]*\}\}/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 60) || null
          : null;
        const created = await addChapterBookmark({
          bookId,
          chapterId: currentChapter.id,
          chapterIndex,
          excerpt,
        });

        setBookmarkState((previous) => {
          const base = previous?.bookId === bookId ? previous.items : [];
          const merged = base.some((item) => item.id === created.id) ? base : [...base, created];

          return {
            bookId,
            items: [...merged].sort(
              (left, right) =>
                left.chapterIndex - right.chapterIndex || left.createdAt - right.createdAt,
            ),
          };
        });
      }
    } catch (bookmarkError) {
      Alert.alert('书签操作失败', getErrorMessage(bookmarkError));
    } finally {
      setBookmarkBusy(false);
    }
  }, [bookId, bookmarkBusy, chapterIndex, contentText, currentBookmark, currentChapter, session]);

  const handleToggleFavorite = useCallback(async () => {
    if (!session || favoriteBusy) {
      return;
    }

    const next = !isFavorite;
    setFavoriteBusy(true);
    setFavoriteState({ bookId, value: next });

    try {
      await setBookFavorite(bookId, next);
    } catch (favoriteError) {
      setFavoriteState({ bookId, value: !next });
      Alert.alert('收藏操作失败', getErrorMessage(favoriteError));
    } finally {
      setFavoriteBusy(false);
    }
  }, [bookId, favoriteBusy, isFavorite, session]);

  const handleRemoveBookmark = useCallback(
    async (bookmark: Bookmark) => {
      try {
        await removeBookmark(bookmark.id);
        setBookmarkState((previous) => ({
          bookId,
          items: (previous?.bookId === bookId ? previous.items : []).filter(
            (item) => item.id !== bookmark.id,
          ),
        }));
      } catch (bookmarkError) {
        Alert.alert('删除书签失败', getErrorMessage(bookmarkError));
      }
    },
    [bookId],
  );

  /** 编辑面板保存后同步本书书签列表 */
  const handleBookmarkSaved = useCallback(
    (updated: Bookmark) => {
      setBookmarkState((previous) => {
        const base = previous?.bookId === bookId ? previous.items : [];
        const exists = base.some((item) => item.id === updated.id);
        const merged = exists
          ? base.map((item) => (item.id === updated.id ? updated : item))
          : [...base, updated];

        return {
          bookId,
          items: [...merged].sort(
            (left, right) =>
              left.chapterIndex - right.chapterIndex || left.createdAt - right.createdAt,
          ),
        };
      });
      setEditingBookmark(null);
    },
    [bookId],
  );

  /** 编辑面板删除后同步本书书签列表 */
  const handleBookmarkDeleted = useCallback(
    (bookmark: Bookmark) => {
      setBookmarkState((previous) => ({
        bookId,
        items: (previous?.bookId === bookId ? previous.items : []).filter(
          (item) => item.id !== bookmark.id,
        ),
      }));
      setEditingBookmark(null);
    },
    [bookId],
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/bookshelf');
  };

  const reloadContent = useCallback(() => {
    setChapterContent(null);
    setContentToken((token) => token + 1);
  }, []);

  /**
   * 重新加载当前章节正文。
   *
   * 在线书籍跳过本地缓存重新向书源请求并覆盖缓存，本地书籍则重新注入已有正文；
   * 两种情况下都尽量保持当前阅读位置。
   */
  const refreshChapter = useCallback(
    async (requestActive: () => boolean = () => true) => {
      const current = sessionRef.current;
      const isCurrent = () =>
        requestActive() && isCurrentChapterTheme(current?.chapterThemeFingerprint);
      const chapter = current?.chapters[chapterIndexRef.current];

      if (!current || !chapter || chapterLoadingRef.current) {
        return;
      }

      try {
        if (
          current.book.format === 'online' &&
          (await isChapterContentEdited(chapter.id)) &&
          isCurrent()
        ) {
          Alert.alert(
            '本章已编辑',
            '当前章节正文经过手动编辑，刷新不会覆盖。如需恢复原文，请从目录右上角菜单打开「编辑正文」后选择「恢复原文」。',
          );
          return;
        }
      } catch {
        // 读取编辑状态失败时继续按原有流程刷新
      }

      if (!isCurrent() || chapterLoadingRef.current) {
        return;
      }

      const restorePage = pageIndexRef.current;
      const restoreRatio = scrollRatioRef.current;

      chapterLoadingRef.current = true;
      setRefreshing(true);
      stopSpeech();

      try {
        const text = await loadChapterContent({
          book: current.book,
          chapter,
          forceRefresh: true,
          isCurrent,
          onChapterUpdate: (patch) => applyChapterUpdateToSession(chapter.id, patch),
          onSourceAction: (action) =>
            isCurrent() && dispatchReaderSourceActionRef.current(action, chapter.id),
        });

        if (!isCurrent()) {
          return;
        }
        if (text === null) {
          Alert.alert('重新加载失败', '书源没有返回本章正文');
          return;
        }

        chapterCacheRef.current.set(chapter.id, current.chapterThemeFingerprint ? undefined : text);

        if (isPaged) {
          setWebStartPage(restorePage);
          setWebStartRatio(0);
        } else {
          setWebStartPage(0);
          setWebStartRatio(restoreRatio);
        }

        setChapterContent({ chapterId: chapter.id, text, error: null });
        // 令牌变化会让 WebView 重新注入正文，旧排版状态随之失效
        setContentToken((token) => token + 1);
      } catch (error) {
        if (isCurrent()) {
          Alert.alert('重新加载失败', getErrorMessage(error));
        }
      } finally {
        chapterLoadingRef.current = false;
        setRefreshing(false);
      }
    },
    [applyChapterUpdateToSession, isPaged, stopSpeech],
  );

  /** 保存或恢复正文后重新注入 WebView，并尽量保持当前阅读位置 */
  const applyEditedContent = useCallback(
    (chapterId: string, text: string) => {
      chapterCacheRef.current.set(
        chapterId,
        sessionRef.current?.chapterThemeFingerprint ? undefined : text,
      );

      const currentChapterId = sessionRef.current?.chapters[chapterIndexRef.current]?.id ?? null;

      if (currentChapterId !== chapterId) {
        return;
      }

      const restorePage = pageIndexRef.current;
      const restoreRatio = scrollRatioRef.current;

      if (isPaged) {
        setWebStartPage(restorePage);
        setWebStartRatio(0);
      } else {
        setWebStartPage(0);
        setWebStartRatio(restoreRatio);
      }

      setChapterContent({ chapterId, text, error: null });
      setContentToken((token) => token + 1);
    },
    [isPaged],
  );

  /** 打开当前章节的正文编辑面板 */
  const openContentEditor = useCallback(async () => {
    const current = sessionRef.current;
    const chapter = current?.chapters[chapterIndexRef.current];

    if (!current || !chapter || !canEditChapterContent(current.book)) {
      return;
    }

    if (contentText === null || chapterContent?.chapterId !== chapter.id) {
      Alert.alert('暂无可编辑正文', '本章正文尚未加载完成，请稍后再试。');
      return;
    }

    setCatalogMenuOpen(false);
    setCatalogOpen(false);
    stopSpeech();
    setAutoReading(false);

    let editedByUser = false;

    try {
      editedByUser = await isChapterContentEdited(chapter.id);
    } catch {
      editedByUser = false;
    }

    // 查询期间可能已切换章节，确认仍停留在打开面板时的章节
    const latest = sessionRef.current;
    const latestChapter = latest?.chapters[chapterIndexRef.current];

    if (!latest || !latestChapter || latestChapter.id !== chapter.id) {
      return;
    }

    setEditorTarget({
      chapterId: chapter.id,
      chapterTitle: chapter.title,
      content: contentText,
      editedByUser,
    });
  }, [chapterContent, contentText, stopSpeech]);

  /** 保存正文编辑，写入章节缓存并打上编辑标记 */
  const handleEditorSave = useCallback(
    async (value: string) => {
      const target = editorTarget;
      const current = sessionRef.current;

      if (!target || !current || editorSaving || editorRestoring) {
        return;
      }

      const chapter = current.chapters.find((item) => item.id === target.chapterId);

      if (!chapter || !canEditChapterContent(current.book)) {
        setEditorTarget(null);
        Alert.alert('保存失败', '原章节已不存在，无法保存本次编辑。');
        return;
      }

      setEditorSaving(true);

      try {
        await saveChapterEdit(target.chapterId, value);
        applyEditedContent(target.chapterId, value);
        setEditorTarget(null);
      } catch (error) {
        Alert.alert('保存失败', getErrorMessage(error));
      } finally {
        setEditorSaving(false);
      }
    },
    [applyEditedContent, editorRestoring, editorSaving, editorTarget],
  );

  /** 恢复原文：在线书籍重新抓取，本地 TXT 重新从原文件解析 */
  const handleEditorRestore = useCallback(async () => {
    const target = editorTarget;
    const current = sessionRef.current;

    if (!target || !current || editorSaving || editorRestoring) {
      return;
    }

    const chapter = current.chapters.find((item) => item.id === target.chapterId);

    if (!chapter || !canEditChapterContent(current.book)) {
      setEditorTarget(null);
      Alert.alert('恢复原文失败', '原章节已不存在，无法恢复本章原文。');
      return;
    }

    setEditorRestoring(true);

    try {
      const text = await restoreChapterContent({
        book: current.book,
        chapter,
        onChapterUpdate: (patch) => applyChapterUpdateToSession(chapter.id, patch),
      });
      applyEditedContent(target.chapterId, text);
      setEditorTarget(null);
    } catch (error) {
      Alert.alert('恢复原文失败', getErrorMessage(error));
    } finally {
      setEditorRestoring(false);
    }
  }, [
    applyChapterUpdateToSession,
    applyEditedContent,
    editorRestoring,
    editorSaving,
    editorTarget,
  ]);

  /** 从数据库重新读取会话，刷新目录里的缓存状态 */
  const refreshSessionFromDatabase = useCallback(async () => {
    if (!bookId) {
      return;
    }

    const data = await loadReaderSession(bookId);

    sessionRef.current = data;
    setSessionState({ bookId, data });
  }, [bookId]);

  /** 两种刷新都抓取详情和目录，等目录成功落库后再处理本轮脚本动作。 */
  const handleRefreshCatalog = useCallback(
    async (mode: 'catalog' | 'info' = 'catalog', chapterId?: string | null) => {
      const current = sessionRef.current;
      const sourceId = current?.book.sourceId;
      if (
        !bookId ||
        !sourceId ||
        current.book.id !== bookId ||
        current.book.format !== 'online' ||
        catalogBusy ||
        cacheBusy ||
        catalogRefreshRef.current ||
        !isSceneFocusedRef.current ||
        pendingSourceSwitchRef.current
      ) {
        return;
      }

      const token = Symbol();
      const startChapterId = chapterId ?? current.chapters[chapterIndexRef.current]?.id;
      const isCurrent = () =>
        catalogRefreshRef.current === token &&
        isSceneFocusedRef.current &&
        !pendingSourceSwitchRef.current &&
        sessionRef.current?.book.id === bookId &&
        sessionRef.current.book.sourceId === sourceId;
      const isSameChapter = () =>
        isCurrent() &&
        isAppActiveRef.current &&
        Boolean(startChapterId) &&
        sessionRef.current?.chapters[chapterIndexRef.current]?.id === startChapterId;

      catalogRefreshRef.current = token;
      setCatalogBusy(true);
      try {
        const result =
          mode === 'info' ? await refreshOnlineBook(bookId) : await refreshOnlineCatalog(bookId);
        if (!isCurrent()) {
          return;
        }

        // 同书共享在途任务，换源后即使书籍 ID 未变，也不能复用旧源的动作。
        const refreshed = await loadReaderSession(bookId);
        const origin = 'book' in result ? result.book : result;
        if (
          !isCurrent() ||
          origin.sourceId !== sourceId ||
          refreshed.book.sourceId !== sourceId ||
          refreshed.book.originUrl !== origin.originUrl
        ) {
          return;
        }
        const actions = result.actions ?? [];
        const data = await applyCatalogChapterUpdates(refreshed, actions, isCurrent);
        if (!isCurrent()) {
          return;
        }

        const currentId = sessionRef.current?.chapters[chapterIndexRef.current]?.id;
        sessionRef.current = data;
        setSessionState({ bookId, data });
        const nextIndex = currentId
          ? data.chapters.findIndex((chapter) => chapter.id === currentId)
          : -1;
        if (nextIndex >= 0 && nextIndex !== chapterIndexRef.current) {
          abortImageAction();
          chapterIndexRef.current = nextIndex;
          setChapterIndex(nextIndex);
        }

        if ('updatedCount' in result && isAppActiveRef.current) {
          const relocationNotice = formatRelocationNotice(result.relocation);
          Alert.alert(
            relocationNotice ? '目录未更新' : '目录已更新',
            relocationNotice ??
              `回填 ${result.updatedCount} 章的分卷、更新时间与标题，新增 ${result.addedCount} 章。`,
          );
        }

        for (const action of actions) {
          // 章节更新已经按地址写入，不能再次交给正文分发器回退到当前章。
          if (
            action.type === 'updateChapter' ||
            action.type === 'refreshBookInfo' ||
            action.type === 'refreshBookToc'
          ) {
            continue;
          }
          if (!isSameChapter()) {
            break;
          }
          if (action.type === 'refreshContent') {
            await refreshChapter(isSameChapter);
          } else {
            dispatchReaderSourceActionRef.current(action, startChapterId);
          }
        }
      } catch (error) {
        if (!isCurrent()) {
          return;
        }
        if (mode === 'info') {
          logger.warn('[reader] 书源 refreshBookInfo 刷新失败：', getErrorMessage(error));
        } else {
          Alert.alert('重新抓取目录失败', getErrorMessage(error));
        }
      } finally {
        if (catalogRefreshRef.current === token) {
          invalidateCatalogRefresh();
        }
      }
    },
    [abortImageAction, bookId, cacheBusy, catalogBusy, invalidateCatalogRefresh, refreshChapter],
  );

  /** 缺口 72：阅读页统一的宿主动作分发器（正文/目录脚本与图片点击脚本共用） */
  const dispatchReaderSourceAction = useCallback(
    (action: LegadoJsAction, chapterId?: string | null) => {
      const current = sessionRef.current;
      const sourceId = current?.book.format === 'online' ? (current.book.sourceId ?? null) : null;

      if (action.type === 'updateChapter') {
        const targetChapterId = chapterId ?? current?.chapters[chapterIndexRef.current]?.id ?? null;

        if (targetChapterId) {
          void handleChapterUpdateAction(targetChapterId, action.chapter);
        }

        return;
      }

      if (action.type === 'searchBook') {
        if (sourceId) {
          router.push({
            pathname: '/source/search/[id]',
            params: { id: sourceId, keyword: action.key },
          });
        }

        return;
      }

      if (action.type === 'reLoginView') {
        if (sourceId) {
          router.push({ pathname: '/source/login/[id]', params: { id: sourceId } });
        }

        return;
      }

      if (action.type === 'refreshExplore') {
        if (sourceId) {
          router.push({ pathname: '/source/explore/[id]', params: { id: sourceId } });
        }

        return;
      }

      if (
        action.type === 'refreshTocUrl' ||
        action.type === 'reGetBook' ||
        action.type === 'refreshBookToc'
      ) {
        void handleRefreshCatalog('catalog', chapterId);
        return;
      }

      if (action.type === 'refreshBookInfo') {
        void handleRefreshCatalog('info', chapterId);
        return;
      }

      if (action.type === 'refreshContent') {
        const currentChapterId = current?.chapters[chapterIndexRef.current]?.id ?? null;

        // 非当前章节（如朗读自动续读下一章）触发的刷新不能作用到正在阅读的章节
        if (chapterId && currentChapterId && chapterId !== currentChapterId) {
          return;
        }

        void refreshChapter();
        return;
      }

      if (action.type === 'openVideoPlayer') {
        const videoUrl = action.url.trim();

        logger.info('[reader] 书源请求打开视频播放器', {
          url: action.url,
          title: action.title,
          isFloat: action.isFloat,
        });

        if (sourceId) {
          void appendSourceDebugLog({
            sourceId,
            level: videoUrl ? 'info' : 'warn',
            message: videoUrl
              ? action.isFloat
                ? '书源请求打开视频小窗播放'
                : '书源请求打开内置视频播放器'
              : '书源请求打开视频播放器，但没有给出视频地址',
            detail: [action.title, videoUrl].filter(Boolean).join('\n'),
          }).catch(() => undefined);
        }

        // 没有地址时无法播放，给出提示（保留书源日志轨迹，避免静默失败）
        if (!videoUrl) {
          Alert.alert('无法播放视频', '书源没有给出视频地址。');
          return;
        }

        // 内置播放器浮层打开 action.url：isFloat 为小窗，其余为全屏覆盖层；浮层内保留浏览器打开兜底
        // 浮层使用 autoPlay，打开前先停掉朗读并暂停章节音频（保留进度），避免与视频两路同时出声
        if (tts.active) {
          stopSpeech();
        }

        if (chapterAudioPlaying) {
          chapterAudioToggle();
        }

        setVideoOverlay({ url: videoUrl, title: action.title, isFloat: action.isFloat });
        return;
      }
    },
    [
      handleChapterUpdateAction,
      handleRefreshCatalog,
      refreshChapter,
      router,
      stopSpeech,
      tts.active,
      chapterAudioPlaying,
      chapterAudioToggle,
    ],
  );

  useEffect(() => {
    dispatchReaderSourceActionRef.current = dispatchReaderSourceAction;
  }, [dispatchReaderSourceAction]);

  /** 缺口 71：购买/解锁动作（payAction 返回 true 时刷新本章正文） */
  const runPayAction = useCallback(async () => {
    const current = sessionRef.current;
    const chapter = current?.chapters[chapterIndexRef.current];

    if (!current || !chapter || current.book.format !== 'online' || !current.book.sourceId) {
      return;
    }

    try {
      let refreshRequested = false;
      const result = await runSourcePayAction({
        sourceId: current.book.sourceId,
        book: current.book,
        chapter,
        hooks: {
          onSourceAction: (action) => {
            if (action.type === 'refreshContent') {
              refreshRequested = true;
            }
            dispatchReaderSourceActionRef.current(action, chapter.id);
          },
        },
      });

      if (!result.hasPayAction) {
        Alert.alert('无法购买', result.message || '书源没有配置购买操作');
        return;
      }

      if (result.url) {
        void Linking.openURL(result.url).catch((openError) => {
          Alert.alert('打开失败', getErrorMessage(openError));
        });
        return;
      }

      if (
        result.success &&
        sessionRef.current?.chapters[chapterIndexRef.current]?.id === chapter.id
      ) {
        Alert.alert('购买成功', '已解锁本章，将重新加载正文。');
        if (!refreshRequested) {
          await refreshChapter();
        }
      }
    } catch (error) {
      Alert.alert('购买操作失败', getErrorMessage(error));
    }
  }, [refreshChapter]);

  const handlePayAction = useCallback(() => {
    const current = sessionRef.current;
    const chapter = current?.chapters[chapterIndexRef.current];

    if (!current || !chapter) {
      return;
    }

    Alert.alert('购买/解锁', chapter.title, [
      { text: '取消', style: 'cancel' },
      {
        text: '继续',
        onPress: () => {
          void runPayAction();
        },
      },
    ]);
  }, [runPayAction]);

  /** 缺口 71：书源自定义按钮；普通点击派发 clickCustomButton，长按派发 longClickCustomButton */
  const handleSourceCustomButton = useCallback(async (longPress: boolean) => {
    const current = sessionRef.current;
    const chapter = current?.chapters[chapterIndexRef.current];

    if (!current || !chapter || current.book.format !== 'online' || !current.book.sourceId) {
      return;
    }

    await dispatchSourceCallback({
      sourceId: current.book.sourceId,
      event: longPress
        ? SOURCE_CALLBACK_EVENTS.longClickCustomButton
        : SOURCE_CALLBACK_EVENTS.clickCustomButton,
      book: current.book,
      chapter,
      hooks: {
        onSourceAction: (action) => dispatchReaderSourceActionRef.current(action, chapter.id),
      },
    });
  }, []);

  /** 缺口 71：复制当前音频 / 视频播放地址前派发回调，返回 true 时跳过复制 */
  const handleCopyPlayUrl = useCallback(async () => {
    const current = sessionRef.current;
    const chapter = current?.chapters[chapterIndexRef.current];

    if (!current || !chapter || current.book.format !== 'online' || !current.book.sourceId) {
      return;
    }

    if (chapter.id !== currentChapter?.id) {
      return;
    }
    const url = (isAudioBook ? audioPlaybackUrl : videoPlaybackUrl) ?? '';

    if (!url.trim()) {
      Alert.alert('暂无播放地址');
      return;
    }

    const callback = await dispatchSourceCallback({
      sourceId: current.book.sourceId,
      event: SOURCE_CALLBACK_EVENTS.clickCopyPlayUrl,
      book: current.book,
      chapter,
      result: url,
      hooks: {
        onSourceAction: (action) => dispatchReaderSourceActionRef.current(action, chapter.id),
      },
    });

    if (
      !callback.proceed ||
      sessionRef.current?.chapters[chapterIndexRef.current]?.id !== chapter.id
    ) {
      return;
    }

    try {
      await Clipboard.setStringAsync(url);
      Alert.alert('已复制', '播放地址已复制到剪贴板。');
    } catch (error) {
      Alert.alert('复制失败', getErrorMessage(error));
    }
  }, [audioPlaybackUrl, currentChapter?.id, isAudioBook, videoPlaybackUrl]);

  /** 清除本书全部正文缓存，下次阅读时重新下载 */
  const handleClearContentCache = useCallback(async () => {
    if (!bookId || catalogBusy || cacheBusy) {
      return;
    }

    setCatalogBusy(true);

    try {
      const result = await clearOnlineBookContent(bookId);

      if (result.skipped) {
        return;
      }

      chapterCacheRef.current.clear();
      await refreshSessionFromDatabase();

      Alert.alert(
        '缓存已清除',
        result.preservedCount > 0
          ? `共清除 ${result.removedCount} 章正文缓存，${result.preservedCount} 章手动编辑的正文已保留，下次阅读时重新下载未编辑章节。`
          : `共清除 ${result.removedCount} 章正文缓存，下次阅读时重新下载。`,
      );
    } catch (error) {
      Alert.alert('清除缓存失败', getErrorMessage(error));
    } finally {
      setCatalogBusy(false);
    }
  }, [bookId, catalogBusy, cacheBusy, refreshSessionFromDatabase]);

  /** 缓存本书全部未缓存章节 */
  const handleCacheAll = useCallback(async () => {
    if (!bookId || cacheBusy || catalogBusy) {
      return;
    }

    setCacheBusy(true);
    setCacheProgress(null);

    try {
      const result = await cacheOnlineBookContent(bookId, {
        onProgress: (done, total) => {
          setCacheProgress(`${done} / ${total}`);
        },
      });

      await refreshSessionFromDatabase();

      Alert.alert(
        '缓存完成',
        result.canceled
          ? `已缓存 ${result.cached} 章，失败 ${result.failed} 章，任务被中断。`
          : `已缓存 ${result.cached} 章，失败 ${result.failed} 章。`,
      );
    } catch (error) {
      Alert.alert('缓存失败', getErrorMessage(error));
    } finally {
      setCacheBusy(false);
      setCacheProgress(null);
    }
  }, [bookId, cacheBusy, catalogBusy, refreshSessionFromDatabase]);

  /** 清除搜索高亮并重置本章搜索状态 */
  const clearSearchHighlight = useCallback(() => {
    webReaderRef.current?.clearSearch();
    setChapterSearch(null);
  }, []);

  const toggleChrome = useCallback(() => {
    const willShow = !chromeVisible;
    setChromeVisible(willShow);

    // 自动阅读时点正文：先停下自动翻页，方便操作
    if (willShow) {
      setAutoReading(false);
    }

    clearSearchHighlight();
    webReaderRef.current?.clearSelection();
    setSelection(null);
  }, [chromeVisible, clearSearchHighlight]);

  /** 视频全屏切换：进入全屏时收起阅读页工具栏，退出后恢复可呼出状态 */
  const handleVideoFullscreenChange = useCallback((next: boolean) => {
    setVideoFullscreen(next);

    if (next) {
      setChromeVisible(false);
    }
  }, []);

  /** 视频全屏期间忽略画面点击：避免在铺满的视频上呼出阅读页顶栏 / 底栏 */
  const handleVideoToggleChrome = useCallback(() => {
    if (videoFullscreen) {
      return;
    }

    toggleChrome();
  }, [toggleChrome, videoFullscreen]);

  /** 本章搜索交给 Web 正文：高亮命中段落并定位到段内偏移 */
  const runChapterSearch = useCallback((keyword: string) => {
    const text = keyword.trim();

    if (!text) {
      setChapterSearch(null);
      webReaderRef.current?.clearSearch();
      return;
    }

    webReaderRef.current?.search(text);
  }, []);

  /** 全书搜索只查已缓存正文，不主动向书源请求 */
  const runBookSearch = useCallback(
    async (keyword: string) => {
      const text = keyword.trim();
      const requestId = bookSearchRequestRef.current + 1;
      bookSearchRequestRef.current = requestId;

      if (!text) {
        setBookSearch(null);
        setSearchError(null);
        setBookSearching(false);
        return;
      }

      setBookSearching(true);
      setSearchError(null);

      try {
        const result = await searchCachedChapterContents(bookId, text);

        if (bookSearchRequestRef.current !== requestId) {
          return;
        }

        setBookSearch(result);
      } catch (error) {
        if (bookSearchRequestRef.current !== requestId) {
          return;
        }

        setBookSearch(null);
        setSearchError(getErrorMessage(error));
      } finally {
        if (bookSearchRequestRef.current === requestId) {
          setBookSearching(false);
        }
      }
    },
    [bookId],
  );

  // 打开搜索面板后按关键词防抖：已有同关键词结果时保留当前定位，避免重新打开面板又跳回第一处
  useEffect(() => {
    if (!searchOpen) {
      return;
    }

    const keyword = searchKeyword.trim();

    if (searchScope === 'chapter' && chapterSearch?.query === keyword) {
      return;
    }

    if (searchScope === 'book' && bookSearch?.keyword === keyword) {
      return;
    }

    const timer = setTimeout(
      () => {
        if (searchScope === 'chapter') {
          runChapterSearch(keyword);
          return;
        }

        void runBookSearch(keyword);
      },
      searchScope === 'chapter' ? 250 : 400,
    );

    return () => clearTimeout(timer);
  }, [
    bookSearch,
    chapterSearch,
    runBookSearch,
    runChapterSearch,
    searchKeyword,
    searchOpen,
    searchScope,
  ]);

  const handleWebSearch = useCallback((info: ReaderSearchInfo) => {
    setChapterSearch(info);
  }, []);

  /** 长按选中正文：选区出现时收起工具栏，避免操作条与工具栏重叠 */
  const handleWebSelection = useCallback((info: ReaderSelectionInfo | null) => {
    setSelection(info);

    if (info) {
      setChromeVisible(false);
    }
  }, []);

  /** 长按选区：从选区起点开始朗读 */
  const handleSpeakSelection = useCallback(() => {
    const target = selection;

    if (!target) {
      return;
    }

    const queue = buildSpeechQueue(target.startBlock, target.startOffset);

    webReaderRef.current?.clearSelection();
    setSelection(null);

    if (!queue || queue.length === 0) {
      return;
    }

    setChromeVisible(true);
    setAutoReading(false);
    setTtsFullscreenOpen(false);
    speechPageModeRef.current = false;
    void startSpeech(queue, 0);
  }, [buildSpeechQueue, selection, startSpeech]);

  const handleCopySelection = useCallback(async () => {
    const target = selection;

    if (!target) {
      return;
    }

    try {
      await Clipboard.setStringAsync(target.text);
    } catch (error) {
      Alert.alert('复制失败', getErrorMessage(error));
      return;
    }

    webReaderRef.current?.clearSelection();
    setSelection(null);
  }, [selection]);

  const runDictQuery = useCallback(
    (rule: DictRule, keyword: string) => {
      const url = buildDictQueryUrl(rule.urlRule, keyword);

      if (!url) {
        return;
      }

      webReaderRef.current?.clearSelection();
      setSelection(null);
      setDictSheetOpen(false);
      router.push({
        pathname: '/dict-query',
        params: { url, title: rule.name || '词典', keyword },
      });
    },
    [router],
  );

  const handleDictSelection = useCallback(() => {
    const keyword = selection?.text.trim() ?? '';
    const first = enabledDictRules[0];

    if (!keyword || !first) {
      return;
    }

    if (enabledDictRules.length === 1) {
      runDictQuery(first, keyword);
      return;
    }

    setDictKeyword(keyword);
    setDictSheetOpen(true);
  }, [enabledDictRules, runDictQuery, selection]);

  /** 打开新建划线面板：颜色、样式与备注在面板中选择 */
  const handleOpenCreateHighlight = useCallback(() => {
    if (!selection || !currentChapter || selection.parts.length === 0) {
      return;
    }

    setHighlightEditor({
      mode: 'create',
      surface: 'reader',
      selection,
      chapterId: currentChapter.id,
      chapterIndex,
      chapterTitle: currentChapter.title,
    });
  }, [chapterIndex, currentChapter, selection]);

  /** 从选区命中的已有划线打开编辑面板，保留原始锚点避免改写定位 */
  const handleOpenSelectionHighlightEditor = useCallback(
    (highlight: ChapterHighlight) => {
      const original = highlights.find((item) => item.id === highlight.id) ?? highlight;
      setHighlightEditor({ mode: 'edit', surface: 'reader', highlight: original });
    },
    [highlights],
  );

  /** 从本书划线列表打开编辑面板 */
  const handleOpenCatalogHighlightEditor = useCallback((highlight: ChapterHighlight) => {
    setHighlightEditor({ mode: 'edit', surface: 'catalog', highlight });
  }, []);

  const handleHighlightEditorSave = useCallback(
    async (input: HighlightEditInput) => {
      const editor = highlightEditor;

      if (!editor) {
        return;
      }

      if (editor.mode === 'create') {
        const target = editor.selection;

        if (!editor.chapterId || target.parts.length === 0) {
          throw new Error('当前选区无法划线');
        }

        const created: ChapterHighlight[] = [];

        for (let index = 0; index < target.parts.length; index += 1) {
          const part = target.parts[index];
          const item = await addHighlight({
            bookId,
            chapterId: editor.chapterId,
            chapterIndex: editor.chapterIndex,
            blockIndex: part.block,
            startOffset: part.start,
            endOffset: part.end,
            text: part.text,
            color: input.color,
            style: input.style,
            note: index === 0 ? input.note : undefined,
          });

          created.push(item);
        }

        setHighlightState((previous) => {
          const merged = previous?.chapterId === editor.chapterId ? [...previous.items] : [];

          created.forEach((item) => {
            if (!merged.some((entry) => entry.id === item.id)) {
              merged.push(item);
            }
          });

          return { chapterId: editor.chapterId, items: merged };
        });
        setHighlightListState((previous) => {
          if (previous?.bookId !== bookId) {
            return previous;
          }

          const next = [...previous.items];

          created.forEach((item) => {
            const index = next.findIndex((entry) => entry.id === item.id);

            if (index >= 0) {
              next[index] = item;
            } else {
              next.push(item);
            }
          });

          return { bookId, items: next };
        });
        webReaderRef.current?.clearSelection();
        setSelection(null);
        setHighlightEditor(null);
        return;
      }

      const updated = await updateHighlight(editor.highlight, input);

      setHighlightListState((previous) =>
        previous?.bookId === bookId
          ? {
              bookId,
              items: previous.items.map((item) => (item.id === updated.id ? updated : item)),
            }
          : previous,
      );
      setHighlightState((previous) =>
        previous?.chapterId === updated.chapterId
          ? {
              chapterId: previous.chapterId,
              items: previous.items.map((item) => (item.id === updated.id ? updated : item)),
            }
          : previous,
      );
      setHighlightEditor(null);

      if (editor.surface === 'reader') {
        webReaderRef.current?.clearSelection();
        setSelection(null);
      }
    },
    [bookId, highlightEditor],
  );

  const handleHighlightEditorDelete = useCallback(async () => {
    const editor = highlightEditor;

    if (!editor || editor.mode !== 'edit') {
      return;
    }

    const target = editor.highlight;

    await removeHighlight(target.id);
    setHighlightListState((previous) =>
      previous?.bookId === bookId
        ? { bookId, items: previous.items.filter((item) => item.id !== target.id) }
        : previous,
    );
    setHighlightState((previous) =>
      previous?.chapterId === target.chapterId
        ? {
            chapterId: previous.chapterId,
            items: previous.items.filter((item) => item.id !== target.id),
          }
        : previous,
    );
    setHighlightEditor(null);

    if (editor.surface === 'reader') {
      webReaderRef.current?.clearSelection();
      setSelection(null);
    }
  }, [bookId, highlightEditor]);

  /** 跳到划线所在段落：同章直接定位，跨章等正文注入后再定位 */
  const handleSelectHighlight = useCallback(
    (highlight: ChapterHighlight) => {
      setCatalogOpen(false);
      setSelection(null);

      if (highlight.chapterIndex === chapterIndexRef.current) {
        const anchor =
          highlightResolution.resolvedById.get(highlight.id) ??
          resolveHighlightAnchor(displayFormatted?.blocks ?? [], highlight);

        if (anchor) {
          webReaderRef.current?.goToParagraph(anchor.blockIndex, anchor.startOffset);
        } else {
          showHighlightMissingAlert();
        }
        return;
      }

      pendingHighlightRef.current = {
        blockIndex: highlight.blockIndex,
        startOffset: highlight.startOffset,
        endOffset: highlight.endOffset,
        text: highlight.text,
      };
      void goToChapter(highlight.chapterIndex, 0);
    },
    [displayFormatted, goToChapter, highlightResolution],
  );

  /** 在划线列表里删除一条，同时同步当前章的划线状态 */
  const handleRemoveHighlightFromList = useCallback(
    async (highlight: ChapterHighlight) => {
      try {
        await removeHighlight(highlight.id);
        setHighlightListState((previous) =>
          previous?.bookId === bookId
            ? { bookId, items: previous.items.filter((item) => item.id !== highlight.id) }
            : previous,
        );
        setHighlightState((previous) =>
          previous?.chapterId === highlight.chapterId
            ? {
                chapterId: previous.chapterId,
                items: previous.items.filter((item) => item.id !== highlight.id),
              }
            : previous,
        );
      } catch (error) {
        Alert.alert('删除划线失败', getErrorMessage(error));
      }
    },
    [bookId],
  );

  const openSearch = useCallback(() => {
    setChromeVisible(false);
    setSearchError(null);
    setSelection(null);
    webReaderRef.current?.clearSelection();
    setSearchOpen(true);
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchError(null);
    clearSearchHighlight();
  }, [clearSearchHighlight]);

  const handleSearchStep = useCallback((direction: 1 | -1) => {
    webReaderRef.current?.searchNext(direction);
  }, []);

  const handleSelectChapterHit = useCallback((index: number) => {
    webReaderRef.current?.searchTo(index);
    setSearchOpen(false);
  }, []);

  /** 全书结果：跳到对应章节，等正文注入后在本章定位第一处命中 */
  const handleSelectBookHit = useCallback(
    (hit: ChapterSearchHit) => {
      const keyword = searchKeyword.trim();

      setSearchOpen(false);

      if (!keyword) {
        void goToChapter(hit.chapterIndex, 0);
        return;
      }

      if (hit.chapterIndex === chapterIndexRef.current) {
        setChapterSearch(null);
        webReaderRef.current?.search(keyword);
        return;
      }

      pendingChapterSearchRef.current = keyword;
      setChapterSearch(null);
      void goToChapter(hit.chapterIndex, 0);
    },
    [goToChapter, searchKeyword],
  );

  const startTts = useCallback(() => {
    invalidatePendingChapterSpeech();

    if (ttsParagraphs.length === 0) {
      return;
    }

    setChromeVisible(true);
    setAutoReading(false);
    setTtsFullscreenOpen(false);
    skipSpeechLocateRef.current = false;

    // 按页朗读：只取当前页的段落，读完自动翻页
    if (readAloudByPage && isPaged) {
      const built = buildSpeechPageQueue(
        ttsParagraphs,
        pageStartsRef.current,
        pageIndexRef.current,
      );

      if (built) {
        speechPageModeRef.current = true;
        speechPageIndexRef.current = built.pageIndex;

        if (built.pageIndex !== pageIndexRef.current) {
          webReaderRef.current?.goToPage(built.pageIndex);
        }

        void startSpeech(built.paragraphs, 0);
        return;
      }
    }

    speechPageModeRef.current = false;
    const queue = isPaged
      ? buildSpeechQueue(webLayout.startBlock, webLayout.startOffset)
      : buildSpeechQueue(scrollStartBlockRef.current, 0);

    if (queue && queue.length > 0) {
      void startSpeech(queue, 0);
      return;
    }

    void startSpeech(ttsParagraphs, 0);
  }, [
    buildSpeechQueue,
    invalidatePendingChapterSpeech,
    isPaged,
    readAloudByPage,
    startSpeech,
    ttsParagraphs,
    webLayout.startBlock,
    webLayout.startOffset,
  ]);

  /** 手动切章后新章正文已注入：若切章时正在朗读，从新章章首继续读 */
  useEffect(() => {
    if (!pendingChapterSpeechRef.current) {
      return;
    }

    const currentChapterId = sessionRef.current?.chapters[chapterIndexRef.current]?.id;

    if (
      !chapterContent ||
      chapterContent.text === null ||
      chapterContent.chapterId !== currentChapterId
    ) {
      return;
    }

    pendingChapterSpeechRef.current = false;
    const speechEpoch = speechEpochRef.current;

    if (ttsParagraphs.length === 0) {
      return;
    }

    const targetIndex = chapterIndexRef.current;
    skipSpeechLocateRef.current = false;
    speechPageModeRef.current = false;

    void (async () => {
      const starts =
        readAloudByPageRef.current && isPagedRef.current ? await waitForPageStarts() : null;

      // 等排版期间用户又换了章或重新开始/停止朗读：放弃这次续读
      if (chapterIndexRef.current !== targetIndex || speechEpochRef.current !== speechEpoch) {
        return;
      }

      const built =
        starts && readAloudByPageRef.current && isPagedRef.current
          ? buildSpeechPageQueue(ttsParagraphs, starts, 0)
          : null;

      if (built) {
        speechPageModeRef.current = true;
        speechPageIndexRef.current = built.pageIndex;

        if (built.pageIndex !== 0) {
          webReaderRef.current?.goToPage(built.pageIndex);
        }

        void startSpeech(built.paragraphs, 0);
        return;
      }

      if (speechEpochRef.current !== speechEpoch) {
        return;
      }

      speechPageModeRef.current = false;
      void startSpeech(ttsParagraphs, 0);
    })();
  }, [chapterContent, startSpeech, ttsParagraphs, waitForPageStarts]);

  /** 按新模式重建朗读队列并续读；暂停中的朗读保持暂停 */
  const restartSpeechQueue = useCallback(
    (queue: ReaderTtsParagraph[], pageMode: boolean, pageIndex = 0) => {
      if (queue.length === 0) {
        return;
      }

      speechPageModeRef.current = pageMode;
      speechPageIndexRef.current = pageIndex;
      skipSpeechLocateRef.current = false;
      const keepPaused = tts.active && tts.paused;
      void startSpeech(queue, 0);

      if (keepPaused) {
        pauseSpeech();
      }
    },
    [pauseSpeech, startSpeech, tts.active, tts.paused],
  );

  /** 切换按页朗读：朗读中立即按新模式从当前位置重建队列 */
  const handleReadAloudByPageChange = useCallback(
    (enabled: boolean) => {
      if (enabled === readAloudByPage) {
        return;
      }

      setReadAloudByPage(enabled);

      if (!tts.active) {
        return;
      }

      if (enabled && isPagedRef.current) {
        const built = buildSpeechPageQueue(
          ttsParagraphs,
          pageStartsRef.current,
          pageIndexRef.current,
        );

        if (built) {
          restartSpeechQueue(built.paragraphs, true, built.pageIndex);
          return;
        }
      }

      const current = currentSpeechParagraph;
      const queue =
        current && typeof current.blockIndex === 'number'
          ? buildSpeechQueue(current.blockIndex, current.startOffset ?? 0)
          : null;

      if (queue && queue.length > 0) {
        restartSpeechQueue(queue, false);
        return;
      }

      if (queue) {
        stopSpeech();
      }
    },
    [
      buildSpeechQueue,
      currentSpeechParagraph,
      readAloudByPage,
      restartSpeechQueue,
      setReadAloudByPage,
      stopSpeech,
      tts.active,
      ttsParagraphs,
    ],
  );

  /** 上一次的分页/滚动状态，用于识别排版模式切换 */
  const lastPagedRef = useRef(isPaged);

  // 分页与滚动切换后旧页首位置失效；按页朗读退回段落队列
  useEffect(() => {
    if (lastPagedRef.current === isPaged) {
      return;
    }

    lastPagedRef.current = isPaged;
    clearPageStarts();

    if (!speechPageModeRef.current) {
      return;
    }

    speechPageModeRef.current = false;

    if (!tts.active) {
      return;
    }

    const current = currentSpeechParagraph;
    const queue =
      current && typeof current.blockIndex === 'number'
        ? buildSpeechQueue(current.blockIndex, current.startOffset ?? 0)
        : null;

    if (queue && queue.length > 0) {
      restartSpeechQueue(queue, false);
    } else if (queue) {
      invalidatePendingChapterSpeech();
      stopSpeechRaw();
    }
  }, [
    buildSpeechQueue,
    clearPageStarts,
    currentSpeechParagraph,
    invalidatePendingChapterSpeech,
    isPaged,
    restartSpeechQueue,
    stopSpeechRaw,
    tts.active,
  ]);

  /** 工具栏与朗读控制条都从这里打开朗读面板 */
  const openTtsPanel = useCallback(() => {
    setChromeVisible(true);
    setTtsFullscreenOpen(false);
    setTtsOpen(true);
  }, []);

  const handleTtsToggle = useCallback(() => {
    if (tts.active) {
      stopSpeech();
      return;
    }

    setTtsOpen(false);
    startTts();
  }, [startTts, stopSpeech, tts.active]);

  /** 控制条与全屏听书界面共用的播放 / 暂停切换 */
  const toggleSpeechPause = useCallback(() => {
    if (tts.paused) {
      resumeSpeech();
    } else {
      pauseSpeech();
    }
  }, [pauseSpeech, resumeSpeech, tts.paused]);

  /** 切换引擎时先停掉当前朗读，避免系统语音与在线音频交叉播放 */
  const handleTtsEngineChange = useCallback(
    (nextEngine: SpeechEngine) => {
      if (nextEngine === speechEngine) {
        return;
      }

      if (tts.active) {
        stopSpeech();
      }

      setSpeechEngine(nextEngine);
    },
    [setSpeechEngine, speechEngine, stopSpeech, tts.active],
  );

  /** 切换 HTTP 引擎同样先停掉正在进行的 HTTP 朗读 */
  const handleHttpTtsEngineChange = useCallback(
    (nextEngineId: string) => {
      const currentEngineId = httpTtsEngineId || httpTtsEngines[0]?.id || '';

      if (nextEngineId === currentEngineId) {
        return;
      }

      if (tts.active && speechEngine === 'http') {
        stopSpeech();
      }

      setHttpTtsEngineId(nextEngineId);
    },
    [httpTtsEngineId, httpTtsEngines, setHttpTtsEngineId, speechEngine, stopSpeech, tts.active],
  );

  const handleManageHttpEngines = useCallback(() => {
    setTtsOpen(false);
    setTtsFullscreenOpen(false);
    router.push('/tts-engines');
  }, [router]);

  const isOnlineBook = session?.book.format === 'online';
  /** 顶栏实际显示的按钮：换源只对在线书有效，本地书不显示 */
  const visibleTopActions = toolbarTopActions.filter(
    (action) => action !== 'switchSource' || isOnlineBook,
  );
  const isTxtBook = session?.book.format === 'txt';
  const canEditBookContent = session ? canEditChapterContent(session.book) : false;

  /** 自动阅读方式决定排版：滚动用滚动布局，覆盖 / 直接翻页用分页布局 */
  const handleAutoReadModeChange = useCallback(
    (nextMode: AutoReadMode) => {
      setAutoReadMode(nextMode);

      if (nextMode === 'scroll') {
        setMode('scroll');
      } else {
        setMode(nextMode === 'cover' ? 'cover' : 'slide');
      }
    },
    [setAutoReadMode, setMode],
  );

  /** 启动 / 停止自动阅读；启动时让朗读让路，并保证排版与方式一致 */
  const toggleAutoRead = useCallback(() => {
    if (autoReading) {
      setAutoReading(false);
      return;
    }

    if (tts.active) {
      stopSpeech();
    }

    if (autoReadMode === 'scroll' && mode !== 'scroll') {
      setMode('scroll');
    } else if (autoReadMode !== 'scroll' && mode === 'scroll') {
      setMode(autoReadMode === 'cover' ? 'cover' : 'slide');
    }

    // 开始自动阅读后收起面板与工具栏，进入沉浸阅读
    setAutoReadOpen(false);
    setChromeVisible(false);
    setAutoReading(true);
  }, [autoReadMode, autoReading, mode, setMode, stopSpeech, tts.active]);

  /** 点击区域配置为章节、书签、目录、搜索或朗读动作时在这里执行 */
  const handleTapAction = useCallback(
    (action: ReaderClickAction) => {
      switch (action) {
        case 3:
          handleWebBoundary(1);
          break;
        case 4:
          handleWebBoundary(-1);
          break;
        case 5:
          if (tts.active) {
            previousSpeech();
          }
          break;
        case 6:
          if (tts.active) {
            nextSpeech();
          }
          break;
        case 7:
          void handleToggleBookmark();
          break;
        case 10:
          setCatalogTab('catalog');
          setCatalogKeyword('');
          setCatalogMenuOpen(false);
          setCollapsedBranches(new Set());
          setCatalogOpen(true);
          void refreshSessionFromDatabase().catch(() => undefined);
          break;
        case 11:
          openSearch();
          break;
        case 13:
          if (tts.active) {
            if (tts.paused) {
              resumeSpeech();
            } else {
              pauseSpeech();
            }
          } else {
            startTts();
          }
          break;
        default:
          break;
      }
    },
    [
      handleToggleBookmark,
      handleWebBoundary,
      nextSpeech,
      openSearch,
      pauseSpeech,
      previousSpeech,
      refreshSessionFromDatabase,
      resumeSpeech,
      startTts,
      tts.active,
      tts.paused,
    ],
  );

  // 自动阅读：滚动方式在 Web 内平滑滚动，覆盖 / 直接翻页按间隔翻页
  useEffect(() => {
    if (!autoReading) {
      return;
    }

    if (autoReadMode === 'scroll') {
      if (mode !== 'scroll') {
        // 排版还没切到滚动；若用户手动改成分页则停止自动阅读
        const stopTimer = setTimeout(() => setAutoReading(false), 0);
        return () => clearTimeout(stopTimer);
      }

      // 每秒滚过 1/N 屏，N 即翻页间隔
      const reader = webReaderRef.current;
      reader?.startAutoScroll(1 / Math.max(1, autoReadSeconds));

      return () => reader?.stopAutoScroll();
    }

    if (mode === 'scroll') {
      const stopTimer = setTimeout(() => setAutoReading(false), 0);
      return () => clearTimeout(stopTimer);
    }

    const timer = setInterval(() => {
      const total = totalPagesRef.current;

      if (total <= 0) {
        return;
      }

      if (pageIndexRef.current >= total - 1) {
        const chapters = sessionRef.current?.chapters ?? [];
        const nextIndex = chapterIndexRef.current + 1;

        if (nextIndex >= chapters.length) {
          // 已经在全书最后一页，自动阅读到此为止
          setAutoReading(false);
          return;
        }

        // 新章尚未排版，先清空旧页数，避免下一个 tick 连续跳章
        totalPagesRef.current = 0;
        void goToChapter(nextIndex, 0);
        return;
      }

      webReaderRef.current?.turnPage(autoReadMode === 'cover' ? 'cover' : 'none');
    }, autoReadSeconds * 1000);

    return () => clearInterval(timer);
  }, [autoReadMode, autoReadSeconds, autoReading, goToChapter, mode]);
  /** 睡眠定时：到点停止自动阅读与朗读 */
  const handleSleepChange = useCallback(
    (minutes: number) => {
      if (sleepTimerRef.current) {
        clearTimeout(sleepTimerRef.current);
        sleepTimerRef.current = null;
      }

      if (minutes <= 0) {
        setSleepMinutes(0);
        setSleepUntil(null);
        return;
      }

      const until = Date.now() + minutes * 60_000;
      setSleepMinutes(minutes);
      setSleepUntil(until);

      sleepTimerRef.current = setTimeout(() => {
        sleepTimerRef.current = null;
        setSleepMinutes(0);
        setSleepUntil(null);
        setAutoReading(false);
        stopSpeech();
        Alert.alert('睡眠定时', '已到设定时间，自动阅读与朗读已停止。');
      }, minutes * 60_000);
    },
    [stopSpeech],
  );

  useEffect(
    () => () => {
      if (sleepTimerRef.current) {
        clearTimeout(sleepTimerRef.current);
      }
    },
    [],
  );

  const catalogKeywordText = catalogKeyword.trim().toLowerCase();
  const catalogItems = useMemo(
    () => buildCatalogItems(session?.chapters ?? []),
    [session?.chapters],
  );
  const visibleCatalogItems = useMemo(
    () => filterCatalogItems(catalogItems, collapsedBranches, catalogKeywordText),
    [catalogItems, collapsedBranches, catalogKeywordText],
  );

  const catalogLayout = useMemo(() => {
    const layout: { length: number; offset: number }[] = [];
    let offset = 0;
    for (const item of visibleCatalogItems) {
      const length = item.kind === 'volume' ? CATALOG_VOLUME_ROW_HEIGHT : CATALOG_ROW_HEIGHT;
      layout.push({ length, offset });
      offset += length;
    }
    return layout;
  }, [visibleCatalogItems]);

  // 仅在打开目录或结束搜索时定位，用户折叠分支时保持当前位置。
  useEffect(() => {
    if (!catalogOpen || catalogKeywordText) {
      positionedCatalog.current = null;
      return;
    }
    if (positionedCatalog.current === chapterIndex) return;
    const index = visibleCatalogItems.findIndex((item) => item.chapterIndex === chapterIndex);
    if (index < 0) return;
    const timer = setTimeout(() => {
      positionedCatalog.current = chapterIndex;
      catalogListRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0.25 });
    }, 60);
    return () => clearTimeout(timer);
  }, [chapterIndex, visibleCatalogItems, catalogKeywordText, catalogOpen]);

  // 目录滚动位置由 Animated 监听回写，拖动滚动条时作为起点偏移
  useEffect(() => {
    const id = catalogScrollY.addListener(({ value }) => {
      catalogOffsetRef.current = value;
    });

    return () => {
      catalogScrollY.removeListener(id);
    };
  }, [catalogScrollY]);

  const sessionBook = session?.book ?? null;
  const catalogRuler = computeTocScrollRuler(catalogContentHeight, catalogViewportHeight);
  const showCatalogScrollbar = catalogRuler.range > 2 && catalogRuler.thumb > 0;
  const catalogThumbTranslate = catalogScrollY.interpolate({
    inputRange: [0, Math.max(catalogRuler.range, 1)],
    outputRange: [0, catalogRuler.maxTop],
    extrapolate: 'clamp',
  });

  /** 拖动滚动条：手指位移按轨道比例换算成列表偏移 */
  const dragCatalogThumb = (pageY: number) => {
    const { range, maxTop } = catalogRuler;

    if (range <= 0 || maxTop <= 0) {
      return;
    }

    const dy = pageY - catalogDragStartRef.current.pageY;
    const nextOffset = Math.min(
      Math.max(catalogDragStartRef.current.offset + (dy / maxTop) * range, 0),
      range,
    );

    catalogListRef.current?.scrollToOffset({ offset: nextOffset, animated: false });
  };

  // 切色时保留阅读位置，重新读取当前配色下的目录命中状态。旧请求不得更新新会话。
  useEffect(() => {
    if (!changingChapterTheme || !bookId || !readerThemeFingerprint) return;
    let active = true;
    abortImageAction();
    chapterCacheRef.current.clear();
    const restorePage = modeRef.current === 'scroll' ? 0 : pageIndexRef.current;
    const restoreRatio = modeRef.current === 'scroll' ? scrollRatioRef.current : 0;
    void loadReaderSession(bookId)
      .then((data) => {
        if (
          !active ||
          pendingSourceSwitchRef.current ||
          sessionRef.current?.book.sourceId !== sessionSourceId ||
          !isCurrentChapterTheme(readerThemeFingerprint)
        ) {
          return;
        }
        stopSpeech();
        setViewerImage(null);
        setWebStartPage(restorePage);
        setWebStartRatio(restoreRatio);
        setChapterContent(null);
        setContentToken((token) => token + 1);
        sessionRef.current = data;
        setSessionState({ bookId, data });
      })
      .catch((error) => {
        if (active) setSessionError({ bookId, message: getErrorMessage(error) });
      });
    return () => {
      active = false;
    };
  }, [
    abortImageAction,
    bookId,
    changingChapterTheme,
    readerThemeFingerprint,
    sessionSourceId,
    stopSpeech,
  ]);

  // 切换书籍或阅读配色时重置自动缓存的尝试记录
  useEffect(() => {
    autoCacheAttemptedRef.current.clear();
  }, [bookId, readerThemeFingerprint]);

  // 正文就绪后自动预读后续与前向章节；同一时间只跑一个任务，切章时取消上一批
  useEffect(() => {
    if (changingChapterTheme || !isOnlineBook || !autoCacheEnabled || cacheBusy) {
      return;
    }

    if (autoCacheRunningRef.current) {
      return;
    }

    if (
      !currentChapter ||
      chapterContent?.chapterId !== currentChapter.id ||
      !chapterContent.text
    ) {
      return;
    }

    const chapters = session?.chapters ?? [];
    // 配置的预读数量包含已交给单章链路的近章，批量只取剩余范围。
    const nextBatchStart = chapterIndex + AUTO_CACHE_NEIGHBOR_GUARD + 1;
    const previousBatchEnd = Math.max(chapterIndex - AUTO_CACHE_NEIGHBOR_GUARD, 0);
    const nextChapters = chapters.slice(nextBatchStart, chapterIndex + 1 + autoCacheCount);
    const previousChapters = chapters
      .slice(Math.max(chapterIndex - autoCachePreviousCount, 0), previousBatchEnd)
      .reverse();
    const targets = [...nextChapters, ...previousChapters]
      .filter(
        (chapter) =>
          !chapter.isCached && chapter.url && !autoCacheAttemptedRef.current.has(chapter.id),
      )
      .map((chapter) => chapter.id);

    if (targets.length === 0) {
      return;
    }

    let active = true;

    const timer = setTimeout(() => {
      autoCacheRunningRef.current = true;

      void cacheOnlineBookContent(bookId, {
        chapterIds: targets,
        shouldCancel: () => !active,
      })
        .then((result) => {
          if (!active) {
            return;
          }

          result.failedChapterIds.forEach((id) => autoCacheAttemptedRef.current.add(id));
          void refreshSessionFromDatabase().catch(() => undefined);
        })
        .catch(() => undefined)
        .finally(() => {
          autoCacheRunningRef.current = false;
          // 任务结束后重新评估，避免切章后漏掉预读章节
          setAutoCacheTick((tick) => tick + 1);
        });
    }, 800);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [
    autoCacheCount,
    autoCacheEnabled,
    autoCachePreviousCount,
    autoCacheTick,
    bookId,
    cacheBusy,
    changingChapterTheme,
    chapterContent,
    chapterIndex,
    currentChapter,
    isOnlineBook,
    refreshSessionFromDatabase,
    session,
  ]);

  const totalChapters = session?.chapters.length ?? 0;
  const isFirstChapter = chapterIndex <= 0;
  const isLastChapter = chapterIndex >= totalChapters - 1;

  const handleVideoPrevChapter = useCallback(() => {
    if (!isFirstChapter) {
      setVideoAutoPlay(false);
      void goToChapter(chapterIndex - 1);
    }
  }, [chapterIndex, goToChapter, isFirstChapter]);

  const handleVideoNextChapter = useCallback(() => {
    if (!isLastChapter) {
      setVideoAutoPlay(false);
      void goToChapter(chapterIndex + 1);
    }
  }, [chapterIndex, goToChapter, isLastChapter]);

  const handleVideoEnded = useCallback(() => {
    if (!isLastChapter) {
      setVideoAutoPlay(true);
      void goToChapter(chapterIndex + 1);
    }
  }, [chapterIndex, goToChapter, isLastChapter]);

  // 音频播完：有下一章时自动切章并继续播放（回调经 ref 交给阅读页层持有的 useChapterAudio）
  useEffect(() => {
    audioEndedRef.current = () => {
      if (isLastChapter) {
        return;
      }

      setAudioAutoPlay(true);
      void goToChapter(chapterIndex + 1);
    };
  }, [chapterIndex, goToChapter, isLastChapter]);
  const totalPages = webLayout.total;
  const bookProgress =
    totalChapters > 0
      ? (chapterIndex + (totalPages > 0 ? (pageIndex + 1) / totalPages : 0)) / totalChapters
      : 0;
  const pagedBottom =
    totalPages > 0 ? `${pageIndex + 1} / ${totalPages} · ${formatPercent(bookProgress)}` : '';
  const scrollBookProgress =
    totalChapters > 0 ? (chapterIndex + scrollPercent / 100) / totalChapters : 0;
  const scrollBottom = `${scrollPercent}% · ${formatPercent(scrollBookProgress)}`;
  // 页脚进度条：分页模式用页码在首末页之间取比例，滚动模式直接用章内比例
  const chapterProgressRatio = isPaged
    ? totalPages > 1
      ? pageIndex / (totalPages - 1)
      : 0
    : scrollPercent / 100;

  if (status === 'error') {
    return (
      <View
        style={[
          styles.centered,
          { backgroundColor: palette.background, paddingHorizontal: theme.spacing.xxl },
        ]}
      >
        <Stack.Screen options={screenOptions} />
        <StatusBar hidden={statusBarHidden} />
        <AppText style={{ color: palette.text, fontSize: 17, fontWeight: '600' }}>
          无法打开阅读页
        </AppText>
        <AppText
          style={{ color: palette.mutedText, marginTop: theme.spacing.sm, textAlign: 'center' }}
        >
          {loadErrorMessage ?? '请稍后重试'}
        </AppText>

        <View
          style={{
            flexDirection: 'row',
            gap: theme.spacing.xl,
            marginTop: theme.spacing.xl,
          }}
        >
          {bookId ? (
            <Pressable
              onPress={() => {
                setSessionError(null);
                setSessionToken((token) => token + 1);
              }}
              hitSlop={8}
            >
              <AppText style={{ color: theme.colors.accent, fontSize: 16 }}>重试</AppText>
            </Pressable>
          ) : null}

          <Pressable onPress={goBack} hitSlop={8}>
            <AppText style={{ color: theme.colors.accent, fontSize: 16 }}>返回</AppText>
          </Pressable>
        </View>
      </View>
    );
  }

  if (!session) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <Stack.Screen options={screenOptions} />
        <StatusBar hidden={statusBarHidden} />
        <ActivityIndicator color={palette.mutedText} />
        <AppText style={{ color: palette.mutedText, marginTop: theme.spacing.sm }}>
          正在打开书籍
        </AppText>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: palette.background }]}>
      <Stack.Screen options={screenOptions} />
      <StatusBar hidden={statusBarHidden} />

      <View
        style={[
          styles.pageHost,
          videoFullscreen && isVideoBook
            ? { top: 0, bottom: 0, left: 0, right: 0 }
            : {
                top: insets.top + PAGE_EDGE_GAP,
                bottom: Math.max(insets.bottom - PAGE_FOOTER_INSET, 2),
                left: insets.left,
                right: insets.right,
              },
        ]}
      >
        {isVideoBook && currentChapter ? (
          !activeContent ? (
            <View style={styles.centered}>
              <ActivityIndicator color={palette.mutedText} />
            </View>
          ) : !videoTarget ? (
            <View style={styles.centered}>
              <AppText style={{ color: palette.mutedText, textAlign: 'center' }}>
                {contentError ?? '本章还没有视频内容'}
              </AppText>
              <Pressable
                onPress={reloadContent}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="重新加载本章"
                style={{ marginTop: theme.spacing.lg }}
              >
                <RotateCcw size={20} color={palette.mutedText} />
              </Pressable>
            </View>
          ) : videoPlayback.pending ? (
            <View style={styles.centered}>
              <ActivityIndicator color={palette.mutedText} />
            </View>
          ) : (
            <View style={styles.videoBody}>
              <ChapterVideoPlayer
                key={currentChapter.id}
                ref={videoPlayerRef}
                title={currentChapter.title}
                content={videoTarget}
                fallbackUrl={mediaFallback}
                headers={videoPlayback.headers}
                headerError={videoPlayback.error}
                accent={theme.colors.accent}
                autoPlay={videoAutoPlay}
                onAutoPlayConsumed={handleVideoAutoPlayConsumed}
                onPlayStart={handleVideoPlayStart}
                lyric={currentChapter.lyric}
                danmaku={currentChapter.danmaku}
                danmakuSettings={danmakuPrefs.settings}
                onDanmakuSettingsChange={danmakuPrefs.update}
                canPrevChapter={!isFirstChapter}
                canNextChapter={!isLastChapter}
                onPrevChapter={handleVideoPrevChapter}
                onNextChapter={handleVideoNextChapter}
                onEnded={handleVideoEnded}
                onOpenExternal={openVideoInBrowser}
                onError={handleVideoPlayerError}
                onFullscreenChange={handleVideoFullscreenChange}
                onToggleChrome={handleVideoToggleChrome}
              />
            </View>
          )
        ) : displayFormatted ? (
          <View style={styles.pagedBody}>
            <WebReaderView
              chapterTheme={sessionTheme}
              ref={webReaderRef}
              chapterKey={`${currentChapter?.id ?? ''}#${contentToken}`}
              title={displayFormatted.title}
              titleImgUrl={currentChapter?.imgUrl ?? null}
              reviewImg={currentChapter?.reviewImg ?? null}
              blocks={displayFormatted.blocks}
              startPage={webStartPage}
              startRatio={webStartRatio}
              fontSize={fontSize}
              lineHeight={lineHeight}
              paddingHorizontal={paddingHorizontal}
              paragraphSpacing={Math.round(fontSize * paragraphSpacing)}
              firstLineIndent={firstLineIndent}
              fullJustify={fullJustify}
              letterSpacing={letterSpacing}
              chineseTypography={chineseTypography}
              titleScale={titleScale}
              titleWeight={titleWeight}
              fontFamily={fontFamilyStack}
              customFontData={customFontData}
              backgroundImageData={backgroundImageData}
              palette={palette}
              mode={readerMode}
              clickActions={clickActions}
              doubleTapAction={doubleTapAction}
              longPressAction={longPressAction}
              animationDuration={animationDuration}
              swipeDistanceRatio={swipeDistanceRatio}
              swipeVelocityThreshold={swipeVelocityThreshold}
              ttsColor={ttsColor}
              tagMarks={tagMarks}
              reviewCounts={activeReviewSummary?.counts ?? null}
              reviewParaData={activeReviewSummary?.keys ?? null}
              onLayoutInfo={handleWebLayout}
              onScrollInfo={handleWebScroll}
              onSearchResult={handleWebSearch}
              onSelectionChange={handleWebSelection}
              onAutoScrollStop={() => setAutoReading(false)}
              onUserTurn={handleWebUserTurn}
              onBoundary={handleWebBoundary}
              onToggleChrome={toggleChrome}
              onTapAction={handleTapAction}
              onOpenReview={(url, kind, context: ReaderReviewContext) =>
                setReviewState({ uri: url, kind, ...context })
              }
              onOpenImage={(info) => {
                // 点击脚本只从本地章节或正文块取，WebView 仅回传点击位置。
                const iconSrc = info.reviewIcon
                  ? currentChapter?.reviewImg
                  : currentChapter?.imgUrl;
                const isIcon = info.titleIcon || info.reviewIcon;
                const titleIcon = isIcon ? parseLegadoImageParams(iconSrc ?? '') : null;
                if (isIcon && (!titleIcon || !(titleIcon.click || titleIcon.js))) return;
                const block = titleIcon
                  ? {
                      imageSrc: titleIcon.url,
                      imageActionSrc: titleIcon.url,
                      imageParams: titleIcon.rawOption,
                      imageClick: titleIcon.click,
                      imageJs: titleIcon.js,
                      imageAlt: currentChapter?.title,
                    }
                  : info.block >= 0
                    ? displayFormatted?.blocks[info.block]
                    : undefined;
                const uri = block?.imageSrc ?? info.src;

                if (!uri) {
                  return;
                }

                setAutoReading(false);
                const chapter = sessionRef.current?.chapters[chapterIndexRef.current];
                const viewerPayload = {
                  uri,
                  themeFingerprint: sessionTheme,
                  alt: block?.imageAlt ?? info.alt,
                  referer: chapter?.url ?? null,
                };
                // 图片带 click / js 参数时执行书源图片点击脚本，不再打开图片查看器；
                // 脚本失败时提示用户，并提供回退到图片查看器的入口。
                const hasImageAction = Boolean(block?.imageClick || block?.imageJs);
                const sourceId = session?.book.format === 'online' ? session.book.sourceId : null;
                const book = sessionRef.current?.book ?? session?.book;

                abortImageAction();
                if (block && hasImageAction && sourceId && book) {
                  const actionUri = block.imageActionSrc ?? uri;
                  const actionSrc = `${actionUri}${block.imageParams ? `,${block.imageParams}` : ''}`;
                  const controller = new AbortController();

                  imageActionAbortRef.current = controller;
                  const startChapterId = chapter?.id ?? null;
                  const isImageActionActive = () =>
                    !controller.signal.aborted &&
                    imageActionAbortRef.current === controller &&
                    (sessionRef.current?.chapters[chapterIndexRef.current]?.id ?? null) ===
                      startChapterId;
                  const handledActions = new Set<string>();
                  const dispatchAction = (action: LegadoJsAction) => {
                    if (!isImageActionActive()) {
                      return;
                    }

                    const actionKey =
                      action.type === 'searchBook'
                        ? `searchBook:${action.key}:${action.searchScope}`
                        : action.type;

                    if (handledActions.has(actionKey)) {
                      return;
                    }

                    handledActions.add(actionKey);
                    dispatchReaderSourceActionRef.current(action, startChapterId);
                  };

                  // 解释器在最终轮集中提交提示和跳转。连续弹原生 Alert 会阻挡 iOS 呈现网页。
                  const notices: string[] = [];
                  void runSourceImageAction({
                    sourceId,
                    src: actionSrc,
                    book,
                    chapter: chapter ?? undefined,
                    hooks: {
                      signal: controller.signal,
                      onToast: (message) => {
                        const text = message.trim();
                        if (text && isImageActionActive()) notices.push(text);
                      },
                      onOpenUrl: (url, title, html, options) => {
                        if (!isImageActionActive()) return;
                        openSourceBrowserPage(
                          url,
                          title,
                          html,
                          {
                            ...options,
                            notice: notices.at(-1),
                          },
                          controller.signal,
                        );
                        notices.length = 0;
                      },
                      onSourceAction: dispatchAction,
                    },
                  })
                    .then((result) => {
                      if (!isImageActionActive()) {
                        if (imageActionAbortRef.current === controller) {
                          imageActionAbortRef.current = null;
                        }

                        return;
                      }

                      // 宿主动作可能已由 onSourceAction 即时分发，这里按去重后的清单再兜底处理一次
                      result.actions.forEach(dispatchAction);

                      // 非阻塞弹层可能仍在队列中，保留 signal 到下一次点击、切章或离页。
                      if (result.ok && !result.cancelled && notices.length) {
                        Alert.alert('提示', notices.join('\n'));
                      }

                      if (!result.ok) {
                        logger.warn('[reader] 图片点击脚本执行失败：', result.error ?? '未知错误');
                        Alert.alert('图片操作失败', result.error ?? '书源脚本执行失败', [
                          { text: '查看图片', onPress: () => setViewerImage(viewerPayload) },
                          { text: '关闭', style: 'cancel' },
                        ]);
                      }
                    })
                    .catch((error) => {
                      const stillActive = isImageActionActive();

                      if (imageActionAbortRef.current === controller) {
                        imageActionAbortRef.current = null;
                      }

                      if (!stillActive) {
                        return;
                      }

                      logger.warn('[reader] 图片点击脚本执行失败：', getErrorMessage(error));
                      Alert.alert('图片操作失败', getErrorMessage(error), [
                        { text: '查看图片', onPress: () => setViewerImage(viewerPayload) },
                        { text: '关闭', style: 'cancel' },
                      ]);
                    });
                  return;
                }

                setViewerImage(viewerPayload);
              }}
              onReady={() => {
                // 滚动方式的自动阅读在换章后由 Web 侧停下，新正文就绪时重新启动
                if (autoReading && autoReadMode === 'scroll') {
                  webReaderRef.current?.startAutoScroll(1 / Math.max(1, autoReadSeconds));
                }

                const pendingSearch = pendingChapterSearchRef.current;

                if (pendingSearch) {
                  pendingChapterSearchRef.current = null;
                  webReaderRef.current?.search(pendingSearch);
                }

                const pendingHighlight = pendingHighlightRef.current;

                if (pendingHighlight) {
                  pendingHighlightRef.current = null;
                  const anchor = resolveHighlightAnchor(
                    displayFormatted?.blocks ?? [],
                    pendingHighlight,
                  );

                  if (anchor) {
                    webReaderRef.current?.goToParagraph(anchor.blockIndex, anchor.startOffset);
                  } else {
                    showHighlightMissingAlert();
                  }
                }

                if (!tts.active || !tts.current) {
                  return;
                }

                const paragraph = tts.current;

                if (typeof paragraph.blockIndex !== 'number') {
                  return;
                }

                webReaderRef.current?.highlightParagraph(paragraph.blockIndex);
                webReaderRef.current?.goToParagraph(
                  paragraph.blockIndex,
                  paragraph.startOffset ?? 0,
                );
              }}
            />

            {isPaged && currentBookmark && pageIndex === 0 ? (
              <View
                pointerEvents="none"
                style={[
                  styles.bookmarkBadge,
                  { right: Math.max(paddingHorizontal - 4, 4), top: 2 },
                ]}
              >
                <BookmarkIcon
                  size={24}
                  color={getBookmarkStyleColor(currentBookmark.style)}
                  fill={getBookmarkStyleColor(currentBookmark.style)}
                  strokeWidth={0}
                />
              </View>
            ) : null}

            <View style={{ paddingHorizontal: paddingHorizontal }}>
              <ReaderPageStatus
                chapterTitle={currentChapter?.title ?? ''}
                bottomLeft={isPaged ? pagedBottom : scrollBottom}
                palette={palette}
              />
            </View>
          </View>
        ) : contentError ? (
          <View style={styles.centered}>
            <AppText style={{ color: palette.mutedText, textAlign: 'center' }}>
              {contentError}
            </AppText>
            <Pressable onPress={reloadContent} hitSlop={8} style={{ marginTop: theme.spacing.lg }}>
              <RotateCcw size={20} color={palette.mutedText} />
            </Pressable>
          </View>
        ) : (
          <View style={styles.centered}>
            <ActivityIndicator color={palette.mutedText} />
          </View>
        )}

        {/* 护眼：暖色遮罩盖在正文上，不拦截触摸；视频全屏时不覆盖画面 */}
        {eyeCareStrength > 0 && !videoFullscreen ? (
          <View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: `rgba(255, 176, 92, ${eyeCareStrength})` },
            ]}
          />
        ) : null}
      </View>

      {/* 自动阅读倒计时：分页方式下在右侧显示距离下一次翻页的进度；视频全屏时不显示 */}
      {!videoFullscreen && autoReading && autoReadMode !== 'scroll' ? (
        <AutoReadProgressBar
          key={`${chapterIndex}-${pageIndex}`}
          durationMs={autoReadSeconds * 1000}
          color={theme.colors.accent}
          trackColor={palette.separator}
          top={insets.top + PAGE_EDGE_GAP}
          bottom={Math.max(insets.bottom - PAGE_FOOTER_INSET, 2) + PAGE_STATUS_HEIGHT}
          right={6}
        />
      ) : null}

      {/* 搜索入口：固定在正文右下角，仅工具栏显示时出现 */}
      {chromeVisible && displayFormatted ? (
        <Pressable
          onPress={openSearch}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="搜索正文"
          style={[
            styles.readerSearchFab,
            {
              bottom: insets.bottom + 170,
              backgroundColor: palette.toolbar,
              borderColor: palette.separator,
            },
          ]}
        >
          <Search size={30} color={palette.text} strokeWidth={2} />
        </Pressable>
      ) : null}

      {selection && displayFormatted ? (
        <View style={[styles.selectionBar, { bottom: insets.bottom + theme.spacing.xl }]}>
          <View
            style={[
              styles.selectionInner,
              { backgroundColor: palette.toolbar, borderColor: palette.separator },
            ]}
          >
            <Pressable
              onPress={() => {
                void handleCopySelection();
              }}
              hitSlop={6}
              style={styles.selectionAction}
              accessibilityRole="button"
              accessibilityLabel="复制选中文字"
            >
              <Copy size={18} color={palette.text} strokeWidth={2} />
              <AppText style={{ color: palette.text, fontSize: 12 }}>复制</AppText>
            </Pressable>

            <Pressable
              onPress={handleSpeakSelection}
              hitSlop={6}
              style={styles.selectionAction}
              accessibilityRole="button"
              accessibilityLabel="从选中位置开始朗读"
            >
              <Headphones size={18} color={palette.text} strokeWidth={2} />
              <AppText style={{ color: palette.text, fontSize: 12 }}>朗读</AppText>
            </Pressable>

            {selectionHighlight ? (
              <Pressable
                onPress={() => handleOpenSelectionHighlightEditor(selectionHighlight)}
                hitSlop={6}
                style={styles.selectionAction}
                accessibilityRole="button"
                accessibilityLabel="编辑划线"
              >
                <Pencil size={18} color={theme.colors.accent} strokeWidth={2} />
                <AppText style={{ color: theme.colors.accent, fontSize: 12 }}>编辑</AppText>
              </Pressable>
            ) : (
              <Pressable
                onPress={handleOpenCreateHighlight}
                hitSlop={6}
                style={styles.selectionAction}
                accessibilityRole="button"
                accessibilityLabel="为选中文字划线"
              >
                <Highlighter size={18} color={palette.text} strokeWidth={2} />
                <AppText style={{ color: palette.text, fontSize: 12 }}>划线</AppText>
              </Pressable>
            )}

            {enabledDictRules.length > 0 ? (
              <Pressable
                onPress={handleDictSelection}
                hitSlop={6}
                style={styles.selectionAction}
                accessibilityRole="button"
                accessibilityLabel="用词典查询选中文字"
              >
                <BookOpen size={18} color={palette.text} strokeWidth={2} />
                <AppText style={{ color: palette.text, fontSize: 12 }}>词典</AppText>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => {
                webReaderRef.current?.clearSelection();
                setSelection(null);
              }}
              hitSlop={6}
              style={styles.selectionAction}
              accessibilityRole="button"
              accessibilityLabel="取消选择"
            >
              <X size={18} color={palette.mutedText} strokeWidth={2} />
              <AppText style={{ color: palette.mutedText, fontSize: 12 }}>取消</AppText>
            </Pressable>
          </View>
        </View>
      ) : null}

      {highlightEditor?.surface === 'reader' ? (
        <HighlightEditPanel
          key={
            highlightEditor.mode === 'edit'
              ? highlightEditor.highlight.id
              : `${highlightEditor.chapterId}-${highlightEditor.selection.startBlock}-${highlightEditor.selection.startOffset}-${highlightEditor.selection.endBlock}-${highlightEditor.selection.endOffset}`
          }
          title={highlightEditor.mode === 'edit' ? '编辑划线' : '新建划线'}
          chapterTitle={
            highlightEditor.mode === 'create'
              ? highlightEditor.chapterTitle
              : (chapterTitles.get(highlightEditor.highlight.chapterId) ??
                currentChapter?.title ??
                '')
          }
          excerpt={
            highlightEditor.mode === 'edit'
              ? highlightEditor.highlight.text
              : highlightEditor.selection.text
          }
          initialColor={
            highlightEditor.mode === 'edit' ? highlightEditor.highlight.color : 'yellow'
          }
          initialStyle={
            highlightEditor.mode === 'edit' ? highlightEditor.highlight.style : 'background'
          }
          initialNote={highlightEditor.mode === 'edit' ? highlightEditor.highlight.note : null}
          onClose={() => setHighlightEditor(null)}
          onSave={handleHighlightEditorSave}
          onDelete={highlightEditor.mode === 'edit' ? handleHighlightEditorDelete : undefined}
        />
      ) : null}

      <ActionSheet<string>
        visible={dictSheetOpen}
        title="选择词典"
        options={dictOptions}
        onSelect={(id) => {
          const rule = enabledDictRules.find((item) => item.id === id);

          if (rule) {
            runDictQuery(rule, dictKeyword);
          } else {
            setDictSheetOpen(false);
          }
        }}
        onClose={() => setDictSheetOpen(false)}
      />

      {reviewState ? (
        <ChapterCommentsPanel
          key={`${reviewState.kind}:${reviewState.uri}:${reviewState.paraIndex ?? ''}:${currentChapter?.id ?? ''}`}
          uri={reviewState.uri}
          kind={reviewState.kind}
          paraIndex={reviewState.paraIndex}
          paraData={reviewState.paraData}
          sourceId={session?.book.format === 'online' ? session.book.sourceId : null}
          bookTitle={session?.book.title ?? null}
          bookAuthor={session?.book.author ?? null}
          bookUrl={session?.book.originUrl ?? null}
          chapterTitle={currentChapter?.title ?? null}
          chapterUrl={currentChapter?.url ?? null}
          chapterIndex={currentChapter?.index ?? null}
          onClose={() => setReviewState(null)}
        />
      ) : null}

      {extrasOpen && currentChapter ? (
        <ChapterExtrasSheet
          chapterTitle={currentChapter.title}
          lyric={currentChapter.lyric}
          danmaku={currentChapter.danmaku}
          onClose={() => setExtrasOpen(false)}
          audioPlayer={isAudioBook ? chapterAudio.player : null}
          getCurrentTime={isVideoBook ? readExtrasVideoTime : undefined}
          onSeek={isAudioBook ? chapterAudio.seek : undefined}
          danmakuSettings={danmakuPrefs.settings}
          onDanmakuSettingsChange={danmakuPrefs.update}
          palette={palette}
          accent={theme.colors.accent}
        />
      ) : null}

      {videoOverlay ? (
        overlayPlayback.pending ? (
          <Modal
            visible
            transparent
            animationType="fade"
            statusBarTranslucent
            onRequestClose={() => setVideoOverlay(null)}
          >
            <View style={[styles.centered, { backgroundColor: 'rgba(0, 0, 0, 0.4)' }]}>
              <ActivityIndicator color={palette.mutedText} />
            </View>
          </Modal>
        ) : (
          <VideoPlayerOverlay
            key={`${videoOverlay.url}:${videoOverlay.isFloat ? 'float' : 'full'}`}
            url={videoOverlay.url}
            title={videoOverlay.title}
            isFloat={videoOverlay.isFloat}
            headers={overlayPlayback.headers}
            headerError={overlayPlayback.error}
            palette={palette}
            accent={theme.colors.accent}
            onClose={() => setVideoOverlay(null)}
            onOpenExternal={openVideoInBrowser}
            onError={handleVideoPlayerError}
            onPlayStart={handleVideoPlayStart}
          />
        )
      ) : null}

      {viewerImage ? (
        <ReaderImageViewer image={viewerImage} onClose={() => setViewerImage(null)} />
      ) : null}

      {/* 顶栏：不铺通栏背景，返回键与功能按钮各自是一块玻璃，标题靠顶部渐隐与正文隔开 */}
      {chromeVisible ? (
        <View
          pointerEvents="box-none"
          style={[
            styles.topBar,
            {
              paddingTop: insets.top,
              paddingLeft: Math.max(insets.left, theme.spacing.lg),
              paddingRight: Math.max(insets.right, theme.spacing.lg),
            },
          ]}
        >
          <ReaderEdgeFade
            color={palette.background}
            solidRatio={
              (insets.top + READER_GLASS_CONTROL_SIZE) /
              (insets.top + READER_GLASS_CONTROL_SIZE + TOP_BAR_FADE_HEIGHT)
            }
          />

          <ReaderGlass
            dark={toolbarDark}
            veil={toolbarVeil}
            borderColor={palette.separator}
            interactive
            style={styles.glassCircle}
          >
            <ReaderGlassButton
              symbol="chevron.left"
              weight="semibold"
              color={palette.text}
              label="返回"
              onPress={goBack}
              style={styles.glassCircleButton}
            />
          </ReaderGlass>

          <View style={styles.topTitle}>
            <AppText
              numberOfLines={1}
              style={{ color: palette.text, fontSize: 15, fontWeight: '600' }}
            >
              {session?.book.title ?? '阅读'}
            </AppText>
            {currentChapter?.title ? (
              <AppText numberOfLines={1} style={{ color: palette.mutedText, fontSize: 12 }}>
                {currentChapter.title}
              </AppText>
            ) : null}
          </View>

          {visibleTopActions.length > 0 ? (
            <ReaderGlass
              dark={toolbarDark}
              veil={toolbarVeil}
              borderColor={palette.separator}
              interactive
              style={styles.glassCapsule}
            >
              {visibleTopActions.map((action) => {
                if (action === 'refresh') {
                  return (
                    <ReaderGlassButton
                      key={action}
                      symbol="arrow.clockwise"
                      color={palette.text}
                      label="重新加载本章"
                      loading={refreshing}
                      disabled={refreshing}
                      onPress={() => {
                        void refreshChapter();
                      }}
                      style={styles.topActionButton}
                    />
                  );
                }

                if (action === 'switchSource') {
                  return (
                    <ReaderGlassButton
                      key={action}
                      symbol="arrow.left.arrow.right"
                      color={palette.text}
                      label="换源"
                      onPress={() => {
                        void openSwitchSource();
                      }}
                      style={styles.topActionButton}
                    />
                  );
                }

                if (action === 'favorite') {
                  return (
                    <ReaderGlassButton
                      key={action}
                      symbol={isFavorite ? 'star.fill' : 'star'}
                      color={isFavorite ? theme.colors.accent : palette.text}
                      label={isFavorite ? '取消收藏本书' : '收藏本书'}
                      selected={isFavorite}
                      disabled={favoriteBusy || !session}
                      onPress={() => {
                        void handleToggleFavorite();
                      }}
                      style={styles.topActionButton}
                    />
                  );
                }

                return (
                  <ReaderGlassButton
                    key={action}
                    symbol={currentBookmark ? 'bookmark.fill' : 'bookmark'}
                    color={currentBookmark ? theme.colors.accent : palette.text}
                    label={currentBookmark ? '移除本章书签' : '为本章添加书签'}
                    selected={Boolean(currentBookmark)}
                    disabled={bookmarkBusy || !currentChapter}
                    onPress={() => {
                      void handleToggleBookmark();
                    }}
                    style={styles.topActionButton}
                  />
                );
              })}
            </ReaderGlass>
          ) : (
            <View style={styles.topBarSpacer} />
          )}
        </View>
      ) : null}

      {/* 底栏：悬浮玻璃面板，依次是朗读条、章节进度条与纯图标按钮行。
          阅读设置面板浮在同一位置，打开时先收起底栏，避免两层玻璃叠在一起 */}
      {chromeVisible && !settingsOpen ? (
        <ReaderGlass
          dark={toolbarDark}
          veil={toolbarVeil}
          borderColor={palette.separator}
          style={[
            styles.bottomBar,
            {
              left: Math.max(insets.left, theme.layout.screenPadding),
              right: Math.max(insets.right, theme.layout.screenPadding),
              bottom: Math.max(insets.bottom - PAGE_FOOTER_INSET, theme.spacing.md),
            },
          ]}
        >
          {isAudioBook && currentChapter ? (
            <View style={styles.audioBar}>
              <ChapterAudioBar
                key={`${currentChapter.id}:${chapterAudioSrc ?? ''}`}
                chapterTitle={currentChapter.title}
                src={playableAudioSrc}
                palette={palette}
                accent={theme.colors.accent}
                playing={chapterAudio.playing}
                error={audioPlayback.error ?? chapterAudio.error}
                onToggle={handleChapterAudioToggle}
                player={chapterAudio.player}
                rate={chapterAudio.rate}
                onSeek={chapterAudio.seek}
                onCycleRate={chapterAudio.cycleRate}
                chapters={session?.chapters ?? []}
                chapterIndex={chapterIndex}
                onSelectChapter={(index) => {
                  if (index === chapterIndex) {
                    return;
                  }

                  setAudioAutoPlay(true);
                  void goToChapter(index);
                }}
                canPrev={!isFirstChapter}
                canNext={!isLastChapter}
                onPrev={() => {
                  if (!isFirstChapter) {
                    setAudioAutoPlay(true);
                    void goToChapter(chapterIndex - 1);
                  }
                }}
                onNext={() => {
                  if (!isLastChapter) {
                    setAudioAutoPlay(true);
                    void goToChapter(chapterIndex + 1);
                  }
                }}
              />
            </View>
          ) : null}

          <TtsBar
            palette={palette}
            accent={theme.colors.accent}
            visible={tts.active}
            paused={tts.paused}
            index={tts.index}
            total={tts.total}
            rate={speechRate}
            engineLabel={SPEECH_ENGINE_LABELS[speechEngine]}
            onToggle={toggleSpeechPause}
            onPrevious={previousSpeech}
            onNext={nextSpeech}
            onRateChange={setSpeechRate}
            onOpenFullscreen={() => setTtsFullscreenOpen(true)}
            onOpenSettings={openTtsPanel}
            onClose={stopSpeech}
          />

          <View style={styles.bottomProgress}>
            <ChapterProgressBar
              ratio={chapterProgressRatio}
              formatLabel={formatProgressLabel}
              palette={palette}
              accent={theme.colors.accent}
              disabled={isPaged && totalPages <= 1}
              canPrevious={!isFirstChapter}
              canNext={!isLastChapter}
              onSeek={handleSeekProgress}
              onPrevious={() => {
                setAutoReading(false);

                if (!isFirstChapter) {
                  triggerPageTurnFeedback();
                }

                void goToChapter(chapterIndex - 1);
              }}
              onNext={() => {
                setAutoReading(false);

                if (!isLastChapter) {
                  triggerPageTurnFeedback();
                }

                void goToChapter(chapterIndex + 1);
              }}
            />
          </View>

          <View style={styles.toolbarRow}>
            {toolbarBottomActions.map((action) => {
              if (action === 'catalog') {
                return (
                  <ReaderGlassButton
                    key={action}
                    symbol="list.bullet"
                    size={22}
                    color={palette.text}
                    label="目录"
                    onPress={() => {
                      setCatalogTab('catalog');
                      setCatalogKeyword('');
                      setCatalogMenuOpen(false);
                      setCollapsedBranches(new Set());
                      setCatalogOpen(true);
                      void refreshSessionFromDatabase().catch(() => undefined);
                    }}
                    style={styles.bottomActionButton}
                  />
                );
              }

              if (action === 'tts') {
                if (isVideoBook) {
                  return null;
                }

                return (
                  <ReaderGlassButton
                    key={action}
                    symbol="headphones"
                    size={22}
                    color={tts.active ? theme.colors.accent : palette.text}
                    label={tts.active ? '朗读进行中，打开朗读设置' : '朗读设置'}
                    selected={tts.active}
                    onPress={openTtsPanel}
                    style={styles.bottomActionButton}
                  />
                );
              }

              if (action === 'typesetting') {
                return (
                  <ReaderGlassButton
                    key={action}
                    symbol="textformat.size"
                    size={22}
                    color={palette.text}
                    label="阅读设置"
                    onPress={() => {
                      setSettingsOpen(true);
                      void refreshSessionFromDatabase().catch(() => undefined);
                    }}
                    style={styles.bottomActionButton}
                  />
                );
              }

              if (action === 'autoRead') {
                return (
                  <ReaderGlassButton
                    key={action}
                    symbol="timer"
                    size={22}
                    color={autoReading ? theme.colors.accent : palette.text}
                    label={autoReading ? '自动阅读进行中' : '自动阅读'}
                    selected={autoReading}
                    onPress={() => setAutoReadOpen(true)}
                    style={styles.bottomActionButton}
                  />
                );
              }

              return (
                <ReaderGlassButton
                  key={action}
                  symbol="eraser.fill"
                  size={22}
                  color={replaceTotalHits > 0 ? theme.colors.accent : palette.text}
                  label={
                    replaceTotalHits > 0 ? `替换净化，本章替换 ${replaceTotalHits} 处` : '替换净化'
                  }
                  selected={replacePanelOpen}
                  onPress={() => {
                    setReplacePanelOpen(true);
                    void loadReplaceRules();
                  }}
                  style={styles.bottomActionButton}
                />
              );
            })}

            {hasChapterExtras(currentChapter?.lyric, currentChapter?.danmaku) ? (
              <ReaderGlassButton
                symbol="quote.bubble"
                size={22}
                color={palette.text}
                label="本章歌词与弹幕"
                onPress={() => {
                  setExtrasOpen(true);
                }}
                style={styles.bottomActionButton}
              />
            ) : null}
          </View>
        </ReaderGlass>
      ) : null}

      <Modal
        transparent
        animationType="slide"
        visible={catalogOpen}
        statusBarTranslucent
        onRequestClose={() => {
          setCatalogMenuOpen(false);
          setEditingBookmark(null);
          setHighlightEditor(null);
          setCatalogOpen(false);
        }}
      >
        <View style={[styles.catalogOverlay, { backgroundColor: theme.colors.overlay }]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              setCatalogMenuOpen(false);
              setEditingBookmark(null);
              setHighlightEditor(null);
              setCatalogOpen(false);
            }}
            accessibilityLabel="关闭目录"
          />

          <View
            style={[
              styles.catalogSheet,
              {
                height: Math.min(windowHeight * 0.9, 880),
                paddingBottom: insets.bottom,
                backgroundColor: palette.background,
                borderTopLeftRadius: theme.radius.xl,
                borderTopRightRadius: theme.radius.xl,
              },
            ]}
          >
            <View style={[styles.catalogSheetHeader, { borderBottomColor: palette.separator }]}>
              <AppText style={{ color: palette.text, fontSize: 17, fontWeight: '600' }}>
                目录
              </AppText>

              <View style={styles.catalogHeaderSpacer} />

              <View style={styles.catalogHeaderActions}>
                {catalogBusy || cacheBusy ? (
                  <ActivityIndicator size="small" color={palette.mutedText} />
                ) : null}

                {isOnlineBook || isTxtBook ? (
                  <Pressable
                    onPress={() => setCatalogMenuOpen((open) => !open)}
                    hitSlop={10}
                    accessibilityRole="button"
                    accessibilityLabel="更多目录操作"
                    accessibilityState={{ expanded: catalogMenuOpen }}
                  >
                    <MoreVertical size={20} color={palette.text} strokeWidth={2} />
                  </Pressable>
                ) : null}

                <Pressable
                  onPress={() => {
                    setCatalogMenuOpen(false);
                    setEditingBookmark(null);
                    setHighlightEditor(null);
                    setCatalogOpen(false);
                  }}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel="关闭目录"
                >
                  <X size={20} color={palette.text} strokeWidth={2} />
                </Pressable>
              </View>
            </View>

            {sessionBook ? (
              <View
                style={[
                  styles.catalogBook,
                  {
                    paddingHorizontal: theme.layout.cardPadding,
                    borderBottomColor: palette.separator,
                  },
                ]}
              >
                <View style={styles.catalogBookRow}>
                  {sessionBook.coverUrl && sessionBook.coverUrl !== failedCoverUrl ? (
                    <Image
                      source={{ uri: sessionBook.coverUrl }}
                      style={[styles.catalogCover, { borderRadius: theme.radius.sm }]}
                      contentFit="cover"
                      transition={150}
                      onError={() => setFailedCoverUrl(sessionBook.coverUrl)}
                    />
                  ) : (
                    <BookCover
                      title={sessionBook.title}
                      author={sessionBook.author ?? undefined}
                      toneIndex={coverToneIndex(sessionBook.id, theme.coverTones.length)}
                      width={64}
                      height={88}
                      borderRadius={theme.radius.sm}
                    />
                  )}

                  <View style={styles.catalogBookInfo}>
                    <AppText
                      numberOfLines={2}
                      style={{ color: palette.text, fontSize: 17, fontWeight: '600' }}
                    >
                      {sessionBook.title}
                    </AppText>

                    <View style={styles.catalogAuthorRow}>
                      <User size={12} color={palette.mutedText} strokeWidth={2} />

                      <AppText
                        numberOfLines={1}
                        style={[
                          styles.catalogAuthorText,
                          { color: palette.mutedText, fontSize: 13 },
                        ]}
                      >
                        {sessionBook.author ?? '未知作者'}
                      </AppText>
                    </View>
                  </View>
                </View>
              </View>
            ) : null}

            <View
              style={{
                paddingHorizontal: theme.layout.cardPadding,
                paddingTop: theme.spacing.md,
              }}
            >
              <SegmentedControl
                options={[
                  { value: 'catalog', label: '目录' },
                  { value: 'bookmarks', label: '书签' },
                  { value: 'highlights', label: '划线' },
                ]}
                value={catalogTab}
                onChange={setCatalogTab}
              />
            </View>

            {catalogTab === 'catalog' ? (
              <>
                <View
                  style={{
                    paddingHorizontal: theme.layout.cardPadding,
                    paddingTop: theme.spacing.md,
                    gap: theme.spacing.sm,
                  }}
                >
                  <View
                    style={[
                      styles.catalogSearchWrap,
                      { backgroundColor: palette.toolbar, borderColor: palette.separator },
                    ]}
                  >
                    <Search size={16} color={palette.mutedText} strokeWidth={2} />

                    <TextInput
                      value={catalogKeyword}
                      onChangeText={setCatalogKeyword}
                      placeholder="搜索章节名"
                      placeholderTextColor={palette.mutedText}
                      style={[styles.searchInput, { color: palette.text }]}
                    />

                    {catalogKeyword.length > 0 ? (
                      <Pressable
                        onPress={() => setCatalogKeyword('')}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel="清空关键词"
                      >
                        <X size={16} color={palette.mutedText} strokeWidth={2} />
                      </Pressable>
                    ) : null}
                  </View>

                  <AppText style={{ color: palette.mutedText, fontSize: 12 }}>
                    {catalogKeywordText
                      ? `匹配 ${visibleCatalogItems.length} 章 / 共 ${totalChapters} 章`
                      : `共 ${totalChapters} 章`}
                  </AppText>
                </View>

                {visibleCatalogItems.length === 0 ? (
                  <View
                    style={[styles.catalogEmpty, { paddingHorizontal: theme.layout.cardPadding }]}
                  >
                    <AppText style={{ color: palette.mutedText, fontSize: 14 }}>
                      {catalogKeywordText ? '没有匹配的章节' : '还没有目录'}
                    </AppText>
                    <AppText
                      style={{
                        color: palette.mutedText,
                        fontSize: 12,
                        marginTop: 6,
                        textAlign: 'center',
                      }}
                    >
                      {catalogKeywordText ? '换个关键词试试' : '这卷书暂时没有可用章节'}
                    </AppText>
                  </View>
                ) : (
                  <View style={styles.catalogListWrap}>
                    <FlatList
                      ref={catalogListRef}
                      data={visibleCatalogItems}
                      keyExtractor={(item) => item.key}
                      keyboardShouldPersistTaps="handled"
                      style={{ flex: 1 }}
                      scrollEventThrottle={16}
                      getItemLayout={
                        catalogKeywordText
                          ? undefined
                          : (_, index) => ({
                              length: catalogLayout[index]?.length ?? CATALOG_ROW_HEIGHT,
                              offset: catalogLayout[index]?.offset ?? CATALOG_ROW_HEIGHT * index,
                              index,
                            })
                      }
                      onScrollToIndexFailed={({ index }) => {
                        catalogListRef.current?.scrollToOffset({
                          offset: catalogLayout[index]?.offset ?? 0,
                          animated: false,
                        });
                      }}
                      onScroll={Animated.event(
                        [{ nativeEvent: { contentOffset: { y: catalogScrollY } } }],
                        { useNativeDriver: false },
                      )}
                      onContentSizeChange={(_, height) => {
                        setCatalogContentHeight((previous) =>
                          previous === height ? previous : height,
                        );
                      }}
                      onLayout={(event) => {
                        const { height } = event.nativeEvent.layout;

                        setCatalogViewportHeight((previous) =>
                          previous === height ? previous : height,
                        );
                      }}
                      contentContainerStyle={{
                        marginHorizontal: theme.layout.cardPadding,
                        marginTop: theme.spacing.md,
                        marginBottom: theme.spacing.md,
                      }}
                      showsVerticalScrollIndicator={false}
                      renderItem={({ item, index }) => {
                        const last = index === visibleCatalogItems.length - 1;

                        const branch = item.hasChildren && !catalogKeywordText;
                        const toggle = branch ? (
                          <CatalogDisclosure
                            item={item}
                            color={palette.text}
                            collapsed={collapsedBranches.has(item.key)}
                            onToggle={() =>
                              setCollapsedBranches((prev) => toggleCatalogBranch(prev, item.key))
                            }
                          />
                        ) : null;
                        const rowStyle = {
                          paddingLeft:
                            (branch ? 6 : 16) +
                            (catalogKeywordText ? 0 : Math.min(5, item.level) * 14),
                          borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth,
                          borderBottomColor: palette.separator,
                        };
                        if (item.kind === 'volume') {
                          return (
                            <View
                              style={[
                                styles.catalogVolumeRow,
                                rowStyle,
                                { backgroundColor: palette.separator },
                              ]}
                            >
                              {toggle ?? (
                                <AppText
                                  numberOfLines={1}
                                  style={{
                                    color: palette.mutedText,
                                    fontSize: 12,
                                    fontWeight: '600',
                                  }}
                                >
                                  {item.title}
                                </AppText>
                              )}
                            </View>
                          );
                        }

                        const active = item.chapterIndex === chapterIndex;

                        return (
                          <View style={[styles.catalogRow, rowStyle]}>
                            {toggle}
                            <Pressable
                              onPress={() => {
                                setCatalogMenuOpen(false);
                                setCatalogOpen(false);
                                void goToChapter(item.chapterIndex ?? 0, 0);
                              }}
                              accessibilityRole="button"
                              accessibilityLabel={`${item.title}${active ? '，当前章节' : ''}`}
                              style={({ pressed }) => [
                                {
                                  flex: 1,
                                  alignSelf: 'stretch',
                                  flexDirection: 'row',
                                  gap: 8,
                                  alignItems: 'center',
                                  backgroundColor: pressed ? palette.separator : 'transparent',
                                },
                              ]}
                            >
                              <View style={styles.catalogText}>
                                <AppText
                                  numberOfLines={1}
                                  style={{
                                    color: active ? theme.colors.accent : palette.text,
                                    fontSize: 15,
                                  }}
                                >
                                  {item.title}
                                </AppText>
                                {item.subtitle ? (
                                  <AppText
                                    numberOfLines={1}
                                    style={{ color: palette.mutedText, fontSize: 11, marginTop: 2 }}
                                  >
                                    {item.subtitle}
                                  </AppText>
                                ) : null}
                              </View>

                              {item.cached ? (
                                <CircleCheck size={16} color={palette.mutedText} strokeWidth={2} />
                              ) : null}
                            </Pressable>
                          </View>
                        );
                      }}
                    />

                    {showCatalogScrollbar ? (
                      <View
                        pointerEvents="box-none"
                        style={[styles.catalogScrollbar, { backgroundColor: palette.separator }]}
                      >
                        <Animated.View
                          onStartShouldSetResponder={() => true}
                          onMoveShouldSetResponder={() => true}
                          onResponderTerminationRequest={() => false}
                          onResponderGrant={(event) => {
                            catalogDragStartRef.current = {
                              offset: catalogOffsetRef.current,
                              pageY: event.nativeEvent.pageY,
                            };
                          }}
                          onResponderMove={(event) => {
                            dragCatalogThumb(event.nativeEvent.pageY);
                          }}
                          hitSlop={{ top: 10, bottom: 10, left: 14, right: 14 }}
                          style={[
                            styles.catalogScrollbarThumb,
                            {
                              height: catalogRuler.thumb,
                              transform: [{ translateY: catalogThumbTranslate }],
                              backgroundColor: palette.mutedText,
                            },
                          ]}
                        />
                      </View>
                    ) : null}
                  </View>
                )}
              </>
            ) : catalogTab === 'bookmarks' ? (
              bookmarks.length === 0 ? (
                <View
                  style={[styles.bookmarkEmpty, { paddingHorizontal: theme.layout.cardPadding }]}
                >
                  <AppText style={{ color: palette.mutedText, fontSize: 14 }}>还没有书签</AppText>
                  <AppText
                    style={{
                      color: palette.mutedText,
                      fontSize: 12,
                      marginTop: 6,
                      textAlign: 'center',
                    }}
                  >
                    阅读时点右上角的书签图标，即可记住当前章节
                  </AppText>
                </View>
              ) : (
                <FlatList
                  data={bookmarks}
                  keyExtractor={(item) => item.id}
                  contentContainerStyle={{ paddingBottom: insets.bottom + theme.spacing.md }}
                  renderItem={({ item }) => {
                    const chapterTitle =
                      chapterTitles.get(item.chapterId ?? '') ?? `第 ${item.chapterIndex + 1} 章`;

                    return (
                      <View
                        style={[
                          styles.bookmarkRow,
                          {
                            borderBottomColor: palette.separator,
                            paddingHorizontal: theme.layout.cardPadding,
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.bookmarkStyleBar,
                            { backgroundColor: getBookmarkStyleColor(item.style) },
                          ]}
                        />

                        <Pressable
                          style={styles.bookmarkInfo}
                          onPress={() => {
                            void goToChapter(item.chapterIndex, 0);
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={`跳转到 ${chapterTitle}`}
                        >
                          <AppText numberOfLines={1} style={{ color: palette.text, fontSize: 15 }}>
                            {chapterTitle}
                          </AppText>

                          {item.excerpt ? (
                            <AppText
                              numberOfLines={1}
                              style={{ color: palette.mutedText, fontSize: 12, marginTop: 2 }}
                            >
                              {item.excerpt}
                            </AppText>
                          ) : null}

                          {item.note ? (
                            <AppText
                              numberOfLines={2}
                              style={{ color: palette.text, fontSize: 12, marginTop: 2 }}
                            >
                              备注：{item.note}
                            </AppText>
                          ) : null}

                          <AppText
                            numberOfLines={1}
                            style={{ color: palette.mutedText, fontSize: 11, marginTop: 2 }}
                          >
                            {formatRelativeTime(item.createdAt)}
                          </AppText>
                        </Pressable>

                        <Pressable
                          onPress={() => setEditingBookmark(item)}
                          hitSlop={10}
                          accessibilityRole="button"
                          accessibilityLabel="编辑书签"
                        >
                          <Pencil size={17} color={palette.mutedText} strokeWidth={2} />
                        </Pressable>

                        <Pressable
                          onPress={() => {
                            void handleRemoveBookmark(item);
                          }}
                          hitSlop={10}
                          accessibilityRole="button"
                          accessibilityLabel="删除书签"
                        >
                          <Trash size={18} color={palette.mutedText} strokeWidth={2} />
                        </Pressable>
                      </View>
                    );
                  }}
                />
              )
            ) : highlightList.length === 0 ? (
              <View style={[styles.bookmarkEmpty, { paddingHorizontal: theme.layout.cardPadding }]}>
                <AppText style={{ color: palette.mutedText, fontSize: 14 }}>还没有划线</AppText>
                <AppText
                  style={{
                    color: palette.mutedText,
                    fontSize: 12,
                    marginTop: 6,
                    textAlign: 'center',
                  }}
                >
                  长按正文选中文字，点「划线」即可保存
                </AppText>
              </View>
            ) : (
              <FlatList
                data={highlightList}
                keyExtractor={(item) => item.id}
                contentContainerStyle={{ paddingBottom: insets.bottom + theme.spacing.md }}
                renderItem={({ item }) => {
                  const anchorInvalid = highlightResolution.invalidIds.has(item.id);
                  const chapterTitle =
                    chapterTitles.get(item.chapterId) ?? `第 ${item.chapterIndex + 1} 章`;

                  return (
                    <View
                      style={[
                        styles.bookmarkRow,
                        {
                          borderBottomColor: palette.separator,
                          paddingHorizontal: theme.layout.cardPadding,
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.bookmarkStyleBar,
                          { backgroundColor: getHighlightColorValue(item.color) },
                        ]}
                      />

                      <Pressable
                        style={styles.bookmarkInfo}
                        onPress={() => handleSelectHighlight(item)}
                        accessibilityRole="button"
                        accessibilityLabel={`跳转到 ${chapterTitle}`}
                      >
                        <AppText numberOfLines={1} style={{ color: palette.text, fontSize: 15 }}>
                          {chapterTitle}
                        </AppText>

                        <AppText
                          numberOfLines={2}
                          style={{ color: palette.mutedText, fontSize: 12, marginTop: 3 }}
                        >
                          {item.text}
                        </AppText>

                        {item.note ? (
                          <AppText
                            numberOfLines={2}
                            style={{ color: palette.text, fontSize: 12, marginTop: 2 }}
                          >
                            备注：{item.note}
                          </AppText>
                        ) : null}

                        <AppText style={{ color: palette.mutedText, fontSize: 11, marginTop: 2 }}>
                          {getHighlightStyleLabel(item.style)}
                          {anchorInvalid ? ' · 当前排版下无法定位' : ''}
                        </AppText>
                      </Pressable>

                      <Pressable
                        onPress={() => handleOpenCatalogHighlightEditor(item)}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel="编辑划线"
                      >
                        <Pencil size={17} color={palette.mutedText} strokeWidth={2} />
                      </Pressable>

                      <Pressable
                        onPress={() => {
                          void handleRemoveHighlightFromList(item);
                        }}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel="删除划线"
                      >
                        <Trash size={18} color={palette.mutedText} strokeWidth={2} />
                      </Pressable>
                    </View>
                  );
                }}
              />
            )}

            {catalogMenuOpen ? (
              <>
                <Pressable
                  style={StyleSheet.absoluteFill}
                  onPress={() => setCatalogMenuOpen(false)}
                  accessibilityLabel="关闭更多操作"
                />

                <View
                  style={[
                    styles.catalogMenu,
                    {
                      top: 54,
                      right: theme.spacing.md,
                      backgroundColor: palette.background,
                      borderColor: palette.separator,
                    },
                  ]}
                >
                  {canEditBookContent ? (
                    <>
                      <Pressable
                        onPress={() => {
                          setCatalogMenuOpen(false);
                          void openContentEditor();
                        }}
                        disabled={contentText === null}
                        style={styles.catalogMenuItem}
                        accessibilityRole="button"
                        accessibilityLabel="编辑本章正文"
                      >
                        <AppText
                          style={{
                            color: contentText === null ? palette.mutedText : palette.text,
                            fontSize: 14,
                          }}
                        >
                          编辑正文
                        </AppText>
                      </Pressable>

                      {isOnlineBook ? (
                        <View
                          style={[
                            styles.catalogMenuDivider,
                            { backgroundColor: palette.separator },
                          ]}
                        />
                      ) : null}
                    </>
                  ) : null}

                  {isOnlineBook ? (
                    <>
                      <Pressable
                        onPress={() => {
                          setCatalogMenuOpen(false);
                          void handleCacheAll();
                        }}
                        disabled={catalogBusy || cacheBusy}
                        style={styles.catalogMenuItem}
                        accessibilityRole="button"
                        accessibilityLabel="缓存全部章节"
                      >
                        <AppText
                          style={{
                            color: catalogBusy || cacheBusy ? palette.mutedText : palette.text,
                            fontSize: 14,
                          }}
                        >
                          {cacheBusy ? (cacheProgress ?? '缓存中') : '缓存全部'}
                        </AppText>
                      </Pressable>

                      <View
                        style={[styles.catalogMenuDivider, { backgroundColor: palette.separator }]}
                      />

                      <Pressable
                        onPress={() => {
                          setCatalogMenuOpen(false);
                          void handleRefreshCatalog();
                        }}
                        disabled={catalogBusy || cacheBusy}
                        style={styles.catalogMenuItem}
                        accessibilityRole="button"
                        accessibilityLabel="更新目录"
                      >
                        <AppText
                          style={{
                            color: catalogBusy || cacheBusy ? palette.mutedText : palette.text,
                            fontSize: 14,
                          }}
                        >
                          更新目录
                        </AppText>
                      </Pressable>

                      <View
                        style={[styles.catalogMenuDivider, { backgroundColor: palette.separator }]}
                      />

                      {payActionAvailable ? (
                        <>
                          <Pressable
                            onPress={() => {
                              setCatalogMenuOpen(false);
                              handlePayAction();
                            }}
                            disabled={catalogBusy || cacheBusy}
                            style={styles.catalogMenuItem}
                            accessibilityRole="button"
                            accessibilityLabel="购买或解锁本章"
                          >
                            <AppText
                              style={{
                                color: catalogBusy || cacheBusy ? palette.mutedText : palette.text,
                                fontSize: 14,
                              }}
                            >
                              购买/解锁
                            </AppText>
                          </Pressable>

                          <View
                            style={[
                              styles.catalogMenuDivider,
                              { backgroundColor: palette.separator },
                            ]}
                          />
                        </>
                      ) : null}

                      {customButtonAvailable ? (
                        <>
                          <Pressable
                            onPress={() => {
                              setCatalogMenuOpen(false);
                              void handleSourceCustomButton(false);
                            }}
                            onLongPress={() => {
                              setCatalogMenuOpen(false);
                              void handleSourceCustomButton(true);
                            }}
                            disabled={catalogBusy || cacheBusy}
                            style={styles.catalogMenuItem}
                            accessibilityRole="button"
                            accessibilityLabel="执行书源自定义按钮操作，长按为长按回调"
                          >
                            <AppText
                              style={{
                                color: catalogBusy || cacheBusy ? palette.mutedText : palette.text,
                                fontSize: 14,
                              }}
                            >
                              书源按钮
                            </AppText>
                          </Pressable>

                          <View
                            style={[
                              styles.catalogMenuDivider,
                              { backgroundColor: palette.separator },
                            ]}
                          />
                        </>
                      ) : null}

                      {isAudioBook || isVideoBook ? (
                        <>
                          <Pressable
                            onPress={() => {
                              setCatalogMenuOpen(false);
                              void handleCopyPlayUrl();
                            }}
                            disabled={catalogBusy || cacheBusy}
                            style={styles.catalogMenuItem}
                            accessibilityRole="button"
                            accessibilityLabel="复制播放地址"
                          >
                            <AppText
                              style={{
                                color: catalogBusy || cacheBusy ? palette.mutedText : palette.text,
                                fontSize: 14,
                              }}
                            >
                              复制播放地址
                            </AppText>
                          </Pressable>

                          <View
                            style={[
                              styles.catalogMenuDivider,
                              { backgroundColor: palette.separator },
                            ]}
                          />
                        </>
                      ) : null}

                      <Pressable
                        onPress={() => {
                          setCatalogMenuOpen(false);
                          Alert.alert(
                            '清除缓存',
                            '将清除在线书未手动编辑的正文缓存，下次阅读时重新下载；手动编辑过的章节会保留。',
                            [
                              { text: '取消', style: 'cancel' },
                              {
                                text: '清除',
                                style: 'destructive',
                                onPress: () => {
                                  void handleClearContentCache();
                                },
                              },
                            ],
                          );
                        }}
                        disabled={catalogBusy || cacheBusy}
                        style={styles.catalogMenuItem}
                        accessibilityRole="button"
                        accessibilityLabel="清除正文缓存"
                      >
                        <AppText
                          style={{
                            color: catalogBusy || cacheBusy ? palette.mutedText : palette.text,
                            fontSize: 14,
                          }}
                        >
                          清除缓存
                        </AppText>
                      </Pressable>
                    </>
                  ) : null}
                </View>
              </>
            ) : null}
          </View>

          {editingBookmark ? (
            <BookmarkEditPanel
              key={editingBookmark.id}
              bookmark={editingBookmark}
              chapterTitle={
                chapterTitles.get(editingBookmark.chapterId ?? '') ??
                `第 ${editingBookmark.chapterIndex + 1} 章`
              }
              onClose={() => setEditingBookmark(null)}
              onSaved={handleBookmarkSaved}
              onDeleted={handleBookmarkDeleted}
            />
          ) : null}

          {highlightEditor?.surface === 'catalog' && highlightEditor.mode === 'edit' ? (
            <HighlightEditPanel
              key={highlightEditor.highlight.id}
              title="编辑划线"
              chapterTitle={
                chapterTitles.get(highlightEditor.highlight.chapterId) ??
                `第 ${highlightEditor.highlight.chapterIndex + 1} 章`
              }
              excerpt={highlightEditor.highlight.text}
              initialColor={highlightEditor.highlight.color}
              initialStyle={highlightEditor.highlight.style}
              initialNote={highlightEditor.highlight.note}
              onClose={() => setHighlightEditor(null)}
              onSave={handleHighlightEditorSave}
              onDelete={handleHighlightEditorDelete}
            />
          ) : null}
        </View>
      </Modal>

      <Modal
        visible={searchOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={closeSearch}
      >
        <View style={{ flex: 1, backgroundColor: palette.background }}>
          <View
            style={[
              styles.modalHeader,
              { borderBottomColor: palette.separator, paddingHorizontal: theme.spacing.xl },
            ]}
          >
            <View>
              <AppText style={{ color: palette.text, fontSize: 17, fontWeight: '600' }}>
                搜索正文
              </AppText>
              <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 2 }}>
                本章直接查找，全书只搜索已缓存章节
              </AppText>
            </View>

            <Pressable
              onPress={closeSearch}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="关闭搜索"
            >
              <X size={20} color={palette.text} strokeWidth={2} />
            </Pressable>
          </View>

          <View
            style={{
              flexDirection: 'row',
              paddingHorizontal: theme.spacing.lg,
              paddingTop: theme.spacing.md,
            }}
          >
            <View
              style={[
                styles.searchInputWrap,
                { backgroundColor: palette.toolbar, borderColor: palette.separator },
              ]}
            >
              <Search size={16} color={palette.mutedText} strokeWidth={2} />

              <TextInput
                value={searchKeyword}
                onChangeText={setSearchKeyword}
                autoFocus
                placeholder="搜索本章或全书正文"
                placeholderTextColor={palette.mutedText}
                returnKeyType="search"
                style={[styles.searchInput, { color: palette.text }]}
              />

              {searchKeyword.length > 0 ? (
                <Pressable
                  onPress={() => setSearchKeyword('')}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="清空关键词"
                >
                  <X size={16} color={palette.mutedText} strokeWidth={2} />
                </Pressable>
              ) : null}
            </View>
          </View>

          <View
            style={{
              paddingHorizontal: theme.spacing.lg,
              paddingTop: theme.spacing.md,
              paddingBottom: theme.spacing.sm,
            }}
          >
            <SegmentedControl
              options={[
                { value: 'chapter', label: '本章' },
                { value: 'book', label: '全书' },
              ]}
              value={searchScope}
              onChange={setSearchScope}
            />
          </View>

          {searchScope === 'chapter' ? (
            <View style={{ flex: 1 }}>
              <View
                style={{
                  paddingHorizontal: theme.spacing.lg,
                  paddingBottom: theme.spacing.sm,
                }}
              >
                {chapterSearch &&
                chapterSearch.query === searchKeyword.trim() &&
                chapterSearch.total > 0 ? (
                  <View style={styles.searchNavRow}>
                    <AppText style={{ color: palette.text, fontSize: 13 }}>
                      第 {chapterSearch.index + 1} / {chapterSearch.total} 处
                    </AppText>

                    <View style={{ flexDirection: 'row', gap: theme.spacing.md }}>
                      <Pressable
                        onPress={() => handleSearchStep(-1)}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel="上一处命中"
                      >
                        <ChevronLeft size={20} color={palette.text} strokeWidth={2} />
                      </Pressable>

                      <Pressable
                        onPress={() => handleSearchStep(1)}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel="下一处命中"
                      >
                        <ChevronRight size={20} color={palette.text} strokeWidth={2} />
                      </Pressable>
                    </View>
                  </View>
                ) : (
                  <AppText style={{ color: palette.mutedText, fontSize: 13 }}>
                    {searchKeyword.trim().length === 0
                      ? '输入关键词后自动搜索本章正文'
                      : chapterSearch
                        ? '本章没有找到匹配内容'
                        : '正在搜索本章'}
                  </AppText>
                )}
              </View>

              {chapterSearch &&
              chapterSearch.query === searchKeyword.trim() &&
              chapterSearch.items.length > 0 ? (
                <FlatList
                  data={chapterSearch.items}
                  keyExtractor={(item, index) => `${item.block}-${item.offset}-${index}`}
                  style={{ flex: 1 }}
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={{ paddingBottom: insets.bottom + theme.spacing.lg }}
                  renderItem={({ item, index }) => {
                    const active = index === chapterSearch.index;

                    return (
                      <Pressable
                        onPress={() => handleSelectChapterHit(index)}
                        accessibilityRole="button"
                        accessibilityLabel={`定位到第 ${index + 1} 处命中`}
                        style={({ pressed }) => [
                          styles.searchResultRow,
                          {
                            borderBottomColor: palette.separator,
                            backgroundColor: pressed ? palette.separator : 'transparent',
                            paddingHorizontal: theme.spacing.lg,
                          },
                        ]}
                      >
                        <AppText
                          numberOfLines={2}
                          style={{
                            color: active ? theme.colors.accent : palette.text,
                            fontSize: 13,
                          }}
                        >
                          {item.excerpt}
                        </AppText>
                      </Pressable>
                    );
                  }}
                />
              ) : null}
            </View>
          ) : bookSearching ? (
            <View style={[styles.searchLoading, { paddingHorizontal: theme.spacing.lg }]}>
              <ActivityIndicator size="small" color={palette.mutedText} />
              <AppText style={{ color: palette.mutedText, fontSize: 13 }}>
                正在搜索已缓存章节
              </AppText>
            </View>
          ) : searchError ? (
            <AppText
              style={{
                color: theme.colors.danger,
                fontSize: 13,
                paddingHorizontal: theme.spacing.lg,
                paddingBottom: theme.spacing.lg,
              }}
            >
              {searchError}
            </AppText>
          ) : !bookSearch ? (
            <AppText
              style={{
                color: palette.mutedText,
                fontSize: 13,
                paddingHorizontal: theme.spacing.lg,
                paddingBottom: theme.spacing.lg,
              }}
            >
              输入关键词后自动搜索本书已缓存的章节正文
            </AppText>
          ) : bookSearch.totalHits === 0 ? (
            <AppText
              style={{
                color: palette.mutedText,
                fontSize: 13,
                paddingHorizontal: theme.spacing.lg,
                paddingBottom: theme.spacing.lg,
              }}
            >
              {bookSearch.searchedChapters === 0
                ? '本书还没有缓存正文，可先在目录里缓存章节'
                : `已搜索 ${bookSearch.searchedChapters} 个缓存章节，没有找到匹配内容`}
            </AppText>
          ) : (
            <>
              <AppText
                style={{
                  color: palette.mutedText,
                  fontSize: 12,
                  paddingHorizontal: theme.spacing.lg,
                  paddingBottom: theme.spacing.xs,
                }}
              >
                已搜索 {bookSearch.searchedChapters} 个缓存章节 · {bookSearch.totalHits} 处命中
              </AppText>

              <FlatList
                data={bookSearch.chapters}
                keyExtractor={(item, index) => `${item.chapterId}-${index}`}
                style={{ flex: 1 }}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ paddingBottom: insets.bottom + theme.spacing.lg }}
                renderItem={({ item }) => (
                  <Pressable
                    onPress={() => handleSelectBookHit(item)}
                    accessibilityRole="button"
                    accessibilityLabel={`跳转到 ${item.title}`}
                    style={({ pressed }) => [
                      styles.searchResultRow,
                      {
                        borderBottomColor: palette.separator,
                        backgroundColor: pressed ? palette.separator : 'transparent',
                        paddingHorizontal: theme.spacing.lg,
                      },
                    ]}
                  >
                    <View style={styles.searchResultHead}>
                      <AppText
                        numberOfLines={1}
                        style={{ color: palette.text, fontSize: 14, flex: 1 }}
                      >
                        {item.title}
                      </AppText>

                      <AppText style={{ color: palette.mutedText, fontSize: 11 }}>
                        本章 {item.total} 处
                      </AppText>
                    </View>

                    {item.snippets.map((snippet, index) => (
                      <AppText
                        key={`${item.chapterId}-${index}`}
                        numberOfLines={2}
                        style={{ color: palette.mutedText, fontSize: 12, marginTop: 3 }}
                      >
                        {snippet.excerpt}
                      </AppText>
                    ))}
                  </Pressable>
                )}
              />
            </>
          )}
        </View>
      </Modal>

      <TtsFullscreen
        visible={ttsFullscreenOpen && tts.active}
        palette={palette}
        accent={theme.colors.accent}
        bookTitle={session?.book.title ?? '阅读'}
        chapterTitle={currentChapter?.title ?? ''}
        chapterLabel={session ? `第 ${chapterIndex + 1} / ${session.chapters.length} 章` : ''}
        paragraphText={currentSpeechParagraph?.text ?? ''}
        paused={tts.paused}
        index={tts.index}
        total={tts.total}
        rate={speechRate}
        engineLabel={SPEECH_ENGINE_LABELS[speechEngine]}
        sleepMinutes={sleepMinutes}
        sleepUntil={sleepUntil}
        onToggle={toggleSpeechPause}
        onPrevious={previousSpeech}
        onNext={nextSpeech}
        onStop={stopSpeech}
        onRateChange={setSpeechRate}
        onSleepChange={handleSleepChange}
        onOpenSettings={openTtsPanel}
        onClose={() => setTtsFullscreenOpen(false)}
      />

      <TtsPanel
        visible={ttsOpen}
        palette={palette}
        bottomInset={insets.bottom}
        accent={theme.colors.accent}
        active={tts.active}
        engine={speechEngine}
        voiceId={speechVoiceId}
        edgeVoiceId={edgeVoiceId}
        httpTtsEngines={httpTtsEngines}
        httpTtsEngineId={httpTtsEngineId}
        rate={speechRate}
        readAloudByPage={readAloudByPage}
        sleepMinutes={sleepMinutes}
        sleepUntil={sleepUntil}
        onToggle={handleTtsToggle}
        onEngineChange={handleTtsEngineChange}
        onVoiceChange={setSpeechVoiceId}
        onEdgeVoiceChange={setEdgeVoiceId}
        onHttpTtsEngineChange={handleHttpTtsEngineChange}
        onManageHttpEngines={handleManageHttpEngines}
        onRateChange={setSpeechRate}
        onReadAloudByPageChange={handleReadAloudByPageChange}
        onSleepChange={handleSleepChange}
        onClose={() => setTtsOpen(false)}
      />

      <AutoReadPanel
        visible={autoReadOpen}
        palette={palette}
        bottomInset={insets.bottom}
        accent={theme.colors.accent}
        active={autoReading}
        mode={autoReadMode}
        seconds={autoReadSeconds}
        sleepMinutes={sleepMinutes}
        sleepUntil={sleepUntil}
        onToggle={toggleAutoRead}
        onModeChange={handleAutoReadModeChange}
        onSecondsChange={setAutoReadSeconds}
        onSleepChange={handleSleepChange}
        onClose={() => setAutoReadOpen(false)}
      />

      <ReaderSettingsPanel
        visible={settingsOpen}
        palette={palette}
        bottomInset={insets.bottom}
        brightness={brightnessSetting > 0 ? brightnessSetting : systemBrightness}
        eyeCareStrength={eyeCareStrength}
        onBrightnessChange={setBrightnessSetting}
        onEyeCareChange={setEyeCareStrength}
        onClose={() => setSettingsOpen(false)}
      />

      <ReplaceHitsPanel
        visible={replacePanelOpen}
        palette={palette}
        bottomInset={insets.bottom}
        hits={replaceHits}
        totalHits={replaceTotalHits}
        disabledRules={disabledReplaceRules}
        onToggleDisabled={(ruleId, disabled) => setReplaceRuleDisabled(bookId, ruleId, disabled)}
        onManage={() => {
          setReplacePanelOpen(false);
          router.push('/replace-rules');
        }}
        onClose={() => setReplacePanelOpen(false)}
      />

      {editorTarget ? (
        <ChapterContentEditor
          key={editorTarget.chapterId}
          chapterTitle={editorTarget.chapterTitle}
          initialContent={editorTarget.content}
          editedByUser={editorTarget.editedByUser}
          saving={editorSaving}
          restoring={editorRestoring}
          onCancel={() => {
            if (!editorSaving && !editorRestoring) {
              setEditorTarget(null);
            }
          }}
          onSave={(value) => {
            void handleEditorSave(value);
          }}
          onRestore={() => {
            void handleEditorRestore();
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  pageHost: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  pagedBody: {
    flex: 1,
  },
  videoBody: {
    flex: 1,
    backgroundColor: '#000000',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingBottom: TOP_BAR_FADE_HEIGHT,
  },
  topTitle: {
    flex: 1,
    alignItems: 'center',
  },
  topBarSpacer: {
    width: READER_GLASS_CONTROL_SIZE,
  },
  glassCircle: {
    width: READER_GLASS_CONTROL_SIZE,
    height: READER_GLASS_CONTROL_SIZE,
    borderRadius: READER_GLASS_CONTROL_SIZE / 2,
  },
  glassCircleButton: {
    width: READER_GLASS_CONTROL_SIZE,
  },
  glassCapsule: {
    flexDirection: 'row',
    alignItems: 'center',
    height: READER_GLASS_CONTROL_SIZE,
    paddingHorizontal: 2,
    borderRadius: READER_GLASS_CONTROL_SIZE / 2,
  },
  topActionButton: {
    width: 40,
  },
  bottomBar: {
    position: 'absolute',
    paddingTop: 4,
    paddingBottom: 2,
    borderRadius: BOTTOM_BAR_RADIUS,
  },
  audioBar: {
    paddingHorizontal: 12,
    paddingTop: 4,
    paddingBottom: 6,
  },
  bottomProgress: {
    paddingHorizontal: 8,
  },
  toolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  bottomActionButton: {
    flex: 1,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  catalogOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  catalogSheet: {
    width: '100%',
    overflow: 'hidden',
  },
  catalogSheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  catalogHeaderSpacer: {
    flex: 1,
  },
  catalogBook: {
    paddingTop: 12,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  catalogBookRow: {
    flexDirection: 'row',
    gap: 12,
  },
  catalogCover: {
    width: 64,
    height: 88,
  },
  catalogBookInfo: {
    flex: 1,
    justifyContent: 'center',
    gap: 4,
  },
  catalogAuthorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  catalogAuthorText: {
    flexShrink: 1,
  },
  catalogListWrap: {
    flex: 1,
  },
  catalogSearchWrap: {
    height: 38,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
  },
  catalogEmpty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    gap: 6,
  },
  catalogScrollbar: {
    position: 'absolute',
    top: 4,
    bottom: 4,
    right: 2,
    width: 6,
    borderRadius: 3,
  },
  catalogScrollbarThumb: {
    width: 6,
    borderRadius: 3,
  },
  catalogHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 18,
  },
  catalogMenu: {
    position: 'absolute',
    minWidth: 172,
    paddingVertical: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    zIndex: 12,
    elevation: 8,
    shadowColor: '#000000',
    shadowOpacity: 0.16,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
  },
  catalogMenuItem: {
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  catalogMenuDivider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 12,
  },
  catalogRow: {
    height: CATALOG_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    gap: 8,
  },
  catalogVolumeRow: {
    height: CATALOG_VOLUME_ROW_HEIGHT,
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  catalogText: {
    flex: 1,
  },
  bookmarkRow: {
    minHeight: CATALOG_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  bookmarkStyleBar: {
    width: 3,
    alignSelf: 'stretch',
    borderRadius: 2,
  },
  bookmarkInfo: {
    flex: 1,
  },
  bookmarkBadge: {
    position: 'absolute',
    zIndex: 2,
  },
  bookmarkEmpty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
  },
  searchInputWrap: {
    flex: 1,
    height: 38,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 0,
  },
  searchNavRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  searchLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingBottom: 20,
  },
  searchResultRow: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  searchResultHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  readerSearchFab: {
    position: 'absolute',
    right: 18,
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    zIndex: 4,
    shadowColor: '#000000',
    shadowOpacity: 0.14,
    shadowRadius: 7,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  selectionBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 8,
  },
  selectionInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000000',
    shadowOpacity: 0.16,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  selectionAction: {
    minWidth: 64,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
});
