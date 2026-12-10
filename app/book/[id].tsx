import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import {
  Bookmark as BookmarkIcon,
  BookOpen,
  ChevronLeft,
  LibraryBig,
  RefreshCw,
} from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Screen } from '@/components/ui/Screen';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { deleteBook } from '@/services/bookshelf';
import { refreshOnlineBook } from '@/services/onlineBook';
import { loadBookDetail, type BookDetailData } from '@/services/reader';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';
import { formatCount, formatPercent, formatRelativeTime } from '@/utils/format';

/** 详情页目录最多展示的章节数，其余进入阅读器的目录查看 */
const CATALOG_PREVIEW_COUNT = 30;

export default function BookDetailScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const bookId = typeof params.id === 'string' ? params.id : '';

  const [status, setStatus] = useState<AsyncStatus>('idle');
  const [detail, setDetail] = useState<BookDetailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!bookId) {
      setStatus('error');
      setError('缺少书籍参数');
      return;
    }

    setStatus((previous) => (previous === 'success' ? previous : 'loading'));

    try {
      const data = await loadBookDetail(bookId);
      setDetail(data);
      setError(null);
      setStatus('success');
    } catch (loadError) {
      setError(getErrorMessage(loadError));
      setStatus('error');
    }
  }, [bookId]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const openChapter = useCallback(
    (chapterIndex: number) => {
      router.push({
        pathname: '/reader/[id]',
        params: { id: bookId, chapter: String(chapterIndex) },
      });
    },
    [bookId, router],
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/bookshelf');
  };

  const book = detail?.book;

  const handleCheckUpdate = useCallback(async () => {
    if (!book || refreshing) {
      return;
    }

    setRefreshing(true);

    try {
      const result = await refreshOnlineBook(book.id);
      await load();

      Alert.alert(
        result.addedCount > 0 ? '目录已更新' : '暂无更新',
        result.addedCount > 0
          ? `新增 ${result.addedCount} 章，最新章节：${result.latestChapterTitle ?? '未知'}`
          : '当前目录已是最新',
      );
    } catch (refreshError) {
      Alert.alert('检查更新失败', getErrorMessage(refreshError));
    } finally {
      setRefreshing(false);
    }
  }, [book, load, refreshing]);

  const performDelete = async (bookIdToDelete: string) => {
    try {
      await deleteBook(bookIdToDelete);
      router.replace('/(tabs)/bookshelf');
    } catch (deleteError) {
      Alert.alert('删除失败', getErrorMessage(deleteError));
    }
  };

  const confirmDelete = () => {
    if (!book) {
      return;
    }

    Alert.alert('删除书籍', `确定删除《${book.title}》？章节目录与阅读进度会一并移除。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void performDelete(book.id);
        },
      },
    ]);
  };
  const chapters = detail?.chapters ?? [];
  const progress = detail?.progress ?? null;
  const bookmarks = detail?.bookmarks ?? [];

  const chapterTitles = useMemo(() => {
    const map = new Map<string, string>();

    (detail?.chapters ?? []).forEach((chapter) => map.set(chapter.id, chapter.title));

    return map;
  }, [detail]);

  const visibleChapters = chapters.slice(0, CATALOG_PREVIEW_COUNT);
  const hasMoreChapters = chapters.length > CATALOG_PREVIEW_COUNT;
  const currentChapterIndex = progress?.chapterIndex ?? 0;

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
      </View>

      {status === 'error' ? (
        <EmptyState
          icon={LibraryBig}
          title="书籍加载失败"
          description={error ?? '请稍后重试'}
          actionLabel="重试"
          onActionPress={load}
        />
      ) : !book ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            正在读取书籍
          </AppText>
        </View>
      ) : (
        <>
          <View style={[styles.hero, { marginTop: theme.spacing.lg }]}>
            <BookCover
              title={book.title}
              author={book.author ?? undefined}
              toneIndex={coverToneIndex(book.id, theme.coverTones.length)}
              width={132}
              height={184}
              borderRadius={theme.radius.sm}
            />
          </View>

          <AppText variant="title2" style={[styles.title, { marginTop: theme.spacing.xl }]}>
            {book.title}
          </AppText>

          <AppText variant="subheadline" color="secondaryLabel" style={styles.centered}>
            {book.author ??
              (book.format === 'txt'
                ? '本地 TXT 书籍'
                : book.format === 'epub'
                  ? '本地 EPUB 书籍'
                  : book.format === 'online'
                    ? '在线书籍'
                    : '未知作者')}
          </AppText>

          <AppText
            variant="footnote"
            color="tertiaryLabel"
            style={[styles.centered, { marginTop: theme.spacing.xs }]}
          >
            {book.totalChapters} 章
            {book.wordCount === null ? '' : ` · ${formatCount(book.wordCount)} 字`}
          </AppText>

          <View style={{ marginTop: theme.spacing.xl }}>
            <AppButton
              label={progress ? '继续阅读' : '开始阅读'}
              icon={BookOpen}
              onPress={() => openChapter(currentChapterIndex)}
              disabled={chapters.length === 0}
            />
          </View>

          {progress ? (
            <View style={{ marginTop: theme.spacing.lg }}>
              <ProgressBar ratio={progress.percent} />
              <AppText
                variant="caption1"
                color="secondaryLabel"
                style={{ marginTop: theme.spacing.xs }}
              >
                已读 {formatPercent(progress.percent)} · 第 {progress.chapterIndex + 1} 章
              </AppText>
            </View>
          ) : null}

          {book.format === 'online' ? (
            <View style={{ marginTop: theme.spacing.lg }}>
              <Card padded={false}>
                <ListRow
                  icon={RefreshCw}
                  title="检查更新"
                  subtitle={
                    book.latestChapterTitle
                      ? `最新章节：${book.latestChapterTitle}`
                      : '从书源重新同步章节目录'
                  }
                  trailing={refreshing ? '同步中' : undefined}
                  onPress={() => {
                    void handleCheckUpdate();
                  }}
                />
              </Card>
            </View>
          ) : null}

          <View style={{ marginTop: theme.layout.sectionGap }}>
            <View style={styles.sectionHeader}>
              <AppText variant="headline">目录</AppText>
              <AppText variant="footnote" color="secondaryLabel">
                共 {chapters.length} 章
              </AppText>
            </View>

            {chapters.length === 0 ? (
              <Card style={{ marginTop: theme.spacing.md }}>
                <AppText variant="subheadline" color="secondaryLabel">
                  这本书还没有可用章节
                </AppText>
              </Card>
            ) : (
              <Card padded={false} style={{ marginTop: theme.spacing.md }}>
                {visibleChapters.map((chapter, index) => (
                  <ListRow
                    key={chapter.id}
                    title={chapter.title}
                    trailing={index === currentChapterIndex && progress ? '上次读到' : undefined}
                    onPress={() => openChapter(index)}
                    showDivider={index < visibleChapters.length - 1 || hasMoreChapters}
                  />
                ))}
              </Card>
            )}

            {hasMoreChapters ? (
              <View style={{ marginTop: theme.spacing.md }}>
                <AppButton
                  label={`查看全部 ${chapters.length} 章`}
                  variant="plain"
                  onPress={() => openChapter(currentChapterIndex)}
                />
              </View>
            ) : null}
          </View>

          {bookmarks.length > 0 ? (
            <View style={{ marginTop: theme.layout.sectionGap }}>
              <View style={styles.sectionHeader}>
                <AppText variant="headline">书签</AppText>
                <AppText variant="footnote" color="secondaryLabel">
                  共 {bookmarks.length} 条
                </AppText>
              </View>

              <Card padded={false} style={{ marginTop: theme.spacing.md }}>
                {bookmarks.map((bookmark, index) => (
                  <ListRow
                    key={bookmark.id}
                    icon={BookmarkIcon}
                    title={
                      chapterTitles.get(bookmark.chapterId ?? '') ??
                      `第 ${bookmark.chapterIndex + 1} 章`
                    }
                    subtitle={formatRelativeTime(bookmark.createdAt)}
                    onPress={() => openChapter(bookmark.chapterIndex)}
                    showDivider={index < bookmarks.length - 1}
                  />
                ))}
              </Card>
            </View>
          ) : null}

          <View style={{ marginTop: theme.layout.sectionGap }}>
            <Card padded={false}>
              <ListRow
                title="删除书籍"
                subtitle="同时移除章节目录、书签、阅读进度与本地文件"
                destructive
                onPress={confirmDelete}
              />
            </Card>
          </View>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  hero: {
    alignItems: 'center',
  },
  title: {
    textAlign: 'center',
  },
  centered: {
    textAlign: 'center',
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
});
