import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import {
  Bookmark as BookmarkIcon,
  ChevronLeft,
  ChevronRight,
  Download,
  Headphones,
  List,
  RotateCcw,
  Star,
  Trash,
  Type,
  X,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { ReviewSheet } from '@/components/ui/ReviewSheet';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { Bookmark } from '@/domain';
import { ReaderBubble } from '@/features/reader/components/ReaderBubble';
import { ReaderPageStatus } from '@/features/reader/components/ReaderPageStatus';
import { ReaderSettingsPanel } from '@/features/reader/components/ReaderSettingsPanel';
import { TtsBar } from '@/features/reader/components/TtsBar';
import {
  WebReaderView,
  type ReaderLayoutInfo,
  type WebPageTurnMode,
  type WebReaderHandle,
} from '@/features/reader/components/WebReaderView';
import { useReaderTts, type ReaderTtsParagraph } from '@/features/reader/tts/useReaderTts';
import { formatChapterContent, splitParagraphIndent } from '@/features/reader/utils/formatChapter';
import { addChapterBookmark, loadBookmarks, removeBookmark } from '@/services/bookmarks';
import { setBookFavorite } from '@/services/bookshelf';
import { clearOnlineBookContent, cacheOnlineBookContent, refreshOnlineCatalog } from '@/services/onlineBook';
import {
  loadChapterContent,
  loadReaderSession,
  saveReadingProgress,
  type ReaderSession,
} from '@/services/reader';
import { useReaderSettingsStore } from '@/stores/readerSettingsStore';
import { getReaderFontFamily, getReaderPalette, useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';
import { formatPercent, formatRelativeTime } from '@/utils/format';

const CATALOG_ROW_HEIGHT = 62;
const CATALOG_VOLUME_ROW_HEIGHT = 40;

/** 目录里的一行：分卷标题或章节 */
interface CatalogListItem {
  key: string;
  kind: 'volume' | 'chapter';
  title: string;
  /** 章节副标题：序号、更新时间 */
  subtitle: string | null;
  chapterIndex: number | null;
  /** 正文已缓存，右侧显示下载图标 */
  cached: boolean;
}
/** 正文与安全区的固定间距；工具栏是浮层，不参与布局 */
const PAGE_EDGE_GAP = 4;
/** 朗读中段落的底色，浅色与深色阅读主题下都能分辨 */
const TTS_HIGHLIGHT = 'rgba(255, 196, 0, 0.28)';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export default function ReaderScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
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
  const readerTheme = useReaderSettingsStore((state) => state.theme);
  const fontFamily = useReaderSettingsStore((state) => state.fontFamily);
  const speechRate = useReaderSettingsStore((state) => state.speechRate);
  const setSpeechRate = useReaderSettingsStore((state) => state.setSpeechRate);
  const autoCacheEnabled = useReaderSettingsStore((state) => state.autoCacheEnabled);
  const autoCacheCount = useReaderSettingsStore((state) => state.autoCacheCount);

  const palette = getReaderPalette(readerTheme);
  const fontFamilyValue = getReaderFontFamily(fontFamily);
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
  const [reviewUrl, setReviewUrl] = useState<string | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogTab, setCatalogTab] = useState<'catalog' | 'bookmarks'>('catalog');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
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

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const webReaderRef = useRef<WebReaderHandle>(null);
  const sessionRef = useRef<ReaderSession | null>(null);
  const chapterIndexRef = useRef(0);
  const pageIndexRef = useRef(0);
  const scrollRatioRef = useRef(0);
  const scrollOffsetRef = useRef(0);
  /** 滚动模式下每个段落相对内容顶部的偏移，用于朗读定位 */
  const paragraphOffsetsRef = useRef<Record<number, number>>({});
  /** 段落容器相对滚动内容顶部的偏移（标题区域高度） */
  const paragraphBaseOffsetRef = useRef(0);
  const scrollPercentRef = useRef(0);
  const chapterLoadingRef = useRef(false);
  const chapterCacheRef = useRef(new Map<string, string | null>());
  /** 重新加载后待恢复的滚动比例，等新正文排版完成再滚动 */
  const pendingScrollRatioRef = useRef<number | null>(null);
  const scrollRestoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousModeRef = useRef(mode);
  const modeRef = useRef(mode);
  const catalogListRef = useRef<FlatList<CatalogListItem>>(null);
  /** 自动缓存已经尝试过的章节，避免失败章节被反复重试 */
  const autoCacheAttemptedRef = useRef<Set<string>>(new Set());
  /** 自动缓存同一时间只跑一个任务 */
  const autoCacheRunningRef = useRef(false);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  // 卸载时清掉恢复滚动的定时器，避免回调落到已经销毁的页面上
  useEffect(
    () => () => {
      if (scrollRestoreTimerRef.current !== null) {
        clearTimeout(scrollRestoreTimerRef.current);
        scrollRestoreTimerRef.current = null;
      }
    },
    [],
  );

  // 进入阅读页隐藏系统状态栏，离开时恢复。
  // 用 useFocusEffect 而不是 useEffect：栈切换或返回时页面可能重新获得焦点，
  // 每次聚焦都要重新压一次隐藏状态。
  useFocusEffect(
    useCallback(() => {
      RNStatusBar.setHidden(true, 'fade');

      return () => {
        RNStatusBar.setHidden(false, 'fade');
      };
    }, []),
  );

  useEffect(() => {
    if (!bookId) {
      return;
    }

    let active = true;

    loadReaderSession(bookId)
      .then((data) => {
        if (!active) {
          return;
        }

        const lastIndex = Math.max(data.chapters.length - 1, 0);
        const initialChapterIndex = Number.isFinite(requestedChapter)
          ? clamp(requestedChapter, 0, lastIndex)
          : data.initialChapterIndex;

        sessionRef.current = data;
        chapterIndexRef.current = initialChapterIndex;
        setWebStartPage(data.initialParagraphIndex ?? 0);
        setWebStartRatio(0);
        setSessionState({ bookId, data });
        setChapterIndex(initialChapterIndex);
      })
      .catch((loadError) => {
        if (!active) {
          return;
        }

        setSessionError({ bookId, message: getErrorMessage(loadError) });
      });

    return () => {
      active = false;
    };
  }, [bookId, requestedChapter, sessionToken]);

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

  useEffect(() => {
    pageIndexRef.current = pageIndex;
  }, [pageIndex]);

  useEffect(() => {
    const previous = previousModeRef.current;
    previousModeRef.current = mode;

    if (previous === mode) {
      return;
    }

    if (mode !== 'scroll' && previous === 'scroll') {
      setWebStartRatio(scrollRatioRef.current);
      setWebStartPage(0);
    }
  }, [mode]);

  const session = sessionState?.bookId === bookId ? sessionState.data : null;
  const sessionErrorMessage = sessionError?.bookId === bookId ? sessionError.message : null;
  const loadErrorMessage = bookId ? sessionErrorMessage : '缺少书籍参数';
  const status: AsyncStatus =
    !bookId || sessionErrorMessage ? 'error' : session ? 'success' : 'loading';

  const currentChapter = session?.chapters[chapterIndex] ?? null;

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

  const chapterTitles = useMemo(() => {
    const map = new Map<string, string>();

    session?.chapters.forEach((chapter) => map.set(chapter.id, chapter.title));

    return map;
  }, [session]);

  useEffect(() => {
    if (!currentChapter || !session?.book) {
      return;
    }

    // 预加载已经写入同一章的正文时不再重复请求
    if (chapterContent?.chapterId === currentChapter.id && chapterContent.text !== null) {
      return;
    }

    const book = session.book;
    let active = true;
    scrollRef.current?.scrollTo({ y: 0, animated: false });

    loadChapterContent({ book, chapter: currentChapter })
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
  }, [chapterContent, currentChapter, contentToken, session]);


  // 当前章正文就绪后空闲预取前后各一章，翻到边界时直接命中缓存
  useEffect(() => {
    if (!currentChapter || !session || !chapterContent?.text) {
      return;
    }

    const book = session.book;
    const index = chapterIndexRef.current;
    const timer = setTimeout(() => {
      [index - 1, index + 1].forEach((neighbor) => {
        const chapter = session.chapters[neighbor];

        if (!chapter || chapterCacheRef.current.has(chapter.id)) {
          return;
        }

        void loadChapterContent({ book, chapter })
          .then((text) => {
            chapterCacheRef.current.set(chapter.id, text);
          })
          .catch(() => undefined);
      });
    }, 900);

    return () => clearTimeout(timer);
  }, [chapterContent, currentChapter, session]);

  const contentText = chapterContent?.text ?? null;
  const contentError = chapterContent?.text === null ? (chapterContent?.error ?? null) : null;

  // 离开阅读页时保存当前章节与页码，返回书架后即可看到进度
  useEffect(() => {
    return () => {
      const current = sessionRef.current;
      const chapter = current?.chapters[chapterIndexRef.current];

      if (!current || !chapter) {
        return;
      }

      void saveReadingProgress({
        bookId: current.book.id,
        chapterId: chapter.id,
        chapterIndex: chapterIndexRef.current,
        totalChapters: current.chapters.length,
        paragraphIndex: modeRef.current === 'scroll' ? 0 : pageIndexRef.current,
      }).catch(() => undefined);
    };
  }, []);

  const formatted = useMemo(
    () =>
      currentChapter && contentText !== null
        ? formatChapterContent(currentChapter.title, contentText)
        : null,
    [currentChapter, contentText],
  );

  const pageTurnMode: WebPageTurnMode =
    mode === 'cover' ? 'cover' : mode === 'simulation' ? 'simulation' : 'slide';

  const ttsParagraphs = useMemo<ReaderTtsParagraph[]>(() => {
    if (!formatted) {
      return [];
    }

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
  }, [formatted]);

  const handleTtsParagraph = useCallback(
    (paragraph: ReaderTtsParagraph) => {
      if (!isPaged) {
        return;
      }

      if (typeof paragraph.blockIndex === 'number') {
        webReaderRef.current?.highlightParagraph(paragraph.blockIndex);
        webReaderRef.current?.goToParagraph(paragraph.blockIndex, paragraph.startOffset ?? 0);
      }
    },
    [isPaged],
  );

  /** 从页首段落（含段内偏移）开始，拼出本次朗读的队列 */
  const buildSpeechQueue = useCallback(
    (blockIndex: number, offset: number) => {
      const target = ttsParagraphs.findIndex(
        (paragraph) => paragraph.blockIndex === blockIndex,
      );

      if (target < 0) {
        return null;
      }

      const paragraph = ttsParagraphs[target];
      const startOffset = clamp(offset, 0, paragraph.text.length);
      const rest = paragraph.text.slice(startOffset);

      if (rest.length === 0) {
        return ttsParagraphs.slice(target + 1);
      }

      return [
        { ...paragraph, text: rest, startOffset },
        ...ttsParagraphs.slice(target + 1),
      ];
    },
    [ttsParagraphs],
  );

  const tts = useReaderTts(speechRate, {
    onParagraph: handleTtsParagraph,
    onError: (message) => {
      Alert.alert('朗读不可用', message);
    },
  });
  const {
    start: startSpeech,
    stop: stopSpeech,
    pause: pauseSpeech,
    resume: resumeSpeech,
    next: nextSpeech,
    previous: previousSpeech,
    restart: restartSpeech,
  } = tts;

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

  const activeTtsBlockIndex =
    tts.active && typeof ttsParagraphs[tts.index]?.blockIndex === 'number'
      ? (ttsParagraphs[tts.index]?.blockIndex as number)
      : -1;

  // 停止朗读后清掉 Web 正文里的高亮
  useEffect(() => {
    if (!isPaged || tts.active) {
      return;
    }

    webReaderRef.current?.clearTtsHighlight();
  }, [isPaged, tts.active]);

  // 滚动模式：朗读段落切换时把该段滚到可视区域
  useEffect(() => {
    if (isPaged || !tts.active) {
      return;
    }

    const blockIndex = ttsParagraphs[tts.index]?.blockIndex;

    if (typeof blockIndex !== 'number') {
      return;
    }

    const offset = paragraphOffsetsRef.current[blockIndex];

    if (typeof offset !== 'number') {
      return;
    }

    scrollRef.current?.scrollTo({
      y: Math.max(0, paragraphBaseOffsetRef.current + offset - 72),
      animated: true,
    });
  }, [isPaged, tts.active, tts.index, ttsParagraphs]);

  // 换章或重新排版后旧的段落位置失效
  useEffect(() => {
    paragraphOffsetsRef.current = {};
    paragraphBaseOffsetRef.current = 0;
    scrollOffsetRef.current = 0;
  }, [formatted]);

  const goToChapter = useCallback(
    async (index: number, targetPage?: number | 'last') => {
      const current = sessionRef.current;

      if (!current || current.chapters.length === 0) {
        return;
      }

      const next = clamp(index, 0, current.chapters.length - 1);
      const chapter = current.chapters[next];

      setCatalogOpen(false);

      if (next === chapterIndexRef.current) {
        if (typeof targetPage === 'number') {
          webReaderRef.current?.goToPage(targetPage);
        }
        return;
      }

      if (!chapter) {
        return;
      }

      // 预加载期间重复触发（连续滑动、连点目录）直接忽略
      if (chapterLoadingRef.current) {
        return;
      }

      chapterLoadingRef.current = true;
      stopSpeech();

      // 先在旧章节仍显示时取回新章节正文，正文与章节序号一起更新，
      // 避免切章时先卸载正文再重新排版造成的闪屏
      let text: string | null = null;
      let error: string | null = null;

      try {
        const cached = chapterCacheRef.current.get(chapter.id);
        text =
          cached === undefined
            ? await loadChapterContent({ book: current.book, chapter })
            : cached;
        chapterCacheRef.current.set(chapter.id, text);
        error = text === null ? '本章正文尚未缓存' : null;
      } catch (loadError) {
        error = getErrorMessage(loadError);
      } finally {
        chapterLoadingRef.current = false;
      }

      setChapterContent({ chapterId: chapter.id, text, error });
      setWebStartPage(targetPage ?? 0);
      setWebStartRatio(0);
      scrollPercentRef.current = 0;
      setScrollPercent(0);
      chapterIndexRef.current = next;
      setChapterIndex(next);

      void saveReadingProgress({
        bookId: current.book.id,
        chapterId: chapter.id,
        chapterIndex: next,
        totalChapters: current.chapters.length,
        paragraphIndex: 0,
      }).catch(() => undefined);
    },
    [
      stopSpeech,
      setCatalogOpen,
      setChapterContent,
      setChapterIndex,
      setWebStartPage,
      setWebStartRatio,
      setScrollPercent,
    ],
  );

  /** 滚动模式：到底后继续上拉切下一章，到顶后继续下拉切上一章 */
  const handleScrollEndDrag = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement, velocity } = event.nativeEvent;
      const max = contentSize.height - layoutMeasurement.height;
      const current = sessionRef.current;
      const index = chapterIndexRef.current;

      if (!current || max <= 0) {
        return;
      }

      const atBottom = contentOffset.y >= max - 2;
      const atTop = contentOffset.y <= 2;
      const velocityY = velocity?.y ?? 0;

      if (atBottom && velocityY > 0.15 && index < current.chapters.length - 1) {
        void goToChapter(index + 1, 0);
        return;
      }

      if (atTop && velocityY < -0.15 && index > 0) {
        void goToChapter(index - 1, 0);
      }
    },
    [goToChapter],
  );
  const handleWebLayout = useCallback(
    (info: ReaderLayoutInfo) => {
      setWebLayout(info);
      setPageIndex(info.page);
      pageIndexRef.current = info.page;

      if (!info.user || !tts.active) {
        return;
      }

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
    [buildSpeechQueue, startSpeech, stopSpeech, tts.active],
  );

  const handleWebBoundary = useCallback(
    (direction: 1 | -1) => {
      const index = chapterIndexRef.current;
      const current = sessionRef.current;

      if (direction === 1) {
        if (current && index < current.chapters.length - 1) {
          void goToChapter(index + 1, 0);
        }
        return;
      }

      if (index > 0) {
        void goToChapter(index - 1, 'last');
      }
    },
    [goToChapter],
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
  const refreshChapter = useCallback(async () => {
    const current = sessionRef.current;
    const chapter = current?.chapters[chapterIndexRef.current];

    if (!current || !chapter || chapterLoadingRef.current) {
      return;
    }

    const restorePage = pageIndexRef.current;
    const restoreRatio = scrollRatioRef.current;

    chapterLoadingRef.current = true;
    setRefreshing(true);
    stopSpeech();

    try {
      const text = await loadChapterContent({ book: current.book, chapter, forceRefresh: true });

      if (text === null) {
        Alert.alert('重新加载失败', '书源没有返回本章正文');
        return;
      }

      chapterCacheRef.current.set(chapter.id, text);

      if (isPaged) {
        setWebStartPage(restorePage);
        setWebStartRatio(0);
      } else {
        setWebStartPage(0);
        setWebStartRatio(0);
        pendingScrollRatioRef.current = restoreRatio;

        if (scrollRestoreTimerRef.current !== null) {
          clearTimeout(scrollRestoreTimerRef.current);
        }

        // 新正文高度恰好没变时不会触发尺寸回调，超时后清掉待恢复位置
        scrollRestoreTimerRef.current = setTimeout(() => {
          pendingScrollRatioRef.current = null;
          scrollRestoreTimerRef.current = null;
        }, 1500);
      }

      setChapterContent({ chapterId: chapter.id, text, error: null });
      // 令牌变化会让 WebView 重新注入正文，旧排版状态随之失效
      setContentToken((token) => token + 1);
    } catch (error) {
      Alert.alert('重新加载失败', getErrorMessage(error));
    } finally {
      chapterLoadingRef.current = false;
      setRefreshing(false);
    }
  }, [isPaged, stopSpeech]);

  /** 从数据库重新读取会话，刷新目录里的缓存状态 */
  const refreshSessionFromDatabase = useCallback(async () => {
    if (!bookId) {
      return;
    }

    const data = await loadReaderSession(bookId);

    sessionRef.current = data;
    setSessionState({ bookId, data });
  }, [bookId]);

  /** 重新抓取书源目录，回填分卷与更新时间 */
  const handleRefreshCatalog = useCallback(async () => {
    if (!bookId || catalogBusy || cacheBusy) {
      return;
    }

    setCatalogBusy(true);

    try {
      const result = await refreshOnlineCatalog(bookId);
      const data = await loadReaderSession(bookId);
      const currentId = sessionRef.current?.chapters[chapterIndexRef.current]?.id ?? null;

      sessionRef.current = data;
      setSessionState({ bookId, data });

      const nextIndex = currentId
        ? data.chapters.findIndex((chapter) => chapter.id === currentId)
        : -1;

      if (nextIndex >= 0 && nextIndex !== chapterIndexRef.current) {
        chapterIndexRef.current = nextIndex;
        setChapterIndex(nextIndex);
      }

      Alert.alert(
        '目录已更新',
        `回填 ${result.updatedCount} 章的分卷与更新时间，新增 ${result.addedCount} 章。`,
      );
    } catch (error) {
      Alert.alert('重新抓取目录失败', getErrorMessage(error));
    } finally {
      setCatalogBusy(false);
    }
  }, [bookId, cacheBusy, catalogBusy]);

  /** 清除本书全部正文缓存，下次阅读时重新下载 */
  const handleClearContentCache = useCallback(async () => {
    if (!bookId || catalogBusy || cacheBusy) {
      return;
    }

    setCatalogBusy(true);

    try {
      const result = await clearOnlineBookContent(bookId);

      chapterCacheRef.current.clear();
      await refreshSessionFromDatabase();

      Alert.alert(
        '缓存已清除',
        `共清除 ${result.removedCount} 章正文缓存，下次阅读时重新下载。`,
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

  const toggleChrome = useCallback(() => {
    setChromeVisible((visible) => !visible);
  }, []);

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const max = contentSize.height - layoutMeasurement.height;
    const ratio = max > 0 ? clamp(contentOffset.y / max, 0, 1) : 0;

    scrollRatioRef.current = ratio;
    scrollOffsetRef.current = contentOffset.y;

    const percent = Math.min(100, Math.round((ratio * 100) / 5) * 5);

    if (percent !== scrollPercentRef.current) {
      scrollPercentRef.current = percent;
      setScrollPercent(percent);
    }
  }, []);

  /** 刷新后新正文排版完成时，把滚动位置恢复到刷新前的比例 */
  const handleContentSizeChange = useCallback((_width: number, height: number) => {
    if (scrollRestoreTimerRef.current !== null) {
      clearTimeout(scrollRestoreTimerRef.current);
      scrollRestoreTimerRef.current = null;
    }

    const ratio = pendingScrollRatioRef.current;

    if (ratio === null) {
      return;
    }

    pendingScrollRatioRef.current = null;
    scrollRef.current?.scrollTo({ y: ratio * height, animated: false });
  }, []);

  const startTts = useCallback(() => {
    if (ttsParagraphs.length === 0) {
      return;
    }

    setChromeVisible(true);

    if (isPaged) {
      const queue = buildSpeechQueue(webLayout.startBlock, webLayout.startOffset);

      if (queue && queue.length > 0) {
        void startSpeech(queue, 0);
        return;
      }
    }

    let fromIndex = 0;

    if (!isPaged) {
      // 滚动模式从视口顶部所在的段落开始
      const offsetY = scrollOffsetRef.current;

      ttsParagraphs.forEach((paragraph, index) => {
        if (typeof paragraph.blockIndex !== 'number') {
          return;
        }

        const paragraphOffset = paragraphOffsetsRef.current[paragraph.blockIndex];

        if (
          typeof paragraphOffset === 'number' &&
          paragraphBaseOffsetRef.current + paragraphOffset <= offsetY + 24
        ) {
          fromIndex = index;
        }
      });
    }

    void startSpeech(ttsParagraphs, fromIndex);
  }, [
    buildSpeechQueue,
    isPaged,
    startSpeech,
    ttsParagraphs,
    webLayout.startBlock,
    webLayout.startOffset,
  ]);

  const isOnlineBook = session?.book.format === 'online';

  const catalogItems = useMemo<CatalogListItem[]>(() => {
    const chapters = session?.chapters ?? [];
    const items: CatalogListItem[] = [];
    let currentVolume: string | null = null;

    chapters.forEach((chapter, index) => {
      if (chapter.volume && chapter.volume !== currentVolume) {
        currentVolume = chapter.volume;
        items.push({
          key: `volume-${index}`,
          kind: 'volume',
          title: chapter.volume,
          subtitle: null,
          chapterIndex: null,
          cached: false,
        });
      }

      const subtitleParts = [`第 ${index + 1} 章`];

      if (chapter.chapterUpdatedAt) {
        subtitleParts.push(chapter.chapterUpdatedAt);
      }

      items.push({
        key: chapter.id,
        kind: 'chapter',
        title: chapter.title,
        subtitle: subtitleParts.join(' · '),
        chapterIndex: index,
        cached: chapter.isCached,
      });
    });

    return items;
  }, [session]);

  const catalogLayout = useMemo(() => {
    let offset = 0;

    return catalogItems.map((item) => {
      const length = item.kind === 'volume' ? CATALOG_VOLUME_ROW_HEIGHT : CATALOG_ROW_HEIGHT;
      const entry = { length, offset };
      offset += length;
      return entry;
    });
  }, [catalogItems]);

  const catalogCurrentIndex = useMemo(() => {
    const target = Math.max(chapterIndex - 2, 0);
    const found = catalogItems.findIndex(
      (item) => item.kind === 'chapter' && item.chapterIndex === target,
    );

    return found >= 0 ? found : 0;
  }, [catalogItems, chapterIndex]);

  // initialScrollIndex 只在列表首次挂载时生效，每次打开目录都重新定位到当前章
  useEffect(() => {
    if (!catalogOpen || catalogItems.length === 0) {
      return;
    }

    const timer = setTimeout(() => {
      catalogListRef.current?.scrollToIndex({
        index: catalogCurrentIndex,
        animated: false,
        viewPosition: 0.25,
      });
    }, 60);

    return () => clearTimeout(timer);
  }, [catalogCurrentIndex, catalogItems.length, catalogOpen]);

  // 切换书籍时重置自动缓存的尝试记录
  useEffect(() => {
    autoCacheAttemptedRef.current.clear();
  }, [bookId]);

  // 正文就绪后自动缓存后续章节；同一时间只跑一个任务，切章时取消上一批
  useEffect(() => {
    if (!isOnlineBook || !autoCacheEnabled || cacheBusy) {
      return;
    }

    if (autoCacheRunningRef.current) {
      return;
    }

    if (!currentChapter || chapterContent?.chapterId !== currentChapter.id || !chapterContent.text) {
      return;
    }

    const targets = (session?.chapters ?? [])
      .slice(chapterIndex + 1, chapterIndex + 1 + autoCacheCount)
      .filter(
        (chapter) =>
          !chapter.isCached &&
          chapter.url &&
          !autoCacheAttemptedRef.current.has(chapter.id),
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
          // 任务结束后重新评估，避免切章后漏掉后续章节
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
    autoCacheTick,
    bookId,
    cacheBusy,
    chapterContent,
    chapterIndex,
    currentChapter,
    isOnlineBook,
    refreshSessionFromDatabase,
    session,
  ]);

  const totalChapters = session?.chapters.length ?? 0;
  const ratio = totalChapters > 0 ? (chapterIndex + 1) / totalChapters : 0;
  const isFirstChapter = chapterIndex <= 0;
  const isLastChapter = chapterIndex >= totalChapters - 1;
  const totalPages = webLayout.total;
  const pageLabel =
    isPaged && totalPages > 0
      ? ` · 第 ${Math.min(pageIndex + 1, totalPages)} / ${totalPages} 页`
      : '';
  const bookProgress =
    totalChapters > 0
      ? (chapterIndex + (totalPages > 0 ? (pageIndex + 1) / totalPages : 0)) / totalChapters
      : 0;
  const chapterLabel = `第 ${chapterIndex + 1} / ${totalChapters} 章`;
  const pagedBottom =
    totalPages > 0
      ? `第 ${pageIndex + 1} / ${totalPages} 页 · 全书 ${Math.round(bookProgress * 100)}%`
      : '正在排版';
  const scrollBookProgress =
    totalChapters > 0 ? (chapterIndex + scrollPercent / 100) / totalChapters : 0;
  const scrollBottom = `本章 ${scrollPercent}% · 全书 ${Math.round(scrollBookProgress * 100)}%`;

  if (status === 'error') {
    return (
      <View
        style={[
          styles.centered,
          { backgroundColor: palette.background, paddingHorizontal: theme.spacing.xxl },
        ]}
      >
        <StatusBar hidden />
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
        <StatusBar hidden />
        <ActivityIndicator color={palette.mutedText} />
        <AppText style={{ color: palette.mutedText, marginTop: theme.spacing.sm }}>
          正在打开书籍
        </AppText>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: palette.background }]}>
      <StatusBar hidden />

      {isPaged ? (
        <View
          style={[
            styles.pageHost,
            {
              top: insets.top + PAGE_EDGE_GAP,
              bottom: insets.bottom + PAGE_EDGE_GAP,
            },
          ]}
        >
          {formatted ? (
            <View style={styles.pagedBody}>
              <View style={{ paddingHorizontal: paddingHorizontal }}>
                <ReaderPageStatus
                  position="top"
                  chapterLabel={chapterLabel}
                  chapterTitle={currentChapter?.title ?? ''}
                  bottomLeft={pagedBottom}
                  palette={palette}
                />
              </View>

              <WebReaderView
                ref={webReaderRef}
                chapterKey={`${currentChapter?.id ?? ''}#${contentToken}`}
                title={formatted.title}
                blocks={formatted.blocks}
                startPage={webStartPage}
                startRatio={webStartRatio}
                fontSize={fontSize}
                lineHeight={lineHeight}
                paddingHorizontal={paddingHorizontal}
                paragraphSpacing={Math.round(fontSize * paragraphSpacing)}
                fontFamily={fontFamilyValue ?? 'sans-serif'}
                palette={palette}
                mode={pageTurnMode}
                onLayoutInfo={handleWebLayout}
                onBoundary={handleWebBoundary}
                onToggleChrome={toggleChrome}
                onOpenReview={setReviewUrl}
                onReady={() => {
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

              <View style={{ paddingHorizontal: paddingHorizontal }}>
                <ReaderPageStatus
                  position="bottom"
                  chapterLabel={chapterLabel}
                  chapterTitle={currentChapter?.title ?? ''}
                  bottomLeft={pagedBottom}
                  palette={palette}
                />
              </View>
            </View>
          ) : contentError ? (
            <View style={styles.centered}>
              <AppText style={{ color: palette.mutedText, textAlign: 'center' }}>
                {contentError}
              </AppText>
              <Pressable
                onPress={reloadContent}
                hitSlop={8}
                style={{ marginTop: theme.spacing.lg }}
              >
                <RotateCcw size={20} color={palette.mutedText} />
              </Pressable>
            </View>
          ) : (
            <View style={styles.centered}>
              <ActivityIndicator color={palette.mutedText} />
            </View>
          )}
        </View>
      ) : (
        <View
          style={[
            styles.scrollBody,
            {
              paddingTop: insets.top + PAGE_EDGE_GAP,
              paddingBottom: insets.bottom + PAGE_EDGE_GAP,
            },
          ]}
        >
          <View style={{ paddingHorizontal: paddingHorizontal }}>
            <ReaderPageStatus
              position="top"
              chapterLabel={chapterLabel}
              chapterTitle={currentChapter?.title ?? ''}
              bottomLeft={scrollBottom}
              palette={palette}
            />
          </View>

          <ScrollView
            ref={scrollRef}
            style={styles.scroll}
            contentContainerStyle={{ paddingHorizontal }}
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={64}
            onScroll={handleScroll}
            onScrollEndDrag={handleScrollEndDrag}
            onContentSizeChange={handleContentSizeChange}
          >
            <Pressable onPress={toggleChrome}>
            {formatted ? (
              <View>
                <AppText
                  style={{
                    color: palette.text,
                    fontSize: fontSize + 4,
                    lineHeight: (fontSize + 4) * lineHeight,
                    fontWeight: '600',
                    fontFamily: fontFamilyValue,
                  }}
                >
                  {formatted.title}
                </AppText>

                {formatted.blocks.some((block) => block.bubbles.length > 0) ? (
                  <View
                    style={{ marginTop: theme.spacing.lg }}
                    onLayout={(event) => {
                      paragraphBaseOffsetRef.current = event.nativeEvent.layout.y;
                    }}
                  >
                    {formatted.blocks.map((block, blockIndex) => {
                      const highlighted = activeTtsBlockIndex === blockIndex;
                      const { indent, body } = splitParagraphIndent(block.text);

                      return (
                        <View
                          key={`${blockIndex}-${block.bubbles.length}`}
                          onLayout={(event) => {
                            paragraphOffsetsRef.current[blockIndex] =
                              event.nativeEvent.layout.y;
                          }}
                          style={
                            blockIndex === 0 ? undefined : { marginTop: theme.spacing.xs }
                          }
                        >
                          <View
                            style={{
                              flexDirection: 'row',
                              flexWrap: 'wrap',
                              alignItems: 'flex-end',
                            }}
                          >
                            {block.text ? (
                              <AppText
                                style={{
                                  color: palette.text,
                                  fontSize,
                                  lineHeight: fontSize * lineHeight,
                                  fontFamily: fontFamilyValue,
                                  flexShrink: 1,
                                }}
                              >
                                {indent}
                                <Text
                                  style={
                                    highlighted
                                      ? {
                                          color: theme.colors.accent,
                                          backgroundColor: TTS_HIGHLIGHT,
                                          borderRadius: 3,
                                        }
                                      : undefined
                                  }
                                >
                                  {body}
                                </Text>
                              </AppText>
                            ) : null}

                            {block.bubbles.map((bubble, bubbleIndex) => (
                              <ReaderBubble
                                key={`${bubbleIndex}-${bubble.url}`}
                                bubble={bubble}
                                fontSize={fontSize}
                                lineHeight={fontSize * lineHeight}
                                palette={palette}
                                onOpen={setReviewUrl}
                              />
                            ))}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                ) : (
                  <View
                    style={{ marginTop: theme.spacing.lg }}
                    onLayout={(event) => {
                      paragraphBaseOffsetRef.current = event.nativeEvent.layout.y;
                    }}
                  >
                    {formatted.blocks.map((block, blockIndex) => {
                      const highlighted = activeTtsBlockIndex === blockIndex;
                      const { indent, body } = splitParagraphIndent(block.text);

                      return (
                        <View
                          key={`${blockIndex}`}
                          onLayout={(event) => {
                            paragraphOffsetsRef.current[blockIndex] =
                              event.nativeEvent.layout.y;
                          }}
                        >
                          <AppText
                            style={{
                              color: palette.text,
                              fontSize,
                              lineHeight: fontSize * lineHeight,
                              fontFamily: fontFamilyValue,
                              alignSelf: 'flex-start',
                              maxWidth: '100%',
                            }}
                          >
                            {indent}
                            <Text
                              style={
                                highlighted
                                  ? {
                                      color: theme.colors.accent,
                                      backgroundColor: TTS_HIGHLIGHT,
                                      borderRadius: 3,
                                    }
                                  : undefined
                              }
                            >
                              {body}
                            </Text>
                          </AppText>
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            ) : contentError ? (
              <View style={[styles.centered, { paddingVertical: theme.spacing.huge }]}>
                <AppText style={{ color: palette.mutedText, textAlign: 'center' }}>
                  {contentError}
                </AppText>
                <Pressable
                  onPress={reloadContent}
                  hitSlop={8}
                  style={{ marginTop: theme.spacing.lg }}
                >
                  <RotateCcw size={20} color={palette.mutedText} />
                </Pressable>
              </View>
            ) : (
              <View style={[styles.centered, { paddingVertical: theme.spacing.huge }]}>
                <ActivityIndicator color={palette.mutedText} />
              </View>
            )}
            </Pressable>
          </ScrollView>

          <View style={{ paddingHorizontal: paddingHorizontal }}>
            <ReaderPageStatus
              position="bottom"
              chapterLabel={chapterLabel}
              chapterTitle={currentChapter?.title ?? ''}
              bottomLeft={scrollBottom}
              palette={palette}
            />
          </View>
        </View>
      )}

      <ReviewSheet url={reviewUrl} onClose={() => setReviewUrl(null)} />

      {chromeVisible ? (
        <View
          style={[
            styles.topBar,
            {
              paddingTop: insets.top,
              backgroundColor: palette.toolbar,
              borderBottomColor: palette.separator,
            },
          ]}
        >
          <Pressable onPress={goBack} hitSlop={10} style={styles.iconButton}>
            <ChevronLeft size={24} color={palette.text} strokeWidth={2} />
          </Pressable>

          <View style={styles.topTitle}>
            <AppText
              numberOfLines={1}
              style={{ color: palette.text, fontSize: 15, fontWeight: '600' }}
            >
              {session?.book.title ?? '阅读'}
            </AppText>
            <AppText numberOfLines={1} style={{ color: palette.mutedText, fontSize: 11 }}>
              {currentChapter?.title ?? ''}
            </AppText>
          </View>

          <Pressable
            onPress={() => {
              void refreshChapter();
            }}
            disabled={refreshing}
            hitSlop={10}
            style={styles.iconButton}
            accessibilityRole="button"
            accessibilityLabel="重新加载本章"
          >
            {refreshing ? (
              <ActivityIndicator size="small" color={palette.mutedText} />
            ) : (
              <RotateCcw size={22} color={palette.text} strokeWidth={2} />
            )}
          </Pressable>

          <Pressable
            onPress={() => {
              void handleToggleFavorite();
            }}
            disabled={favoriteBusy || !session}
            hitSlop={10}
            style={styles.iconButton}
            accessibilityRole="button"
            accessibilityLabel={isFavorite ? '取消收藏本书' : '收藏本书'}
            accessibilityState={{ selected: isFavorite }}
          >
            <Star
              size={22}
              color={isFavorite ? theme.colors.accent : palette.text}
              fill={isFavorite ? theme.colors.accent : 'transparent'}
              strokeWidth={2}
            />
          </Pressable>

          <Pressable
            onPress={() => {
              void handleToggleBookmark();
            }}
            disabled={bookmarkBusy || !currentChapter}
            hitSlop={10}
            style={styles.iconButton}
            accessibilityRole="button"
            accessibilityLabel={currentBookmark ? '移除本章书签' : '为本章添加书签'}
            accessibilityState={{ selected: Boolean(currentBookmark) }}
          >
            <BookmarkIcon
              size={22}
              color={currentBookmark ? theme.colors.accent : palette.text}
              fill={currentBookmark ? theme.colors.accent : 'transparent'}
              strokeWidth={2}
            />
          </Pressable>
        </View>
      ) : null}

      {chromeVisible ? (
        <View
          style={[
            styles.bottomBar,
            {
              paddingBottom: insets.bottom + theme.spacing.sm,
              backgroundColor: palette.toolbar,
              borderTopColor: palette.separator,
            },
          ]}
        >
          <TtsBar
            palette={palette}
            accent={theme.colors.accent}
            visible={tts.active}
            paused={tts.paused}
            index={tts.index}
            total={tts.total}
            rate={speechRate}
            onToggle={() => {
              if (tts.paused) {
                resumeSpeech();
              } else {
                pauseSpeech();
              }
            }}
            onPrevious={previousSpeech}
            onNext={nextSpeech}
            onRateChange={setSpeechRate}
            onClose={stopSpeech}
          />

          {chromeVisible ? (
            <>
              <ProgressBar ratio={ratio} height={2} />

              <View style={styles.toolbarRow}>
                <Pressable
                  onPress={() => {
                    void goToChapter(chapterIndex - 1);
                  }}
                  disabled={isFirstChapter}
                  hitSlop={6}
                  style={styles.toolButton}
                  accessibilityRole="button"
                  accessibilityLabel="上一章"
                >
                  <ChevronLeft
                    size={20}
                    color={isFirstChapter ? palette.mutedText : palette.text}
                    strokeWidth={2}
                  />
                  <AppText
                    style={{
                      color: isFirstChapter ? palette.mutedText : palette.text,
                      fontSize: 12,
                    }}
                  >
                    上一章
                  </AppText>
                </Pressable>

                <Pressable
                  onPress={() => {
                    setCatalogTab('catalog');
                    setCatalogOpen(true);
                    void refreshSessionFromDatabase().catch(() => undefined);
                  }}
                  hitSlop={6}
                  style={styles.toolButton}
                  accessibilityRole="button"
                  accessibilityLabel="目录"
                >
                  <List size={19} color={palette.text} strokeWidth={2} />
                  <AppText style={{ color: palette.text, fontSize: 12 }}>目录</AppText>
                </Pressable>

                <Pressable
                  onPress={() => {
                    if (tts.active) {
                      stopSpeech();
                    } else {
                      startTts();
                    }
                  }}
                  hitSlop={6}
                  style={styles.toolButton}
                  accessibilityRole="button"
                  accessibilityLabel={tts.active ? '停止朗读' : '朗读本章'}
                  accessibilityState={{ selected: tts.active }}
                >
                  <Headphones
                    size={19}
                    color={tts.active ? theme.colors.accent : palette.text}
                    strokeWidth={2}
                  />
                  <AppText
                    style={{ color: tts.active ? theme.colors.accent : palette.text, fontSize: 12 }}
                  >
                    朗读
                  </AppText>
                </Pressable>

                <Pressable
                  onPress={() => {
                    setSettingsOpen(true);
                    void refreshSessionFromDatabase().catch(() => undefined);
                  }}
                  hitSlop={6}
                  style={styles.toolButton}
                  accessibilityRole="button"
                  accessibilityLabel="阅读设置"
                >
                  <Type size={19} color={palette.text} strokeWidth={2} />
                  <AppText style={{ color: palette.text, fontSize: 12 }}>排版</AppText>
                </Pressable>

                <Pressable
                  onPress={() => {
                    void goToChapter(chapterIndex + 1);
                  }}
                  disabled={isLastChapter}
                  hitSlop={6}
                  style={styles.toolButton}
                  accessibilityRole="button"
                  accessibilityLabel="下一章"
                >
                  <ChevronRight
                    size={20}
                    color={isLastChapter ? palette.mutedText : palette.text}
                    strokeWidth={2}
                  />
                  <AppText
                    style={{
                      color: isLastChapter ? palette.mutedText : palette.text,
                      fontSize: 12,
                    }}
                  >
                    下一章
                  </AppText>
                </Pressable>
              </View>

              <AppText style={{ color: palette.mutedText, fontSize: 11, textAlign: 'center' }}>
                第 {chapterIndex + 1} / {totalChapters} 章 · {formatPercent(ratio)}
                {pageLabel}
              </AppText>
            </>
          ) : null}
        </View>
      ) : null}

      <Modal
        visible={catalogOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setCatalogOpen(false)}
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
                {catalogTab === 'catalog' ? '目录' : '书签'}
              </AppText>
              <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 2 }}>
                {catalogTab === 'catalog' ? `共 ${totalChapters} 章` : `共 ${bookmarks.length} 条`}
              </AppText>
            </View>

            <Pressable
              onPress={() => setCatalogOpen(false)}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="关闭目录"
            >
              <X size={20} color={palette.text} strokeWidth={2} />
            </Pressable>
          </View>

          <View style={{ paddingHorizontal: theme.spacing.xl, paddingTop: theme.spacing.md }}>
            <SegmentedControl
              options={[
                { value: 'catalog', label: '目录' },
                { value: 'bookmarks', label: '书签' },
              ]}
              value={catalogTab}
              onChange={setCatalogTab}
            />
          </View>

          {isOnlineBook && catalogTab === 'catalog' ? (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'flex-end',
                gap: 16,
                paddingHorizontal: theme.spacing.xl,
                paddingTop: theme.spacing.sm,
              }}
            >
              {catalogBusy ? (
                <ActivityIndicator size="small" color={palette.mutedText} />
              ) : null}

              <Pressable
                onPress={() => {
                  void handleCacheAll();
                }}
                disabled={cacheBusy || catalogBusy}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="缓存剩余章节"
              >
                <AppText
                  style={{
                    color: cacheBusy || catalogBusy ? palette.mutedText : palette.text,
                    fontSize: 12,
                  }}
                >
                  {cacheBusy ? (cacheProgress ?? '缓存中') : '缓存剩余章节'}
                </AppText>
              </Pressable>

              <Pressable
                onPress={() => {
                  void handleRefreshCatalog();
                }}
                disabled={catalogBusy || cacheBusy}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="重新抓取目录"
              >
                <AppText
                  style={{
                    color: catalogBusy || cacheBusy ? palette.mutedText : palette.text,
                    fontSize: 12,
                  }}
                >
                  重抓目录
                </AppText>
              </Pressable>

              <Pressable
                onPress={() => {
                  void handleClearContentCache();
                }}
                disabled={catalogBusy || cacheBusy}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="清除正文缓存"
              >
                <AppText
                  style={{
                    color: catalogBusy || cacheBusy ? palette.mutedText : palette.text,
                    fontSize: 12,
                  }}
                >
                  清除正文缓存
                </AppText>
              </Pressable>
            </View>
          ) : null}

          {catalogTab === 'catalog' ? (
            <FlatList
              ref={catalogListRef}
              data={catalogItems}
              keyExtractor={(item) => item.key}
              getItemLayout={(_, index) => ({
                length: catalogLayout[index]?.length ?? CATALOG_ROW_HEIGHT,
                offset: catalogLayout[index]?.offset ?? CATALOG_ROW_HEIGHT * index,
                index,
              })}
              onScrollToIndexFailed={({ index }) => {
                catalogListRef.current?.scrollToOffset({
                  offset: catalogLayout[index]?.offset ?? 0,
                  animated: false,
                });
              }}
              contentContainerStyle={{
                marginHorizontal: theme.spacing.xl,
                marginTop: theme.spacing.md,
                marginBottom: insets.bottom + theme.spacing.md,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: palette.separator,
                borderRadius: theme.radius.md,
                overflow: 'hidden',
              }}
              renderItem={({ item, index }) => {
                if (item.kind === 'volume') {
                  return (
                    <View style={[styles.catalogVolumeRow, { backgroundColor: palette.separator }]}>
                      <AppText
                        numberOfLines={1}
                        style={{ color: palette.mutedText, fontSize: 12, fontWeight: '600' }}
                      >
                        {item.title}
                      </AppText>
                    </View>
                  );
                }

                const active = item.chapterIndex === chapterIndex;
                const last = index === catalogItems.length - 1;

                return (
                  <Pressable
                    onPress={() => {
                      void goToChapter(item.chapterIndex ?? 0, 0);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.title}${active ? '，当前章节' : ''}`}
                    style={({ pressed }) => [
                      styles.catalogRow,
                      {
                        paddingHorizontal: theme.spacing.md,
                        borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth,
                        borderBottomColor: palette.separator,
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
                      <Download size={16} color={palette.mutedText} strokeWidth={2} />
                    ) : null}
                  </Pressable>
                );
              }}
            />
          ) : bookmarks.length === 0 ? (
            <View style={[styles.bookmarkEmpty, { paddingHorizontal: theme.spacing.xl }]}>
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
              renderItem={({ item }) => (
                <View
                  style={[
                    styles.bookmarkRow,
                    { borderBottomColor: palette.separator, paddingHorizontal: theme.spacing.xl },
                  ]}
                >
                  <Pressable
                    style={styles.bookmarkInfo}
                    onPress={() => {
                      void goToChapter(item.chapterIndex, 0);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`跳转到 ${chapterTitles.get(item.chapterId ?? '') ?? `第 ${item.chapterIndex + 1} 章`}`}
                  >
                    <AppText numberOfLines={1} style={{ color: palette.text, fontSize: 15 }}>
                      {chapterTitles.get(item.chapterId ?? '') ?? `第 ${item.chapterIndex + 1} 章`}
                    </AppText>

                    <AppText
                      numberOfLines={1}
                      style={{ color: palette.mutedText, fontSize: 11, marginTop: 2 }}
                    >
                      {formatRelativeTime(item.createdAt)}
                    </AppText>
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
              )}
            />
          )}
        </View>
      </Modal>

      <ReaderSettingsPanel
        visible={settingsOpen}
        palette={palette}
        bottomInset={insets.bottom}
        onClose={() => setSettingsOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  scroll: {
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
  scrollBody: {
    flex: 1,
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
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  topTitle: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: 8,
  },
  iconButton: {
    width: 44,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  toolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingVertical: 8,
  },
  toolButton: {
    flex: 1,
    minWidth: 48,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  catalogRow: {
    height: CATALOG_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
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
  bookmarkInfo: {
    flex: 1,
  },
  bookmarkEmpty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
  },
});
