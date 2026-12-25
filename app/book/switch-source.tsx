import { useLocalSearchParams, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { Spinner } from '@/components/ui/Spinner';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { SourceEmptyState } from '@/features/source/components/SourceEmptyState';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import {
  loadSwitchCandidates,
  markBookSourceSwitched,
  switchBookSource,
  type SwitchSourceCandidate,
  type SwitchSourceCandidates,
} from '@/services/sourceSwitch';
import { useAppStore } from '@/stores/appStore';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

const MAX_VISIBLE_CANDIDATES = 40;

interface SwitchState {
  status: AsyncStatus;
  data: SwitchSourceCandidates | null;
  error: string | null;
}

function candidateKey(candidate: SwitchSourceCandidate): string {
  return `${candidate.sourceId}|${candidate.bookUrl}`;
}

/**
 * 整书换源。
 *
 * 打开后按当前书名搜索其它书源，选中结果后替换目录，
 * 并把阅读进度与书签按章节序号迁移到新目录。
 */
export default function SwitchSourceScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ bookId?: string; from?: string }>();
  const bookId = typeof params.bookId === 'string' ? params.bookId : '';
  const from = typeof params.from === 'string' ? params.from : '';
  const missingParams = bookId.length === 0;
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);

  const [state, setState] = useState<SwitchState>({
    status: 'loading',
    data: null,
    error: null,
  });
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (missingParams || bootstrapStatus !== 'ready') {
      return;
    }

    let active = true;

    loadSwitchCandidates(bookId, (done, total) => {
      if (active) {
        setProgress({ done, total });
      }
    })
      .then((data) => {
        if (active) {
          setState({ status: 'success', data, error: null });
        }
      })
      .catch((loadError) => {
        if (active) {
          setState({ status: 'error', data: null, error: getErrorMessage(loadError) });
        }
      });

    return () => {
      active = false;
    };
  }, [bookId, bootstrapStatus, missingParams, reloadToken]);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/bookshelf');
  };

  const retry = () => {
    setState({ status: 'loading', data: null, error: null });
    setProgress({ done: 0, total: 0 });
    setReloadToken((token) => token + 1);
  };

  const runSwitch = async (candidate: SwitchSourceCandidate) => {
    if (busyKey) {
      return;
    }

    setBusyKey(candidateKey(candidate));

    try {
      const result = await switchBookSource(bookId, {
        sourceId: candidate.sourceId,
        bookUrl: candidate.bookUrl,
        type: candidate.type,
      });
      const lines = [`已切换到「${candidate.sourceName}」，共 ${result.chapterCount} 章。`];

      if (result.progressChapterIndex !== null) {
        lines.push(`阅读进度已迁移到第 ${result.progressChapterIndex + 1} 章。`);
      } else {
        lines.push('这本书还没有阅读进度，无需迁移。');
      }

      if (result.migratedBookmarks > 0) {
        lines.push(`${result.migratedBookmarks} 条书签已按章节序号迁移。`);
      }

      if (result.orphanBookmarks > 0) {
        lines.push(`${result.orphanBookmarks} 条书签超出新目录范围，已保留但可能无法准确定位。`);
      }

      if (from === 'reader') {
        markBookSourceSwitched(bookId);
      }

      Alert.alert('换源完成', lines.join('\n'), [
        {
          text: '完成',
          onPress: () => {
            // 从书源预览页发起换源时，完成后进入书籍详情页展示新书源的数据
            if (from === 'preview') {
              router.replace({ pathname: '/book/[id]', params: { id: bookId } });
              return;
            }

            if (router.canGoBack()) {
              router.back();
              return;
            }

            router.replace('/(tabs)/bookshelf');
          },
        },
      ]);
    } catch (switchError) {
      Alert.alert('换源失败', getErrorMessage(switchError));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCandidatePress = (candidate: SwitchSourceCandidate) => {
    if (!state.data || busyKey) {
      return;
    }

    Alert.alert(
      '确认换源',
      `将《${state.data.book.title}》切换到「${candidate.sourceName}」？\n\n目录会替换为新书源版本，已缓存正文会被清除，阅读进度与书签按章节序号迁移。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '换源',
          onPress: () => {
            void runSwitch(candidate);
          },
        },
      ],
    );
  };

  const data = state.data;
  const candidates = data?.candidates ?? [];
  const visibleCandidates = candidates.slice(0, MAX_VISIBLE_CANDIDATES);

  return (
    <Screen scroll>
      <View style={styles.header}>
        <SourceNavButton symbol="chevron.left" label="返回" onPress={goBack} />
        <AppText variant="headline">换源</AppText>
        <View style={styles.headerSpacer} />
      </View>

      {missingParams ? (
        <SourceEmptyState
          symbol="exclamationmark.triangle"
          title="缺少书籍参数"
          description="请从书籍详情进入换源"
        />
      ) : state.status === 'error' ? (
        <SourceEmptyState
          symbol="exclamationmark.triangle"
          title="搜索书源失败"
          description={state.error ?? '请稍后重试'}
          actionLabel="重试"
          onAction={retry}
        />
      ) : (
        <>
          <View style={[styles.searchStatus, { marginTop: theme.spacing.md }]}>
            {state.status === 'loading' ? <Spinner size="small" /> : null}

            <AppText variant="footnote" color="secondaryLabel">
              {state.status === 'loading'
                ? progress.total > 0
                  ? `正在搜索书源 ${progress.done}/${progress.total}`
                  : '正在准备搜索书源'
                : data
                  ? `已搜索 ${data.searchedSources} 个书源${
                      data.failedSources > 0 ? `，${data.failedSources} 个失败` : ''
                    }`
                  : '正在读取书籍信息'}
            </AppText>
          </View>

          {data ? (
            <>
              <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.xs }}>
                <AppText variant="body" numberOfLines={2}>
                  {data.book.title}
                </AppText>

                <AppText variant="caption1" color="secondaryLabel">
                  {[data.book.author ?? '未知作者', `${data.book.totalChapters} 章`].join(' · ')}
                </AppText>

                <AppText variant="caption1" color="tertiaryLabel">
                  当前书源：{data.currentSourceName ?? '未知书源'}
                </AppText>

                {data.currentChannel ? (
                  <AppText variant="caption1" color="tertiaryLabel">
                    来源：{data.currentChannel}
                  </AppText>
                ) : null}

                <AppText variant="caption2" color="tertiaryLabel">
                  仅显示书名、作者一致的候选；聚合书源会单独显示当前来源，并标注同来源候选。换源会替换目录并清除缓存，进度与书签按章节序号迁移。
                </AppText>
              </Card>

              {candidates.length === 0 ? (
                <SourceEmptyState
                  symbol="magnifyingglass"
                  title="没有找到可换的书源"
                  description="已搜索的全部书源都没有书名、作者一致的结果，可以稍后重试"
                  actionLabel="重新搜索"
                  onAction={retry}
                />
              ) : (
                <>
                  <Card padded={false} style={{ marginTop: theme.spacing.lg }}>
                    {visibleCandidates.map((candidate, index) => {
                      const key = candidateKey(candidate);
                      const busy = busyKey === key;
                      const last = index === visibleCandidates.length - 1;
                      const sameChannel =
                        candidate.sourceId === data.book.sourceId &&
                        candidate.channel !== null &&
                        data.currentChannel !== null &&
                        candidate.channel.toLowerCase() === data.currentChannel.toLowerCase();

                      return (
                        <Pressable
                          key={key}
                          onPress={() => handleCandidatePress(candidate)}
                          disabled={busyKey !== null}
                          accessibilityRole="button"
                          accessibilityLabel={`换源到 ${candidate.sourceName}：${candidate.title}`}
                          style={({ pressed }) => [
                            styles.candidateRow,
                            {
                              paddingHorizontal: theme.layout.cardPadding,
                              borderBottomWidth: last ? 0 : theme.layout.hairline,
                              borderBottomColor: theme.colors.separator,
                              backgroundColor: pressed ? theme.colors.fill : 'transparent',
                              opacity: busyKey !== null && !busy ? 0.5 : 1,
                            },
                          ]}
                        >
                          <BookCover
                            title={candidate.title}
                            author={candidate.author ?? undefined}
                            coverUrl={candidate.coverUrl}
                            toneIndex={coverToneIndex(candidate.bookUrl, theme.coverTones.length)}
                            width={40}
                            height={56}
                            borderRadius={theme.radius.xs}
                          />

                          <View style={styles.candidateInfo}>
                            <AppText variant="body" numberOfLines={1}>
                              {candidate.title}
                            </AppText>

                            <AppText variant="caption1" color="secondaryLabel" numberOfLines={1}>
                              {[candidate.sourceName, candidate.author]
                                .filter((value) => Boolean(value))
                                .join(' · ')}
                            </AppText>

                            <View style={styles.candidateMetaRow}>
                              <AppText
                                variant="caption2"
                                color="tertiaryLabel"
                                numberOfLines={1}
                                style={styles.candidateMetaText}
                              >
                                {candidate.latestChapter
                                  ? `最新：${candidate.latestChapter}`
                                  : '未返回最新章节'}
                              </AppText>

                              {sameChannel ? (
                                <View
                                  style={[
                                    styles.currentSourceBadge,
                                    {
                                      backgroundColor: theme.colors.accentSoft,
                                      borderRadius: theme.radius.pill,
                                    },
                                  ]}
                                >
                                  <AppText variant="caption2" color="accent">
                                    当前来源
                                  </AppText>
                                </View>
                              ) : null}
                            </View>
                          </View>

                          {busy ? (
                            <Spinner size="small" />
                          ) : (
                            <SymbolView
                              name="chevron.right"
                              size={16}
                              weight="semibold"
                              tintColor={theme.colors.tertiaryLabel}
                            />
                          )}
                        </Pressable>
                      );
                    })}
                  </Card>

                  {candidates.length > MAX_VISIBLE_CANDIDATES ? (
                    <AppText
                      variant="caption1"
                      color="tertiaryLabel"
                      style={{ marginTop: theme.spacing.sm, textAlign: 'center' }}
                    >
                      仅展示前 {MAX_VISIBLE_CANDIDATES} 个候选，共 {candidates.length} 个
                    </AppText>
                  ) : null}

                  {busyKey ? (
                    <AppText
                      variant="caption1"
                      color="secondaryLabel"
                      style={{ marginTop: theme.spacing.sm, textAlign: 'center' }}
                    >
                      正在读取新书源目录并迁移数据
                    </AppText>
                  ) : null}
                </>
              )}
            </>
          ) : null}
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
  headerSpacer: {
    width: 44,
  },
  searchStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  candidateRow: {
    minHeight: 72,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  candidateInfo: {
    flex: 1,
    gap: 2,
  },
  candidateMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  candidateMetaText: {
    flexShrink: 1,
  },
  currentSourceBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
});
