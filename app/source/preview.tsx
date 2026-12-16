import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  Bookmark,
  BookOpen,
  ChevronLeft,
  CircleCheck,
  Highlighter,
  ListTree,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  User,
  X,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import { SegmentedControl, type SegmentOption } from '@/components/ui/SegmentedControl';
import type { Book } from '@/domain';
import type { SourceChapter } from '@/engine/source/legadoBook';
import { BookInfoEditModal } from '@/features/book/components/BookInfoEditModal';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { computeTocScrollRuler } from '@/features/reader/utils/tocScrollRuler';
import { addOnlineBook, findShelfBookId } from '@/services/onlineBook';
import { loadReaderSession } from '@/services/reader';
import {
  loadSourceCatalog,
  loadSourceContent,
  type SourceCatalogPreview,
} from '@/services/sourcePreview';
import { loadBookOverview } from '@/services/bookshelf';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

const MAX_VISIBLE_CHAPTERS = 200;

type TocTab = 'catalog' | 'bookmarks' | 'highlights';

const TOC_TAB_OPTIONS: readonly SegmentOption<TocTab>[] = [
  { value: 'catalog', label: '目录' },
  { value: 'bookmarks', label: '书签' },
  { value: 'highlights', label: '划线' },
];

/**
 * 书源书籍详情。
 *
 * 从搜索结果进入，抓取详情页与目录，点击章节后按需请求正文，
 * 用于验证 ruleBookInfo / ruleToc / ruleContent 的配置。
 */
export default function SourcePreviewScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const params = useLocalSearchParams<{ sourceId?: string; bookUrl?: string; title?: string }>();
  const sourceId = typeof params.sourceId === 'string' ? params.sourceId : '';
  const bookUrl = typeof params.bookUrl === 'string' ? params.bookUrl : '';
  const initialTitle = typeof params.title === 'string' ? params.title : '';

  const missingParams = sourceId.length === 0 || bookUrl.length === 0;

  const [status, setStatus] = useState<AsyncStatus>('loading');
  const [preview, setPreview] = useState<{ bookUrl: string; data: SourceCatalogPreview } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [contentOpen, setContentOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [tocTab, setTocTab] = useState<TocTab>('catalog');
  const [tocMenuOpen, setTocMenuOpen] = useState(false);
  const [tocKeyword, setTocKeyword] = useState('');
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [contentText, setContentText] = useState('');
  const [contentTitle, setContentTitle] = useState('');
  const [adding, setAdding] = useState(false);
  const [shelfBookId, setShelfBookId] = useState<string | null>(null);
  /** 已加入书架的书籍记录；编辑信息与展示同步以本地书籍为准 */
  const [shelfBook, setShelfBook] = useState<Book | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  /** 已在书架的书：按章节地址记录哪些章节本地已有正文缓存 */
  const [cachedChapterUrls, setCachedChapterUrls] = useState<Set<string>>(new Set());
  /** 目录列表的内容与视口高度，用于计算滚动条滑块长度（变化很少，才放进 state） */
  const [tocContentHeight, setTocContentHeight] = useState(0);
  const [tocViewportHeight, setTocViewportHeight] = useState(0);
  /** 列表滚动位置，交给 Animated 原生驱动滚动条，避免逐帧 setState */
  const [tocScrollY] = useState(() => new Animated.Value(0));
  const tocOffsetRef = useRef(0);
  const tocListRef = useRef<FlatList<SourceChapter>>(null);
  /** 拖动滚动条起点的列表偏移与手指位置 */
  const tocDragStartRef = useRef({ offset: 0, pageY: 0 });
  const [failedCoverUrl, setFailedCoverUrl] = useState<string | null>(null);

  useEffect(() => {
    if (missingParams) {
      return;
    }

    let active = true;

    loadSourceCatalog(sourceId, bookUrl)
      .then((data) => {
        if (!active) {
          return;
        }

        setPreview({ bookUrl, data });
        setError(null);
        setStatus('success');
      })
      .catch((loadError) => {
        if (!active) {
          return;
        }

        setError(getErrorMessage(loadError));
        setStatus('error');
      });

    return () => {
      active = false;
    };
  }, [bookUrl, missingParams, reloadToken, sourceId]);

  useEffect(() => {
    if (missingParams) {
      return;
    }

    let active = true;

    findShelfBookId(sourceId, bookUrl)
      .then((bookId) => {
        if (!active) {
          return undefined;
        }

        setShelfBookId(bookId);

        if (!bookId) {
          setShelfBook(null);
          return undefined;
        }

        return loadBookOverview(bookId)
          .then((overview) => {
            if (active) {
              setShelfBook(overview.book);
            }
          })
          .catch(() => {
            if (active) {
              setShelfBook(null);
            }
          });
      })
      .catch(() => {
        if (active) {
          setShelfBookId(null);
          setShelfBook(null);
        }
      });

    return () => {
      active = false;
    };
  }, [bookUrl, missingParams, reloadToken, sourceId]);

  /** 目录抽屉：打开时刷新书架缓存状态；滚动位置由 Animated 监听回写，供拖动使用 */
  useEffect(() => {
    const id = tocScrollY.addListener(({ value }) => {
      tocOffsetRef.current = value;
    });

    return () => {
      tocScrollY.removeListener(id);
    };
  }, [tocScrollY]);

  /**
   * 打开目录时读取书架里这本书的缓存状态：
   * 章节地址一致的章节如果已有正文缓存，列表右侧显示下载图标。
   */
  useEffect(() => {
    if (!tocOpen || !shelfBookId) {
      return;
    }

    let active = true;

    loadReaderSession(shelfBookId)
      .then((session) => {
        if (!active) {
          return;
        }

        const urls = new Set<string>();

        session.chapters.forEach((chapter) => {
          if (chapter.isCached && chapter.url) {
            urls.add(chapter.url);
          }
        });

        setCachedChapterUrls(urls);
      })
      .catch(() => {
        if (active) {
          setCachedChapterUrls(new Set());
        }
      });

    return () => {
      active = false;
    };
  }, [reloadToken, shelfBookId, tocOpen]);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  };

  const retry = () => {
    setStatus('loading');
    setError(null);
    // 清空旧数据，让页面回到「正在读取详情与目录」，重抓时能看到明确反馈
    setPreview(null);
    setReloadToken((token) => token + 1);
  };

  const openChapter = useCallback(
    async (chapter: SourceChapter) => {
      setContentOpen(true);
      setContentLoading(true);
      setContentError(null);
      setContentText('');
      setContentTitle(chapter.name);

      try {
        const result = await loadSourceContent(sourceId, chapter.url);
        setContentText(result.text);
      } catch (loadError) {
        setContentError(getErrorMessage(loadError));
      } finally {
        setContentLoading(false);
      }
    },
    [sourceId],
  );

  /** 关闭目录抽屉，同时收起右上角的更多菜单 */
  const closeToc = useCallback(() => {
    setTocMenuOpen(false);
    setTocOpen(false);
  }, []);

  /** 目录抽屉与正文预览都是全屏 Modal，先收起抽屉再弹正文，避免 iOS 上叠加呈现失败。 */
  const handleChapterPress = useCallback(
    (chapter: SourceChapter) => {
      closeToc();
      setTimeout(() => {
        void openChapter(chapter);
      }, 260);
    },
    [closeToc, openChapter],
  );

  const data = preview?.bookUrl === bookUrl ? preview.data : null;
  const detail = data?.detail ?? null;
  const chapters = useMemo(() => data?.chapters ?? [], [data]);
  const chapterCount = chapters.filter((chapter) => !chapter.isVolume).length;
  const boundShelfBook =
    shelfBook && shelfBook.sourceId === sourceId && shelfBook.originUrl === bookUrl
      ? shelfBook
      : null;
  const displayTitle = boundShelfBook ? boundShelfBook.title : (detail?.name ?? initialTitle);
  const displayAuthor = boundShelfBook ? boundShelfBook.author : (detail?.author ?? null);
  const coverUrl = boundShelfBook ? boundShelfBook.coverUrl : (detail?.coverUrl ?? null);
  const displayIntro = boundShelfBook ? boundShelfBook.intro : (detail?.intro ?? null);

  const refreshShelfBook = useCallback(async (bookId: string) => {
    try {
      const overview = await loadBookOverview(bookId);
      setShelfBook(overview.book);
    } catch {
      setShelfBook(null);
    }
  }, []);

  const handleAddToShelf = useCallback(async () => {
    if (adding || !detail) {
      return;
    }

    setAdding(true);

    try {
      const result = await addOnlineBook({
        sourceId,
        bookUrl,
        title: detail.name ?? initialTitle,
      });

      setShelfBookId(result.bookId);
      void refreshShelfBook(result.bookId);

      Alert.alert(
        result.existed ? '已在书架' : '已加入书架',
        result.existed
          ? '这本书已经在书架中。'
          : `已保存 ${result.chapterCount} 章目录，打开后按需加载正文。`,
        [
          { text: '留在本页', style: 'cancel' },
          {
            text: '开始阅读',
            onPress: () => {
              router.replace({ pathname: '/reader/[id]', params: { id: result.bookId } });
            },
          },
        ],
      );
    } catch (addError) {
      Alert.alert('加入书架失败', getErrorMessage(addError));
    } finally {
      setAdding(false);
    }
  }, [adding, bookUrl, detail, initialTitle, refreshShelfBook, router, sourceId]);

  const handleSwitchSource = () => {
    if (shelfBookId) {
      router.push({
        pathname: '/book/switch-source',
        params: { bookId: shelfBookId, from: 'preview' },
      });
      return;
    }

    router.push({
      pathname: '/source/switch',
      params: {
        sourceId,
        bookUrl,
        title: displayTitle,
        author: displayAuthor ?? '',
      },
    });
  };

  const handleEditInfo = () => {
    if (!shelfBookId) {
      Alert.alert('先加入书架', '编辑书籍信息需要先把这本书加入书架。', [
        { text: '取消', style: 'cancel' },
        {
          text: '加入书架',
          onPress: () => {
            void handleAddToShelf();
          },
        },
      ]);
      return;
    }

    if (!boundShelfBook) {
      Alert.alert('正在读取书籍信息', '请稍候再试。');
      return;
    }

    setEditOpen(true);
  };

  /** 目录抽屉内按章节名过滤；分卷标题不参与搜索，避免干扰匹配。 */
  const chapterKeyword = tocKeyword.trim().toLowerCase();
  const tocChapters = useMemo(
    () =>
      chapterKeyword
        ? chapters.filter(
            (chapter) => !chapter.isVolume && chapter.name.toLowerCase().includes(chapterKeyword),
          )
        : chapters,
    [chapters, chapterKeyword],
  );
  const tocListData = tocChapters.slice(0, MAX_VISIBLE_CHAPTERS);

  /** 章节序号：分卷条目不占序号，与阅读器目录的「第 N 章」保持一致 */
  const chapterOrdinals = useMemo(() => {
    const ordinals = new Map<SourceChapter, number>();
    let ordinal = 0;

    chapters.forEach((chapter) => {
      if (chapter.isVolume) {
        return;
      }

      ordinal += 1;
      ordinals.set(chapter, ordinal);
    });

    return ordinals;
  }, [chapters]);

  /** 右侧滚动条：滑块长度按内容比例换算，位置由 Animated 原生驱动 */
  const tocRuler = computeTocScrollRuler(tocContentHeight, tocViewportHeight);
  const showTocScrollbar = tocRuler.range > 2 && tocRuler.thumb > 0;
  const tocThumbTranslate = tocScrollY.interpolate({
    inputRange: [0, Math.max(tocRuler.range, 1)],
    outputRange: [0, tocRuler.maxTop],
    extrapolate: 'clamp',
  });

  /** 拖动滚动条：手指位移按轨道比例换算成列表偏移 */
  const dragTocThumb = (pageY: number) => {
    const { range, maxTop } = tocRuler;

    if (range <= 0 || maxTop <= 0) {
      return;
    }

    const dy = pageY - tocDragStartRef.current.pageY;
    const nextOffset = Math.min(
      Math.max(tocDragStartRef.current.offset + (dy / maxTop) * range, 0),
      range,
    );

    tocListRef.current?.scrollToOffset({ offset: nextOffset, animated: false });
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        <AppText variant="headline">书籍详情</AppText>
        <View style={styles.headerSpacer} />
      </View>

      {missingParams ? (
        <EmptyState icon={Server} title="缺少参数" description="请从书源测试的搜索结果进入预览" />
      ) : status === 'error' ? (
        <EmptyState
          icon={Server}
          title="详情加载失败"
          description={error ?? '请稍后重试'}
          actionLabel="重试"
          onActionPress={retry}
        />
      ) : !data ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            正在读取详情与目录
          </AppText>
        </View>
      ) : (
        <>
          <View style={[styles.hero, { marginTop: theme.spacing.lg }]}>
            {coverUrl && coverUrl !== failedCoverUrl ? (
              <Image
                source={{ uri: coverUrl }}
                style={[styles.cover, { borderRadius: theme.radius.sm }]}
                contentFit="cover"
                transition={150}
                onError={() => setFailedCoverUrl(coverUrl)}
              />
            ) : (
              <BookCover
                title={displayTitle}
                author={displayAuthor ?? undefined}
                toneIndex={coverToneIndex(bookUrl, theme.coverTones.length)}
                width={96}
                height={132}
                borderRadius={theme.radius.sm}
              />
            )}

            <View style={styles.heroInfo}>
              <AppText variant="title2" numberOfLines={2}>
                {displayTitle}
              </AppText>

              <View style={styles.tocAuthorRow}>
                <User size={12} strokeWidth={2} color={theme.colors.tertiaryLabel} />

                <AppText
                  variant="footnote"
                  color="secondaryLabel"
                  numberOfLines={1}
                  style={styles.tocAuthorText}
                >
                  {[displayAuthor, detail?.kind].filter((value) => Boolean(value)).join(' · ') ||
                    '未知作者'}
                </AppText>
              </View>

              <AppText variant="footnote" color="tertiaryLabel">
                {[`${chapterCount} 章`, detail?.wordCount ? `${detail.wordCount} 字` : '']
                  .filter((value) => Boolean(value))
                  .join(' · ')}
              </AppText>

              {detail?.lastChapter ? (
                <AppText variant="caption1" color="secondaryLabel" numberOfLines={2}>
                  最新：{detail.lastChapter}
                </AppText>
              ) : null}
            </View>
          </View>

          <View style={[styles.actionRow, { marginTop: theme.spacing.lg, gap: theme.spacing.md }]}>
            <View style={styles.actionItem}>
              {shelfBookId ? (
                <AppButton
                  label="继续阅读"
                  icon={BookOpen}
                  fullWidth
                  onPress={() => {
                    router.push({ pathname: '/reader/[id]', params: { id: shelfBookId } });
                  }}
                />
              ) : (
                <AppButton
                  label={adding ? '正在加入书架' : '加入书架'}
                  icon={Plus}
                  fullWidth
                  disabled={adding}
                  onPress={() => void handleAddToShelf()}
                />
              )}
            </View>

            <View style={styles.actionItem}>
              <AppButton
                label="目录"
                icon={ListTree}
                variant="secondary"
                fullWidth
                onPress={() => {
                  setTocKeyword('');
                  setTocTab('catalog');
                  setTocMenuOpen(false);
                  setTocOpen(true);
                }}
              />
            </View>
          </View>

          <Card padded={false} style={{ marginTop: theme.spacing.md }}>
            <ListRow
              icon={RefreshCw}
              title="换源"
              subtitle={
                shelfBookId
                  ? '在其它书源中查找同名书籍，保留进度与书签'
                  : '按书名与作者查找其它书源并预览'
              }
              onPress={handleSwitchSource}
              showDivider
            />

            <ListRow
              icon={Pencil}
              title="编辑信息"
              subtitle={shelfBookId ? '修改书名、作者、封面与简介' : '加入书架后可修改书籍信息'}
              onPress={handleEditInfo}
            />
          </Card>

          {displayIntro ? (
            <Card style={{ marginTop: theme.spacing.md }}>
              <AppText variant="footnote" color="secondaryLabel">
                {displayIntro}
              </AppText>
            </Card>
          ) : null}
        </>
      )}

      <Modal
        transparent
        animationType="slide"
        visible={tocOpen}
        statusBarTranslucent
        onRequestClose={closeToc}
      >
        <View style={[styles.overlay, { backgroundColor: theme.colors.overlay }]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={closeToc}
            accessibilityLabel="关闭目录"
          />

          <View
            style={[
              styles.sheet,
              {
                height: Math.min(windowHeight * 0.9, 880),
                paddingBottom: insets.bottom,
                backgroundColor: theme.colors.surface,
                borderTopLeftRadius: theme.radius.xl,
                borderTopRightRadius: theme.radius.xl,
              },
            ]}
          >
            <View style={[styles.sheetHeader, { borderBottomColor: theme.colors.separator }]}>
              <AppText variant="headline">目录</AppText>

              <View style={styles.sheetHeaderSpacer} />

              <View style={styles.sheetHeaderActions}>
                <Pressable
                  onPress={() => setTocMenuOpen((open) => !open)}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel="更多操作"
                  accessibilityState={{ expanded: tocMenuOpen }}
                >
                  <MoreVertical size={20} strokeWidth={2.2} color={theme.colors.secondaryLabel} />
                </Pressable>

                <Pressable
                  onPress={closeToc}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel="关闭目录"
                >
                  <X size={20} strokeWidth={2.2} color={theme.colors.secondaryLabel} />
                </Pressable>
              </View>
            </View>

            <View
              style={[
                styles.tocBook,
                {
                  paddingHorizontal: theme.layout.cardPadding,
                  borderBottomColor: theme.colors.separator,
                },
              ]}
            >
              <View style={styles.tocBookRow}>
                {coverUrl && coverUrl !== failedCoverUrl ? (
                  <Image
                    source={{ uri: coverUrl }}
                    style={[styles.tocCover, { borderRadius: theme.radius.sm }]}
                    contentFit="cover"
                    transition={150}
                    onError={() => setFailedCoverUrl(coverUrl)}
                  />
                ) : (
                  <BookCover
                    title={displayTitle}
                    author={displayAuthor ?? undefined}
                    toneIndex={coverToneIndex(bookUrl, theme.coverTones.length)}
                    width={64}
                    height={88}
                    borderRadius={theme.radius.sm}
                  />
                )}

                <View style={styles.tocBookInfo}>
                  <AppText variant="headline" numberOfLines={2}>
                    {displayTitle}
                  </AppText>

                  <View style={styles.tocAuthorRow}>
                    <User size={12} strokeWidth={2} color={theme.colors.tertiaryLabel} />

                    <AppText
                      variant="footnote"
                      color="secondaryLabel"
                      numberOfLines={1}
                      style={styles.tocAuthorText}
                    >
                      {[displayAuthor, detail?.kind]
                        .filter((value) => Boolean(value))
                        .join(' · ') || '未知作者'}
                    </AppText>
                  </View>
                </View>
              </View>
            </View>

            <View
              style={{
                paddingHorizontal: theme.layout.cardPadding,
                paddingTop: theme.spacing.md,
              }}
            >
              <SegmentedControl options={TOC_TAB_OPTIONS} value={tocTab} onChange={setTocTab} />
            </View>

            {tocTab === 'catalog' ? (
              <>
                <View
                  style={{
                    paddingHorizontal: theme.layout.cardPadding,
                    paddingTop: theme.spacing.md,
                    gap: theme.spacing.sm,
                  }}
                >
                  <SearchInput
                    value={tocKeyword}
                    placeholder="搜索章节名"
                    onChangeText={setTocKeyword}
                  />

                  <AppText variant="caption1" color="tertiaryLabel">
                    {chapterKeyword
                      ? `匹配 ${tocChapters.length} 章 / 共 ${chapterCount} 章`
                      : `共 ${chapterCount} 章`}
                  </AppText>
                </View>

                {tocListData.length === 0 ? (
                  <EmptyState
                    icon={ListTree}
                    title={chapterKeyword ? '没有匹配的章节' : '没有解析到章节'}
                    description={
                      chapterKeyword ? '换个关键词试试' : '书源目录规则没有返回章节，详情仍可查看'
                    }
                  />
                ) : (
                  <View style={styles.tocListWrap}>
                    <FlatList
                      ref={tocListRef}
                      data={tocListData}
                      keyboardShouldPersistTaps="handled"
                      keyExtractor={(chapter, index) => `${chapter.url}-${index}`}
                      style={{ flex: 1 }}
                      scrollEventThrottle={16}
                      onScroll={Animated.event(
                        [{ nativeEvent: { contentOffset: { y: tocScrollY } } }],
                        { useNativeDriver: false },
                      )}
                      onContentSizeChange={(_, height) => {
                        setTocContentHeight((previous) =>
                          previous === height ? previous : height,
                        );
                      }}
                      onLayout={(event) => {
                        const { height } = event.nativeEvent.layout;

                        setTocViewportHeight((previous) =>
                          previous === height ? previous : height,
                        );
                      }}
                      contentContainerStyle={{
                        marginHorizontal: theme.layout.cardPadding,
                        marginTop: theme.spacing.md,
                        marginBottom: theme.spacing.md,
                      }}
                      showsVerticalScrollIndicator={false}
                      ListFooterComponent={
                        tocChapters.length > MAX_VISIBLE_CHAPTERS ? (
                          <AppText
                            variant="caption1"
                            color="tertiaryLabel"
                            style={{ paddingVertical: theme.spacing.sm, textAlign: 'center' }}
                          >
                            仅展示前 {MAX_VISIBLE_CHAPTERS} 条目录
                          </AppText>
                        ) : undefined
                      }
                      renderItem={({ item: chapter, index }) => {
                        const last = index === tocListData.length - 1;

                        if (chapter.isVolume) {
                          return (
                            <View
                              style={[
                                styles.tocVolumeRow,
                                {
                                  borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth,
                                  borderBottomColor: theme.colors.separator,
                                  backgroundColor: theme.colors.fill,
                                },
                              ]}
                            >
                              <AppText
                                numberOfLines={1}
                                color="secondaryLabel"
                                style={{ fontSize: 12, fontWeight: '600' }}
                              >
                                {chapter.name}
                              </AppText>
                            </View>
                          );
                        }

                        return (
                          <Pressable
                            onPress={() => handleChapterPress(chapter)}
                            accessibilityRole="button"
                            accessibilityLabel={`预览章节 ${chapter.name}`}
                            style={({ pressed }) => [
                              styles.tocRow,
                              {
                                borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth,
                                borderBottomColor: theme.colors.separator,
                                backgroundColor: pressed ? theme.colors.fill : 'transparent',
                              },
                            ]}
                          >
                            <View style={styles.tocRowText}>
                              <AppText numberOfLines={1} style={{ fontSize: 15 }}>
                                {chapter.name}
                              </AppText>

                              <AppText
                                numberOfLines={1}
                                color="secondaryLabel"
                                style={{ fontSize: 11, marginTop: 2 }}
                              >
                                {[
                                  `第 ${chapterOrdinals.get(chapter) ?? 0} 章`,
                                  chapter.volume,
                                  chapter.updateTime,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </AppText>
                            </View>

                            {shelfBookId && chapter.url && cachedChapterUrls.has(chapter.url) ? (
                              <CircleCheck
                                size={16}
                                color={theme.colors.tertiaryLabel}
                                strokeWidth={2}
                              />
                            ) : null}
                          </Pressable>
                        );
                      }}
                    />

                    {showTocScrollbar ? (
                      <View
                        pointerEvents="box-none"
                        style={[styles.tocScrollbar, { backgroundColor: theme.colors.fill }]}
                      >
                        <Animated.View
                          onStartShouldSetResponder={() => true}
                          onMoveShouldSetResponder={() => true}
                          onResponderTerminationRequest={() => false}
                          onResponderGrant={(event) => {
                            tocDragStartRef.current = {
                              offset: tocOffsetRef.current,
                              pageY: event.nativeEvent.pageY,
                            };
                          }}
                          onResponderMove={(event) => {
                            dragTocThumb(event.nativeEvent.pageY);
                          }}
                          hitSlop={{ top: 10, bottom: 10, left: 14, right: 14 }}
                          style={[
                            styles.tocScrollbarThumb,
                            {
                              height: tocRuler.thumb,
                              transform: [{ translateY: tocThumbTranslate }],
                              backgroundColor: theme.colors.tertiaryLabel,
                            },
                          ]}
                        />
                      </View>
                    ) : null}
                  </View>
                )}
              </>
            ) : tocTab === 'bookmarks' ? (
              <EmptyState
                icon={Bookmark}
                title="还没有书签"
                description="加入书架后，在阅读器里点右上角书签图标即可添加"
              />
            ) : (
              <EmptyState
                icon={Highlighter}
                title="还没有划线"
                description="加入书架后，长按正文选中文字即可划线"
              />
            )}

            {tocMenuOpen ? (
              <>
                <Pressable
                  style={StyleSheet.absoluteFill}
                  onPress={() => setTocMenuOpen(false)}
                  accessibilityLabel="关闭更多操作"
                />

                <View
                  style={[
                    styles.sheetMenu,
                    {
                      top: 54,
                      right: theme.spacing.md,
                      backgroundColor: theme.colors.surface,
                      borderColor: theme.colors.separator,
                    },
                  ]}
                >
                  <Pressable
                    onPress={() => {
                      setTocMenuOpen(false);
                      closeToc();
                      retry();
                    }}
                    style={styles.sheetMenuItem}
                    accessibilityRole="button"
                    accessibilityLabel="重新加载详情与目录"
                  >
                    <AppText variant="footnote">重新加载详情与目录</AppText>
                  </Pressable>

                  <View
                    style={[styles.sheetMenuDivider, { backgroundColor: theme.colors.separator }]}
                  />

                  <Pressable
                    onPress={() => {
                      setTocMenuOpen(false);

                      if (shelfBookId) {
                        closeToc();
                        router.push({ pathname: '/reader/[id]', params: { id: shelfBookId } });
                        return;
                      }

                      void handleAddToShelf();
                    }}
                    disabled={adding}
                    style={styles.sheetMenuItem}
                    accessibilityRole="button"
                    accessibilityLabel={shelfBookId ? '开始阅读' : '加入书架'}
                  >
                    <AppText variant="footnote" color={adding ? 'tertiaryLabel' : 'label'}>
                      {shelfBookId ? '开始阅读' : adding ? '正在加入书架' : '加入书架'}
                    </AppText>
                  </Pressable>
                </View>
              </>
            ) : null}
          </View>
        </View>
      </Modal>

      <Modal
        visible={contentOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setContentOpen(false)}
      >
        <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
          <View
            style={[
              styles.modalHeader,
              {
                borderBottomColor: theme.colors.separator,
                paddingHorizontal: theme.spacing.xl,
              },
            ]}
          >
            <AppText variant="headline" numberOfLines={1} style={styles.modalTitle}>
              {contentTitle}
            </AppText>

            <Pressable
              onPress={() => setContentOpen(false)}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="关闭正文"
            >
              <X size={20} color={theme.colors.label} strokeWidth={2} />
            </Pressable>
          </View>

          {contentLoading ? (
            <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
              <ActivityIndicator color={theme.colors.accent} />
              <AppText variant="footnote" color="secondaryLabel">
                正在请求正文
              </AppText>
            </View>
          ) : contentError ? (
            <View style={{ padding: theme.spacing.xl }}>
              <AppText variant="subheadline" color="danger">
                正文解析失败
              </AppText>
              <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: 6 }}>
                {contentError}
              </AppText>
            </View>
          ) : (
            <ScrollView contentContainerStyle={{ padding: theme.spacing.xl }}>
              <AppText style={{ fontSize: 17, lineHeight: 30, color: theme.colors.label }}>
                {contentText}
              </AppText>
            </ScrollView>
          )}
        </View>
      </Modal>

      {editOpen && shelfBookId && boundShelfBook ? (
        <BookInfoEditModal
          bookId={shelfBookId}
          book={boundShelfBook}
          onClose={() => setEditOpen(false)}
          onSaved={() => refreshShelfBook(shelfBookId)}
        />
      ) : null}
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
  cover: {
    width: 96,
    height: 132,
  },
  heroInfo: {
    flex: 1,
    gap: 6,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  actionItem: {
    flex: 1,
  },
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    width: '100%',
    overflow: 'hidden',
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetHeaderSpacer: {
    flex: 1,
  },
  sheetHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 18,
  },
  sheetMenu: {
    position: 'absolute',
    minWidth: 190,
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
  sheetMenuItem: {
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  sheetMenuDivider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 12,
  },
  tocBook: {
    paddingTop: 12,
    paddingBottom: 12,
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tocBookRow: {
    flexDirection: 'row',
    gap: 12,
  },
  tocCover: {
    width: 64,
    height: 88,
  },
  tocBookInfo: {
    flex: 1,
    justifyContent: 'center',
    gap: 4,
  },
  tocAuthorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  tocAuthorText: {
    flexShrink: 1,
  },
  tocRow: {
    height: 62,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    gap: 8,
  },
  tocRowText: {
    flex: 1,
  },
  tocListWrap: {
    flex: 1,
  },
  tocScrollbar: {
    position: 'absolute',
    top: 4,
    bottom: 4,
    right: 2,
    width: 6,
    borderRadius: 3,
  },
  tocScrollbarThumb: {
    width: 6,
    borderRadius: 3,
  },
  tocVolumeRow: {
    height: 40,
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitle: {
    flex: 1,
    marginRight: 12,
  },
});
