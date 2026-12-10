import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, Search } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
import { testSourceSearch, type SourceSearchTestResult } from '@/services/sourceTest';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const MAX_VISIBLE_RESULTS = 50;

/**
 * 书源搜索调试。
 *
 * 输入关键词后按书源的 searchUrl 与 ruleSearch 请求一次，
 * 展示解析结果、耗时与错误，便于定位书源规则问题。
 */
export default function SourceTestScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const sourceId = typeof params.id === 'string' ? params.id : '';

  const [keyword, setKeyword] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SourceSearchTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  };

  const openPreview = useCallback(
    (book: SourceSearchBook) => {
      if (!book.bookUrl) {
        return;
      }

      router.push({
        pathname: '/source/preview',
        params: { sourceId, bookUrl: book.bookUrl, title: book.name },
      });
    },
    [router, sourceId],
  );

  const run = useCallback(async () => {
    const value = keyword.trim();

    if (!value || running || !sourceId) {
      return;
    }

    setRunning(true);
    setError(null);

    try {
      const data = await testSourceSearch(sourceId, value);
      setResult(data);
    } catch (runError) {
      setResult(null);
      setError(getErrorMessage(runError));
    } finally {
      setRunning(false);
    }
  }, [keyword, running, sourceId]);

  const visibleBooks = result?.books.slice(0, MAX_VISIBLE_RESULTS) ?? [];

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        <AppText variant="headline">测试搜索</AppText>
        <View style={styles.headerSpacer} />
      </View>

      <Card style={{ marginTop: theme.spacing.lg }}>
        <SearchInput
          value={keyword}
          placeholder="输入书名或作者"
          onChangeText={setKeyword}
          onSubmit={() => {
            void run();
          }}
        />

        <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.sm }}>
          按书源配置的 searchUrl 与 ruleSearch 请求一次，不会保存任何书籍。
        </AppText>

        <View style={{ marginTop: theme.spacing.md }}>
          <AppButton
            label={running ? '正在测试' : '开始测试'}
            icon={Search}
            onPress={() => {
              void run();
            }}
            disabled={running || keyword.trim().length === 0}
          />
        </View>
      </Card>

      {running ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.xxl }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            正在请求书源
          </AppText>
        </View>
      ) : null}

      {error ? (
        <Card style={{ marginTop: theme.spacing.lg }}>
          <AppText variant="subheadline" color="danger">
            测试失败
          </AppText>

          <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: 6 }}>
            {error}
          </AppText>

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.sm }}>
            请检查 searchUrl、header 与 ruleSearch 配置；当前版本不支持 XPath 与 JavaScript 规则。
          </AppText>
        </Card>
      ) : null}

      {result ? (
        <View style={{ marginTop: theme.layout.sectionGap }}>
          <View style={styles.sectionHeader}>
            <AppText variant="headline">搜索结果</AppText>
            <AppText variant="caption1" color="secondaryLabel">
              {result.total} 条 · {result.elapsedMs} ms
            </AppText>
          </View>

          <AppText
            variant="caption1"
            color="tertiaryLabel"
            numberOfLines={1}
            style={{ marginTop: theme.spacing.xs }}
          >
            {result.requestUrl}
          </AppText>

          {result.total === 0 ? (
            <Card style={{ marginTop: theme.spacing.md }}>
              <AppText variant="footnote" color="secondaryLabel">
                请求成功但没有解析到书籍。通常是 ruleSearch.bookList 或字段规则与页面结构不匹配。
              </AppText>
            </Card>
          ) : (
            <Card padded={false} style={{ marginTop: theme.spacing.md }}>
              {visibleBooks.map((book, index) => (
                <TestResultRow
                  key={`${book.name}-${index}`}
                  book={book}
                  showDivider={index < visibleBooks.length - 1}
                  onPress={book.bookUrl ? () => openPreview(book) : undefined}
                />
              ))}
            </Card>
          )}

          {result.total > MAX_VISIBLE_RESULTS ? (
            <AppText
              variant="caption1"
              color="tertiaryLabel"
              style={{ marginTop: theme.spacing.sm, textAlign: 'center' }}
            >
              仅展示前 {MAX_VISIBLE_RESULTS} 条
            </AppText>
          ) : null}
        </View>
      ) : null}
    </Screen>
  );
}

function TestResultRow({
  book,
  showDivider,
  onPress,
}: {
  book: SourceSearchBook;
  showDivider: boolean;
  onPress?: () => void;
}) {
  const theme = useAppTheme();
  const meta =
    [book.author, book.kind, book.latestChapter].filter((value) => Boolean(value)).join(' · ') ||
    '无附加信息';

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={onPress ? `预览 ${book.name}` : undefined}
      style={({ pressed }) => [
        styles.resultRow,
        {
          paddingHorizontal: theme.layout.cardPadding,
          paddingVertical: theme.spacing.md,
          borderBottomWidth: showDivider ? theme.layout.hairline : 0,
          borderBottomColor: theme.colors.separator,
          opacity: pressed ? 0.6 : 1,
        },
      ]}
    >
      <View style={styles.resultText}>
        <AppText variant="body" numberOfLines={2}>
          {book.name}
        </AppText>

        <AppText
          variant="caption1"
          color="secondaryLabel"
          numberOfLines={1}
          style={{ marginTop: 2 }}
        >
          {meta}
        </AppText>
      </View>

      {book.wordCount ? (
        <AppText variant="caption1" color="tertiaryLabel">
          {book.wordCount}
        </AppText>
      ) : null}
    </Pressable>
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
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  resultText: {
    flex: 1,
  },
});
