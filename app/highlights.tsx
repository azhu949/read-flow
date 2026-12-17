import { useFocusEffect, useRouter } from 'expo-router';
import { ChevronLeft, Highlighter, Pencil } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import type { ChapterHighlight } from '@/domain';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { HighlightEditPanel } from '@/features/highlights/HighlightEditPanel';
import {
  getHighlightColorValue,
  getHighlightStyleLabel,
} from '@/features/highlights/highlightStyles';
import {
  loadAllHighlights,
  removeHighlight,
  updateHighlight,
  type ChapterHighlightWithBook,
} from '@/services/readerHighlights';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import { formatRelativeTime } from '@/utils/format';

/**
 * 跨书划线汇总列表。
 *
 * 按书分组展示全部书籍的划线：显示章节、划线原文、备注、颜色与样式，
 * 支持搜索书名 / 作者 / 章节 / 原文 / 备注，点按跳转到对应章节，
 * 右侧可编辑颜色、样式与备注或删除划线。
 */

interface HighlightGroup {
  bookId: string;
  bookTitle: string;
  bookAuthor: string | null;
  bookCoverUrl: string | null;
  items: ChapterHighlightWithBook[];
}

export default function HighlightsScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const [entries, setEntries] = useState<ChapterHighlightWithBook[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [editing, setEditing] = useState<ChapterHighlightWithBook | null>(null);

  const loadHighlights = useCallback(async () => {
    try {
      const data = await loadAllHighlights();
      setEntries(data);
      setError(null);
    } catch (loadError) {
      setEntries([]);
      setError(getErrorMessage(loadError));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadHighlights();
    }, [loadHighlights]),
  );

  const keywordText = keyword.trim().toLowerCase();

  const groups = useMemo((): HighlightGroup[] => {
    const list = entries ?? [];
    const filtered = keywordText
      ? list.filter((entry) =>
          [
            entry.bookTitle,
            entry.bookAuthor ?? '',
            entry.chapterTitle ?? '',
            entry.text,
            entry.note ?? '',
          ].some((text) => text.toLowerCase().includes(keywordText)),
        )
      : list;

    const grouped = new Map<string, HighlightGroup>();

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
        (left, right) =>
          left.chapterIndex - right.chapterIndex ||
          left.blockIndex - right.blockIndex ||
          left.startOffset - right.startOffset,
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

  const openHighlight = (entry: ChapterHighlightWithBook) => {
    router.push({
      pathname: '/reader/[id]',
      params: { id: entry.bookId, chapter: String(entry.chapterIndex) },
    });
  };

  const handleSaved = (updated: ChapterHighlight) => {
    setEntries((previous) =>
      previous
        ? previous.map((item) => (item.id === updated.id ? { ...item, ...updated } : item))
        : previous,
    );
    setEditing(null);
  };

  const handleDeleted = (highlight: ChapterHighlight) => {
    setEntries((previous) =>
      previous ? previous.filter((item) => item.id !== highlight.id) : previous,
    );
    setEditing(null);
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <Screen scroll>
        <View style={[styles.header, { marginTop: theme.spacing.sm }]}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />

          <AppText variant="title3" style={{ marginLeft: theme.spacing.xs }}>
            划线
          </AppText>

          <View style={styles.headerSpacer} />
        </View>

        {entries === null ? (
          <View style={styles.centered}>
            <ActivityIndicator color={theme.colors.secondaryLabel} />
          </View>
        ) : totalCount === 0 ? (
          <EmptyState
            icon={Highlighter}
            title="还没有划线"
            description={
              error ?? '阅读时长按选中文字，选择颜色、样式并填写备注，可在这里汇总全部书籍的划线。'
            }
            actionLabel={error ? '重试' : undefined}
            onActionPress={error ? () => void loadHighlights() : undefined}
          />
        ) : (
          <>
            <View style={{ marginTop: theme.spacing.md }}>
              <SearchInput
                value={keyword}
                placeholder="搜索书名、章节、划线内容或备注"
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
                : `共 ${totalCount} 条划线 · ${groups.length} 本书`}
            </AppText>

            {groups.length === 0 ? (
              <EmptyState icon={Highlighter} title="没有匹配的划线" description="换个关键词试试" />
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
                        onPress={() => openHighlight(entry)}
                        accessibilityRole="button"
                        accessibilityLabel={`阅读 ${entry.bookTitle} ${chapterTitle}`}
                        style={({ pressed }) => [
                          styles.highlightRow,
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
                            { backgroundColor: getHighlightColorValue(entry.color) },
                          ]}
                        />

                        <View style={styles.highlightInfo}>
                          <AppText variant="subheadline" numberOfLines={1}>
                            {chapterTitle}
                          </AppText>

                          <AppText
                            variant="caption1"
                            color="secondaryLabel"
                            numberOfLines={3}
                            style={{ marginTop: 2 }}
                          >
                            {entry.text}
                          </AppText>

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
                            {`${getHighlightStyleLabel(entry.style)} · ${formatRelativeTime(entry.updatedAt)}`}
                          </AppText>
                        </View>

                        <Pressable
                          onPress={() => setEditing(entry)}
                          hitSlop={10}
                          accessibilityRole="button"
                          accessibilityLabel={`编辑 ${chapterTitle} 的划线`}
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
              点按划线跳转到对应章节；划线在阅读器长按选中文字后添加。
            </AppText>
          </>
        )}
      </Screen>

      {editing ? (
        <HighlightEditPanel
          key={editing.id}
          title="编辑划线"
          chapterTitle={editing.chapterTitle ?? `第 ${editing.chapterIndex + 1} 章`}
          excerpt={editing.text}
          initialColor={editing.color}
          initialStyle={editing.style}
          initialNote={editing.note}
          onClose={() => setEditing(null)}
          onSave={async (input) => {
            const updated = await updateHighlight(editing, input);
            handleSaved(updated);
          }}
          onDelete={async () => {
            await removeHighlight(editing.id);
            handleDeleted(editing);
          }}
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
  highlightRow: {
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
  highlightInfo: {
    flex: 1,
  },
});
