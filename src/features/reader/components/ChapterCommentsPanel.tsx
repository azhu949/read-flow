import { Image } from 'expo-image';
import { CircleAlert, Globe, RotateCw, X } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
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
  loadChapterCommentReplies,
  loadChapterCommentSummary,
  type ChapterCommentBookInfo,
  type ChapterCommentChapterInfo,
  type ChapterCommentItem,
  type ChapterCommentKind,
  type ChapterCommentSummary,
} from '@/services/chapterComments';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

import { ReaderImageViewer, type ReaderImageViewerImage } from './ReaderImageViewer';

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
type ReplyStatus = 'idle' | 'loading' | 'error';

/** 加载段评回复所需的请求上下文（reviewQuoteUrl + reviewId + paraIndex 透传） */
interface ReplyRequestContext {
  sourceId: string;
  book: ChapterCommentBookInfo;
  chapter: ChapterCommentChapterInfo;
  paraIndex: number | string | null;
  paraData: unknown;
}

/** 评论条目 id 取回书源真实段评 ID（`source:` 前缀由 mapReviewItemToComment 统一添加） */
function reviewIdFromCommentId(id: string): string | null {
  const trimmed = id.trim();

  if (!trimmed.startsWith('source:')) {
    return null;
  }

  const value = trimmed.slice('source:'.length).trim();

  return value || null;
}

interface CommentRowProps {
  comment: ChapterCommentItem;
  /** 嵌套层级：0 为顶层评论，内嵌回复与分页加载的回复层级更深 */
  depth?: number;
  /** 顶层条目可用的回复请求上下文；为空时只展示响应内嵌的 replies */
  replyContext?: ReplyRequestContext | null;
  onOpenImage: (image: ReaderImageViewerImage) => void;
}

function CommentRow({ comment, depth = 0, replyContext = null, onOpenImage }: CommentRowProps) {
  const theme = useAppTheme();
  const [avatarFailed, setAvatarFailed] = useState(false);
  const replyCount = comment.replyCount ?? null;
  const reviewId = reviewIdFromCommentId(comment.id);
  const canLoadReplies = Boolean(replyContext && reviewId && depth === 0);
  // 详情响应内嵌的 replies 已包含第一页回复，分页从第二页继续
  const inlinePageCount = (comment.replies?.length ?? 0) > 0 ? 1 : 0;
  const [extraReplies, setExtraReplies] = useState<ChapterCommentItem[]>([]);
  const [loadedPages, setLoadedPages] = useState(0);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [replyStatus, setReplyStatus] = useState<ReplyStatus>('idle');
  const [replyError, setReplyError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const loadingRepliesRef = useRef(false);

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  // 分页加载的回复按 id 去重后追加到内嵌回复之后
  const replies = useMemo(() => {
    const seen = new Set<string>();
    const merged: ChapterCommentItem[] = [];

    for (const item of [...(comment.replies ?? []), ...extraReplies]) {
      if (seen.has(item.id)) {
        continue;
      }

      seen.add(item.id);
      merged.push(item);
    }

    return merged;
  }, [comment.replies, extraReplies]);
  const loadedPage = inlinePageCount + loadedPages;

  // 计数缺失时无法预估剩余条数，改为展示无计数的「查看更多回复」，由本次是否返回新数据决定是否继续
  const remaining = replyCount === null ? null : Math.max(0, replyCount - replies.length);
  const showExpand = canLoadReplies && !reachedEnd && (remaining === null || remaining > 0);

  const loadReplies = async (page: number) => {
    if (!replyContext || !reviewId || loadingRepliesRef.current) {
      return;
    }

    loadingRepliesRef.current = true;
    setReplyStatus('loading');
    setReplyError(null);

    try {
      const items = await loadChapterCommentReplies({
        sourceId: replyContext.sourceId,
        book: replyContext.book,
        chapter: replyContext.chapter,
        paraIndex: replyContext.paraIndex,
        paraData: replyContext.paraData,
        reviewId,
        page,
      });

      if (!mountedRef.current) {
        return;
      }

      const knownIds = new Set<string>([
        ...(comment.replies ?? []).map((item) => item.id),
        ...extraReplies.map((item) => item.id),
      ]);
      // 书源不支持回复时服务层返回 null：按没有更多回复收起入口
      const fresh = (items ?? []).filter((item) => {
        if (knownIds.has(item.id)) {
          return false;
        }

        knownIds.add(item.id);
        return true;
      });

      if (items === null || fresh.length === 0) {
        setReachedEnd(true);
      }

      if (fresh.length > 0) {
        setExtraReplies((current) => {
          const seen = new Set(current.map((item) => item.id));
          return [...current, ...fresh.filter((item) => !seen.has(item.id))];
        });
      }

      setLoadedPages((value) => value + 1);
      setReplyStatus('idle');
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }

      setReplyError(getErrorMessage(error));
      setReplyStatus('error');
    } finally {
      loadingRepliesRef.current = false;
    }
  };

  // 计数缺失时不显示具体条数，避免出现「展开 0 条回复」
  const expandLabel =
    replyStatus === 'error'
      ? '重试加载回复'
      : remaining === null
        ? '查看更多回复'
        : `展开 ${remaining} 条回复`;
  const avatarUrl = comment.avatarUrl && !avatarFailed ? comment.avatarUrl : null;
  const initial = comment.author?.trim().slice(0, 1) || '评';
  const badges = comment.badges ?? [];
  const likeCount = comment.likeCount ?? 0;

  return (
    <View style={[styles.row, { paddingVertical: theme.spacing.md }]}>
      {avatarUrl ? (
        <Image
          source={{ uri: avatarUrl }}
          style={[
            styles.avatar,
            depth > 0 ? styles.replyAvatar : null,
            { backgroundColor: theme.colors.fill },
          ]}
          contentFit="cover"
          transition={120}
          onError={() => setAvatarFailed(true)}
        />
      ) : (
        <View
          style={[
            styles.avatar,
            styles.avatarFallback,
            depth > 0 ? styles.replyAvatar : null,
            { backgroundColor: theme.colors.fill },
          ]}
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
          {badges.map((badge, index) => (
            <View
              key={`${badge}-${index}`}
              style={[
                styles.badge,
                { backgroundColor: theme.colors.fill, borderColor: theme.colors.separator },
              ]}
            >
              <AppText variant="caption2" color="secondaryLabel">
                {badge}
              </AppText>
            </View>
          ))}
          {comment.replyToName ? (
            <AppText variant="caption1" color="secondaryLabel">
              回复 {comment.replyToName}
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

        {comment.imageUrl ? (
          <Pressable
            onPress={() =>
              onOpenImage({
                uri: comment.imageUrl ?? '',
                alt: comment.author ? `${comment.author} 的评论图片` : '评论图片',
              })
            }
            accessibilityRole="button"
            accessibilityLabel="查看评论图片"
            style={styles.commentImageWrap}
          >
            <Image
              source={{ uri: comment.imageUrl }}
              style={[styles.commentImage, { backgroundColor: theme.colors.fill }]}
              contentFit="cover"
              transition={120}
            />
          </Pressable>
        ) : null}

        {comment.audioUrl ? (
          <Pressable
            onPress={() => {
              Alert.alert('语音评论', '暂不支持在应用内播放语音评论，可在评论网页中收听。');
            }}
            accessibilityRole="button"
            accessibilityLabel="语音评论"
            style={[
              styles.audioChip,
              { backgroundColor: theme.colors.fill, borderColor: theme.colors.separator },
            ]}
          >
            <AppText variant="caption1" color="accent">
              语音评论
            </AppText>
          </Pressable>
        ) : null}

        {likeCount > 0 ? (
          <AppText variant="caption1" color="secondaryLabel" style={styles.statsText}>
            赞 {likeCount}
          </AppText>
        ) : null}

        {replies.length > 0 ? (
          <View style={[styles.replyList, { borderLeftColor: theme.colors.separator }]}>
            {replies.map((reply) => (
              <CommentRow
                key={reply.id}
                comment={reply}
                depth={depth + 1}
                onOpenImage={onOpenImage}
              />
            ))}
          </View>
        ) : null}

        {showExpand ? (
          replyStatus === 'loading' ? (
            <View style={styles.replyStatus}>
              <ActivityIndicator size="small" color={theme.colors.accent} />
              <AppText variant="caption1" color="secondaryLabel">
                正在加载回复
              </AppText>
            </View>
          ) : (
            <View style={styles.replyStatus}>
              {replyStatus === 'error' && replyError ? (
                <AppText variant="caption1" color="secondaryLabel">
                  {replyError}
                </AppText>
              ) : null}
              <Pressable
                onPress={() => {
                  void loadReplies(loadedPage + 1);
                }}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={expandLabel}
              >
                <AppText variant="footnote" color="accent">
                  {expandLabel}
                </AppText>
              </Pressable>
            </View>
          )
        ) : null}
      </View>
    </View>
  );
}

/**
 * 独立评论面板。
 *
 * 书源配置了 ruleReview 时展示原生评论列表，支持分页加载更多、首屏与加载更多失败重试；
 * 未配置规则或只提供评论网页时回退到网页视图，同样支持失败重试。
 * 新版段评协议下额外展示段落统计（summary）并支持按段评 ID 展开回复列表（replies）。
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
  /** 加载更多后确认没有新增评论：显示终态文案，不再保留“加载更多”按钮 */
  const [moreReachedEnd, setMoreReachedEnd] = useState(false);
  const [listAvailable, setListAvailable] = useState(false);
  const [loadedPage, setLoadedPage] = useState(0);
  const [summary, setSummary] = useState<ChapterCommentSummary | null>(null);
  /** 书源是否支持加载回复（规则源的 reply 规则或 JS 源的 getReviewReplies）；不支持时不渲染展开入口 */
  const [repliesSupported, setRepliesSupported] = useState(false);
  const [viewerImage, setViewerImage] = useState<ReaderImageViewerImage | null>(null);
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

    const book: ChapterCommentBookInfo | null = sourceId
      ? { title: bookTitle, author: bookAuthor, url: bookUrl }
      : null;
    const chapter: ChapterCommentChapterInfo | null = sourceId
      ? { title: chapterTitle, url: chapterUrl, index: chapterIndex }
      : null;

    // 段落统计与评论正文并发读取；规则不完整或请求失败时按无数据隐藏计数，不影响评论区
    if (sourceId) {
      void loadChapterCommentSummary({
        sourceId,
        book,
        chapter,
        paraIndex: resolvedParaIndex,
        paraData: resolvedParaData,
      })
        .then((next) => {
          if (active && loadIdRef.current === loadId) {
            setSummary(next);
          }
        })
        .catch(() => {
          if (active && loadIdRef.current === loadId) {
            setSummary(null);
          }
        });
    }

    const load = async () => {
      try {
        const bootstrap = await loadChapterCommentBootstrap({
          sourceId,
          uri,
          paraIndex: resolvedParaIndex,
          paraData: resolvedParaData,
          book,
          chapter,
        });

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
          setMoreReachedEnd(false);
          setRepliesSupported(bootstrap.supportsReplies);
          return;
        }

        setLoadedPage(0);
        setRepliesSupported(false);

        if (!bootstrap.pageUrl) {
          setErrorMessage('没有可用的评论地址');
          setMode('error');
          return;
        }

        setPageUrl(bootstrap.pageUrl);
        setMode('web');
      } catch (error) {
        if (!active || loadIdRef.current !== loadId) {
          return;
        }

        setErrorMessage(getErrorMessage(error));
        setMode('error');
        setLoadedPage(0);
        setRepliesSupported(false);
      }
    };

    void load();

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
    setMoreReachedEnd(false);
    setListAvailable(false);
    setLoadedPage(0);
    setSummary(null);
    setRepliesSupported(false);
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

        // 以本次实际新增条数判定是否还有下一页：源忽略 page 或末页重复返回同一批数据时收敛为终态
        const knownIds = new Set(comments.map((item) => item.id));
        const additions = page.comments.filter((item) => !knownIds.has(item.id));

        if (additions.length === 0) {
          setNextPageUrl(null);
          setMoreReachedEnd(true);
          setMoreStatus('idle');
          return;
        }

        setComments((current) => {
          const currentIds = new Set(current.map((item) => item.id));
          return [...current, ...additions.filter((item) => !currentIds.has(item.id))];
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

  const chapterCount = summary?.counts?.[-1] ?? 0;
  const paraIndexNumber =
    resolvedParaIndex === null || resolvedParaIndex === '' ? Number.NaN : Number(resolvedParaIndex);
  const paraCount = Number.isFinite(paraIndexNumber)
    ? (summary?.counts?.[paraIndexNumber] ?? 0)
    : 0;
  const showSummary = chapterCount > 0 || paraCount > 0;

  // 只有确认书源支持回复时才提供回复请求上下文，否则每条顶层评论都会出现点击后即消失的「查看更多回复」
  const replyContext: ReplyRequestContext | null =
    sourceId && repliesSupported
      ? {
          sourceId,
          book: { title: bookTitle, author: bookAuthor, url: bookUrl },
          chapter: { title: chapterTitle, url: chapterUrl, index: chapterIndex },
          paraIndex: resolvedParaIndex,
          paraData: resolvedParaData,
        }
      : null;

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
      ) : moreReachedEnd && comments.length > 0 ? (
        <AppText variant="footnote" color="secondaryLabel">
          没有更多评论
        </AppText>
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

          {showSummary ? (
            <View
              style={[
                styles.summaryRow,
                {
                  borderBottomColor: theme.colors.separator,
                  paddingHorizontal: theme.spacing.lg,
                },
              ]}
            >
              {chapterCount > 0 ? (
                <View style={[styles.summaryBubble, { backgroundColor: theme.colors.fill }]}>
                  <AppText variant="caption1" color="secondaryLabel">
                    本章 {chapterCount} 条
                  </AppText>
                </View>
              ) : null}
              {paraCount > 0 ? (
                <View style={[styles.summaryBubble, { backgroundColor: theme.colors.fill }]}>
                  <AppText variant="caption1" color="secondaryLabel">
                    本段 {paraCount} 条
                  </AppText>
                </View>
              ) : null}
            </View>
          ) : null}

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
                renderItem={({ item }) => (
                  <CommentRow
                    comment={item}
                    replyContext={replyContext}
                    onOpenImage={setViewerImage}
                  />
                )}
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

      {viewerImage ? (
        <ReaderImageViewer image={viewerImage} onClose={() => setViewerImage(null)} />
      ) : null}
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
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  summaryBubble: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 10,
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
  replyAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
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
  badge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  content: {
    marginTop: 4,
  },
  commentImageWrap: {
    marginTop: 8,
    alignSelf: 'flex-start',
  },
  commentImage: {
    width: 96,
    height: 96,
    borderRadius: 8,
  },
  audioChip: {
    marginTop: 8,
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  statsText: {
    marginTop: 6,
  },
  replyList: {
    marginTop: 6,
    paddingLeft: 12,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  replyStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 8,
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
