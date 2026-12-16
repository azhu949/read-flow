import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import {
  BookOpen,
  ChevronLeft,
  CircleDot,
  Download,
  FileText,
  Heart,
  ImagePlus,
  Pencil,
  RefreshCw,
  Share,
  Trash2,
  X,
} from 'lucide-react-native';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import { ActionSheet, type ActionSheetOption } from '@/components/ui/ActionSheet';
import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Screen } from '@/components/ui/Screen';
import type { Book, BookStatus, ReadingProgress } from '@/domain';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import {
  deleteBook,
  loadBookOverview,
  setBookFavorite,
  setBookStatus,
  updateBookInfo,
} from '@/services/bookshelf';
import { deleteBookCoverFile, pickBookCoverFromLibrary } from '@/services/bookCover';
import { refreshOnlineBook } from '@/services/onlineBook';
import { exportBookFile } from '@/services/bookExport';
import { convertRssSourceToBook } from '@/services/rssToBook';
import { findRssSourceByUrl } from '@/services/rssSources';
import { rebuildTxtChapters } from '@/services/txtImport';
import { useAppStore } from '@/stores/appStore';
import { useTxtTocRulesStore } from '@/stores/txtTocRulesStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import { formatCount, formatPercent, formatRelativeTime } from '@/utils/format';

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

/**
 * 书籍详情页。
 *
 * 书架点击书籍后先进入这里，统一提供阅读入口、收藏与状态切换，
 * 以及书名、作者、封面、简介的编辑能力。
 */
export default function BookDetailScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const bookId = typeof params.id === 'string' ? params.id : '';
  const missingParams = bookId.length === 0;
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);

  const [overview, setOverview] = useState<BookOverviewState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusSheetOpen, setStatusSheetOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [rebuildBusy, setRebuildBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  /** 删除成功后不再重新读取已不存在的书籍 */
  const removedRef = useRef(false);
  /** 本次编辑里从相册选择、尚未保存的临时封面文件 */
  const pendingCoverRef = useRef<string | null>(null);

  const [draftTitle, setDraftTitle] = useState('');
  const [draftAuthor, setDraftAuthor] = useState('');
  const [draftCoverUrl, setDraftCoverUrl] = useState('');
  const [draftIntro, setDraftIntro] = useState('');
  const [coverPicking, setCoverPicking] = useState(false);

  const reload = useCallback(async () => {
    const data = await loadBookOverview(bookId);
    setOverview({ bookId, book: data.book, progress: data.progress });
    setError(null);
  }, [bookId]);

  useFocusEffect(
    useCallback(() => {
      if (missingParams || bootstrapStatus !== 'ready' || removedRef.current) {
        return;
      }

      let active = true;
      setError(null);

      loadBookOverview(bookId)
        .then((data) => {
          if (active) {
            setOverview({ bookId, book: data.book, progress: data.progress });
          }
        })
        .catch((loadError) => {
          if (active) {
            setError(getErrorMessage(loadError));
          }
        });

      return () => {
        active = false;
      };
    }, [bookId, bootstrapStatus, missingParams]),
  );

  const data = overview?.bookId === bookId ? overview : null;
  const book = data?.book ?? null;
  const progress = data?.progress ?? null;

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/bookshelf');
  };

  const openReader = () => {
    router.push({ pathname: '/reader/[id]', params: { id: bookId } });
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

      if (result.addedCount > 0) {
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

  const handleRebuildChapters = () => {
    if (!book || rebuildBusy || book.format !== 'txt') {
      return;
    }

    Alert.alert(
      '重新分章',
      `将按当前 TXT 目录规则重建《${book.title}》的目录。\n\n本书正文缓存会被清空；阅读进度按章节序号近似保留，新目录更短时回到第一章；原有划线会从正文隐藏，数据仍保留在划线列表里。`,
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

    setDraftTitle(book.title);
    setDraftAuthor(book.author ?? '');
    setDraftCoverUrl(book.coverUrl ?? '');
    setDraftIntro(book.intro ?? '');
    pendingCoverRef.current = null;
    setEditOpen(true);
  };

  const discardPendingCover = () => {
    const pendingCoverUri = pendingCoverRef.current;
    pendingCoverRef.current = null;

    if (pendingCoverUri) {
      void deleteBookCoverFile(pendingCoverUri);
    }
  };

  const closeEdit = () => {
    if (saving) {
      return;
    }

    discardPendingCover();
    setEditOpen(false);
  };

  const handlePickCover = async () => {
    if (!book || coverPicking || saving) {
      return;
    }

    setCoverPicking(true);

    try {
      const result = await pickBookCoverFromLibrary(bookId);

      if (result.status === 'denied') {
        Alert.alert('无法访问相册', '请在系统设置中允许 ReadFlow 访问照片后重试。');
        return;
      }

      if (result.status === 'canceled') {
        return;
      }

      discardPendingCover();
      pendingCoverRef.current = result.uri;
      setDraftCoverUrl(result.uri);
    } catch (pickError) {
      Alert.alert('选择封面失败', getErrorMessage(pickError));
    } finally {
      setCoverPicking(false);
    }
  };

  const handleClearCover = () => {
    if (saving) {
      return;
    }

    discardPendingCover();
    setDraftCoverUrl('');
  };

  const handleSaveInfo = async () => {
    if (!book || saving) {
      return;
    }

    if (!draftTitle.trim()) {
      Alert.alert('书名不能为空', '请填写书名后再保存。');
      return;
    }

    const previousCoverUrl = book.coverUrl ?? null;
    const pendingCoverUri = pendingCoverRef.current;
    const nextCoverUrl = draftCoverUrl.trim() || null;

    setSaving(true);

    try {
      await updateBookInfo(bookId, {
        title: draftTitle,
        author: draftAuthor || null,
        coverUrl: draftCoverUrl || null,
        intro: draftIntro || null,
      });

      pendingCoverRef.current = null;

      if (pendingCoverUri && pendingCoverUri !== nextCoverUrl) {
        await deleteBookCoverFile(pendingCoverUri);
      }

      if (previousCoverUrl && previousCoverUrl !== nextCoverUrl) {
        await deleteBookCoverFile(previousCoverUrl);
      }

      setEditOpen(false);
      await reload();
    } catch (saveError) {
      Alert.alert('保存失败', getErrorMessage(saveError));
    } finally {
      setSaving(false);
    }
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

  return (
    <Screen scroll>
      <View style={styles.header}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />

        <AppText variant="headline">书籍详情</AppText>

        {book ? (
          <IconButton
            icon={Heart}
            label={book.isFavorite ? '取消收藏' : '收藏'}
            active={book.isFavorite}
            onPress={() => void handleToggleFavorite()}
          />
        ) : (
          <View style={styles.headerSpacer} />
        )}
      </View>

      {missingParams ? (
        <EmptyState icon={BookOpen} title="缺少书籍参数" description="请从书架选择一本书籍" />
      ) : error && !book ? (
        <EmptyState
          icon={BookOpen}
          title="书籍加载失败"
          description={error}
          actionLabel="重试"
          onActionPress={() => void reload().catch(() => undefined)}
        />
      ) : !book ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.accent} />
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
                <AppText variant="title2" numberOfLines={3}>
                  {book.title}
                </AppText>

                <AppText variant="footnote" color="secondaryLabel" numberOfLines={1}>
                  {book.author ?? '未知作者'}
                </AppText>

                <View style={styles.tagRow}>
                  <Chip label={STATUS_LABELS[book.status]} />
                  <Chip label={FORMAT_LABELS[book.format]} />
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
              <ListRow
                icon={RefreshCw}
                title="换源"
                subtitle="在其它书源中查找同名书籍，保留进度与书签"
                onPress={openSwitchSource}
                showDivider
              />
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
                  ? '把已缓存章节拼成 TXT 后分享'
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

          <View style={{ marginTop: theme.layout.sectionGap }}>
            <AppText variant="title3">简介</AppText>

            <Card style={{ marginTop: theme.spacing.md }}>
              <AppText variant="footnote" color={book.intro ? 'secondaryLabel' : 'tertiaryLabel'}>
                {book.intro ?? '这本书还没有简介。'}
              </AppText>
            </Card>
          </View>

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

      <Modal
        visible={editOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={closeEdit}
        onDismiss={discardPendingCover}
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
            <Pressable
              onPress={closeEdit}
              disabled={saving}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="取消编辑"
              style={styles.modalAction}
            >
              <AppText variant="body" color="accent">
                取消
              </AppText>
            </Pressable>

            <AppText variant="headline" numberOfLines={1} style={styles.modalTitle}>
              编辑书籍信息
            </AppText>

            <Pressable
              onPress={() => void handleSaveInfo()}
              disabled={saving}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="保存书籍信息"
              style={[styles.modalAction, styles.modalActionEnd]}
            >
              <AppText variant="body" color="accent" style={styles.modalSave}>
                {saving ? '保存中' : '保存'}
              </AppText>
            </Pressable>
          </View>

          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: theme.spacing.xl, gap: theme.spacing.lg }}
          >
            <FormField
              label="书名"
              value={draftTitle}
              onChangeText={setDraftTitle}
              placeholder="必填"
              hint="书名会显示在书架与阅读器中"
            />

            <FormField
              label="作者"
              value={draftAuthor}
              onChangeText={setDraftAuthor}
              placeholder="未知作者"
            />

            <View>
              <AppText variant="footnote" color="secondaryLabel">
                封面
              </AppText>

              <View style={styles.coverEditor}>
                <BookCover
                  title={draftTitle.trim() || book?.title || ''}
                  author={draftAuthor.trim() || undefined}
                  coverUrl={draftCoverUrl.trim() || null}
                  toneIndex={coverToneIndex(bookId, theme.coverTones.length)}
                  width={72}
                  height={99}
                  borderRadius={theme.radius.sm}
                />

                <View style={styles.coverActions}>
                  <AppButton
                    label={coverPicking ? '选择中' : '从相册选择'}
                    variant="secondary"
                    icon={ImagePlus}
                    onPress={() => void handlePickCover()}
                    disabled={coverPicking || saving}
                  />

                  {draftCoverUrl ? (
                    <AppButton
                      label="清除封面"
                      variant="plain"
                      icon={X}
                      onPress={handleClearCover}
                      disabled={saving}
                    />
                  ) : null}
                </View>
              </View>

              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.xs }}
              >
                从相册选择后会进入系统裁剪
              </AppText>
            </View>

            <FormField
              label="封面地址"
              value={draftCoverUrl}
              onChangeText={setDraftCoverUrl}
              placeholder="https://"
              autoCapitalize="none"
              hint="可粘贴图片地址，也可从相册选择；留空时使用配色封面"
            />

            <FormField
              label="简介"
              value={draftIntro}
              onChangeText={setDraftIntro}
              placeholder="这本书讲了什么"
              multiline
            />
          </ScrollView>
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
    width: 36,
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
  coverEditor: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginTop: 8,
  },
  coverActions: {
    flex: 1,
    alignItems: 'flex-start',
    gap: 4,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalAction: {
    minWidth: 56,
  },
  modalActionEnd: {
    alignItems: 'flex-end',
  },
  modalTitle: {
    flex: 1,
    textAlign: 'center',
  },
  modalSave: {
    fontWeight: '600',
  },
});
