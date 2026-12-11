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

import type { ChapterBlock } from '@/features/reader/utils/formatChapter';
import type { ReaderPalette } from '@/theme/readerTheme';
import { buildBlocksHtml, measureBlocksTextLength } from '../web/buildBlocksHtml';
import { READER_DOCUMENT } from '../web/readerDocument';

export type WebPageTurnMode = 'slide' | 'cover' | 'simulation' | 'scroll';

export interface ReaderLayoutInfo {
  total: number;
  page: number;
  /** 页首段落的 block 下标，-1 表示本页没有正文 */
  startBlock: number;
  /** 页首字符在该段内的偏移，跨页段落由此从剩余内容开始读 */
  startOffset: number;
  /** 用户手动翻页（不是朗读/程序定位） */
  user: boolean;
}

export interface WebScrollInfo {
  /** 本章滚动比例，0~1 */
  ratio: number;
  /** 视口顶部所在段落的 block 下标，-1 表示没有正文 */
  startBlock: number;
  atTop: boolean;
  atBottom: boolean;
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
  mode: WebPageTurnMode;
}

export interface WebReaderHandle {
  goToChar: (charIndex: number) => void;
  goToPage: (page: number) => void;
  /** 跳到指定段落的指定字符位置 */
  goToParagraph: (blockIndex: number, offset?: number) => void;
  /** 高亮正在朗读的段落（block 下标） */
  highlightParagraph: (blockIndex: number) => void;
  /** 清除朗读高亮 */
  clearTtsHighlight: () => void;
}

interface WebReaderViewProps {
  /** 章节标识，变化时重新注入正文 */
  chapterKey: string;
  title: string;
  blocks: readonly ChapterBlock[];
  /** 打开章节时定位的页；'last' 表示末页 */
  startPage: number | 'last';
  /** 从滚动模式切换过来时按比例定位，0~1 */
  startRatio?: number;
  fontSize: number;
  lineHeight: number;
  paddingHorizontal: number;
  paragraphSpacing: number;
  fontFamily: string;
  palette: ReaderPalette;
  mode: WebPageTurnMode;
  onLayoutInfo: (info: ReaderLayoutInfo) => void;
  onBoundary: (direction: 1 | -1) => void;
  /** 滚动模式下的进度与视口位置 */
  onScrollInfo?: (info: WebScrollInfo) => void;
  onToggleChrome: () => void;
  onOpenReview: (url: string) => void;
  onReady?: () => void;
}

function toScriptArgument(value: unknown): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export const WebReaderView = forwardRef<WebReaderHandle, WebReaderViewProps>(function WebReaderView(
  {
    chapterKey,
    title,
    blocks,
    startPage,
    startRatio = 0,
    fontSize,
    lineHeight,
    paddingHorizontal,
    paragraphSpacing,
    fontFamily,
    palette,
    mode,
    onLayoutInfo,
    onBoundary,
    onScrollInfo,
    onToggleChrome,
    onOpenReview,
    onReady,
  }: WebReaderViewProps,
  ref,
) {
  const webRef = useRef<ComponentRef<typeof WebView>>(null);
  const readyRef = useRef(false);
  const sentContentRef = useRef<string | null>(null);

  const html = useMemo(() => buildBlocksHtml(title, blocks), [blocks, title]);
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
    }),
    [inject],
  );

  const sendContent = useCallback(() => {
    if (!readyRef.current) {
      return;
    }

    const current = contentRef.current;
    const layoutChanged = sentLayoutRef.current !== null && sentLayoutRef.current !== current.layout;

    inject(
      `window.__reader.setContent(${toScriptArgument({
        html: current.html,
        textLength: current.textLength,
        startPage: current.startPage,
        ratio: current.startRatio,
        animateIn: true,
        style: styleRef.current,
        mode: current.mode,
        layoutChanged: layoutChanged,
      })}); true;`,
    );

    sentLayoutRef.current = current.layout;
    sentContentRef.current = current.key;
  }, [inject]);

  useEffect(() => {
    if (sentContentRef.current === contentKey) {
      return;
    }

    sendContent();
  }, [contentKey, sendContent]);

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
        sendContent();
        return;
      }

      if (type === 'ready') {
        onReady?.();
        return;
      }

      if (type === 'layout' || type === 'page') {
        onLayoutInfo({
          total: typeof payload.total === 'number' ? payload.total : 1,
          page: typeof payload.page === 'number' ? payload.page : 0,
          startBlock: typeof payload.startBlock === 'number' ? payload.startBlock : -1,
          startOffset: typeof payload.startOffset === 'number' ? payload.startOffset : 0,
          user: payload.user === true,
        });
        return;
      }

      if (type === 'boundary') {
        onBoundary(payload.direction === -1 ? -1 : 1);
        return;
      }

      if (type === 'scroll') {
        onScrollInfo?.({
          ratio: typeof payload.ratio === 'number' ? payload.ratio : 0,
          startBlock: typeof payload.startBlock === 'number' ? payload.startBlock : -1,
          atTop: payload.atTop === true,
          atBottom: payload.atBottom === true,
        });
        return;
      }

      if (type === 'chrome') {
        onToggleChrome();
        return;
      }

      if (type === 'review' && typeof payload.url === 'string') {
        onOpenReview(payload.url);
      }
    },
    [onBoundary, onLayoutInfo, onOpenReview, onReady, onScrollInfo, onToggleChrome, sendContent],
  );

  const source = useMemo(
    () => ({ html: READER_DOCUMENT, baseUrl: 'https://reader.local/' }),
    [],
  );

  return (
    <View style={styles.container}>
      <WebView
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
