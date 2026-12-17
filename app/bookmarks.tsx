import { useFocusEffect, useRouter } from 'expo-router';
import { Bookmark as BookmarkIcon, ChevronLeft, Pencil } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import type { Bookmark } from '@/domain';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { BookmarkEditPanel } from '@/features/bookmarks/BookmarkEditPanel';
import { getBookmarkStyleColor } from '@/features/bookmarks/bookmarkStyles';
import { loadAllBookmarks, type BookmarkWithBook } from '@/services/bookmarks';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import { formatRelativeTime } from '@/utils/format';

/**
 * 跨书书签列表。
 *
 * 按书分组展示全部书籍的书签：显示章节、原文摘录、备注与颜色样式，
 * 支持搜索书名 / 作者 / 章节 / 摘录 / 备注，点按跳转到对应章节，
 * 右侧可编辑备注与样式或删除书签。
 */

interface BookmarkGroup {
  bookId: string;
  bookTitle: string;
  bookAuthor: string | null;
  bookCoverUrl: string | null;
  items: BookmarkWithBook[];
}

export default function BookmarksScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const [entries, setEntries] = useState<BookmarkWithBook[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [editing, setEditing] = useState<BookmarkWithBook | null>(null);

  const loadBookmarks = useCallback(async () => {
    try {
      const data = await loadAllBookmarks();
      setEntries(data);
      setError(null);
    } catch (loadError) {
      setEntries([]);
      setError(getErrorMessage(loadError));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadBookmarks();
    }, [loadBookmarks]),
  );

  const keywordText = keyword.trim().toLowerCase();

  const groups = useMemo((): BookmarkGroup[] => {
    const list = entries ?? [];
    const filtered = keywordText
      ? list.filter((entry) =>
          [
            entry.bookTitle,
            entry.bookAuthor ?? '',
            entry.chapterTitle ?? '',
            entry.excerpt ?? '',
            entry.note ?? '',
          ].some((text) => text.toLowerCase().includes(keywordText)),
        )
      : list;

    const grouped = new Map<string, BookmarkGroup>();

    filtered.forEach((entry) => {
      const existing = grouped.get(entry.bookId);

      if (existing) {
        existing.items.push(entry);
        return;
      }

      grouped.set(entry.bookId, {
        bookId: entry.bookId,
        bookTitle: entry.bookTitle,
        bookAuthor: entry.bookAuthor,
        bookCoverUrl: entry.bookCoverUrl,
        items: [entry],
      });
    });

    return [...grouped.values()].map((group) => ({
      ...group,
      items: [...group.items].sort(
        (left, right) => left.chapterIndex - right.chapterIndex || left.createdAt - right.createdAt,
      ),
    }));
  }, [entries, keywordText]);

  const totalCount = entries?.length ?? 0;
  const matchedCount = useMemo(
    () => groups.reduce((sum, group) => sum + group.items.length, 0),
    [groups],
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  const openBookmark = (entry: BookmarkWithBook) => {
    router.push({
      pathname: '/reader/[id]',
      params: { id: entry.bookId, chapter: String(entry.chapterIndex) },
    });
  };

  const handleSaved = (updated: Bookmark) => {
    setEntries((previous) =>
      previous
        ? previous.map((item) => (item.id === updated.id ? { ...item, ...updated } : item))
        : previous,
    );
    setEditing(null);
  };

  const handleDeleted = (bookmark: Bookmark) => {
    setEntries((previous) =>
      previous ? previous.filter((item) => item.id !== bookmark.id) : previous,
    );
    setEditing(null);
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <Screen scroll>
        <View style={[styles.header, { marginTop: theme.spacing.sm }]}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />

          <AppText variant="title3" style={{ marginLeft: theme.spacing.xs }}>
            书签
          </AppText>

          <View style={styles.headerSpacer} />
        </View>

        {entries === null ? (
          <View style={styles.centered}>
            <ActivityIndicator color={theme.colors.secondaryLabel} />
          </View>
        ) : totalCount === 0 ? (
          <EmptyState
            icon={BookmarkIcon}
            title="还没有书签"
            description={error ?? '阅读时点右上角的书签图标，可在这里查看全部书籍的书签与备注。'}
            actionLabel={error ? '重试' : undefined}
            onActionPress={error ? () => void loadBookmarks() : undefined}
          />
        ) : (
          <>
            <View style={{ marginTop: theme.spacing.md }}>
              <SearchInput
                value={keyword}
                placeholder="搜索书名、章节、摘录或备注"
                onChangeText={setKeyword}
              />
            </View>

            <AppText
              variant="footnote"
              color="secondaryLabel"
              style={{ marginTop: theme.spacing.md, marginLeft: theme.spacing.xs }}
            >
              {keywordText
                ? `匹配 ${matchedCount} 条 / 共 ${totalCount} 条`
                : `共 ${totalCount} 条书签 · ${groups.length} 本书`}
            </AppText>

            {groups.length === 0 ? (
              <EmptyState icon={BookmarkIcon} title="没有匹配的书签" description="换个关键词试试" />
            ) : (
              groups.map((group) => (
                <Card key={group.bookId} padded={false} style={{ marginTop: theme.spacing.md }}>
                  <View
                    style={[
                      styles.groupHeader,
                      {
                        paddingHorizontal: 14,
                        borderBottomColor: theme.colors.separator,
                      },
                    ]}
                  >
                    <BookCover
                      title={group.bookTitle}
                      author={group.bookAuthor ?? undefined}
                      coverUrl={group.bookCoverUrl}
                      toneIndex={coverToneIndex(group.bookId, theme.coverTones.length)}
                      width={32}
                      height={44}
                      borderRadius={theme.radius.sm}
                    />

                    <View style={styles.groupInfo}>
                      <AppText variant="subheadline" numberOfLines={1}>
                        {group.bookTitle}
                      </AppText>
                      <AppText variant="caption1" color="tertiaryLabel" numberOfLines={1}>
                        {group.bookAuthor ?? '未知作者'}
                      </AppText>
                    </View>

                    <AppText variant="caption1" color="tertiaryLabel">
                      {`${group.items.length} 条`}
                    </AppText>
                  </View>

                  {group.items.map((entry, index) => {
                    const chapterTitle = entry.chapterTitle ?? `第 ${entry.chapterIndex + 1} 章`;
                    const last = index === group.items.length - 1;

                    return (
                      <Pressable
                        key={entry.id}
                        onPress={() => openBookmark(entry)}
                        accessibilityRole="button"
                        accessibilityLabel={`阅读 ${entry.bookTitle} ${chapterTitle}`}
                        style={({ pressed }) => [
                          styles.bookmarkRow,
                          {
                            backgroundColor: pressed ? theme.colors.fill : 'transparent',
                            borderBottomColor: theme.colors.separator,
                            borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth,
                            paddingHorizontal: 14,
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.styleBar,
                            { backgroundColor: getBookmarkStyleColor(entry.style) },
                          ]}
                        />

                        <View style={styles.bookmarkInfo}>
                          <AppText variant="subheadline" numberOfLines={1}>
                            {chapterTitle}
                          </AppText>

                          {entry.excerpt ? (
                            <AppText
                              variant="caption1"
                              color="secondaryLabel"
                              numberOfLines={2}
                              style={{ marginTop: 2 }}
                            >
                              {entry.excerpt}
                            </AppText>
                          ) : null}

                          {entry.note ? (
                            <AppText
                              variant="caption1"
                              color="label"
                              numberOfLines={2}
                              style={{ marginTop: 2 }}
                            >
                              备注：{entry.note}
                            </AppText>
                          ) : null}

                          <AppText
                            variant="caption2"
                            color="tertiaryLabel"
                            style={{ marginTop: 2 }}
                          >
                            {formatRelativeTime(entry.createdAt)}
                          </AppText>
                        </View>

                        <Pressable
                          onPress={() => setEditing(entry)}
                          hitSlop={10}
                          accessibilityRole="button"
                          accessibilityLabel={`编辑 ${chapterTitle} 的书签`}
                        >
                          <Pencil size={17} color={theme.colors.tertiaryLabel} strokeWidth={1.8} />
                        </Pressable>
                      </Pressable>
                    );
                  })}
                </Card>
              ))
            )}

            <AppText
              variant="caption1"
              color="tertiaryLabel"
              style={{ marginTop: theme.spacing.sm, marginHorizontal: theme.spacing.xs }}
            >
              点按书签跳转到对应章节；书签在阅读器目录的「书签」页添加。
            </AppText>
          </>
        )}
      </Screen>

      {editing ? (
        <BookmarkEditPanel
          key={editing.id}
          bookmark={editing}
          chapterTitle={editing.chapterTitle ?? `第 ${editing.chapterIndex + 1} 章`}
          onClose={() => setEditing(null)}
          onSaved={handleSaved}
          onDeleted={handleDeleted}
        />
      ) : null}
    </View>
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
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  groupInfo: {
    flex: 1,
    gap: 2,
  },
  bookmarkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
  },
  styleBar: {
    width: 3,
    alignSelf: 'stretch',
    borderRadius: 2,
  },
  bookmarkInfo: {
    flex: 1,
  },
});
