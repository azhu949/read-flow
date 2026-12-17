import { Image } from 'expo-image';
import { useFocusEffect, useRouter } from 'expo-router';
import { BookOpen, ChevronLeft, FileText, Trash2 } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import type { BookWithProgress } from '@/domain';
import { deleteBook } from '@/services/bookshelf';
import { loadLocalBookList, type LocalBookListItem } from '@/services/localBooks';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import { formatFileSize } from '@/utils/format';

/**
 * 本地书籍管理。
 *
 * 只列出 TXT / EPUB 导入的书籍，展示文件规模与阅读进度，
 * 支持进入详情与删除（删除会同时清理导入文件、封面与正文缓存）。
 */

function formatWordCount(count: number | null): string {
  if (!count || count <= 0) {
    return '字数未知';
  }

  return count >= 10000 ? `${(count / 10000).toFixed(1)} 万字` : `${count} 字`;
}

function formatProgress(book: BookWithProgress): string {
  if (book.percent <= 0) {
    return '未开始';
  }

  return `已读 ${Math.round(book.percent * 100)}%`;
}

export default function LocalBooksScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const [books, setBooks] = useState<LocalBookListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadBooks = useCallback(async () => {
    try {
      const data = await loadLocalBookList();
      setBooks(data);
      setError(null);
    } catch (unknownError) {
      setBooks([]);
      setError(getErrorMessage(unknownError));
    }
  }, []);

  // 每次回到本页都重新读取：详情页的「重新分章」会改变章节数与字数
  useFocusEffect(
    useCallback(() => {
      void loadBooks();
    }, [loadBooks]),
  );

  const handleRemove = (item: LocalBookListItem) => {
    const book = item.book;
    Alert.alert('删除本地书籍', `将删除「${book.title}」的目录、正文缓存与导入文件。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void deleteBook(book.id)
            .then(() => loadBooks())
            .catch((unknownError: unknown) => {
              Alert.alert('删除失败', getErrorMessage(unknownError));
            });
        },
      },
    ]);
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { marginTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={() => router.back()} />

        <AppText variant="title3" style={{ marginLeft: theme.spacing.xs }}>
          本地书籍
        </AppText>

        <View style={styles.headerSpacer} />

        <IconButton
          icon={FileText}
          label="TXT 目录规则"
          onPress={() => router.push('/txt-toc-rules')}
        />
      </View>

      {books === null ? (
        <View style={styles.centered}>
          <ActivityIndicator color={theme.colors.secondaryLabel} />
        </View>
      ) : books.length === 0 ? (
        <EmptyState
          icon={BookOpen}
          title="还没有本地书籍"
          description={error ?? '在书架导入 TXT 或 EPUB 后，这里可以统一管理。'}
        />
      ) : (
        <Card padded={false} style={{ marginTop: theme.spacing.lg }}>
          {books.map((item, index) => {
            const book = item.book;
            const subtitle = [
              book.format === 'epub' ? 'EPUB' : 'TXT',
              `${book.totalChapters} 章`,
              formatWordCount(book.wordCount),
            ].join(' · ');
            const fileLine =
              item.fileName || item.fileSize !== null
                ? [
                    item.fileName ?? '原始文件名未知',
                    item.fileSize !== null ? formatFileSize(item.fileSize) : '',
                  ]
                    .filter((value) => value.length > 0)
                    .join(' · ')
                : null;

            return (
              <Pressable
                key={book.id}
                onPress={() => router.push(`/book/${book.id}`)}
                accessibilityRole="button"
                accessibilityLabel={`打开 ${book.title}`}
                style={({ pressed }) => [
                  styles.row,
                  {
                    backgroundColor: pressed ? theme.colors.fill : 'transparent',
                    borderBottomColor: theme.colors.separator,
                    borderBottomWidth: index === books.length - 1 ? 0 : StyleSheet.hairlineWidth,
                  },
                ]}
              >
                {book.coverUrl ? (
                  <Image
                    source={{ uri: book.coverUrl }}
                    style={[styles.cover, { borderRadius: theme.radius.sm }]}
                    contentFit="cover"
                  />
                ) : (
                  <View
                    style={[
                      styles.cover,
                      styles.coverPlaceholder,
                      { backgroundColor: theme.colors.fill, borderRadius: theme.radius.sm },
                    ]}
                  >
                    <BookOpen size={20} color={theme.colors.tertiaryLabel} strokeWidth={1.6} />
                  </View>
                )}

                <View style={styles.info}>
                  <AppText variant="body" numberOfLines={1}>
                    {book.title}
                  </AppText>
                  <AppText variant="caption1" color="tertiaryLabel" numberOfLines={1}>
                    {subtitle}
                  </AppText>
                  {fileLine ? (
                    <AppText variant="caption1" color="tertiaryLabel" numberOfLines={1}>
                      {fileLine}
                    </AppText>
                  ) : null}
                  <AppText variant="caption1" color="secondaryLabel">
                    {formatProgress(book)}
                  </AppText>
                </View>

                <Pressable
                  onPress={() => handleRemove(item)}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel={`删除 ${book.title}`}
                >
                  <Trash2 size={18} color={theme.colors.tertiaryLabel} strokeWidth={1.8} />
                </Pressable>
              </Pressable>
            );
          })}
        </Card>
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
  cover: {
    width: 40,
    height: 56,
  },
  coverPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  info: {
    flex: 1,
    gap: 2,
  },
});
