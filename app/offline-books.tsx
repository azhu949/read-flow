import { useFocusEffect, useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { ChevronLeft, Download, Share } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import { SegmentedControl, type SegmentOption } from '@/components/ui/SegmentedControl';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import {
  MAX_BATCH_EXPORT_BOOKS,
  MAX_BATCH_EXPORT_TOTAL_BYTES,
  exportBookFile,
  exportBooksZip,
} from '@/services/bookExport';
import {
  isBookOffline,
  loadOfflineBooks,
  type OfflineBookItem,
  type OfflineBooksData,
} from '@/services/offlineBooks';
import { useOfflineBooksStore, type OfflineBookTask } from '@/stores/offlineBooksStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import { formatFileSize } from '@/utils/format';

/**
 * 离线管理。
 *
 * 汇总在线书的整书离线进度与正文占用，支持单本/批量离线、取消任务与清除缓存，
 * 并可搜索/筛选后单本或批量导出已缓存正文（未缓存章节写入占位标记）。
 * 任务通过 offlineBooksStore 的串行队列执行，离开页面后仍会继续。
 */

type OfflineFilter = 'all' | 'offline' | 'partial' | 'none';

const OFFLINE_FILTER_OPTIONS: readonly SegmentOption<OfflineFilter>[] = [
  { value: 'all', label: '全部' },
  { value: 'offline', label: '已离线' },
  { value: 'partial', label: '部分' },
  { value: 'none', label: '未离线' },
];

function matchesFilter(item: OfflineBookItem, filter: OfflineFilter): boolean {
  if (filter === 'offline') {
    return isBookOffline(item);
  }

  if (filter === 'partial') {
    return !isBookOffline(item) && item.cachedChapters > 0;
  }

  if (filter === 'none') {
    return item.cachedChapters === 0;
  }

  return true;
}

function bookStatusLabel(item: OfflineBookItem, task: OfflineBookTask | undefined): string {
  if (task) {
    if (task.canceling) {
      return '正在取消，已完成部分会保留';
    }

    if (task.status === 'queued') {
      return `排队中 · 已缓存 ${item.cachedChapters} / ${task.totalChapters} 章`;
    }

    const processed = Math.min(task.baseCached + task.done, task.totalChapters);
    return `离线中 · 进度 ${processed} / ${task.totalChapters} 章`;
  }

  if (isBookOffline(item)) {
    return '已离线';
  }

  if (item.cachedChapters === 0) {
    return '未离线';
  }

  return item.outdatedChapters ? `${item.outdatedChapters} 章待更新配色` : '部分缓存';
}

function bookProgressRatio(item: OfflineBookItem, task: OfflineBookTask | undefined): number {
  if (task) {
    if (task.totalChapters <= 0) {
      return 0;
    }

    return Math.min(1, (task.baseCached + task.done) / task.totalChapters);
  }

  if (item.totalChapters <= 0) {
    return 0;
  }

  return Math.min(1, (item.cachedChapters - item.outdatedChapters) / item.totalChapters);
}

export default function OfflineBooksScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const [data, setData] = useState<OfflineBooksData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clearingId, setClearingId] = useState<string | null>(null);
  const [clearingAll, setClearingAll] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<OfflineFilter>('all');
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [exportingAll, setExportingAll] = useState(false);

  const tasks = useOfflineBooksStore((state) => state.tasks);
  const revision = useOfflineBooksStore((state) => state.revision);
  const startOffline = useOfflineBooksStore((state) => state.startOffline);
  const cancelBook = useOfflineBooksStore((state) => state.cancelBook);
  const cancelAll = useOfflineBooksStore((state) => state.cancelAll);
  const clearBookCache = useOfflineBooksStore((state) => state.clearBookCache);
  const clearAllCaches = useOfflineBooksStore((state) => state.clearAllCaches);

  const refresh = useCallback(async () => {
    try {
      setData(await loadOfflineBooks());
      setError(null);
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  useEffect(() => {
    let active = true;

    loadOfflineBooks()
      .then((next) => {
        if (active) {
          setData(next);
          setError(null);
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(getErrorMessage(loadError));
        }
      });

    return () => {
      active = false;
    };
  }, [revision]);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  const runOffline = async (bookIds: string[]) => {
    if (bookIds.length === 0) {
      return;
    }

    try {
      const results = await startOffline(bookIds);
      const cached = results.reduce((sum, result) => sum + result.cached, 0);
      const failed = results.reduce((sum, result) => sum + result.failed, 0);
      const canceledCount = results.filter((result) => result.canceled).length;
      const errorResults = results.filter((result) => result.error);

      if (results.length === 1) {
        const [result] = results;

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

        if (result.cached === 0 && result.failed === 0) {
          Alert.alert('无需离线', '这本书的章节都已经缓存。');
          return;
        }

        Alert.alert(
          result.failed > 0 ? '离线部分完成' : '离线完成',
          result.failed > 0
            ? `本次缓存 ${result.cached} 章，失败 ${result.failed} 章。失败的章节可稍后重新离线。`
            : `本次缓存 ${result.cached} 章。`,
        );
        return;
      }

      const title =
        canceledCount > 0
          ? '离线已取消'
          : errorResults.length > 0 || failed > 0
            ? '离线部分完成'
            : '离线完成';
      const lines = [
        `共 ${results.length} 本书：本次缓存 ${cached} 章${failed > 0 ? `，失败 ${failed} 章` : ''}${canceledCount > 0 ? `，取消 ${canceledCount} 本` : ''}。`,
      ];

      if (errorResults.length > 0) {
        lines.push(
          `${errorResults.length} 本未能启动：${errorResults
            .slice(0, 2)
            .map((result) => result.error)
            .filter(Boolean)
            .join('；')}`,
        );
      }

      Alert.alert(title, lines.join('\n'));
    } catch (offlineError) {
      Alert.alert('离线失败', getErrorMessage(offlineError));
    }
  };

  const runClearBook = async (item: OfflineBookItem) => {
    setClearingId(item.bookId);

    try {
      const result = await clearBookCache(item.bookId);

      if (result.skipped) {
        return;
      }

      Alert.alert(
        '已清除',
        result.preservedCount > 0
          ? `共清除 ${result.removedCount} 章正文缓存，${result.preservedCount} 章手动编辑的正文已保留。`
          : `共清除 ${result.removedCount} 章正文缓存。`,
      );
    } catch (clearError) {
      Alert.alert('清除失败', getErrorMessage(clearError));
    } finally {
      setClearingId(null);
    }
  };

  const handleClearBook = (item: OfflineBookItem) => {
    if (
      clearingId !== null ||
      clearingAll ||
      exportingId !== null ||
      exportingAll ||
      tasks[item.bookId]
    ) {
      return;
    }

    Alert.alert(
      '清除缓存',
      `将清除《${item.title}》已缓存的 ${item.cachedChapters} 章正文（约 ${formatFileSize(item.cachedBytes)}），下次阅读时重新下载；手动编辑过的章节会保留。\n\n书架、目录、阅读进度、书签与划线不受影响。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清除',
          style: 'destructive',
          onPress: () => {
            void runClearBook(item);
          },
        },
      ],
    );
  };

  const performClearAll = async () => {
    setClearingAll(true);

    try {
      const removed = await clearAllCaches();
      Alert.alert('已清除', `共清除 ${removed} 章正文缓存，手动编辑的章节已保留。`);
    } catch (clearError) {
      Alert.alert('清除失败', getErrorMessage(clearError));
    } finally {
      setClearingAll(false);
    }
  };

  const handleClearAll = () => {
    if (
      !data ||
      clearingId !== null ||
      clearingAll ||
      exportingId !== null ||
      exportingAll ||
      Object.keys(tasks).length > 0
    ) {
      return;
    }

    Alert.alert(
      '清除全部缓存',
      `将清除全部在线书已缓存的 ${data.summary.cachedChapters} 章正文（约 ${formatFileSize(data.summary.cachedBytes)}），下次阅读时重新下载；手动编辑过的章节会保留。\n\n导入的 TXT / EPUB 与 RSS 文章正文不会受影响。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清除',
          style: 'destructive',
          onPress: () => {
            void performClearAll();
          },
        },
      ],
    );
  };

  const books = data?.books ?? [];
  const summary = data?.summary ?? null;
  const taskList = Object.values(tasks);
  const hasActiveTasks = taskList.length > 0;
  const keywordText = keyword.trim().toLowerCase();
  const filtering = keywordText.length > 0 || filter !== 'all';
  const filteredBooks = books.filter((item) => {
    if (keywordText) {
      const haystack = `${item.title}\n${item.author ?? ''}`.toLowerCase();

      if (!haystack.includes(keywordText)) {
        return false;
      }
    }

    return matchesFilter(item, filter);
  });
  const exportTargets = filteredBooks.filter(
    (item) => item.cachedChapters > 0 && !tasks[item.bookId],
  );
  const exportChapters = exportTargets.reduce((sum, item) => sum + item.cachedChapters, 0);
  const offlineTargets = books.filter((item) => item.pendingChapters > 0 && !tasks[item.bookId]);
  const remainingChapters = offlineTargets.reduce((sum, item) => sum + item.pendingChapters, 0);

  const performExportBook = async (item: OfflineBookItem) => {
    setExportingId(item.bookId);

    try {
      const file = await exportBookFile(item.bookId);
      const available = await Sharing.isAvailableAsync();

      if (!available) {
        Alert.alert('导出完成', `已生成 ${file.fileName}，当前设备不支持系统分享。`);
        return;
      }

      await Sharing.shareAsync(file.uri, {
        mimeType: file.mimeType,
        dialogTitle: '导出缓存正文',
      });
    } catch (exportError) {
      Alert.alert('导出失败', getErrorMessage(exportError));
    } finally {
      setExportingId(null);
    }
  };

  const handleExportBook = (item: OfflineBookItem) => {
    if (
      exportingId !== null ||
      exportingAll ||
      clearingId !== null ||
      clearingAll ||
      tasks[item.bookId] ||
      item.cachedChapters === 0
    ) {
      return;
    }

    if (item.cachedChapters < item.totalChapters) {
      Alert.alert(
        '缓存正文不完整',
        `《${item.title}》已缓存 ${item.cachedChapters} / ${item.totalChapters} 章。导出文件会按目录顺序标记未缓存章节，可先离线完整后再导出。`,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '导出已缓存内容',
            onPress: () => {
              void performExportBook(item);
            },
          },
        ],
      );
      return;
    }

    void performExportBook(item);
  };

  const performBatchExport = async (bookIds: string[]) => {
    setExportingAll(true);

    try {
      const result = await exportBooksZip(bookIds);
      const available = await Sharing.isAvailableAsync();

      if (!available) {
        Alert.alert('导出完成', `已生成 ${result.file.fileName}，当前设备不支持系统分享。`);
        return;
      }

      await Sharing.shareAsync(result.file.uri, {
        mimeType: result.file.mimeType,
        dialogTitle: '导出缓存正文',
      });

      if (result.failed.length > 0) {
        const failureLines = result.failed
          .slice(0, 5)
          .map((failure) => `《${failure.title}》：${failure.reason}`)
          .join('\n');

        Alert.alert(
          '部分书籍未导出',
          `${result.exportedCount} 本已打包，${result.failed.length} 本失败。\n${failureLines}`,
        );
      }
    } catch (exportError) {
      Alert.alert('导出失败', getErrorMessage(exportError));
    } finally {
      setExportingAll(false);
    }
  };

  const handleExportAll = () => {
    if (
      !data ||
      exportingId !== null ||
      exportingAll ||
      clearingId !== null ||
      clearingAll ||
      hasActiveTasks
    ) {
      return;
    }

    if (exportTargets.length === 0) {
      Alert.alert('没有可导出的缓存', '当前筛选结果中没有已缓存正文的书籍。');
      return;
    }

    if (exportTargets.length > MAX_BATCH_EXPORT_BOOKS) {
      Alert.alert(
        '无法导出',
        `单次最多导出 ${MAX_BATCH_EXPORT_BOOKS} 本，当前有 ${exportTargets.length} 本，请通过搜索或筛选缩小范围后分批导出。`,
      );
      return;
    }

    const targetIds = exportTargets.map((item) => item.bookId);
    const scopeLabel = filtering ? '当前筛选结果中' : '';

    Alert.alert(
      '导出缓存正文',
      `将把${scopeLabel} ${exportTargets.length} 本已缓存书籍（共 ${exportChapters} 章）按目录顺序导出为 TXT 并打包为 zip。未缓存章节会以 [未缓存章节] 标记，导出过程不会下载新章节。\n\n单次最多导出 ${MAX_BATCH_EXPORT_BOOKS} 本、总大小不超过 ${Math.round(
        MAX_BATCH_EXPORT_TOTAL_BYTES / (1024 * 1024),
      )} MB，超过限制的书籍会跳过并在结束时说明。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '开始导出',
          onPress: () => {
            void performBatchExport(targetIds);
          },
        },
      ],
    );
  };

  const handleStartAll = () => {
    if (
      offlineTargets.length === 0 ||
      hasActiveTasks ||
      clearingId !== null ||
      clearingAll ||
      exportingId !== null ||
      exportingAll
    ) {
      return;
    }

    const targetIds = offlineTargets.map((item) => item.bookId);

    Alert.alert(
      '全部离线',
      `将为 ${offlineTargets.length} 本书离线剩余章节，共约 ${remainingChapters} 章。任务会逐本串行执行，可随时取消。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '开始',
          onPress: () => {
            void runOffline(targetIds);
          },
        },
      ],
    );
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>

        <AppText variant="headline">离线管理</AppText>

        <View style={styles.headerSide} />
      </View>

      {data === null && error ? (
        <EmptyState
          icon={Download}
          title="离线书籍加载失败"
          description={error}
          actionLabel="重试"
          onActionPress={() => void refresh()}
        />
      ) : data === null ? (
        <View style={styles.centered}>
          <ActivityIndicator color={theme.colors.secondaryLabel} />
        </View>
      ) : books.length === 0 ? (
        <EmptyState
          icon={Download}
          title="还没有在线书籍"
          description="加入书架的在线书可以在这里整本离线缓存，并管理已占用的空间。"
        />
      ) : (
        <>
          <Card style={{ marginTop: theme.spacing.md }}>
            <View style={styles.summaryRow}>
              <View style={styles.summaryCell}>
                <AppText variant="caption1" color="secondaryLabel">
                  已离线
                </AppText>
                <AppText variant="subheadline" style={{ marginTop: 2 }}>
                  {summary ? `${summary.offlineBooks} / ${summary.totalBooks} 本` : '—'}
                </AppText>
              </View>

              <View style={styles.summaryCell}>
                <AppText variant="caption1" color="secondaryLabel">
                  已缓存章节
                </AppText>
                <AppText variant="subheadline" style={{ marginTop: 2 }}>
                  {summary ? `${summary.cachedChapters} / ${summary.totalChapters} 章` : '—'}
                </AppText>
              </View>

              <View style={styles.summaryCell}>
                <AppText variant="caption1" color="secondaryLabel">
                  正文占用
                </AppText>
                <AppText variant="subheadline" style={{ marginTop: 2 }}>
                  {summary ? formatFileSize(summary.cachedBytes) : '—'}
                </AppText>
              </View>
            </View>

            <AppText
              variant="footnote"
              color="secondaryLabel"
              style={{ marginTop: theme.spacing.sm }}
            >
              整书离线会逐本串行补齐未缓存章节，取消后已下载的章节会保留。
            </AppText>
          </Card>

          <View
            style={{
              marginTop: theme.spacing.md,
              gap: theme.spacing.sm,
            }}
          >
            <SearchInput value={keyword} placeholder="搜索书名或作者" onChangeText={setKeyword} />
            <SegmentedControl
              options={OFFLINE_FILTER_OPTIONS}
              value={filter}
              onChange={setFilter}
            />
          </View>

          <View style={[styles.batchRow, { marginTop: theme.spacing.md }]}>
            <View style={styles.batchButton}>
              {hasActiveTasks ? (
                <AppButton label="取消全部" variant="secondary" fullWidth onPress={cancelAll} />
              ) : (
                <AppButton
                  label="全部离线"
                  icon={Download}
                  fullWidth
                  disabled={
                    offlineTargets.length === 0 ||
                    clearingId !== null ||
                    clearingAll ||
                    exportingId !== null ||
                    exportingAll
                  }
                  onPress={handleStartAll}
                />
              )}
            </View>

            <View style={styles.batchButton}>
              <AppButton
                label={exportingAll ? '导出中' : '导出缓存'}
                icon={Share}
                fullWidth
                disabled={
                  hasActiveTasks ||
                  exportingAll ||
                  exportingId !== null ||
                  clearingId !== null ||
                  clearingAll ||
                  exportTargets.length === 0
                }
                onPress={handleExportAll}
              />
            </View>
          </View>

          <View style={{ marginTop: theme.spacing.sm }}>
            <AppButton
              label={clearingAll ? '清除中' : '清除全部缓存'}
              variant="secondary"
              fullWidth
              disabled={
                hasActiveTasks ||
                clearingAll ||
                clearingId !== null ||
                exportingId !== null ||
                exportingAll ||
                (summary?.cachedChapters ?? 0) === 0
              }
              onPress={handleClearAll}
            />
          </View>

          <View style={{ marginTop: theme.layout.sectionGap }}>
            <View style={styles.listHeader}>
              <AppText
                variant="footnote"
                color="secondaryLabel"
                style={{ marginLeft: theme.spacing.xs }}
              >
                在线书籍
              </AppText>
              {filtering ? (
                <AppText variant="caption1" color="tertiaryLabel">
                  {`匹配 ${filteredBooks.length} 本 / 共 ${books.length} 本`}
                </AppText>
              ) : null}
            </View>

            {filteredBooks.length === 0 ? (
              <View style={styles.emptyFilter}>
                <AppText variant="footnote" color="secondaryLabel">
                  没有匹配的书籍，换个关键词或筛选条件试试
                </AppText>
              </View>
            ) : null}

            {filteredBooks.map((item) => {
              const task = tasks[item.bookId];
              const ratio = bookProgressRatio(item, task);
              const showProgress = Boolean(task) || item.cachedChapters > 0;
              const statusLabel = bookStatusLabel(item, task);
              const clearing = clearingId === item.bookId;
              const exporting = exportingId === item.bookId;
              const busy =
                clearingId !== null || clearingAll || exportingId !== null || exportingAll;
              const canStart = !task && item.pendingChapters > 0;

              return (
                <Card key={item.bookId} style={{ marginTop: theme.spacing.sm }}>
                  <Pressable
                    onPress={() => router.push(`/book/${item.bookId}`)}
                    accessibilityRole="button"
                    accessibilityLabel={`打开 ${item.title}`}
                    style={{ flexDirection: 'row', gap: theme.spacing.md }}
                  >
                    <BookCover
                      title={item.title}
                      author={item.author ?? undefined}
                      coverUrl={item.coverUrl}
                      toneIndex={coverToneIndex(item.bookId, theme.coverTones.length)}
                      width={44}
                      height={60}
                      borderRadius={theme.radius.sm}
                    />

                    <View style={styles.bookInfo}>
                      <AppText variant="body" numberOfLines={1}>
                        {item.title}
                      </AppText>
                      <AppText variant="caption1" color="tertiaryLabel" numberOfLines={1}>
                        {item.author ?? '未知作者'}
                      </AppText>
                      <AppText variant="caption1" color="secondaryLabel">
                        {statusLabel}
                      </AppText>
                      <AppText variant="caption1" color="tertiaryLabel">
                        {`${item.cachedChapters} / ${item.totalChapters} 章 · ${formatFileSize(item.cachedBytes)}`}
                      </AppText>
                    </View>
                  </Pressable>

                  {showProgress ? (
                    <View style={{ marginTop: theme.spacing.sm }}>
                      <ProgressBar ratio={ratio} height={4} />
                    </View>
                  ) : null}

                  {task || item.cachedChapters > 0 ? (
                    task ? (
                      <View style={[styles.actionRow, { marginTop: theme.spacing.sm }]}>
                        <View style={styles.actionButton}>
                          <AppButton
                            label={task.canceling ? '取消中' : '取消'}
                            variant="secondary"
                            fullWidth
                            disabled={task.canceling}
                            onPress={() => cancelBook(item.bookId)}
                          />
                        </View>
                      </View>
                    ) : (
                      <View style={{ marginTop: theme.spacing.sm, gap: theme.spacing.sm }}>
                        <View style={styles.actionRow}>
                          {canStart ? (
                            <View style={styles.actionButton}>
                              <AppButton
                                label={item.cachedChapters > 0 ? '继续离线' : '开始离线'}
                                fullWidth
                                disabled={busy}
                                onPress={() => void runOffline([item.bookId])}
                              />
                            </View>
                          ) : null}

                          <View style={styles.actionButton}>
                            <AppButton
                              label={exporting ? '导出中' : '导出'}
                              variant="secondary"
                              icon={Share}
                              fullWidth
                              disabled={busy || item.cachedChapters === 0}
                              onPress={() => handleExportBook(item)}
                            />
                          </View>
                        </View>

                        <AppButton
                          label={clearing ? '清除中' : '清除缓存'}
                          variant="secondary"
                          fullWidth
                          disabled={busy || item.cachedChapters === 0}
                          onPress={() => handleClearBook(item)}
                        />
                      </View>
                    )
                  ) : null}
                </Card>
              );
            })}
          </View>

          <AppText
            variant="caption1"
            color="tertiaryLabel"
            style={{ marginTop: theme.spacing.lg, marginHorizontal: theme.spacing.xs }}
          >
            清除缓存只影响在线书未手动编辑的正文，导入的 TXT / EPUB 与 RSS
            文章正文不会受影响；书架、目录、阅读进度、书签与划线保持不变。导出缓存会按目录顺序生成
            TXT 或打包为 zip，未缓存章节以 [未缓存章节] 标记，导出过程不会下载新章节。
          </AppText>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerSide: {
    width: 44,
    alignItems: 'flex-start',
  },
  centered: {
    paddingVertical: 48,
    alignItems: 'center',
  },
  summaryRow: {
    flexDirection: 'row',
    gap: 12,
  },
  summaryCell: {
    flex: 1,
  },
  batchRow: {
    flexDirection: 'row',
    gap: 8,
  },
  batchButton: {
    flex: 1,
  },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  emptyFilter: {
    paddingVertical: 32,
    alignItems: 'center',
  },
  bookInfo: {
    flex: 1,
    gap: 2,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  actionButton: {
    flex: 1,
  },
});
