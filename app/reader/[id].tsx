import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import {
  ChevronLeft,
  ChevronRight,
  List,
  Minus,
  Plus,
  RotateCcw,
  Type,
  X,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { Chip } from '@/components/ui/Chip';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { formatChapterContent } from '@/features/reader/utils/formatChapter';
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
import { formatPercent } from '@/utils/format';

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
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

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

  const session = sessionState?.bookId === bookId ? sessionState.data : null;
  const sessionErrorMessage = sessionError?.bookId === bookId ? sessionError.message : null;
  const loadErrorMessage = bookId ? sessionErrorMessage : '缺少书籍参数';
  const status: AsyncStatus =
    !bookId || sessionErrorMessage ? 'error' : session ? 'success' : 'loading';

  const currentChapter = session?.chapters[chapterIndex] ?? null;

  useEffect(() => {
    if (!currentChapter) {
      return;
    }

    let active = true;
    scrollRef.current?.scrollTo({ y: 0, animated: false });

    loadChapterContent(currentChapter.id)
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
  }, [currentChapter, contentToken]);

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
  }, []);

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

        <View style={styles.iconButton} />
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
            onPress={() => setCatalogOpen(true)}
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
                目录
              </AppText>
              <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 2 }}>
                共 {totalChapters} 章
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
