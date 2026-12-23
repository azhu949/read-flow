import { Image } from 'expo-image';
import { CircleAlert, Globe, RotateCw, X } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { ReviewWebView } from '@/components/ui/ReviewWebView';
import {
  loadChapterCommentBootstrap,
  loadChapterCommentPage,
  type ChapterCommentItem,
  type ChapterCommentKind,
} from '@/services/chapterComments';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

export interface ChapterCommentsPanelProps {
  /** 正文段评/本章说气泡给出的评论地址 */
  uri: string;
  kind: ChapterCommentKind;
  sourceId: string | null;
  bookTitle: string | null;
  bookAuthor: string | null;
  bookUrl: string | null;
  chapterTitle: string | null;
  chapterUrl: string | null;
  chapterIndex: number | null;
  /** 段评所在正文段落序号（新版段评协议 paraIndex），缺省时尝试从气泡地址解析 */
  paraIndex?: number | string | null;
  /** 段评所在段落文本（新版段评协议 paraData），缺省时回落段落序号 */
  paraData?: unknown;
  onClose: () => void;
}

/** 从气泡地址的查询参数里解析段落序号与段落数据，供新版段评详情协议使用 */
function parseReviewUriParagraph(uri: string): {
  paraIndex: string | null;
  paraData: string | null;
} {
  const queryStart = uri.indexOf('?');

  if (queryStart < 0) {
    return { paraIndex: null, paraData: null };
  }

  const query = uri.slice(queryStart + 1).split('#')[0] ?? '';
  const params = new Map<string, string>();

  query.split('&').forEach((pair) => {
    const separator = pair.indexOf('=');

    if (separator <= 0) {
      return;
    }

    const rawKey = pair.slice(0, separator);
    const rawValue = pair.slice(separator + 1);
    let key = rawKey;
    let value = rawValue;

    try {
      key = decodeURIComponent(rawKey);
    } catch {
      key = rawKey;
    }

    try {
      value = decodeURIComponent(rawValue.replace(/\+/g, ' '));
    } catch {
      value = rawValue;
    }

    const normalizedKey = key.trim().toLowerCase();
    const normalizedValue = value.trim();

    if (normalizedKey && normalizedValue && !params.has(normalizedKey)) {
      params.set(normalizedKey, normalizedValue);
    }
  });

  const read = (...keys: string[]): string | null => {
    for (const key of keys) {
      const value = params.get(key);

      if (value) {
        return value;
      }
    }

    return null;
  };

  return {
    paraIndex: read('paraindex', 'para_index', 'para', 'paragraphindex', 'paragraph'),
    paraData: read('paradata', 'para_data'),
  };
}

type PanelMode = 'loading' | 'list' | 'web' | 'error';
type MoreStatus = 'idle' | 'loading' | 'error';

function CommentRow({ comment }: { comment: ChapterCommentItem }) {
  const theme = useAppTheme();
  const [avatarFailed, setAvatarFailed] = useState(false);
  const avatarUrl = comment.avatarUrl && !avatarFailed ? comment.avatarUrl : null;
  const initial = comment.author?.trim().slice(0, 1) || '评';

  return (
    <View style={[styles.row, { paddingVertical: theme.spacing.md }]}>
      {avatarUrl ? (
        <Image
          source={{ uri: avatarUrl }}
          style={[styles.avatar, { backgroundColor: theme.colors.fill }]}
          contentFit="cover"
          transition={120}
          onError={() => setAvatarFailed(true)}
        />
      ) : (
        <View
          style={[styles.avatar, styles.avatarFallback, { backgroundColor: theme.colors.fill }]}
        >
          <AppText variant="footnote" color="secondaryLabel">
            {initial}
          </AppText>
        </View>
      )}

      <View style={styles.rowBody}>
        <View style={styles.metaRow}>
          {comment.author ? (
            <AppText variant="footnote" style={styles.author}>
              {comment.author}
            </AppText>
          ) : null}
          {comment.postedAt ? (
            <AppText variant="caption1" color="secondaryLabel">
              {comment.postedAt}
            </AppText>
          ) : null}
        </View>
        <AppText variant="subheadline" style={styles.content}>
          {comment.content}
        </AppText>
      </View>
    </View>
  );
}

/**
 * 独立评论面板。
 *
 * 书源配置了 ruleReview 时展示原生评论列表，支持分页加载更多、首屏与加载更多失败重试；
 * 未配置规则或只提供评论网页时回退到网页视图，同样支持失败重试。
 */
export function ChapterCommentsPanel({
  uri,
  kind,
  sourceId,
  bookTitle,
  bookAuthor,
  bookUrl,
  chapterTitle,
  chapterUrl,
  chapterIndex,
  paraIndex,
  paraData,
  onClose,
}: ChapterCommentsPanelProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [mode, setMode] = useState<PanelMode>('loading');
  const [comments, setComments] = useState<ChapterCommentItem[]>([]);
  const [nextPageUrl, setNextPageUrl] = useState<string | null>(null);
  const [pageUrl, setPageUrl] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [moreStatus, setMoreStatus] = useState<MoreStatus>('idle');
  const [moreError, setMoreError] = useState<string | null>(null);
  const [listAvailable, setListAvailable] = useState(false);
  const [loadedPage, setLoadedPage] = useState(0);
  const loadIdRef = useRef(0);
  const fallbackUri = /^https?:\/\//i.test(uri.trim()) ? uri.trim() : null;
  const uriParagraph = parseReviewUriParagraph(uri);
  const resolvedParaIndex = uriParagraph.paraIndex ?? paraIndex ?? null;
  const resolvedParaData = uriParagraph.paraData ?? paraData ?? null;
  const title = kind === 'chapter' ? '本章说' : '段评';

  useEffect(() => {
    const loadId = loadIdRef.current + 1;
    loadIdRef.current = loadId;
    let active = true;

    void loadChapterCommentBootstrap({
      sourceId,
      uri,
      paraIndex: resolvedParaIndex,
      paraData: resolvedParaData,
      book: sourceId ? { title: bookTitle, author: bookAuthor, url: bookUrl } : null,
      chapter: sourceId ? { title: chapterTitle, url: chapterUrl, index: chapterIndex } : null,
    })
      .then((bootstrap) => {
        if (!active || loadIdRef.current !== loadId) {
          return;
        }

        if (bootstrap.mode === 'list' && bootstrap.page) {
          setComments(bootstrap.page.comments);
          setNextPageUrl(bootstrap.page.nextPageUrl);
          setPageUrl(bootstrap.pageUrl);
          setListAvailable(true);
          setMode('list');
          setLoadedPage(1);
          return;
        }

        setLoadedPage(0);

        if (!bootstrap.pageUrl) {
          setErrorMessage('没有可用的评论地址');
          setMode('error');
          return;
        }

        setPageUrl(bootstrap.pageUrl);
        setMode('web');
      })
      .catch((error: unknown) => {
        if (!active || loadIdRef.current !== loadId) {
          return;
        }

        setErrorMessage(getErrorMessage(error));
        setMode('error');
        setLoadedPage(0);
      });

    return () => {
      active = false;
    };
  }, [
    attempt,
    bookAuthor,
    bookTitle,
    bookUrl,
    chapterIndex,
    chapterTitle,
    chapterUrl,
    sourceId,
    uri,
    resolvedParaIndex,
    resolvedParaData,
  ]);

  const handleRetry = () => {
    setMode('loading');
    setComments([]);
    setNextPageUrl(null);
    setPageUrl(null);
    setErrorMessage(null);
    setMoreStatus('idle');
    setMoreError(null);
    setListAvailable(false);
    setLoadedPage(0);
    setAttempt((value) => value + 1);
  };

  const handleLoadMore = () => {
    if (!sourceId || !nextPageUrl || moreStatus === 'loading') {
      return;
    }

    const loadId = loadIdRef.current;
    setMoreStatus('loading');
    setMoreError(null);

    void loadChapterCommentPage({
      sourceId,
      book: { title: bookTitle, author: bookAuthor, url: bookUrl },
      chapter: { title: chapterTitle, url: chapterUrl, index: chapterIndex },
      paraIndex: resolvedParaIndex,
      paraData: resolvedParaData,
      pageUrl: nextPageUrl,
      page: loadedPage + 1,
    })
      .then((page) => {
        if (loadIdRef.current !== loadId) {
          return;
        }

        setComments((current) => {
          const seen = new Set(current.map((item) => item.id));
          const additions = page.comments.filter((item) => !seen.has(item.id));
          return additions.length > 0 ? [...current, ...additions] : current;
        });
        setNextPageUrl(page.nextPageUrl);
        setLoadedPage((value) => value + 1);
        setMoreStatus('idle');
      })
      .catch((error: unknown) => {
        if (loadIdRef.current !== loadId) {
          return;
        }

        setMoreError(getErrorMessage(error));
        setMoreStatus('error');
      });
  };

  const openFallbackWeb = () => {
    if (!fallbackUri) {
      return;
    }

    setPageUrl(fallbackUri);
    setErrorMessage(null);
    setMode('web');
  };

  const renderListFooter = () => (
    <View style={[styles.listFooter, { gap: theme.spacing.md }]}>
      {nextPageUrl ? (
        moreStatus === 'loading' ? (
          <View style={styles.moreLoading}>
            <ActivityIndicator color={theme.colors.accent} />
            <AppText variant="footnote" color="secondaryLabel">
              正在加载更多评论
            </AppText>
          </View>
        ) : (
          <>
            {moreStatus === 'error' && moreError ? (
              <AppText variant="footnote" color="secondaryLabel" style={styles.moreError}>
                {moreError}
              </AppText>
            ) : null}
            <AppButton
              label={moreStatus === 'error' ? '重试加载更多' : '加载更多'}
              variant="secondary"
              icon={moreStatus === 'error' ? RotateCw : undefined}
              onPress={handleLoadMore}
            />
          </>
        )
      ) : null}

      {pageUrl ? (
        <AppButton
          label="打开评论网页"
          variant="plain"
          icon={Globe}
          onPress={() => setMode('web')}
        />
      ) : null}
    </View>
  );

  return (
    <Modal transparent animationType="slide" visible statusBarTranslucent onRequestClose={onClose}>
      <View style={[styles.overlay, { backgroundColor: theme.colors.overlay }]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityLabel="关闭评论"
        />

        <View
          style={[
            styles.sheet,
            {
              height: Math.min(height * 0.8, 760),
              paddingBottom: insets.bottom,
              backgroundColor: theme.colors.surface,
              borderTopLeftRadius: theme.radius.xl,
              borderTopRightRadius: theme.radius.xl,
            },
          ]}
        >
          <View
            style={[
              styles.header,
              {
                borderBottomColor: theme.colors.separator,
                paddingHorizontal: theme.spacing.lg,
                paddingVertical: theme.spacing.md,
              },
            ]}
          >
            <View style={styles.headerTitleBlock}>
              <AppText variant="headline">{title}</AppText>
              <AppText
                variant="caption1"
                color="secondaryLabel"
                numberOfLines={1}
                style={styles.subtitle}
              >
                {chapterTitle ?? '本章评论'}
              </AppText>
            </View>

            <View style={styles.headerActions}>
              {mode === 'web' && listAvailable ? (
                <Pressable
                  onPress={() => setMode('list')}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel="返回评论列表"
                  style={styles.headerAction}
                >
                  <AppText variant="footnote" color="accent">
                    返回列表
                  </AppText>
                </Pressable>
              ) : null}
              <Pressable
                onPress={onClose}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="关闭评论"
                style={styles.headerAction}
              >
                <X size={20} strokeWidth={2.2} color={theme.colors.secondaryLabel} />
              </Pressable>
            </View>
          </View>

          <View style={styles.body}>
            {mode === 'loading' ? (
              <View style={styles.center}>
                <ActivityIndicator color={theme.colors.accent} />
                <AppText variant="footnote" color="secondaryLabel" style={styles.stateHint}>
                  正在加载评论
                </AppText>
              </View>
            ) : null}

            {mode === 'error' ? (
              <View style={[styles.center, { padding: theme.spacing.xl, gap: theme.spacing.md }]}>
                <CircleAlert size={30} color={theme.colors.secondaryLabel} strokeWidth={1.8} />
                <AppText variant="subheadline" color="secondaryLabel" style={styles.stateMessage}>
                  {errorMessage ?? '加载评论失败'}
                </AppText>
                <View style={styles.errorActions}>
                  {fallbackUri ? (
                    <AppButton
                      label="打开评论网页"
                      variant="plain"
                      icon={Globe}
                      onPress={openFallbackWeb}
                    />
                  ) : null}
                  <AppButton
                    label="重试"
                    variant="secondary"
                    icon={RotateCw}
                    onPress={handleRetry}
                  />
                </View>
              </View>
            ) : null}

            {mode === 'web' && pageUrl ? (
              <ReviewWebView key={pageUrl} uri={pageUrl} style={styles.web} />
            ) : null}

            {mode === 'list' ? (
              <FlatList
                data={comments}
                keyExtractor={(item) => item.id}
                renderItem={({ item }) => <CommentRow comment={item} />}
                ItemSeparatorComponent={() => (
                  <View style={[styles.separator, { backgroundColor: theme.colors.separator }]} />
                )}
                contentContainerStyle={{
                  paddingHorizontal: theme.spacing.lg,
                  paddingBottom: theme.spacing.xxl,
                  flexGrow: comments.length === 0 ? 1 : undefined,
                }}
                ListEmptyComponent={
                  nextPageUrl ? undefined : (
                    <View style={[styles.center, { paddingVertical: theme.spacing.huge }]}>
                      <AppText variant="subheadline" color="secondaryLabel">
                        本章暂无评论
                      </AppText>
                    </View>
                  )
                }
                ListFooterComponent={renderListFooter}
              />
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    width: '100%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitleBlock: {
    flex: 1,
    minWidth: 0,
  },
  subtitle: {
    marginTop: 2,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  headerAction: {
    minHeight: 24,
    justifyContent: 'center',
  },
  body: {
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stateHint: {
    marginTop: 10,
  },
  stateMessage: {
    textAlign: 'center',
  },
  errorActions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 12,
    marginTop: 4,
  },
  web: {
    flex: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
  },
  avatarFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  author: {
    fontWeight: '600',
  },
  content: {
    marginTop: 4,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
  },
  listFooter: {
    alignItems: 'center',
    paddingTop: 16,
  },
  moreLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  moreError: {
    textAlign: 'center',
  },
});
