import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import {
  Bookmark as BookmarkIcon,
  ChevronLeft,
  ChevronRight,
  List,
  Minus,
  Plus,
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
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SvgUri, SvgXml } from 'react-native-svg';

import { AppText } from '@/components/ui/AppText';
import { Chip } from '@/components/ui/Chip';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { ReviewSheet } from '@/components/ui/ReviewSheet';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { Bookmark } from '@/domain';
import { formatChapterContent } from '@/features/reader/utils/formatChapter';
import { addChapterBookmark, loadBookmarks, removeBookmark } from '@/services/bookmarks';
import { setBookFavorite } from '@/services/bookshelf';
import {
  loadChapterContent,
  loadReaderSession,
  saveReadingProgress,
  type ReaderSession,
} from '@/services/reader';
import {
  READER_THEME_LABELS,
  READER_THEME_ORDER,
  useReaderSettingsStore,
} from '@/stores/readerSettingsStore';
import { getReaderPalette, useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';
import { formatPercent, formatRelativeTime } from '@/utils/format';

const CATALOG_ROW_HEIGHT = 52;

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

  const fontSize = useReaderSettingsStore((state) => state.fontSize);
  const lineHeight = useReaderSettingsStore((state) => state.lineHeight);
  const paddingHorizontal = useReaderSettingsStore((state) => state.paddingHorizontal);
  const readerTheme = useReaderSettingsStore((state) => state.theme);
  const increaseFontSize = useReaderSettingsStore((state) => state.increaseFontSize);
  const decreaseFontSize = useReaderSettingsStore((state) => state.decreaseFontSize);
  const setReaderTheme = useReaderSettingsStore((state) => state.setTheme);

  const palette = getReaderPalette(readerTheme);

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
  const sessionRef = useRef<ReaderSession | null>(null);
  const chapterIndexRef = useRef(0);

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
  }, [currentChapter, contentToken, session]);

  const chapterContentMatches =
    currentChapter !== null && chapterContent?.chapterId === currentChapter.id;
  const contentText = chapterContentMatches ? (chapterContent?.text ?? null) : null;
  const contentError = chapterContentMatches ? (chapterContent?.error ?? null) : null;

  // 离开阅读页时保存当前章节，返回书架后即可看到进度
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
      }).catch(() => undefined);
    };
  }, []);

  const goToChapter = useCallback((index: number) => {
    const current = sessionRef.current;

    if (!current || current.chapters.length === 0) {
      return;
    }

    const next = clamp(index, 0, current.chapters.length - 1);
    const chapter = current.chapters[next];

    setCatalogOpen(false);

    if (next === chapterIndexRef.current) {
      return;
    }

    chapterIndexRef.current = next;
    setChapterIndex(next);

    if (chapter) {
      void saveReadingProgress({
        bookId: current.book.id,
        chapterId: chapter.id,
        chapterIndex: next,
        totalChapters: current.chapters.length,
      }).catch(() => undefined);
    }
  }, [setCatalogOpen, setChapterIndex]);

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

  const formatted = useMemo(
    () =>
      currentChapter && contentText !== null
        ? formatChapterContent(currentChapter.title, contentText)
        : null,
    [currentChapter, contentText],
  );

  const totalChapters = session?.chapters.length ?? 0;
  const ratio = totalChapters > 0 ? (chapterIndex + 1) / totalChapters : 0;
  const isFirstChapter = chapterIndex <= 0;
  const isLastChapter = chapterIndex >= totalChapters - 1;

  if (status === 'error') {
    return (
      <View
        style={[
          styles.centered,
          { backgroundColor: palette.background, paddingHorizontal: theme.spacing.xxl },
        ]}
      >
        <StatusBar style={readerTheme === 'night' ? 'light' : 'dark'} />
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
        <StatusBar style={readerTheme === 'night' ? 'light' : 'dark'} />
        <ActivityIndicator color={palette.mutedText} />
        <AppText style={{ color: palette.mutedText, marginTop: theme.spacing.sm }}>
          正在打开书籍
        </AppText>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: palette.background }]}>
      <StatusBar style={readerTheme === 'night' ? 'light' : 'dark'} />

      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={{
          paddingTop: insets.top + 60,
          paddingBottom: insets.bottom + 112,
          paddingHorizontal,
        }}
        showsVerticalScrollIndicator={false}
      >
        {formatted ? (
          <View>
            <AppText
              style={{
                color: palette.text,
                fontSize: fontSize + 4,
                lineHeight: (fontSize + 4) * lineHeight,
                fontWeight: '600',
              }}
            >
              {formatted.title}
            </AppText>

            {formatted.blocks.some((block) => block.bubbles.length > 0) ? (
              <View style={{ marginTop: theme.spacing.lg }}>
                {formatted.blocks.map((block, index) => (
                  <View
                    key={`${index}-${block.bubbles.length}`}
                    style={{
                      marginTop: index === 0 ? 0 : theme.spacing.xs,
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
                          flexShrink: 1,
                        }}
                      >
                        {block.text}
                      </AppText>
                    ) : null}

                    {block.bubbles.map((bubble, bubbleIndex) => (
                      <Pressable
                        key={`${bubbleIndex}-${bubble.url}`}
                        onPress={() => {
                          if (/^https?:\/\//i.test(bubble.url)) {
                            setReviewUrl(bubble.url);
                          }
                        }}
                        hitSlop={6}
                        accessibilityLabel={bubble.label}
                        style={{ marginLeft: 4, marginBottom: 2 }}
                      >
                        {bubble.kind === 'chapter' ? (
                          bubble.image ? (
                            <SvgUri uri={bubble.image} width={110} height={33} />
                          ) : (
                            <AppText
                              style={{
                                color: palette.mutedText,
                                fontSize: Math.max(fontSize - 4, 11),
                              }}
                            >
                              本章说
                            </AppText>
                          )
                        ) : bubble.svg ? (
                          <SvgXml xml={bubble.svg} width={fontSize + 6} height={fontSize + 6} />
                        ) : (
                          <AppText
                            style={{
                              color: palette.mutedText,
                              fontSize: Math.max(fontSize - 4, 11),
                            }}
                          >
                            段评
                          </AppText>
                        )}
                      </Pressable>
                    ))}
                  </View>
                ))}
              </View>
            ) : (
              <AppText
                style={{
                  color: palette.text,
                  fontSize,
                  lineHeight: fontSize * lineHeight,
                  marginTop: theme.spacing.lg,
                }}
              >
                {formatted.body}
              </AppText>
            )}
          </View>
        ) : contentError ? (
          <View style={[styles.centered, { paddingVertical: theme.spacing.huge }]}>
            <AppText style={{ color: palette.mutedText, textAlign: 'center' }}>
              {contentError}
            </AppText>
            <Pressable
              onPress={() => {
                setChapterContent(null);
                setContentToken((token) => token + 1);
              }}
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
      </ScrollView>

      <ReviewSheet url={reviewUrl} onClose={() => setReviewUrl(null)} />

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
        <ProgressBar ratio={ratio} height={2} />

        <View style={styles.toolbarRow}>
          <Pressable
            onPress={() => goToChapter(chapterIndex - 1)}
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
              style={{ color: isFirstChapter ? palette.mutedText : palette.text, fontSize: 12 }}
            >
              上一章
            </AppText>
          </Pressable>

          <Pressable
            onPress={() => {
              setCatalogTab('catalog');
              setCatalogOpen(true);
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
            onPress={() => setSettingsOpen(true)}
            hitSlop={6}
            style={styles.toolButton}
            accessibilityRole="button"
            accessibilityLabel="阅读设置"
          >
            <Type size={19} color={palette.text} strokeWidth={2} />
            <AppText style={{ color: palette.text, fontSize: 12 }}>排版</AppText>
          </Pressable>

          <Pressable
            onPress={() => goToChapter(chapterIndex + 1)}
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
              style={{ color: isLastChapter ? palette.mutedText : palette.text, fontSize: 12 }}
            >
              下一章
            </AppText>
          </Pressable>
        </View>

        <AppText style={{ color: palette.mutedText, fontSize: 11, textAlign: 'center' }}>
          第 {chapterIndex + 1} / {totalChapters} 章 · {formatPercent(ratio)}
        </AppText>
      </View>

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

          {catalogTab === 'catalog' ? (
            <FlatList
              data={session?.chapters ?? []}
              keyExtractor={(item) => item.id}
              initialScrollIndex={Math.max(chapterIndex - 2, 0)}
              getItemLayout={(_, index) => ({
                length: CATALOG_ROW_HEIGHT,
                offset: CATALOG_ROW_HEIGHT * index,
                index,
              })}
              renderItem={({ item, index }) => (
                <Pressable
                  onPress={() => goToChapter(index)}
                  style={[
                    styles.catalogRow,
                    { borderBottomColor: palette.separator, paddingHorizontal: theme.spacing.xl },
                  ]}
                >
                  <AppText
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      color: index === chapterIndex ? theme.colors.accent : palette.text,
                      fontSize: 15,
                    }}
                  >
                    {item.title}
                  </AppText>

                  {index === chapterIndex ? (
                    <AppText style={{ color: theme.colors.accent, fontSize: 11 }}>当前</AppText>
                  ) : null}
                </Pressable>
              )}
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
                    onPress={() => goToChapter(item.chapterIndex)}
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

      <Modal
        visible={settingsOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setSettingsOpen(false)}
      >
        <View style={styles.settingsOverlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setSettingsOpen(false)} />

          <View
            style={[
              styles.settingsPanel,
              {
                backgroundColor: palette.background,
                paddingBottom: insets.bottom + theme.spacing.xl,
                borderTopColor: palette.separator,
              },
            ]}
          >
            <View style={styles.settingsHeader}>
              <AppText style={{ color: palette.text, fontSize: 16, fontWeight: '600' }}>
                阅读设置
              </AppText>

              <Pressable
                onPress={() => setSettingsOpen(false)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="关闭阅读设置"
              >
                <X size={20} color={palette.text} strokeWidth={2} />
              </Pressable>
            </View>

            <View style={styles.settingRow}>
              <AppText style={{ color: palette.mutedText, fontSize: 14 }}>字号</AppText>

              <View style={styles.stepper}>
                <Pressable
                  onPress={decreaseFontSize}
                  hitSlop={8}
                  style={styles.stepperButton}
                  accessibilityRole="button"
                  accessibilityLabel="减小字号"
                >
                  <Minus size={18} color={palette.text} strokeWidth={2} />
                </Pressable>

                <AppText
                  style={{ color: palette.text, fontSize: 15, minWidth: 32, textAlign: 'center' }}
                >
                  {fontSize}
                </AppText>

                <Pressable
                  onPress={increaseFontSize}
                  hitSlop={8}
                  style={styles.stepperButton}
                  accessibilityRole="button"
                  accessibilityLabel="增大字号"
                >
                  <Plus size={18} color={palette.text} strokeWidth={2} />
                </Pressable>
              </View>
            </View>

            <AppText
              style={{ color: palette.mutedText, fontSize: 14, marginTop: theme.spacing.lg }}
            >
              背景
            </AppText>

            <View style={[styles.themeRow, { marginTop: theme.spacing.sm }]}>
              {READER_THEME_ORDER.map((key) => (
                <Chip
                  key={key}
                  label={READER_THEME_LABELS[key]}
                  selected={readerTheme === key}
                  onPress={() => setReaderTheme(key)}
                />
              ))}
            </View>
          </View>
        </View>
      </Modal>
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
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    minWidth: 60,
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
    borderBottomWidth: StyleSheet.hairlineWidth,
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
  settingsOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
  },
  settingsPanel: {
    paddingHorizontal: 20,
    paddingTop: 16,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  settingsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 16,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stepperButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
    backgroundColor: 'rgba(128, 128, 128, 0.16)',
  },
  themeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
});
