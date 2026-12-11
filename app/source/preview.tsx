import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ListTree,
  Plus,
  Server,
  X,
} from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { Screen } from '@/components/ui/Screen';
import type { SourceChapter } from '@/engine/source/legadoBook';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { addOnlineBook, findShelfBookId } from '@/services/onlineBook';
import {
  loadSourceCatalog,
  loadSourceContent,
  type SourceCatalogPreview,
} from '@/services/sourcePreview';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

const MAX_VISIBLE_CHAPTERS = 200;

/**
 * 书源书籍详情。
 *
 * 从搜索结果进入，抓取详情页与目录，点击章节后按需请求正文，
 * 用于验证 ruleBookInfo / ruleToc / ruleContent 的配置。
 */
export default function SourcePreviewScreen() {
  const theme = useAppTheme();
  const router = useRouter();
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
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [contentText, setContentText] = useState('');
  const [contentTitle, setContentTitle] = useState('');
  const [adding, setAdding] = useState(false);
  const [shelfBookId, setShelfBookId] = useState<string | null>(null);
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
        if (active) {
          setShelfBookId(bookId);
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [bookUrl, missingParams, reloadToken, sourceId]);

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

  const data = preview?.bookUrl === bookUrl ? preview.data : null;
  const detail = data?.detail ?? null;
  const chapters = data?.chapters ?? [];
  const chapterCount = chapters.filter((chapter) => !chapter.isVolume).length;
  const coverUrl = detail?.coverUrl ?? null;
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
  }, [adding, bookUrl, detail, initialTitle, router, sourceId]);

  const visibleChapters = chapters.slice(0, MAX_VISIBLE_CHAPTERS);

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
                title={detail?.name ?? initialTitle}
                author={detail?.author ?? undefined}
                toneIndex={coverToneIndex(bookUrl, theme.coverTones.length)}
                width={96}
                height={132}
                borderRadius={theme.radius.sm}
              />
            )}

            <View style={styles.heroInfo}>
              <AppText variant="title2" numberOfLines={2}>
                {detail?.name ?? initialTitle}
              </AppText>

              <AppText variant="footnote" color="secondaryLabel" numberOfLines={1}>
                {[detail?.author, detail?.kind].filter((value) => Boolean(value)).join(' · ') ||
                  '未知作者'}
              </AppText>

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

          <Card padded={false} style={{ marginTop: theme.spacing.lg }}>
            {shelfBookId ? (
              <ListRow
                icon={BookOpen}
                title="已在书架"
                subtitle="点击继续阅读"
                onPress={() => {
                  router.push({ pathname: '/reader/[id]', params: { id: shelfBookId } });
                }}
              />
            ) : (
              <ListRow
                icon={Plus}
                title={adding ? '正在加入书架' : '加入书架'}
                subtitle="保存目录，阅读时按需加载正文"
                onPress={adding ? undefined : handleAddToShelf}
              />
            )}
          </Card>

          {detail?.intro ? (
            <Card style={{ marginTop: theme.spacing.md }}>
              <AppText variant="footnote" color="secondaryLabel">
                {detail.intro}
              </AppText>
            </Card>
          ) : null}

          <View style={{ marginTop: theme.layout.sectionGap }}>
            <View style={styles.sectionHeader}>
              <AppText variant="headline">目录</AppText>
              <AppText variant="caption1" color="secondaryLabel">
                共 {chapterCount} 章
              </AppText>
            </View>

            {visibleChapters.length === 0 ? (
              <EmptyState
                icon={ListTree}
                title="没有解析到章节"
                description="书源目录规则没有返回章节，详情仍可查看"
              />
            ) : (
              <Card padded={false} style={{ marginTop: theme.spacing.md }}>
                {visibleChapters.map((chapter, index) => {
                  const showDivider = index < visibleChapters.length - 1;

                  if (chapter.isVolume) {
                    return (
                      <View
                        key={`volume-${chapter.name}-${index}`}
                        style={[
                          styles.volumeRow,
                          {
                            paddingHorizontal: theme.layout.cardPadding,
                            borderBottomWidth: showDivider ? theme.layout.hairline : 0,
                            borderBottomColor: theme.colors.separator,
                            backgroundColor: theme.colors.fill,
                          },
                        ]}
                      >
                        <AppText variant="subheadline" color="secondaryLabel" numberOfLines={1}>
                          {chapter.name}
                        </AppText>
                      </View>
                    );
                  }

                  return (
                    <Pressable
                      key={`${chapter.url}-${index}`}
                      onPress={() => {
                        void openChapter(chapter);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`预览章节 ${chapter.name}`}
                      style={({ pressed }) => [
                        styles.chapterRow,
                        {
                          paddingHorizontal: theme.layout.cardPadding,
                          borderBottomWidth: showDivider ? theme.layout.hairline : 0,
                          borderBottomColor: theme.colors.separator,
                          backgroundColor: pressed ? theme.colors.fill : 'transparent',
                        },
                      ]}
                    >
                      <View style={styles.chapterText}>
                        <AppText variant="body" numberOfLines={1}>
                          {chapter.name}
                        </AppText>

                        {chapter.volume || chapter.updateTime ? (
                          <AppText variant="caption2" color="tertiaryLabel" numberOfLines={1}>
                            {[chapter.volume, chapter.updateTime].filter(Boolean).join(' · ')}
                          </AppText>
                        ) : null}
                      </View>

                      <ChevronRight
                        size={16}
                        strokeWidth={2.2}
                        color={theme.colors.tertiaryLabel}
                      />
                    </Pressable>
                  );
                })}
              </Card>
            )}

            {chapters.length > MAX_VISIBLE_CHAPTERS ? (
              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.sm, textAlign: 'center' }}
              >
                仅展示前 {MAX_VISIBLE_CHAPTERS} 条目录
              </AppText>
            ) : null}
          </View>
        </>
      )}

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
  volumeRow: {
    minHeight: 40,
    justifyContent: 'center',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  chapterRow: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  chapterText: {
    flex: 1,
    gap: 2,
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
