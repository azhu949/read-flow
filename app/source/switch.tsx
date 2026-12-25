import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { SourceEmptyState } from '@/features/source/components/SourceEmptyState';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import {
  loadPreviewSwitchCandidates,
  type PreviewSwitchCandidates,
  type SwitchSourceCandidate,
} from '@/services/sourceSwitch';
import { useAppStore } from '@/stores/appStore';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

const MAX_VISIBLE_CANDIDATES = 40;

interface SwitchState {
  status: AsyncStatus;
  data: PreviewSwitchCandidates | null;
  error: string | null;
}

function candidateKey(candidate: SwitchSourceCandidate): string {
  return `${candidate.sourceId}|${candidate.bookUrl}`;
}

/**
 * 书源预览页的切换书源。
 *
 * 用于尚未加入书架的书籍：按书名与作者搜索其它启用搜索的书源，
 * 选中后直接跳转到对应书源的详情预览，不修改书架数据。
 */
export default function SourceSwitchScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{
    sourceId?: string;
    bookUrl?: string;
    title?: string;
    author?: string;
  }>();
  const sourceId = typeof params.sourceId === 'string' ? params.sourceId : '';
  const bookUrl = typeof params.bookUrl === 'string' ? params.bookUrl : '';
  const title = typeof params.title === 'string' ? params.title : '';
  const author = typeof params.author === 'string' ? params.author : '';
  const missingParams = sourceId.length === 0 || bookUrl.length === 0 || title.length === 0;
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);

  const [state, setState] = useState<SwitchState>({
    status: 'loading',
    data: null,
    error: null,
  });
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (missingParams || bootstrapStatus !== 'ready') {
      return;
    }

    let active = true;

    loadPreviewSwitchCandidates(
      { sourceId, bookUrl, title, author: author || null },
      (done, total) => {
        if (active) {
          setProgress({ done, total });
        }
      },
    )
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
  }, [author, bookUrl, bootstrapStatus, missingParams, reloadToken, sourceId, title]);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/bookstore');
  };

  const retry = () => {
    setState({ status: 'loading', data: null, error: null });
    setProgress({ done: 0, total: 0 });
    setReloadToken((token) => token + 1);
  };

  const openCandidate = (candidate: SwitchSourceCandidate) => {
    router.replace({
      pathname: '/source/preview',
      params: {
        sourceId: candidate.sourceId,
        bookUrl: candidate.bookUrl,
        title: candidate.title,
        bookType: candidate.type,
      },
    });
  };

  const data = state.data;
  const candidates = data?.candidates ?? [];
  const visibleCandidates = candidates.slice(0, MAX_VISIBLE_CANDIDATES);

  return (
    <Screen scroll>
      <View style={styles.header}>
        <SourceNavButton symbol="chevron.left" label="返回" onPress={goBack} />
        <AppText variant="headline">切换书源</AppText>
        <View style={styles.headerSpacer} />
      </View>

      {missingParams ? (
        <SourceEmptyState
          symbol="arrow.clockwise"
          title="缺少书籍参数"
          description="请从书源预览页进入切换书源"
        />
      ) : state.status === 'error' ? (
        <SourceEmptyState
          symbol="server.rack"
          title="搜索书源失败"
          description={state.error ?? '请稍后重试'}
          actionLabel="重试"
          onAction={retry}
        />
      ) : (
        <>
          <View style={[styles.searchStatus, { marginTop: theme.spacing.md }]}>
            {state.status === 'loading' ? (
              <ActivityIndicator size="small" color={theme.colors.accent} />
            ) : null}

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
                  {title}
                </AppText>

                <AppText variant="caption1" color="secondaryLabel">
                  {author || '未知作者'}
                </AppText>

                <AppText variant="caption2" color="tertiaryLabel">
                  仅显示书名、作者一致的候选；选中后跳到对应书源的详情预览，不会修改书架数据。
                </AppText>
              </Card>

              {candidates.length === 0 ? (
                <SourceEmptyState
                  symbol="arrow.clockwise"
                  title="没有找到其它书源"
                  description="已搜索的全部书源都没有书名、作者一致的结果，可以稍后重试"
                  actionLabel="重新搜索"
                  onAction={retry}
                />
              ) : (
                <>
                  <Card padded={false} style={{ marginTop: theme.spacing.lg }}>
                    {visibleCandidates.map((candidate, index) => {
                      const last = index === visibleCandidates.length - 1;

                      return (
                        <Pressable
                          key={candidateKey(candidate)}
                          onPress={() => openCandidate(candidate)}
                          accessibilityRole="button"
                          accessibilityLabel={`查看 ${candidate.sourceName} 的 ${candidate.title}`}
                          style={({ pressed }) => [
                            styles.candidateRow,
                            {
                              paddingHorizontal: theme.layout.cardPadding,
                              borderBottomWidth: last ? 0 : theme.layout.hairline,
                              borderBottomColor: theme.colors.separator,
                              backgroundColor: pressed ? theme.colors.fill : 'transparent',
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

                            <AppText variant="caption2" color="tertiaryLabel" numberOfLines={1}>
                              {candidate.latestChapter
                                ? `最新：${candidate.latestChapter}`
                                : '未返回最新章节'}
                            </AppText>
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

                  {candidates.length > MAX_VISIBLE_CANDIDATES ? (
                    <AppText
                      variant="caption1"
                      color="tertiaryLabel"
                      style={{ marginTop: theme.spacing.sm, textAlign: 'center' }}
                    >
                      仅展示前 {MAX_VISIBLE_CANDIDATES} 个候选，共 {candidates.length} 个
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
    width: 36,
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
});
