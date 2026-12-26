import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { SymbolView } from 'expo-symbols';
import {
  BookOpen,
  CircleDot,
  Copy,
  Download,
  FileText,
  Heart,
  Layers,
  Link2,
  Pencil,
  RefreshCw,
  Share,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, StyleSheet, View } from 'react-native';
import { CatalogDisclosure } from '@/features/reader/components/CatalogDisclosure';
import {
  buildCatalogItems,
  filterCatalogItems,
  toggleCatalogBranch,
} from '@/features/reader/utils/chapterCatalog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ActionSheet, type ActionSheetOption } from '@/components/ui/ActionSheet';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { ListRow } from '@/components/ui/ListRow';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Screen } from '@/components/ui/Screen';
import { SegmentedControl, type SegmentOption } from '@/components/ui/SegmentedControl';
import { Spinner } from '@/components/ui/Spinner';
import type { Book, BookStatus, ReadingProgress } from '@/domain';
import type { LegadoJsAction } from '@/engine/legado-js/types';
import { splitBookKind } from '@/engine/source/legadoBookFields';
import { BookInfoEditModal } from '@/features/book/components/BookInfoEditModal';
import { BookIntroduction } from '@/features/book/components/BookIntroduction';
import { RelatedBooks } from '@/features/book/components/RelatedBooks';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { BookstoreSearchField } from '@/features/bookstore/components/BookstoreSearchField';
import { SourceEmptyState } from '@/features/source/components/SourceEmptyState';
import { SourceIconButton } from '@/features/source/components/SourceIconButton';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import { deleteBook, loadBookOverview, setBookFavorite, setBookStatus } from '@/services/bookshelf';
import { loadLocalBookDetails, type LocalBookDetails } from '@/services/localBooks';
import { replaceLocalBookFile } from '@/services/localBookReplace';
import {
  isBookOffline,
  loadOnlineBookOfflineStats,
  type OnlineBookOfflineStats,
} from '@/services/offlineBooks';
import {
  buildOnlineBookContext,
  formatRelocationNotice,
  refreshOnlineBook,
} from '@/services/onlineBook';
import { exportBookFile } from '@/services/bookExport';
import { convertRssSourceToBook } from '@/services/rssToBook';
import { findRssSourceByUrl } from '@/services/rssSources';
import {
  dispatchSourceCallback,
  hasSourceCustomButton,
  SOURCE_CALLBACK_EVENTS,
  type SourceCallbackEvent,
} from '@/services/sourceCallback';
import { rebuildTxtChapters } from '@/services/txtImport';
import { useAppStore } from '@/stores/appStore';
import { useOfflineBooksStore } from '@/stores/offlineBooksStore';
import { useTxtTocRulesStore } from '@/stores/txtTocRulesStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import { formatCount, formatFileSize, formatPercent, formatRelativeTime } from '@/utils/format';

const STATUS_LABELS: Record<BookStatus, string> = {
  unread: '未读',
  reading: '在读',
  finished: '完结',
  abandoned: '弃书',
};

const STATUS_OPTIONS: readonly ActionSheetOption<BookStatus>[] = [
  { value: 'reading', label: '在读' },
  { value: 'unread', label: '未读' },
  { value: 'finished', label: '完结' },
  { value: 'abandoned', label: '弃书' },
];

const FORMAT_LABELS: Record<Book['format'], string> = {
  online: '在线书源',
  txt: 'TXT',
  epub: 'EPUB',
  rss: 'RSS 订阅',
};

interface BookOverviewState {
  bookId: string;
  book: Book;
  progress: ReadingProgress | null;
}

interface LocalDetailsState {
  bookId: string;
  data: LocalBookDetails | null;
}

interface OfflineInfoState {
  bookId: string;
  stats: OnlineBookOfflineStats | null;
}

type CatalogSortOrder = 'asc' | 'desc';

const LOCAL_CATALOG_PREVIEW_COUNT = 8;

const CATALOG_SORT_OPTIONS: readonly SegmentOption<CatalogSortOrder>[] = [
  { value: 'asc', label: '正序' },
  { value: 'desc', label: '倒序' },
];

function LocalInfoRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <AppText variant="footnote" color="secondaryLabel">
        {label}
      </AppText>
      <AppText variant="footnote" numberOfLines={2} style={styles.infoValue}>
        {value}
      </AppText>
    </View>
  );
}

/**
 * 书籍详情页。
 *
 * 书架点击书籍后先进入这里，统一提供阅读入口、收藏与状态切换，
 * 以及书名、作者、封面、简介的编辑能力。
 */
export default function BookDetailScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id?: string }>();
  const bookId = typeof params.id === 'string' ? params.id : '';
  const missingParams = bookId.length === 0;
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);
  const offlineTask = useOfflineBooksStore((state) =>
    bookId ? (state.tasks[bookId] ?? null) : null,
  );
  const offlineRevision = useOfflineBooksStore((state) => state.revision);
  const startOffline = useOfflineBooksStore((state) => state.startOffline);
  const cancelOfflineBook = useOfflineBooksStore((state) => state.cancelBook);

  const [overview, setOverview] = useState<BookOverviewState | null>(null);
  const [localDetails, setLocalDetails] = useState<LocalDetailsState | null>(null);
  const [offlineInfo, setOfflineInfo] = useState<OfflineInfoState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusSheetOpen, setStatusSheetOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [rebuildBusy, setRebuildBusy] = useState(false);
  const [replaceBusy, setReplaceBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  /** 书源开启 customButton 时的来源 id；用于决定是否显示「书源按钮」入口 */
  const [customButtonSourceId, setCustomButtonSourceId] = useState<string | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [collapsedBranches, setCollapsedBranches] = useState<Set<string>>(() => new Set());
  const [catalogKeyword, setCatalogKeyword] = useState('');
  const [catalogSort, setCatalogSort] = useState<CatalogSortOrder>('asc');
  /** 删除成功后不再重新读取已不存在的书籍 */
  const removedRef = useRef(false);

  const loadLocalInfo = useCallback(
    async (targetBook: Book, isActive: () => boolean = () => true): Promise<void> => {
      if (targetBook.format !== 'txt' && targetBook.format !== 'epub') {
        if (isActive()) {
          setLocalDetails({ bookId: targetBook.id, data: null });
        }
        return;
      }

      try {
        const details = await loadLocalBookDetails(targetBook);

        if (isActive()) {
          setLocalDetails({ bookId: targetBook.id, data: details });
        }
      } catch {
        if (isActive()) {
          setLocalDetails({ bookId: targetBook.id, data: null });
        }
      }
    },
    [],
  );

  const loadOfflineInfo = useCallback(
    async (targetBook: Book, isActive: () => boolean = () => true): Promise<void> => {
      if (targetBook.format !== 'online' || !targetBook.sourceId) {
        if (isActive()) {
          setOfflineInfo({ bookId: targetBook.id, stats: null });
        }
        return;
      }

      try {
        const stats = await loadOnlineBookOfflineStats(targetBook.id);

        if (isActive()) {
          setOfflineInfo({ bookId: targetBook.id, stats });
        }
      } catch {
        if (isActive()) {
          setOfflineInfo({ bookId: targetBook.id, stats: null });
        }
      }
    },
    [],
  );

  const reload = useCallback(async () => {
    const data = await loadBookOverview(bookId);
    setOverview({ bookId, book: data.book, progress: data.progress });
    setError(null);
    await Promise.all([loadLocalInfo(data.book), loadOfflineInfo(data.book)]);
  }, [bookId, loadLocalInfo, loadOfflineInfo]);

  useFocusEffect(
    useCallback(() => {
      if (missingParams || bootstrapStatus !== 'ready' || removedRef.current) {
        return;
      }

      let active = true;
      setError(null);

      loadBookOverview(bookId)
        .then((data) => {
          if (!active) {
            return;
          }

          setOverview({ bookId, book: data.book, progress: data.progress });
          void loadLocalInfo(data.book, () => active);
          void loadOfflineInfo(data.book, () => active);
        })
        .catch((loadError) => {
          if (active) {
            setError(getErrorMessage(loadError));
          }
        });

      return () => {
        active = false;
      };
    }, [bookId, bootstrapStatus, loadLocalInfo, loadOfflineInfo, missingParams]),
  );

  const data = overview?.bookId === bookId ? overview : null;
  const book = data?.book ?? null;
  const progress = data?.progress ?? null;
  const isLocalBook = book !== null && (book.format === 'txt' || book.format === 'epub');
  const localDetailsLoaded = localDetails?.bookId === bookId;
  const localData = localDetailsLoaded ? localDetails.data : null;
  const localFile = localData?.file ?? null;
  const localChapters = localData?.chapters ?? [];
  const offlineBookReady = book !== null && book.format === 'online' && Boolean(book.sourceId);
  const onlineSourceId = book?.format === 'online' ? (book.sourceId ?? null) : null;
  const relatedBook = useMemo(
    () => (book?.format === 'online' && book.originUrl ? buildOnlineBookContext(book) : null),
    [book],
  );
  const customButtonAvailable = onlineSourceId !== null && customButtonSourceId === onlineSourceId;
  const kindLabels = useMemo(() => splitBookKind(book?.kind), [book?.kind]);

  // 书源开启 customButton 时在详情页提供「书源按钮」入口
  useEffect(() => {
    if (!onlineSourceId) {
      return;
    }

    let active = true;

    hasSourceCustomButton(onlineSourceId)
      .then((available) => {
        if (active) {
          setCustomButtonSourceId(available ? onlineSourceId : null);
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
  }, [onlineSourceId]);

  useEffect(() => {
    if (
      !offlineBookReady ||
      !book ||
      missingParams ||
      bootstrapStatus !== 'ready' ||
      removedRef.current
    ) {
      return;
    }

    let active = true;
    void loadOfflineInfo(book, () => active);

    return () => {
      active = false;
    };
  }, [offlineRevision, offlineBookReady, book, missingParams, bootstrapStatus, loadOfflineInfo]);
  const catalogEntries = useMemo(
    () => buildCatalogItems(localData?.chapters ?? [], false),
    [localData],
  );
  const catalogKeywordText = catalogKeyword.trim().toLowerCase();
  const flatCatalog = !!catalogKeywordText || catalogSort === 'desc';
  const visibleCatalogEntries = useMemo(
    () =>
      filterCatalogItems(
        catalogEntries,
        collapsedBranches,
        catalogKeywordText,
        catalogSort === 'desc',
      ),
    [catalogEntries, collapsedBranches, catalogKeywordText, catalogSort],
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/bookshelf');
  };

  const onBookSourceAction = (action: LegadoJsAction) => {
    if (!book?.sourceId || removedRef.current) {
      return;
    }

    const id = book.sourceId;
    switch (action.type) {
      case 'searchBook':
        router.push({ pathname: '/source/search/[id]', params: { id, keyword: action.key } });
        break;
      case 'reLoginView':
        router.push({ pathname: '/source/login/[id]', params: { id } });
        break;
      case 'refreshExplore':
        router.push({ pathname: '/source/explore/[id]', params: { id } });
        break;
      case 'refreshTocUrl':
      case 'reGetBook':
      case 'refreshBookInfo':
      case 'refreshBookToc':
        void handleCheckUpdates();
        break;
    }
  };

  /** 缺口 71：详情页交互事件按书源 callBackJs 派发（无原操作时只派发不拦截） */
  const dispatchBookCallback = (event: SourceCallbackEvent, result?: string | null) => {
    if (!book || book.format !== 'online' || !book.sourceId) {
      return;
    }

    void dispatchSourceCallback({
      sourceId: book.sourceId,
      event,
      book,
      result: result ?? null,
      hooks: { onSourceAction: onBookSourceAction },
    });
  };

  /** 缺口 71：书源标签点击默认用该标签在当前书源内搜索；回调返回 true 时跳过 */
  const handleBookLabelPress = async (label: string) => {
    if (!book || book.format !== 'online' || !book.sourceId) {
      return;
    }

    const callback = await dispatchSourceCallback({
      sourceId: book.sourceId,
      event: SOURCE_CALLBACK_EVENTS.clickBookLabel,
      book,
      result: label,
      hooks: { onSourceAction: onBookSourceAction },
    });

    if (!callback.proceed) {
      return;
    }

    router.push({
      pathname: '/source/search/[id]',
      params: { id: book.sourceId, keyword: label },
    });
  };

  /** 缺口 71：书源标签长按只派发回调，不执行默认操作 */
  const handleBookLabelLongPress = (label: string) => {
    if (!book || book.format !== 'online' || !book.sourceId) {
      return;
    }

    dispatchBookCallback(SOURCE_CALLBACK_EVENTS.longClickBookLabel, label);
  };

  /** 缺口 71：复制书源地址前先派发回调，回调返回 true 时跳过复制 */
  const copyOnlineUrl = async (
    event: SourceCallbackEvent,
    url: string | null | undefined,
    emptyMessage: string,
  ) => {
    if (!book || book.format !== 'online' || !book.sourceId) {
      return;
    }

    const target = (url ?? '').trim();

    if (!target) {
      Alert.alert('无法复制', emptyMessage);
      return;
    }

    const callback = await dispatchSourceCallback({
      sourceId: book.sourceId,
      event,
      book,
      result: target,
      hooks: { onSourceAction: onBookSourceAction },
    });

    if (!callback.proceed) {
      return;
    }

    try {
      await Clipboard.setStringAsync(target);
      Alert.alert('已复制', '已复制到剪贴板。');
    } catch (copyError) {
      Alert.alert('复制失败', getErrorMessage(copyError));
    }
  };

  const handleCopyBookUrl = () => {
    void copyOnlineUrl(
      SOURCE_CALLBACK_EVENTS.clickCopyBookUrl,
      book?.originUrl,
      '当前书籍没有书源地址',
    );
  };

  const handleCopyTocUrl = () => {
    void copyOnlineUrl(
      SOURCE_CALLBACK_EVENTS.clickCopyTocUrl,
      book?.tocUrl ?? book?.originUrl,
      '当前书籍没有目录地址',
    );
  };

  /** 缺口 71：书源自定义按钮（只在书源开启 customButton 时显示） */
  const handleSourceCustomButton = () => {
    dispatchBookCallback(SOURCE_CALLBACK_EVENTS.clickCustomButton);
  };

  const openReader = () => {
    router.push({ pathname: '/reader/[id]', params: { id: bookId } });
  };

  const openReaderAtChapter = (chapterIndex?: number) => {
    setCatalogOpen(false);
    router.push({
      pathname: '/reader/[id]',
      params:
        chapterIndex === undefined ? { id: bookId } : { id: bookId, chapter: String(chapterIndex) },
    });
  };

  const openFullCatalog = () => {
    setCatalogKeyword('');
    setCatalogSort('asc');
    setCollapsedBranches(new Set());
    setCatalogOpen(true);
  };

  const openSwitchSource = () => {
    router.push({ pathname: '/book/switch-source', params: { bookId } });
  };

  const handleCheckUpdates = async () => {
    if (!book || updateBusy || (book.format !== 'online' && book.format !== 'rss')) {
      return;
    }

    setUpdateBusy(true);

    try {
      if (book.format === 'rss') {
        const originUrl = book.originUrl?.trim() ?? '';

        if (!originUrl) {
          Alert.alert('同步失败', '这本书没有订阅源地址，无法同步目录。');
          return;
        }

        const source = await findRssSourceByUrl(originUrl);

        if (!source) {
          Alert.alert('未找到订阅源', '请先在 RSS 订阅里添加或导入对应订阅源后再同步目录。');
          return;
        }

        const result = await convertRssSourceToBook(source);
        await reload();

        if (result.added > 0) {
          Alert.alert('同步完成', `新增 ${result.added} 章，当前共 ${result.total} 章。`);
        } else {
          Alert.alert('已是最新', `当前共 ${result.total} 章，没有发现新文章。`);
        }

        return;
      }

      const result = await refreshOnlineBook(bookId);
      await reload();

      const relocationNotice = formatRelocationNotice(result.relocation);

      if (relocationNotice) {
        Alert.alert('目录未更新', relocationNotice);
      } else if (result.addedCount > 0) {
        Alert.alert(
          '更新完成',
          `新增 ${result.addedCount} 章，当前共 ${result.totalChapters} 章。`,
        );
      } else {
        Alert.alert('已是最新', `当前共 ${result.totalChapters} 章，没有发现新章节。`);
      }
    } catch (updateError) {
      Alert.alert('检查更新失败', getErrorMessage(updateError));
    } finally {
      setUpdateBusy(false);
    }
  };

  const runReplaceFile = async () => {
    if (!book || replaceBusy) {
      return;
    }

    let picked: DocumentPicker.DocumentPickerResult;

    try {
      picked = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
    } catch (pickError) {
      Alert.alert('选择文件失败', getErrorMessage(pickError));
      return;
    }

    if (picked.canceled) {
      return;
    }

    const asset = picked.assets[0];

    if (!asset) {
      return;
    }

    const lowerName = asset.name.toLowerCase();
    const isEpub = lowerName.endsWith('.epub');
    const isTxt = lowerName.endsWith('.txt');

    if (!isEpub && !isTxt) {
      Alert.alert('暂不支持该格式', '当前仅支持替换为 TXT 或 EPUB 文件。');
      return;
    }

    setReplaceBusy(true);

    try {
      if (isTxt) {
        await useTxtTocRulesStore.getState().load();
      }

      const result = await replaceLocalBookFile(
        bookId,
        { uri: asset.uri, name: asset.name, size: asset.size },
        isTxt ? { rules: useTxtTocRulesStore.getState().rules } : undefined,
      );

      await reload();

      Alert.alert(
        '替换完成',
        [
          `已替换为 ${result.format.toUpperCase()} · ${result.chapterCount} 章 · ${result.characterCount} 字${result.encoding ? ` · ${result.encoding}` : ''}。`,
          result.resumeChapter > 0 ? `阅读进度保留在第 ${result.resumeChapter} 章。` : '',
        ]
          .filter((line) => line.length > 0)
          .join('\n'),
      );
    } catch (replaceError) {
      Alert.alert('替换失败', getErrorMessage(replaceError));
    } finally {
      setReplaceBusy(false);
    }
  };

  const handleReplaceFile = () => {
    if (!book || replaceBusy || (book.format !== 'txt' && book.format !== 'epub')) {
      return;
    }

    Alert.alert(
      '替换文件',
      `将为《${book.title}》选择新的 TXT 或 EPUB 文件，解析成功后替换保存的原文件并重建目录与正文缓存。\n\n书名、作者、封面、分组、收藏与状态保持不变；本书正文缓存会被清空，其中手动编辑过的正文不会保留，会随替换一并清除且无法恢复（如需保留，请先在阅读页目录的「编辑正文」中备份或取消替换）；阅读进度按章节序号近似保留（新目录更短时回到第一章），书签按序号重绑并删除越界书签，原有划线数据保留但从正文隐藏。替换成功后旧文件会被删除。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '选择文件',
          onPress: () => {
            void runReplaceFile();
          },
        },
      ],
    );
  };

  const handleRebuildChapters = () => {
    if (!book || rebuildBusy || book.format !== 'txt') {
      return;
    }

    Alert.alert(
      '重新分章',
      `将按当前 TXT 目录规则重建《${book.title}》的目录。\n\n本书正文缓存会被清空，其中手动编辑过的正文仅在章节标题与位置都对应时保留，其余会被清除且无法恢复；阅读进度按章节序号近似保留，新目录更短时回到第一章；原有划线会从正文隐藏，数据仍保留在划线列表里。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '重新分章',
          style: 'destructive',
          onPress: () => {
            void runRebuildChapters();
          },
        },
      ],
    );
  };

  const runRebuildChapters = async () => {
    if (!book) {
      return;
    }

    setRebuildBusy(true);

    try {
      await useTxtTocRulesStore.getState().load();

      const result = await rebuildTxtChapters(bookId, {
        rules: useTxtTocRulesStore.getState().rules,
      });

      await reload();

      Alert.alert(
        '重新分章完成',
        [
          `共 ${result.chapterCount} 章 · ${result.characterCount} 字 · ${result.encoding}。`,
          result.resumeChapter > 0 ? `阅读进度保留在第 ${result.resumeChapter} 章。` : '',
        ]
          .filter((line) => line.length > 0)
          .join('\n'),
      );
    } catch (rebuildError) {
      Alert.alert('重新分章失败', getErrorMessage(rebuildError));
    } finally {
      setRebuildBusy(false);
    }
  };

  const handleExportBook = async () => {
    if (!book || exportBusy) {
      return;
    }

    setExportBusy(true);

    try {
      if (book.format === 'online' && book.sourceId) {
        const callback = await dispatchSourceCallback({
          sourceId: book.sourceId,
          event: SOURCE_CALLBACK_EVENTS.clickShareBook,
          book,
        });

        if (!callback.proceed) {
          return;
        }
      }

      const file = await exportBookFile(book.id);
      const available = await Sharing.isAvailableAsync();

      if (!available) {
        Alert.alert('导出完成', `已生成 ${file.fileName}，当前设备不支持系统分享。`);
        return;
      }

      await Sharing.shareAsync(file.uri, {
        mimeType: file.mimeType,
        dialogTitle: '导出书籍',
      });
    } catch (exportError) {
      Alert.alert('导出失败', getErrorMessage(exportError));
    } finally {
      setExportBusy(false);
    }
  };

  const handleToggleFavorite = async () => {
    if (!book || favoriteBusy) {
      return;
    }

    const next = !book.isFavorite;
    setFavoriteBusy(true);
    setOverview((previous) =>
      previous && previous.bookId === bookId
        ? { ...previous, book: { ...previous.book, isFavorite: next } }
        : previous,
    );

    try {
      await setBookFavorite(bookId, next);
    } catch (favoriteError) {
      setOverview((previous) =>
        previous && previous.bookId === bookId
          ? { ...previous, book: { ...previous.book, isFavorite: !next } }
          : previous,
      );
      Alert.alert('收藏操作失败', getErrorMessage(favoriteError));
    } finally {
      setFavoriteBusy(false);
    }
  };

  const handleSelectStatus = async (next: BookStatus) => {
    if (!book || statusBusy || next === book.status) {
      return;
    }

    const previousStatus = book.status;
    setStatusBusy(true);
    setOverview((previous) =>
      previous && previous.bookId === bookId
        ? { ...previous, book: { ...previous.book, status: next } }
        : previous,
    );

    try {
      await setBookStatus(bookId, next);
    } catch (statusError) {
      setOverview((previous) =>
        previous && previous.bookId === bookId
          ? { ...previous, book: { ...previous.book, status: previousStatus } }
          : previous,
      );
      Alert.alert('状态更新失败', getErrorMessage(statusError));
    } finally {
      setStatusBusy(false);
    }
  };

  const openEdit = () => {
    if (!book) {
      return;
    }

    setEditOpen(true);
  };

  const handleRemove = () => {
    if (!book || deleteBusy) {
      return;
    }

    Alert.alert(
      '移出书架',
      `确定将《${book.title}》移出书架吗？\n\n章节目录、正文缓存、阅读进度与书签都会删除，无法恢复。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '移出书架',
          style: 'destructive',
          onPress: () => {
            void runRemove();
          },
        },
      ],
    );
  };

  const runRemove = async () => {
    setDeleteBusy(true);

    try {
      await deleteBook(bookId);
      removedRef.current = true;
      goBack();
    } catch (deleteError) {
      Alert.alert('移出失败', getErrorMessage(deleteError));
    } finally {
      setDeleteBusy(false);
    }
  };

  const totalChapters = book ? book.totalChapters : 0;
  const readChapter = progress
    ? Math.min(progress.chapterIndex + 1, Math.max(totalChapters, 1))
    : 0;
  const localLoadingLabel = localDetailsLoaded ? '未知' : '读取中';
  const fileNameLabel = localFile?.fileName ?? localLoadingLabel;
  const fileSizeLabel = localFile
    ? localFile.fileSize !== null
      ? formatFileSize(localFile.fileSize)
      : '未知'
    : localLoadingLabel;
  const encodingLabel = localFile ? (localFile.encoding ?? '未知') : localLoadingLabel;
  const catalogCount = localData ? localData.chapters.length : totalChapters;
  const previewChapters = localChapters.slice(0, LOCAL_CATALOG_PREVIEW_COUNT);
  const hasMoreChapters = localChapters.length > LOCAL_CATALOG_PREVIEW_COUNT;

  const offlineInfoLoaded = offlineInfo?.bookId === bookId;
  const offlineStats = offlineInfoLoaded ? (offlineInfo?.stats ?? null) : null;
  const offlineTotal = offlineStats?.totalChapters ?? totalChapters;
  const offlineCached = offlineStats?.cachedChapters ?? 0;
  const offlinePending = offlineStats?.pendingChapters ?? 0;
  const offlineBytes = offlineStats?.cachedBytes ?? 0;
  const offlineComplete = offlineStats !== null && isBookOffline(offlineStats);
  const activeOfflineTask = offlineTask && offlineTask.bookId === bookId ? offlineTask : null;
  const offlineTaskProcessed = activeOfflineTask
    ? Math.min(
        activeOfflineTask.baseCached + activeOfflineTask.done,
        activeOfflineTask.totalChapters,
      )
    : 0;

  const handleStartOffline = async () => {
    if (!book || book.format !== 'online' || !book.sourceId) {
      return;
    }

    try {
      const [result] = await startOffline([bookId]);

      if (!result) {
        return;
      }

      if (result.error) {
        Alert.alert('离线失败', result.error);
        return;
      }

      if (result.canceled) {
        Alert.alert(
          '离线已取消',
          `本次缓存 ${result.cached} 章，失败 ${result.failed} 章；已缓存章节会保留。`,
        );
        return;
      }

      Alert.alert(
        '离线完成',
        result.failed > 0
          ? `本次缓存 ${result.cached} 章，失败 ${result.failed} 章。失败的章节可稍后重新开始离线。`
          : `本次缓存 ${result.cached} 章。`,
      );
    } catch (offlineError) {
      Alert.alert('离线失败', getErrorMessage(offlineError));
    }
  };

  const handleCancelOffline = () => {
    cancelOfflineBook(bookId);
  };

  const offlineRowTitle = activeOfflineTask
    ? activeOfflineTask.status === 'queued'
      ? '整书离线排队中'
      : '正在整书离线'
    : '整书离线';

  const offlineRowSubtitle = activeOfflineTask
    ? activeOfflineTask.status === 'queued'
      ? `已缓存 ${offlineCached} / ${activeOfflineTask.totalChapters} 章，等待前面的任务完成`
      : activeOfflineTask.canceling
        ? '正在取消，已缓存章节会保留'
        : `进度 ${offlineTaskProcessed} / ${activeOfflineTask.totalChapters} 章 · 点按取消`
    : !offlineInfoLoaded
      ? '正在读取离线状态'
      : offlineStats === null
        ? '离线状态读取失败，点按重试'
        : offlineComplete
          ? `已离线 · 共 ${offlineTotal} 章 · 占用 ${formatFileSize(offlineBytes)}`
          : offlineStats.outdatedChapters > 0
            ? `已缓存 ${offlineCached} / ${offlineTotal} 章 · ${offlineStats.outdatedChapters} 章待更新配色`
            : offlinePending === 0 && offlineTotal > 0
              ? `已缓存 ${offlineCached} / ${offlineTotal} 章，没有可下载的章节`
              : `已缓存 ${offlineCached} / ${offlineTotal} 章${offlineBytes > 0 ? ` · 占用 ${formatFileSize(offlineBytes)}` : ''}`;

  const offlineRowTrailing = activeOfflineTask
    ? activeOfflineTask.canceling
      ? '取消中'
      : '取消'
    : !offlineInfoLoaded
      ? undefined
      : offlineStats === null
        ? '重试'
        : offlineComplete
          ? '已离线'
          : offlinePending === 0
            ? '无可下载'
            : offlineCached > 0
              ? '继续离线'
              : '开始离线';

  const offlineRowPressable = activeOfflineTask
    ? activeOfflineTask.canceling
      ? undefined
      : handleCancelOffline
    : !offlineInfoLoaded
      ? undefined
      : offlineStats === null
        ? () => {
            if (book) {
              void loadOfflineInfo(book);
            }
          }
        : offlineComplete || offlinePending === 0
          ? undefined
          : () => void handleStartOffline();

  return (
    <Screen scroll>
      <View style={styles.header}>
        <SourceNavButton symbol="chevron.left" label="返回" onPress={goBack} />

        <AppText variant="headline">书籍详情</AppText>

        {book ? (
          <SourceIconButton
            symbol={book.isFavorite ? 'heart.fill' : 'heart'}
            label={book.isFavorite ? '取消收藏' : '收藏'}
            tintColor={book.isFavorite ? theme.colors.accent : theme.colors.label}
            onPress={() => void handleToggleFavorite()}
          />
        ) : (
          <View style={styles.headerSpacer} />
        )}
      </View>

      {missingParams ? (
        <SourceEmptyState
          symbol="exclamationmark.triangle"
          title="缺少书籍参数"
          description="请从书架选择一本书籍"
        />
      ) : error && !book ? (
        <SourceEmptyState
          symbol="exclamationmark.triangle"
          title="书籍加载失败"
          description={error}
          actionLabel="重试"
          onAction={() => void reload().catch(() => undefined)}
        />
      ) : !book ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <Spinner />
          <AppText variant="footnote" color="secondaryLabel">
            正在读取书籍信息
          </AppText>
        </View>
      ) : (
        <>
          <Card style={{ marginTop: theme.spacing.lg }}>
            <View style={styles.hero}>
              <BookCover
                title={book.title}
                author={book.author ?? undefined}
                coverUrl={book.coverUrl}
                toneIndex={coverToneIndex(book.id, theme.coverTones.length)}
                width={96}
                height={132}
                borderRadius={theme.radius.sm}
              />

              <View style={styles.heroInfo}>
                <Pressable
                  onPress={() =>
                    dispatchBookCallback(SOURCE_CALLBACK_EVENTS.clickBookName, book.title)
                  }
                  onLongPress={() =>
                    dispatchBookCallback(SOURCE_CALLBACK_EVENTS.longClickBookName, book.title)
                  }
                  accessibilityRole="button"
                  accessibilityLabel={`书名 ${book.title}`}
                >
                  <AppText variant="title2" numberOfLines={3}>
                    {book.title}
                  </AppText>
                </Pressable>

                <Pressable
                  onPress={() =>
                    dispatchBookCallback(SOURCE_CALLBACK_EVENTS.clickAuthor, book.author ?? null)
                  }
                  onLongPress={() =>
                    dispatchBookCallback(
                      SOURCE_CALLBACK_EVENTS.longClickAuthor,
                      book.author ?? null,
                    )
                  }
                  accessibilityRole="button"
                  accessibilityLabel={`作者 ${book.author ?? '未知作者'}`}
                >
                  <AppText variant="footnote" color="secondaryLabel" numberOfLines={1}>
                    {book.author ?? '未知作者'}
                  </AppText>
                </Pressable>

                <View style={styles.tagRow}>
                  <Chip label={STATUS_LABELS[book.status]} />
                  <Chip label={FORMAT_LABELS[book.format]} />
                  {isLocalBook && localFile?.encoding ? <Chip label={localFile.encoding} /> : null}
                  {kindLabels.map((label) => (
                    <Chip
                      key={label}
                      label={label}
                      onPress={() => void handleBookLabelPress(label)}
                      onLongPress={() => handleBookLabelLongPress(label)}
                    />
                  ))}
                </View>

                <AppText variant="caption1" color="tertiaryLabel">
                  {[
                    `${totalChapters} 章`,
                    book.wordCount ? `${formatCount(book.wordCount)} 字` : '',
                  ]
                    .filter((value) => Boolean(value))
                    .join(' · ')}
                </AppText>

                {book.latestChapterTitle ? (
                  <AppText variant="caption2" color="tertiaryLabel" numberOfLines={1}>
                    最新：{book.latestChapterTitle}
                  </AppText>
                ) : null}

                {book.newChapterCount > 0 ? (
                  <AppText variant="caption2" color="accent">
                    有新 {book.newChapterCount} 章
                  </AppText>
                ) : null}
              </View>
            </View>
          </Card>

          {isLocalBook ? (
            <Card style={{ marginTop: theme.spacing.md }}>
              <AppText variant="footnote" color="secondaryLabel">
                本地文件
              </AppText>

              <View style={{ marginTop: theme.spacing.sm, gap: theme.spacing.sm }}>
                <LocalInfoRow label="原始文件名" value={fileNameLabel} />
                <LocalInfoRow label="文件大小" value={fileSizeLabel} />
                {book.format === 'txt' ? (
                  <LocalInfoRow label="文本编码" value={encodingLabel} />
                ) : (
                  <LocalInfoRow label="文件格式" value="EPUB" />
                )}
              </View>

              {localFile && !localFile.fileAvailable ? (
                <AppText variant="caption1" color="warning" style={{ marginTop: theme.spacing.sm }}>
                  保存的原始文件已丢失，已导入的正文仍可阅读，但无法重新分章或导出。
                </AppText>
              ) : null}
            </Card>
          ) : null}

          <Card style={{ marginTop: theme.spacing.md }}>
            <View style={styles.progressHeader}>
              <AppText variant="footnote" color="secondaryLabel">
                阅读进度
              </AppText>

              <AppText variant="footnote" color="accent">
                {formatPercent(progress?.percent ?? 0)}
              </AppText>
            </View>

            <View style={{ marginTop: theme.spacing.sm }}>
              <ProgressBar ratio={progress?.percent ?? 0} height={5} />
            </View>

            <AppText
              variant="caption1"
              color="tertiaryLabel"
              style={{ marginTop: theme.spacing.sm }}
            >
              {progress
                ? `读至第 ${readChapter} 章 · ${formatRelativeTime(progress.updatedAt)}`
                : '还没有阅读记录'}
            </AppText>
          </Card>

          {isLocalBook ? (
            <View style={{ marginTop: theme.layout.sectionGap }}>
              <View style={styles.sectionHeader}>
                <AppText variant="title3">目录</AppText>
                <AppText variant="footnote" color="secondaryLabel">
                  共 {catalogCount} 章
                </AppText>
              </View>

              <Card padded={false} style={{ marginTop: theme.spacing.md }}>
                {localChapters.length === 0 ? (
                  <View style={{ padding: theme.layout.cardPadding }}>
                    <AppText variant="footnote" color="tertiaryLabel">
                      {localDetailsLoaded ? '这本书还没有可用章节' : '正在读取目录'}
                    </AppText>
                  </View>
                ) : (
                  previewChapters.map((chapter, index) => (
                    <Pressable
                      key={chapter.id}
                      onPress={() => openReaderAtChapter(index)}
                      accessibilityRole="button"
                      accessibilityLabel={`打开 ${chapter.title}`}
                      style={({ pressed }) => [
                        styles.catalogRow,
                        {
                          paddingHorizontal: theme.layout.cardPadding,
                          paddingLeft:
                            theme.layout.cardPadding + Math.min(5, chapter.tocLevel ?? 0) * 14,
                          borderBottomWidth:
                            index === previewChapters.length - 1 && !hasMoreChapters
                              ? 0
                              : StyleSheet.hairlineWidth,
                          borderBottomColor: theme.colors.separator,
                          backgroundColor: pressed ? theme.colors.fill : 'transparent',
                        },
                      ]}
                    >
                      <AppText variant="body" numberOfLines={1} style={styles.catalogRowTitle}>
                        {chapter.title}
                      </AppText>
                      <SymbolView
                        name="chevron.right"
                        size={16}
                        weight="semibold"
                        tintColor={theme.colors.tertiaryLabel}
                      />
                    </Pressable>
                  ))
                )}

                {hasMoreChapters ? (
                  <Pressable
                    onPress={openFullCatalog}
                    accessibilityRole="button"
                    accessibilityLabel="查看全部目录"
                    style={({ pressed }) => [
                      styles.catalogRow,
                      {
                        paddingHorizontal: theme.layout.cardPadding,
                        backgroundColor: pressed ? theme.colors.fill : 'transparent',
                      },
                    ]}
                  >
                    <AppText variant="body" color="accent" style={styles.catalogRowTitle}>
                      查看全部目录
                    </AppText>
                    <SymbolView
                      name="chevron.right"
                      size={16}
                      weight="semibold"
                      tintColor={theme.colors.tertiaryLabel}
                    />
                  </Pressable>
                ) : null}
              </Card>
            </View>
          ) : null}

          <Card padded={false} style={{ marginTop: theme.spacing.md }}>
            <ListRow
              icon={BookOpen}
              title={progress ? '继续阅读' : '开始阅读'}
              subtitle={progress ? `第 ${readChapter} 章 / 共 ${totalChapters} 章` : '从第一章开始'}
              onPress={openReader}
              showDivider
            />

            <ListRow
              icon={Heart}
              title="收藏"
              subtitle="收藏后可在书架按收藏筛选"
              trailing={book.isFavorite ? '已收藏' : '未收藏'}
              onPress={() => void handleToggleFavorite()}
              showDivider
            />

            <ListRow
              icon={CircleDot}
              title="阅读状态"
              subtitle="标记未读、在读、完结或弃书"
              trailing={statusBusy ? '更新中' : STATUS_LABELS[book.status]}
              onPress={() => setStatusSheetOpen(true)}
              showDivider
            />

            {book.format === 'online' && book.sourceId ? (
              <>
                <ListRow
                  icon={Copy}
                  title="复制书籍地址"
                  subtitle="复制当前书籍在书源里的详情页地址"
                  onPress={() => void handleCopyBookUrl()}
                  showDivider
                />

                <ListRow
                  icon={Link2}
                  title="复制目录地址"
                  subtitle="复制当前书源目录页地址"
                  onPress={() => void handleCopyTocUrl()}
                  showDivider
                />

                {customButtonAvailable ? (
                  <ListRow
                    icon={Sparkles}
                    title="书源按钮"
                    subtitle="执行书源提供的自定义操作"
                    onPress={handleSourceCustomButton}
                    showDivider
                  />
                ) : null}

                <ListRow
                  icon={RefreshCw}
                  title="换源"
                  subtitle="在其它书源中查找同名书籍，保留进度与书签"
                  onPress={openSwitchSource}
                  showDivider
                />
              </>
            ) : null}

            {(book.format === 'online' && book.sourceId) || book.format === 'rss' ? (
              <ListRow
                icon={Download}
                title={
                  updateBusy ? '正在检查更新' : book.format === 'rss' ? '同步目录' : '更新目录'
                }
                subtitle={
                  book.format === 'rss'
                    ? book.newChapterCount > 0
                      ? `发现 ${book.newChapterCount} 个新章节，可继续阅读`
                      : '重新拉取订阅源并补全新文章'
                    : book.newChapterCount > 0
                      ? `发现 ${book.newChapterCount} 个新章节，可继续阅读`
                      : '重新抓取目录并补全新章节'
                }
                trailing={updateBusy ? '检查中' : book.newChapterCount > 0 ? '有更新' : undefined}
                onPress={updateBusy ? undefined : () => void handleCheckUpdates()}
                showDivider
              />
            ) : null}

            {book.format === 'online' && book.sourceId ? (
              <ListRow
                icon={Layers}
                title={offlineRowTitle}
                subtitle={offlineRowSubtitle}
                trailing={offlineRowTrailing}
                onPress={offlineRowPressable}
                showDivider
              />
            ) : null}

            {isLocalBook ? (
              <ListRow
                icon={Upload}
                title={replaceBusy ? '正在替换文件' : '替换文件'}
                subtitle="选择新的 TXT / EPUB 文件，重建目录与正文缓存"
                trailing={replaceBusy ? '处理中' : undefined}
                onPress={replaceBusy ? undefined : handleReplaceFile}
                showDivider
              />
            ) : null}

            {book.format === 'txt' ? (
              <ListRow
                icon={FileText}
                title={rebuildBusy ? '正在重新分章' : '重新分章'}
                subtitle="按 TXT 目录规则重建目录，会清空本书正文缓存"
                trailing={rebuildBusy ? '处理中' : undefined}
                onPress={rebuildBusy ? undefined : handleRebuildChapters}
                showDivider
              />
            ) : null}

            <ListRow
              icon={Share}
              title={exportBusy ? '正在导出' : '导出书籍'}
              subtitle={
                book.format === 'online' || book.format === 'rss'
                  ? '已缓存章节拼成 TXT 分享，未缓存章节会标注'
                  : '导出 TXT / EPUB 原始文件'
              }
              trailing={exportBusy ? '处理中' : undefined}
              showDivider
              onPress={exportBusy ? undefined : () => void handleExportBook()}
            />

            <ListRow
              icon={Pencil}
              title="编辑书籍信息"
              subtitle="修改书名、作者、封面与简介"
              onPress={openEdit}
            />
          </Card>

          <BookIntroduction sourceId={onlineSourceId} intro={book.intro} variant="footnote" />

          {onlineSourceId && relatedBook ? (
            <RelatedBooks sourceId={onlineSourceId} book={relatedBook} />
          ) : null}

          <Card padded={false} style={{ marginTop: theme.layout.sectionGap }}>
            <ListRow
              icon={Trash2}
              title={deleteBusy ? '正在移出书架' : '移出书架'}
              subtitle="删除目录、缓存、阅读进度与书签"
              destructive
              onPress={deleteBusy ? undefined : handleRemove}
            />
          </Card>
        </>
      )}

      <ActionSheet<BookStatus>
        visible={statusSheetOpen}
        title="阅读状态"
        options={STATUS_OPTIONS}
        value={book?.status}
        onSelect={(next) => void handleSelectStatus(next)}
        onClose={() => setStatusSheetOpen(false)}
      />

      {editOpen && book ? (
        <BookInfoEditModal
          bookId={bookId}
          book={book}
          onClose={() => setEditOpen(false)}
          onSaved={reload}
        />
      ) : null}

      <Modal
        visible={catalogOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setCatalogOpen(false)}
      >
        <View style={[styles.modalRoot, { backgroundColor: theme.colors.background }]}>
          <View
            style={[
              styles.modalHeader,
              {
                borderBottomColor: theme.colors.separator,
                paddingHorizontal: theme.spacing.xl,
              },
            ]}
          >
            <View style={styles.modalHeaderText}>
              <AppText variant="headline">全部目录</AppText>
              <AppText variant="footnote" color="secondaryLabel">
                {catalogCount > 0 ? `共 ${catalogCount} 章` : '暂无章节'}
              </AppText>
            </View>

            <SourceIconButton
              symbol="xmark"
              label="关闭目录"
              size={17}
              weight="semibold"
              tintColor={theme.colors.label}
              onPress={() => setCatalogOpen(false)}
              boxSize={36}
            />
          </View>

          <View
            style={{
              paddingHorizontal: theme.spacing.xl,
              paddingTop: theme.spacing.md,
              gap: theme.spacing.sm,
            }}
          >
            <BookstoreSearchField
              value={catalogKeyword}
              placeholder="搜索章节名"
              onChangeText={setCatalogKeyword}
              accessibilityLabel="搜索章节名"
            />

            <SegmentedControl
              options={CATALOG_SORT_OPTIONS}
              value={catalogSort}
              onChange={setCatalogSort}
            />

            <AppText variant="footnote" color="secondaryLabel">
              {catalogKeywordText
                ? `匹配 ${visibleCatalogEntries.length} 章 / 共 ${catalogCount} 章`
                : `共 ${catalogCount} 章`}
            </AppText>
          </View>

          {visibleCatalogEntries.length === 0 ? (
            <View style={[styles.catalogEmpty, { paddingHorizontal: theme.spacing.xl }]}>
              <AppText variant="subheadline" color="secondaryLabel">
                {catalogKeywordText ? '没有匹配的章节' : '这本书还没有可用章节'}
              </AppText>
              {catalogKeywordText ? (
                <AppText variant="footnote" color="tertiaryLabel" style={{ textAlign: 'center' }}>
                  换个关键词试试
                </AppText>
              ) : null}
            </View>
          ) : (
            <FlatList
              data={visibleCatalogEntries}
              keyExtractor={(entry) => entry.key}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingBottom: insets.bottom + theme.spacing.lg }}
              renderItem={({ item, index }) => {
                const branch = item.hasChildren && !flatCatalog;
                const readerIndex = item.chapterIndex;
                return (
                  <View
                    style={[
                      styles.catalogRow,
                      {
                        paddingHorizontal: theme.spacing.xl,
                        paddingLeft:
                          (branch ? 6 : theme.spacing.xl) +
                          (flatCatalog ? 0 : Math.min(5, item.level) * 14),
                        paddingVertical: 0,
                        borderBottomWidth:
                          index === visibleCatalogEntries.length - 1 ? 0 : StyleSheet.hairlineWidth,
                        borderBottomColor: theme.colors.separator,
                      },
                    ]}
                  >
                    {branch ? (
                      <CatalogDisclosure
                        item={item}
                        color={theme.colors.secondaryLabel}
                        collapsed={collapsedBranches.has(item.key)}
                        onToggle={() =>
                          setCollapsedBranches((prev) => toggleCatalogBranch(prev, item.key))
                        }
                      />
                    ) : null}
                    {readerIndex !== null ? (
                      <Pressable
                        onPress={() => openReaderAtChapter(readerIndex)}
                        accessibilityRole="button"
                        accessibilityLabel={`打开 ${item.title}`}
                        style={({ pressed }) => ({
                          flex: 1,
                          minHeight: 50,
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 8,
                          backgroundColor: pressed ? theme.colors.fill : 'transparent',
                        })}
                      >
                        <AppText variant="body" numberOfLines={1} style={styles.catalogRowTitle}>
                          {item.title}
                        </AppText>
                        <SymbolView
                          name="chevron.right"
                          size={16}
                          weight="semibold"
                          tintColor={theme.colors.tertiaryLabel}
                        />
                      </Pressable>
                    ) : null}
                  </View>
                );
              }}
            />
          )}
        </View>
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerSpacer: {
    width: 44,
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  hero: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 16,
  },
  heroInfo: {
    flex: 1,
    gap: 6,
  },
  tagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  progressHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 16,
  },
  infoValue: {
    flex: 1,
    textAlign: 'right',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  catalogRow: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
  },
  catalogRowTitle: {
    flex: 1,
  },
  catalogEmpty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    gap: 6,
  },
  modalRoot: {
    flex: 1,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalHeaderText: {
    flex: 1,
  },
});
