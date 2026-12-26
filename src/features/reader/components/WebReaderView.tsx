/**
 * WebView 正文视图。
 *
 * RN 侧只负责把章节段落、排版参数和翻页模式推给 Web，
 * 再把 Web 回传的页码、边界与操作转成回调。
 * 分页、行内段评与翻页动画全部在 Web 内完成。
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  type ComponentRef,
} from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import type { HighlightColor, HighlightStyle } from '@/domain';
import type { ChapterBlock } from '@/features/reader/utils/formatChapter';
import {
  READER_CLICK_ACTION_DEFAULT,
  isReaderClickAction,
  type ReaderClickAction,
} from '@/theme/readerClickActions';
import {
  READER_DOUBLE_TAP_ACTION_DEFAULT,
  READER_LONG_PRESS_ACTION_DEFAULT,
  type ReaderLongPressAction,
} from '@/theme/readerGestureActions';
import { PAGE_ANIMATION_DURATION_DEFAULT } from '@/theme/readerPageAnimation';
import {
  SWIPE_DISTANCE_RATIO_DEFAULT,
  SWIPE_VELOCITY_DEFAULT,
} from '@/theme/readerGestureThresholds';
import type { ReaderPalette } from '@/theme/readerTheme';
import { buildBlocksHtml, measureBlocksTextLength } from '../web/buildBlocksHtml';
import { READER_DOCUMENT } from '../web/readerDocument';
import type { ReaderPageStart } from '../tts/pageSpeech';

export type WebPageTurnMode = 'slide' | 'cover' | 'simulation' | 'scroll';

/** 正文里可点击的评论气泡类型：段评或本章说 */
export type ReaderReviewKind = 'para' | 'chapter';

/** 评论气泡所在段落上下文，供新版段评详情协议定位段落 */
export interface ReaderReviewContext {
  paraIndex: number | null;
  paraData: string | null;
}

/** 正文图片点击信息；data URL 不跨 WebView 桥传递，改由 block 下标在 RN 侧回查 */
export interface ReaderImageInfo {
  src: string;
  alt: string;
  block: number;
  titleIcon?: boolean;
  reviewIcon?: boolean;
}

export interface ReaderLayoutInfo {
  total: number;
  page: number;
  /** 页首段落的 block 下标，-1 表示本页没有正文 */
  startBlock: number;
  /** 页首字符在该段内的偏移，跨页段落由此从剩余内容开始读 */
  startOffset: number;
  /** 用户手动翻页（不是朗读/程序定位） */
  user: boolean;
  /** 每页页首位置（仅排版回传，供按页朗读切分；翻页消息沿用上次排版结果） */
  pageStarts?: ReaderPageStart[];
}

/** 解析 Web 回传的页首位置列表 */
function parsePageStarts(value: unknown): ReaderPageStart[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  return value.map((item) => {
    const record = (item ?? {}) as Record<string, unknown>;

    return {
      block: typeof record.block === 'number' ? record.block : -1,
      offset: typeof record.offset === 'number' ? record.offset : 0,
    };
  });
}

export interface WebScrollInfo {
  /** 本章滚动比例，0~1 */
  ratio: number;
  /** 视口顶部所在段落的 block 下标，-1 表示没有正文 */
  startBlock: number;
  atTop: boolean;
  atBottom: boolean;
}

export interface WebUserTurnInfo {
  /** 翻屏后视口顶部段落的 block 下标，-1 表示无法确定 */
  startBlock: number;
  startOffset: number;
}

export interface ReaderSearchMatch {
  block: number;
  offset: number;
  excerpt: string;
}

export interface ReaderSearchInfo {
  query: string;
  total: number;
  /** 当前命中下标，-1 表示没有命中 */
  index: number;
  /** 当前命中所在段落，-1 表示没有命中 */
  block: number;
  offset: number;
  /** 命中摘要，最多 100 条，用于本章搜索结果列表 */
  items: ReaderSearchMatch[];
}

export type ReaderHighlightColor = HighlightColor;
export type ReaderHighlightStyle = HighlightStyle;

/** 交给 Web 绘制的一条划线，字符区间左闭右开；text 用于校验锚点 */
export interface ReaderHighlightMark {
  block: number;
  start: number;
  end: number;
  color: ReaderHighlightColor;
  style: ReaderHighlightStyle;
  text: string;
}

/** 交给 Web 绘制的正文标签高亮，颜色为 css 颜色（rgba） */
export interface ReaderTagMark {
  block: number;
  start: number;
  end: number;
  color: string;
}

/** 选区按段拆出的片段，用于按段保存划线 */
export interface ReaderSelectionPart {
  block: number;
  start: number;
  end: number;
  text: string;
}

/** 长按正文产生的选区，起点与终点可以跨段 */
export interface ReaderSelectionInfo {
  startBlock: number;
  startOffset: number;
  endBlock: number;
  endOffset: number;
  /** 各段文本按顺序用换行拼接，可直接用于复制 */
  text: string;
  parts: ReaderSelectionPart[];
}

interface ReaderWebStyle {
  background: string;
  text: string;
  mutedText: string;
  shadow: string;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  paddingHorizontal: number;
  paragraphSpacing: number;
  /** 首行缩进字符数 */
  firstLineIndent: number;
  /** 正文是否两端对齐 */
  fullJustify: boolean;
  /** 字距（em） */
  letterSpacing: number;
  /** 中文排版优化：标点规范化与特殊样式 */
  chineseTypography: boolean;
  /** 标题字号相对正文字号的倍率 */
  titleScale: number;
  /** 标题字重 */
  titleWeight: number;
  /** 朗读高亮的文字颜色 */
  ttsText: string;
  mode: WebPageTurnMode;
}

export interface WebReaderHandle {
  goToChar: (charIndex: number) => void;
  goToPage: (page: number) => void;
  /** 滚动模式下按章内比例定位，0~1 */
  goToRatio: (ratio: number) => void;
  /** 滚动模式下启动平滑自动滚动，参数为每秒滚过几屏 */
  startAutoScroll: (screensPerSecond: number) => void;
  /** 停止平滑自动滚动 */
  stopAutoScroll: () => void;
  /** 自动阅读按指定动画翻到下一页：cover 覆盖动画，none 直接切换 */
  turnPage: (animation: 'cover' | 'none') => void;
  /** 音量键翻页：1 下一页，-1 上一页；到章首/章尾时交给 RN 切章 */
  flipPage: (direction: 1 | -1) => void;
  /** 跳到指定段落的指定字符位置 */
  goToParagraph: (blockIndex: number, offset?: number) => void;
  /** 高亮正在朗读的段落（block 下标） */
  highlightParagraph: (blockIndex: number) => void;
  /** 清除朗读高亮 */
  clearTtsHighlight: () => void;
  /** 在已渲染的本章正文中搜索并定位到第一处命中 */
  search: (query: string) => void;
  /** 在当前命中前后切换 */
  searchNext: (direction: 1 | -1) => void;
  /** 跳到指定下标的命中 */
  searchTo: (index: number) => void;
  /** 清除搜索高亮与命中状态 */
  clearSearch: () => void;
  /** 下发本章划线，重新排版或换章后再次调用即可恢复 */
  setHighlights: (items: readonly ReaderHighlightMark[]) => void;
  /** 下发本章正文标签高亮，重新排版或换章后再次调用即可恢复 */
  setTagHighlights: (items: readonly ReaderTagMark[]) => void;
  /** 收起当前选区 */
  clearSelection: () => void;
}

interface WebReaderViewProps {
  /** 章节标识，变化时重新注入正文 */
  chapterKey: string;
  /** 主题源在切色后重建独立的 WebKit 资源缓存，不改写站点签名 URL。 */
  chapterTheme?: string;
  title: string;
  /** 章名前的插图和章名后的段评图标分别绑定点击动作。 */
  titleImgUrl?: string | null;
  reviewImg?: string | null;
  blocks: readonly ChapterBlock[];
  /** 打开章节时定位的页；'last' 表示末页 */
  startPage: number | 'last';
  /** 从滚动模式切换过来时按比例定位，0~1 */
  startRatio?: number;
  fontSize: number;
  lineHeight: number;
  paddingHorizontal: number;
  paragraphSpacing: number;
  firstLineIndent: number;
  fullJustify: boolean;
  letterSpacing: number;
  chineseTypography: boolean;
  titleScale: number;
  titleWeight: number;
  fontFamily: string;
  /** 导入字体的 data URL；null 表示没有导入 */
  customFontData?: string | null;
  /** 阅读背景图 data URL；null 表示没有背景图 */
  backgroundImageData?: string | null;
  palette: ReaderPalette;
  mode: WebPageTurnMode;
  /** 点击区域 3×3 九宫格动作，按 左上→右下 顺序 */
  clickActions?: readonly ReaderClickAction[];
  /** 双击动作，-1 表示无动作（不启用双击判定） */
  doubleTapAction?: ReaderClickAction;
  /** 长按动作：'selection' 表示选词，其余复用点击动作编号 */
  longPressAction?: ReaderLongPressAction;
  /** 翻页动画时长（毫秒），0 表示无动画 */
  animationDuration?: number;
  /** 横向滑动翻页的位移阈值（屏宽比例） */
  swipeDistanceRatio?: number;
  /** 横向滑动翻页的速度阈值（屏宽/秒） */
  swipeVelocityThreshold?: number;
  /** 朗读高亮只染文字，颜色按当前配色亮度选择 */
  ttsColor?: string;
  onLayoutInfo: (info: ReaderLayoutInfo) => void;
  onBoundary: (direction: 1 | -1) => void;
  /** 滚动模式下的进度与视口位置 */
  onScrollInfo?: (info: WebScrollInfo) => void;
  /** 本章搜索的命中数量与当前位置 */
  onSearchResult?: (info: ReaderSearchInfo) => void;
  /** 长按选中正文时的选区，null 表示已收起 */
  onSelectionChange?: (selection: ReaderSelectionInfo | null) => void;
  /** 用户在滚动模式下接管滚动，自动阅读需要停止 */
  onAutoScrollStop?: () => void;
  /** 滚动模式下用户主动翻屏成功（非边界），携带翻屏后的视口顶部段落 */
  onUserTurn?: (info: WebUserTurnInfo) => void;
  onToggleChrome: () => void;
  onOpenReview: (url: string, kind: ReaderReviewKind, context: ReaderReviewContext) => void;
  onOpenImage?: (info: ReaderImageInfo) => void;
  /** 点击区域配置为非翻页/菜单动作时的回调 */
  onTapAction?: (action: ReaderClickAction) => void;
  onReady?: () => void;
  /** 正文标签高亮，按当前高亮标签规则算出 */
  tagMarks?: readonly ReaderTagMark[];
  /** 段评段落计数（summary counts）：段落序号到评论数；null 表示不显示段落计数气泡 */
  reviewCounts?: Readonly<Record<number, number>> | null;
  /** 段评段落标识数据（summary keys）：段落序号到 paraData */
  reviewParaData?: Readonly<Record<number, string>> | null;
}

function toScriptArgument(value: unknown): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export const WebReaderView = forwardRef<WebReaderHandle, WebReaderViewProps>(function WebReaderView(
  {
    chapterKey,
    chapterTheme,
    title,
    titleImgUrl = null,
    reviewImg = null,
    blocks,
    startPage,
    startRatio = 0,
    fontSize,
    lineHeight,
    paddingHorizontal,
    paragraphSpacing,
    firstLineIndent,
    fullJustify,
    letterSpacing,
    chineseTypography = false,
    titleScale,
    titleWeight,
    fontFamily,
    customFontData = null,
    backgroundImageData = null,
    palette,
    mode,
    clickActions = READER_CLICK_ACTION_DEFAULT,
    doubleTapAction = READER_DOUBLE_TAP_ACTION_DEFAULT,
    longPressAction = READER_LONG_PRESS_ACTION_DEFAULT,
    animationDuration = PAGE_ANIMATION_DURATION_DEFAULT,
    swipeDistanceRatio = SWIPE_DISTANCE_RATIO_DEFAULT,
    swipeVelocityThreshold = SWIPE_VELOCITY_DEFAULT,
    ttsColor = '#B45309',
    onLayoutInfo,
    onBoundary,
    onScrollInfo,
    onSearchResult,
    onSelectionChange,
    onAutoScrollStop,
    onUserTurn,
    onToggleChrome,
    onOpenReview,
    onOpenImage,
    onTapAction,
    onReady,
    tagMarks = [],
    reviewCounts = null,
    reviewParaData = null,
  }: WebReaderViewProps,
  ref,
) {
  const webRef = useRef<ComponentRef<typeof WebView>>(null);
  const readyRef = useRef(false);
  const sentContentRef = useRef<string | null>(null);

  const html = useMemo(
    () => buildBlocksHtml(title, blocks, { titleImgUrl, reviewImg, reviewCounts, reviewParaData }),
    [blocks, reviewCounts, reviewParaData, title, titleImgUrl, reviewImg],
  );
  const textLength = useMemo(() => measureBlocksTextLength(blocks), [blocks]);
  // 分页内部切换翻页动画不需要重新注入正文，只有分页/滚动切换才算换布局
  const layoutMode = mode === 'scroll' ? 'scroll' : 'paged';
  const contentKey = `${chapterKey}|${String(startPage)}|${startRatio.toFixed(3)}|${layoutMode}`;

  const style = useMemo<ReaderWebStyle>(
    () => ({
      background: palette.background,
      text: palette.text,
      mutedText: palette.mutedText,
      shadow: palette.shadow,
      fontFamily,
      fontSize,
      lineHeight: Math.ceil(fontSize * lineHeight),
      paddingHorizontal,
      paragraphSpacing,
      firstLineIndent,
      fullJustify,
      letterSpacing,
      chineseTypography,
      titleScale,
      titleWeight,
      ttsText: ttsColor,
      mode,
    }),
    [
      fontFamily,
      fontSize,
      lineHeight,
      paddingHorizontal,
      palette.background,
      palette.mutedText,
      palette.shadow,
      palette.text,
      paragraphSpacing,
      firstLineIndent,
      fullJustify,
      letterSpacing,
      chineseTypography,
      titleScale,
      titleWeight,
      ttsColor,
      mode,
    ],
  );

  const contentRef = useRef({
    html,
    textLength,
    startPage,
    startRatio,
    key: contentKey,
    mode,
    layout: layoutMode,
  });
  const styleRef = useRef(style);
  const sentLayoutRef = useRef<string | null>(null);
  /** 已注入正文 HTML，替换规则变化后正文内容不同也要重新注入 */
  const sentHtmlRef = useRef<string | null>(null);
  /** Web 端当前页与滚动比例，仅内容更新（如替换规则变化）时用来保留位置 */
  const livePositionRef = useRef<{ page: number; ratio: number }>({ page: 0, ratio: 0 });

  useEffect(() => {
    contentRef.current = {
      html,
      textLength,
      startPage,
      startRatio,
      key: contentKey,
      mode,
      layout: layoutMode,
    };
    styleRef.current = style;
  }, [contentKey, html, layoutMode, mode, startPage, startRatio, style, textLength]);

  const inject = useCallback((script: string) => {
    webRef.current?.injectJavaScript(script);
  }, []);

  // 导入字体只在变化或重新注入正文后下发，避免把大段 base64 反复送进 Web
  const customFontRef = useRef<string | null>(customFontData);

  const sendCustomFont = useCallback(() => {
    if (!readyRef.current) {
      return;
    }

    inject(`window.__reader.setCustomFont(${toScriptArgument(customFontRef.current)}); true;`);
  }, [inject]);

  useEffect(() => {
    customFontRef.current = customFontData;
  }, [customFontData]);

  useEffect(() => {
    if (!readyRef.current) {
      return;
    }

    sendCustomFont();
  }, [customFontData, sendCustomFont]);

  // 背景图只在变化或 WebView 重启时下发，避免把大段 base64 反复送进 Web
  const backgroundImageRef = useRef<string | null>(backgroundImageData);

  const sendBackgroundImage = useCallback(() => {
    if (!readyRef.current) {
      return;
    }

    inject(
      `window.__reader.setBackgroundImage(${toScriptArgument(backgroundImageRef.current)}); true;`,
    );
  }, [inject]);

  useEffect(() => {
    backgroundImageRef.current = backgroundImageData;
  }, [backgroundImageData]);

  useEffect(() => {
    sendBackgroundImage();
  }, [backgroundImageData, sendBackgroundImage]);

  // 点击区域动作由 Web 端按落点换算九宫格下标，配置变化时重新下发
  const clickActionsRef = useRef<readonly ReaderClickAction[]>(clickActions);

  const sendClickActions = useCallback(() => {
    if (!readyRef.current) {
      return;
    }

    inject(`window.__reader.setClickActions(${toScriptArgument(clickActionsRef.current)}); true;`);
  }, [inject]);

  useEffect(() => {
    clickActionsRef.current = clickActions;
  }, [clickActions]);

  useEffect(() => {
    sendClickActions();
  }, [clickActions, sendClickActions]);

  // 双击与长按动作配置变化时重新下发
  const gestureActionsRef = useRef({ doubleTapAction, longPressAction });

  const sendGestureActions = useCallback(() => {
    if (!readyRef.current) {
      return;
    }

    inject(
      `window.__reader.setGestureActions(${toScriptArgument(gestureActionsRef.current)}); true;`,
    );
  }, [inject]);

  useEffect(() => {
    gestureActionsRef.current = { doubleTapAction, longPressAction };
  }, [doubleTapAction, longPressAction]);

  useEffect(() => {
    sendGestureActions();
  }, [doubleTapAction, longPressAction, sendGestureActions]);

  // 翻页动画时长：0 表示无动画，设置变化时立即下发
  const animationDurationRef = useRef(animationDuration);

  const sendAnimationDuration = useCallback(() => {
    if (!readyRef.current) {
      return;
    }

    inject(
      `window.__reader.setAnimationDuration(${Math.max(0, Math.round(animationDurationRef.current))}); true;`,
    );
  }, [inject]);

  useEffect(() => {
    animationDurationRef.current = animationDuration;
  }, [animationDuration]);

  useEffect(() => {
    sendAnimationDuration();
  }, [animationDuration, sendAnimationDuration]);

  // 横向滑动手势阈值：位移比例与速度阈值，设置变化时重新下发
  const gestureThresholdsRef = useRef({
    distanceRatio: swipeDistanceRatio,
    velocity: swipeVelocityThreshold,
  });

  const sendGestureThresholds = useCallback(() => {
    if (!readyRef.current) {
      return;
    }

    inject(
      `window.__reader.setGestureThresholds(${toScriptArgument(gestureThresholdsRef.current)}); true;`,
    );
  }, [inject]);

  useEffect(() => {
    gestureThresholdsRef.current = {
      distanceRatio: swipeDistanceRatio,
      velocity: swipeVelocityThreshold,
    };
  }, [swipeDistanceRatio, swipeVelocityThreshold]);

  useEffect(() => {
    sendGestureThresholds();
  }, [sendGestureThresholds, swipeDistanceRatio, swipeVelocityThreshold]);

  // 划线在 Web 端随正文重建而清空，这里保留一份最近下发的数据用于重发
  const highlightsRef = useRef<ReaderHighlightMark[]>([]);

  const sendHighlights = useCallback(() => {
    if (!readyRef.current) {
      return;
    }

    inject(`window.__reader.setHighlights(${toScriptArgument(highlightsRef.current)}); true;`);
  }, [inject]);

  // 正文标签高亮同样在正文重建后需要重发
  const tagMarksRef = useRef<ReaderTagMark[]>([]);

  const sendTagMarks = useCallback(() => {
    if (!readyRef.current) {
      return;
    }

    inject(`window.__reader.setTagHighlights(${toScriptArgument(tagMarksRef.current)}); true;`);
  }, [inject]);

  useEffect(() => {
    tagMarksRef.current = tagMarks.map((item) => ({
      block: item.block,
      start: item.start,
      end: item.end,
      color: item.color,
    }));
    sendTagMarks();
  }, [sendTagMarks, tagMarks]);

  useImperativeHandle(
    ref,
    () => ({
      goToChar: (charIndex: number) => {
        if (!readyRef.current) {
          return;
        }

        inject(`window.__reader.goToChar(${Math.max(0, Math.round(charIndex))}); true;`);
      },
      goToPage: (page: number) => {
        if (!readyRef.current) {
          return;
        }

        inject(`window.__reader.goToPage(${Math.max(0, Math.round(page))}); true;`);
      },
      goToRatio: (ratio: number) => {
        if (!readyRef.current) {
          return;
        }

        const value = Math.min(1, Math.max(0, ratio));
        inject(`window.__reader.goToRatio(${value}); true;`);
      },
      startAutoScroll: (screensPerSecond: number) => {
        if (!readyRef.current) {
          return;
        }

        const value = Math.min(1, Math.max(0.005, screensPerSecond));
        inject(`window.__reader.startAutoScroll(${value.toFixed(4)}); true;`);
      },
      stopAutoScroll: () => {
        if (!readyRef.current) {
          return;
        }

        inject('window.__reader.stopAutoScroll(); true;');
      },
      turnPage: (animation: 'cover' | 'none') => {
        if (!readyRef.current) {
          return;
        }

        inject(`window.__reader.turnPage(${toScriptArgument(animation)}); true;`);
      },
      flipPage: (direction: 1 | -1) => {
        if (!readyRef.current) {
          return;
        }

        inject(`window.__reader.flipPage(${direction < 0 ? -1 : 1}); true;`);
      },
      goToParagraph: (blockIndex: number, offset = 0) => {
        if (!readyRef.current) {
          return;
        }

        inject(
          `window.__reader.goToParagraph(${Math.max(0, Math.round(blockIndex))}, ${Math.max(0, Math.round(offset))}); true;`,
        );
      },
      highlightParagraph: (blockIndex: number) => {
        if (!readyRef.current) {
          return;
        }

        inject(`window.__reader.setTtsParagraph(${Math.max(0, Math.round(blockIndex))}); true;`);
      },
      clearTtsHighlight: () => {
        if (!readyRef.current) {
          return;
        }

        inject('window.__reader.setTtsParagraph(-1); true;');
      },
      search: (query: string) => {
        if (!readyRef.current) {
          return;
        }

        inject(`window.__reader.search(${toScriptArgument(query)}); true;`);
      },
      searchNext: (direction: 1 | -1) => {
        if (!readyRef.current) {
          return;
        }

        inject(`window.__reader.searchNext(${direction < 0 ? -1 : 1}); true;`);
      },
      searchTo: (index: number) => {
        if (!readyRef.current) {
          return;
        }

        inject(`window.__reader.searchTo(${Math.max(0, Math.round(index))}); true;`);
      },
      clearSearch: () => {
        if (!readyRef.current) {
          return;
        }

        inject('window.__reader.clearSearch(); true;');
      },
      setHighlights: (items: readonly ReaderHighlightMark[]) => {
        highlightsRef.current = items.map((item) => ({
          block: item.block,
          start: item.start,
          end: item.end,
          color: item.color,
          style: item.style,
          text: item.text,
        }));
        sendHighlights();
      },
      setTagHighlights: (items: readonly ReaderTagMark[]) => {
        tagMarksRef.current = items.map((item) => ({
          block: item.block,
          start: item.start,
          end: item.end,
          color: item.color,
        }));
        sendTagMarks();
      },
      clearSelection: () => {
        if (!readyRef.current) {
          return;
        }

        inject('window.__reader.clearSelection(); true;');
      },
    }),
    [inject, sendHighlights, sendTagMarks],
  );

  const sendContent = useCallback(
    (options?: { keepPosition?: boolean }) => {
      if (!readyRef.current) {
        return;
      }

      const current = contentRef.current;
      const layoutChanged =
        sentLayoutRef.current !== null && sentLayoutRef.current !== current.layout;
      const keepPosition = options?.keepPosition === true;
      const live = livePositionRef.current;
      // 同一章内正文内容变化（例如改了替换规则）时按 Web 端当前位置重注入，避免跳回章首；
      // 切章、切换布局仍使用传入的起始页与比例
      const startPage = keepPosition
        ? current.layout === 'scroll'
          ? 0
          : live.page
        : current.startPage;
      const ratio = keepPosition
        ? current.layout === 'scroll'
          ? live.ratio
          : 0
        : current.startRatio;

      inject(
        `window.__reader.setContent(${toScriptArgument({
          html: current.html,
          contentKey: current.key,
          textLength: current.textLength,
          startPage,
          ratio,
          // 内容更新（保留位置）时不做入场动画，避免原地闪一下
          animateIn: !keepPosition,
          style: styleRef.current,
          mode: current.mode,
          layoutChanged: layoutChanged,
        })}); true;`,
      );

      sentLayoutRef.current = current.layout;
      sentContentRef.current = current.key;
      sentHtmlRef.current = current.html;
    },
    [inject],
  );

  useEffect(() => {
    const sameKey = sentContentRef.current === contentKey;

    if (sameKey && sentHtmlRef.current === html) {
      return;
    }

    sendContent({ keepPosition: sameKey });
  }, [contentKey, html, sendContent]);

  // 样式与模式只在正文已注入后单独下发，避免重复排版
  useEffect(() => {
    if (!readyRef.current || sentContentRef.current === null) {
      return;
    }

    inject(`window.__reader.setStyle(${toScriptArgument(style)}); true;`);
  }, [inject, style]);

  useEffect(() => {
    if (!readyRef.current || sentContentRef.current === null) {
      return;
    }

    inject(`window.__reader.setMode(${toScriptArgument(mode)}); true;`);
  }, [inject, mode]);

  const handleMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let payload: Record<string, unknown>;

      try {
        payload = JSON.parse(event.nativeEvent.data) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = payload.type;

      if (type === 'boot') {
        readyRef.current = true;
        sendCustomFont();
        sendBackgroundImage();
        sendClickActions();
        sendGestureActions();
        sendAnimationDuration();
        sendGestureThresholds();
        sendContent();
        return;
      }

      if (type === 'ready') {
        // 正文注入会重建 DOM 并清空 Web 端状态，重新下发本章划线与标签高亮
        sendHighlights();
        sendTagMarks();
        sendCustomFont();
        onReady?.();
        return;
      }

      if (type === 'layout' || type === 'page') {
        const page = typeof payload.page === 'number' ? payload.page : 0;
        livePositionRef.current.page = Math.max(0, page);

        onLayoutInfo({
          total: typeof payload.total === 'number' ? payload.total : 1,
          page,
          startBlock: typeof payload.startBlock === 'number' ? payload.startBlock : -1,
          startOffset: typeof payload.startOffset === 'number' ? payload.startOffset : 0,
          user: payload.user === true,
          pageStarts: parsePageStarts(payload.pageStarts),
        });
        return;
      }

      if (type === 'boundary') {
        onBoundary(payload.direction === -1 ? -1 : 1);
        return;
      }

      if (type === 'scroll') {
        if (typeof payload.ratio === 'number') {
          livePositionRef.current.ratio = Math.min(1, Math.max(0, payload.ratio));
        }

        onScrollInfo?.({
          ratio: typeof payload.ratio === 'number' ? payload.ratio : 0,
          startBlock: typeof payload.startBlock === 'number' ? payload.startBlock : -1,
          atTop: payload.atTop === true,
          atBottom: payload.atBottom === true,
        });
        return;
      }

      if (type === 'search') {
        const items: ReaderSearchMatch[] = Array.isArray(payload.items)
          ? payload.items.map((item) => {
              const record = (item ?? {}) as Record<string, unknown>;

              return {
                block: typeof record.block === 'number' ? record.block : -1,
                offset: typeof record.offset === 'number' ? record.offset : 0,
                excerpt: typeof record.excerpt === 'string' ? record.excerpt : '',
              };
            })
          : [];

        onSearchResult?.({
          query: typeof payload.query === 'string' ? payload.query : '',
          total: typeof payload.total === 'number' ? payload.total : 0,
          index: typeof payload.index === 'number' ? payload.index : -1,
          block: typeof payload.block === 'number' ? payload.block : -1,
          offset: typeof payload.offset === 'number' ? payload.offset : 0,
          items,
        });
        return;
      }

      if (type === 'selection') {
        if (payload.active === true) {
          const parts: ReaderSelectionPart[] = Array.isArray(payload.parts)
            ? payload.parts.map((item) => {
                const record = (item ?? {}) as Record<string, unknown>;

                return {
                  block: typeof record.block === 'number' ? record.block : -1,
                  start: typeof record.start === 'number' ? record.start : 0,
                  end: typeof record.end === 'number' ? record.end : 0,
                  text: typeof record.text === 'string' ? record.text : '',
                };
              })
            : [];

          onSelectionChange?.({
            startBlock: typeof payload.startBlock === 'number' ? payload.startBlock : -1,
            startOffset: typeof payload.startOffset === 'number' ? payload.startOffset : 0,
            endBlock: typeof payload.endBlock === 'number' ? payload.endBlock : -1,
            endOffset: typeof payload.endOffset === 'number' ? payload.endOffset : 0,
            text: typeof payload.text === 'string' ? payload.text : '',
            parts,
          });
        } else {
          onSelectionChange?.(null);
        }
        return;
      }

      if (type === 'autoScrollStop') {
        onAutoScrollStop?.();
        return;
      }

      if (type === 'userTurn') {
        onUserTurn?.({
          startBlock: typeof payload.startBlock === 'number' ? payload.startBlock : -1,
          startOffset: typeof payload.startOffset === 'number' ? payload.startOffset : 0,
        });
        return;
      }

      if (type === 'chrome') {
        onToggleChrome();
        return;
      }

      if (type === 'tapAction' && isReaderClickAction(payload.action)) {
        onTapAction?.(payload.action);
        return;
      }

      if (type === 'review' && typeof payload.url === 'string') {
        const kind: ReaderReviewKind = payload.kind === 'chapter' ? 'chapter' : 'para';
        const paraIndex =
          typeof payload.paraIndex === 'number' && payload.paraIndex > 0 ? payload.paraIndex : null;
        const paraData =
          typeof payload.paraData === 'string' && payload.paraData.trim() ? payload.paraData : null;
        onOpenReview(payload.url, kind, { paraIndex, paraData });
        return;
      }

      if (type === 'image') {
        // 切章期间旧 WebView 消息不能执行新章节的图片动作。
        if (payload.contentKey !== contentKey) return;
        onOpenImage?.({
          titleIcon: payload.titleIcon === true,
          reviewIcon: payload.reviewIcon === true,
          src: typeof payload.src === 'string' ? payload.src : '',
          alt: typeof payload.alt === 'string' ? payload.alt : '',
          block: typeof payload.block === 'number' ? payload.block : -1,
        });
      }
    },
    [
      contentKey,
      onBoundary,
      onLayoutInfo,
      onOpenImage,
      onOpenReview,
      onReady,
      onScrollInfo,
      onSearchResult,
      onSelectionChange,
      onAutoScrollStop,
      onUserTurn,
      onToggleChrome,
      onTapAction,
      sendBackgroundImage,
      sendClickActions,
      sendGestureActions,
      sendAnimationDuration,
      sendGestureThresholds,
      sendContent,
      sendCustomFont,
      sendHighlights,
      sendTagMarks,
    ],
  );

  const source = useMemo(() => ({ html: READER_DOCUMENT, baseUrl: 'https://reader.local/' }), []);

  return (
    <View style={styles.container}>
      <WebView
        key={chapterTheme}
        incognito={Boolean(chapterTheme)}
        ref={webRef}
        source={source}
        originWhitelist={['*']}
        onMessage={handleMessage}
        scrollEnabled={mode === 'scroll'}
        bounces={false}
        overScrollMode="never"
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        javaScriptEnabled
        setSupportMultipleWindows={false}
        allowsLinkPreview={false}
        textZoom={100}
        mixedContentMode="never"
        style={{ backgroundColor: palette.background }}
        containerStyle={{ backgroundColor: palette.background }}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
