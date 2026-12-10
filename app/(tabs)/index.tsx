import { useRouter } from 'expo-router';
import { BookOpen, Search } from 'lucide-react-native';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Screen } from '@/components/ui/Screen';
import { SearchEntry } from '@/components/ui/SearchEntry';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { ContinueReadingCard } from '@/features/home/components/ContinueReadingCard';
import { RecentBookCard } from '@/features/home/components/RecentBookCard';
import { useHomeFeed } from '@/features/home/hooks/useHomeFeed';
import { useAppTheme } from '@/theme';
import { formatRelativeTime } from '@/utils/format';

export default function HomeScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const { status, continueReading, recentRead, recentlyAdded, error, reload } = useHomeFeed();

  const openBookstore = () => router.navigate('/(tabs)/bookstore');
  const openBookshelf = () => router.navigate('/(tabs)/bookshelf');
  const openBook = (bookId: string) =>
    router.push({ pathname: '/book/[id]', params: { id: bookId } });
  const openReader = (bookId: string) =>
    router.push({ pathname: '/reader/[id]', params: { id: bookId } });

  const isLoading = status === 'idle' || status === 'loading';
  const latestReadAt = recentRead[0]?.lastReadAt ?? null;

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.md }]}>
        <AppText variant="largeTitle">首页</AppText>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="搜索"
          onPress={openBookstore}
          style={({ pressed }) => [
            styles.searchButton,
            {
              backgroundColor: theme.colors.fill,
              borderRadius: theme.radius.pill,
              opacity: pressed ? 0.6 : 1,
            },
          ]}
        >
          <Search size={19} color={theme.colors.label} strokeWidth={2.1} />
        </Pressable>
      </View>

      <View style={{ marginTop: theme.spacing.lg }}>
        <SearchEntry placeholder="搜索书名、作者或关键词" onPress={openBookstore} />
      </View>

      {status === 'error' ? (
        <Card style={{ marginTop: theme.spacing.md }}>
          <AppText variant="headline">本地数据读取失败</AppText>
          <AppText
            variant="subheadline"
            color="secondaryLabel"
            style={{ marginTop: theme.spacing.xs }}
          >
            {error ?? '请稍后重试'}
          </AppText>
          <View style={{ marginTop: theme.spacing.md }}>
            <AppButton label="重试" variant="secondary" onPress={reload} />
          </View>
        </Card>
      ) : null}

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <SectionHeader title="继续阅读" />

        {isLoading ? (
          <View style={[styles.loading, { paddingVertical: theme.spacing.xxxl }]}>
            <ActivityIndicator color={theme.colors.accent} />
            <AppText variant="footnote" color="secondaryLabel">
              正在读取本地数据
            </AppText>
          </View>
        ) : continueReading ? (
          <ContinueReadingCard
            book={continueReading}
            onPress={() => openReader(continueReading.id)}
          />
        ) : (
          <EmptyState
            icon={BookOpen}
            title="还没有阅读记录"
            description="从书架或书城挑选一本书开始阅读"
          />
        )}
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <SectionHeader title="最近阅读" actionLabel="书架" onActionPress={openBookshelf} />

        {recentRead.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: theme.spacing.md, paddingRight: theme.spacing.sm }}
          >
            {recentRead.map((book) => (
              <RecentBookCard key={book.id} book={book} onPress={() => openBook(book.id)} />
            ))}
          </ScrollView>
        ) : (
          <AppText variant="footnote" color="tertiaryLabel">
            暂无最近阅读
          </AppText>
        )}

        {latestReadAt !== null ? (
          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.sm }}>
            最近一次阅读于 {formatRelativeTime(latestReadAt)}
          </AppText>
        ) : null}
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <SectionHeader title="最近添加" actionLabel="书架" onActionPress={openBookshelf} />

        {recentlyAdded.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: theme.spacing.md, paddingRight: theme.spacing.sm }}
          >
            {recentlyAdded.map((book) => (
              <RecentBookCard
                key={book.id}
                book={{ ...book, percent: 0, progressChapterIndex: 0 }}
                onPress={() => openBook(book.id)}
              />
            ))}
          </ScrollView>
        ) : (
          <EmptyState
            icon={BookOpen}
            title="书架还是空的"
            description="导入本地书籍或添加书源后，新书会出现在这里"
            actionLabel="去书城看看"
            onActionPress={openBookstore}
          />
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  searchButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
});
