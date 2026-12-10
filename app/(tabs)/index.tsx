import { useRouter } from 'expo-router';
import { BookOpen, Search } from 'lucide-react-native';
import { Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { EmptyState } from '@/components/ui/EmptyState';
import { Screen } from '@/components/ui/Screen';
import { SearchEntry } from '@/components/ui/SearchEntry';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { ContinueReadingCard } from '@/features/home/components/ContinueReadingCard';
import { RecentBookCard } from '@/features/home/components/RecentBookCard';
import { previewRecentBooks, previewRecentBooksAdded } from '@/features/preview/previewData';
import { useAppTheme } from '@/theme';
import { formatRelativeTime } from '@/utils/format';

export default function HomeScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const continueBook = previewRecentBooks[0] ?? null;
  const latestUpdatedAt = previewRecentBooks[0]?.updatedAt ?? null;
  const openBookstore = () => router.navigate('/(tabs)/bookstore');
  const openBookshelf = () => router.navigate('/(tabs)/bookshelf');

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

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <SectionHeader title="继续阅读" />

        {continueBook ? (
          <ContinueReadingCard
            book={continueBook}
            onPress={() => Alert.alert('继续阅读', '阅读器将在第二阶段接入，当前为界面预览。')}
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

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: theme.spacing.md, paddingRight: theme.spacing.sm }}
        >
          {previewRecentBooks.map((book) => (
            <RecentBookCard
              key={book.id}
              book={book}
              onPress={() => Alert.alert(book.title, '书籍详情将在第二阶段接入，当前为界面预览。')}
            />
          ))}
        </ScrollView>

        {latestUpdatedAt !== null ? (
          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.sm }}>
            最近一次更新于 {formatRelativeTime(latestUpdatedAt)}
          </AppText>
        ) : null}
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <SectionHeader title="最近添加" actionLabel="书架" onActionPress={openBookshelf} />

        {previewRecentBooksAdded.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: theme.spacing.md, paddingRight: theme.spacing.sm }}
          >
            {previewRecentBooksAdded.map((book) => (
              <RecentBookCard
                key={book.id}
                book={book}
                onPress={() =>
                  Alert.alert(book.title, '书籍详情将在第二阶段接入，当前为界面预览。')
                }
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
});
