import { useFocusEffect, useRouter } from 'expo-router';
import { ChevronLeft, Clock, Trash2 } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import {
  clearReadingHistory,
  loadReadingHistory,
  removeBookReadingHistory,
  type ReadingHistoryEntry,
} from '@/services/readingHistory';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import { formatRelativeTime } from '@/utils/format';

/**
 * 阅读历史。
 *
 * 每本书保留一条最近阅读记录：展示封面、书名、作者、上次读到章节、
 * 最近阅读时间与累计前台阅读时长，点按继续阅读。
 */

const READING_HISTORY_LIMIT = 200;

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));

  if (total <= 0) {
    return '未记录时长';
  }

  if (total < 60) {
    return '不足 1 分钟';
  }

  const minutes = Math.floor(total / 60);

  if (minutes < 60) {
    return `${minutes} 分钟`;
  }

  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;

  return restMinutes > 0 ? `${hours} 小时 ${restMinutes} 分钟` : `${hours} 小时`;
}

export default function ReadingHistoryScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const [entries, setEntries] = useState<ReadingHistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadHistory = useCallback(async () => {
    try {
      const data = await loadReadingHistory(READING_HISTORY_LIMIT);
      setEntries(data);
      setError(null);
    } catch (loadError) {
      setEntries([]);
      setError(getErrorMessage(loadError));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadHistory();
    }, [loadHistory]),
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  const openBook = (entry: ReadingHistoryEntry) => {
    router.push({ pathname: '/reader/[id]', params: { id: entry.bookId } });
  };

  const handleRemove = (entry: ReadingHistoryEntry) => {
    if (busy) {
      return;
    }

    Alert.alert(
      '删除阅读记录',
      `将删除《${entry.bookTitle}》的阅读历史，不会删除书籍与阅读进度。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            setBusy(true);
            void removeBookReadingHistory(entry.bookId)
              .then(() => loadHistory())
              .catch((deleteError: unknown) => {
                Alert.alert('删除失败', getErrorMessage(deleteError));
              })
              .finally(() => setBusy(false));
          },
        },
      ],
    );
  };

  const handleClear = () => {
    if (busy || !entries || entries.length === 0) {
      return;
    }

    Alert.alert('清空阅读历史', '将清空全部阅读历史，不会删除书籍与阅读进度。', [
      { text: '取消', style: 'cancel' },
      {
        text: '清空',
        style: 'destructive',
        onPress: () => {
          setBusy(true);
          void clearReadingHistory()
            .then(() => loadHistory())
            .catch((clearError: unknown) => {
              Alert.alert('清空失败', getErrorMessage(clearError));
            })
            .finally(() => setBusy(false));
        },
      },
    ]);
  };

  const totalDuration = entries?.reduce((sum, entry) => sum + entry.durationSeconds, 0) ?? 0;

  return (
    <Screen scroll>
      <View style={[styles.header, { marginTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />

        <AppText variant="title3" style={{ marginLeft: theme.spacing.xs }}>
          阅读历史
        </AppText>

        <View style={styles.headerSpacer} />

        {entries && entries.length > 0 ? (
          <IconButton icon={Trash2} label="清空阅读历史" onPress={handleClear} />
        ) : null}
      </View>

      {entries === null ? (
        <View style={styles.centered}>
          <ActivityIndicator color={theme.colors.secondaryLabel} />
        </View>
      ) : entries.length === 0 ? (
        <EmptyState
          icon={Clock}
          title="还没有阅读记录"
          description={
            error ?? '开始阅读后，这里会按最近阅读时间列出每本书的阅读进度与累计时长。'
          }
          actionLabel={error ? '重试' : undefined}
          onActionPress={error ? () => void loadHistory() : undefined}
        />
      ) : (
        <>
          <AppText
            variant="footnote"
            color="secondaryLabel"
            style={{ marginTop: theme.spacing.md, marginLeft: theme.spacing.xs }}
          >
            {`共 ${entries.length} 本 · 累计阅读 ${formatDuration(totalDuration)}`}
          </AppText>

          <Card padded={false} style={{ marginTop: theme.spacing.sm }}>
            {entries.map((entry, index) => {
              const meta = [
                formatRelativeTime(entry.readAt),
                `累计 ${formatDuration(entry.durationSeconds)}`,
              ].join(' · ');

              return (
                <Pressable
                  key={entry.id}
                  onPress={() => openBook(entry)}
                  accessibilityRole="button"
                  accessibilityLabel={`继续阅读 ${entry.bookTitle}`}
                  style={({ pressed }) => [
                    styles.row,
                    {
                      backgroundColor: pressed ? theme.colors.fill : 'transparent',
                      borderBottomColor: theme.colors.separator,
                      borderBottomWidth:
                        index === entries.length - 1 ? 0 : StyleSheet.hairlineWidth,
                    },
                  ]}
                >
                  <BookCover
                    title={entry.bookTitle}
                    author={entry.bookAuthor ?? undefined}
                    coverUrl={entry.bookCoverUrl}
                    toneIndex={coverToneIndex(entry.bookId, theme.coverTones.length)}
                    width={44}
                    height={62}
                    borderRadius={theme.radius.sm}
                  />

                  <View style={styles.info}>
                    <AppText variant="body" numberOfLines={1}>
                      {entry.bookTitle}
                    </AppText>

                    <AppText variant="caption1" color="tertiaryLabel" numberOfLines={1}>
                      {entry.bookAuthor ?? '未知作者'}
                    </AppText>

                    {entry.chapterTitle ? (
                      <AppText variant="caption1" color="secondaryLabel" numberOfLines={1}>
                        上次读到：{entry.chapterTitle}
                      </AppText>
                    ) : null}

                    <AppText variant="caption2" color="tertiaryLabel">
                      {meta}
                    </AppText>
                  </View>

                  <Pressable
                    onPress={() => handleRemove(entry)}
                    disabled={busy}
                    hitSlop={10}
                    accessibilityRole="button"
                    accessibilityLabel={`删除 ${entry.bookTitle} 的阅读记录`}
                  >
                    <Trash2 size={18} color={theme.colors.tertiaryLabel} strokeWidth={1.8} />
                  </Pressable>
                </Pressable>
              );
            })}
          </Card>

          <AppText
            variant="caption1"
            color="tertiaryLabel"
            style={{ marginTop: theme.spacing.sm, marginHorizontal: theme.spacing.xs }}
          >
            每本书保留一条最近阅读记录；阅读时长只统计停留在阅读页前台的时间。删除书籍时会一并清理对应记录。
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
  },
  headerSpacer: {
    flex: 1,
  },
  centered: {
    paddingVertical: 48,
    alignItems: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  info: {
    flex: 1,
    gap: 2,
  },
});
