import { useFocusEffect, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useState, type ComponentProps } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { getGreeting, pickDailyQuote } from '@/features/profile/dailyGreeting';
import { loadReadingHistory, type ReadingHistoryEntry } from '@/services/readingHistory';
import { useAppStore } from '@/stores/appStore';
import { useThemeStore } from '@/stores/themeStore';
import { useAppTheme } from '@/theme';

/** SF Symbols 名称（iOS 原生图标） */
type SymbolName = Extract<ComponentProps<typeof SymbolView>['name'], string>;

interface FeatureItem {
  label: string;
  symbol: SymbolName;
  onPress: () => void;
}

/** 最近阅读最多展示的书本数 */
const RECENT_BOOK_LIMIT = 10;
const RECENT_COVER_WIDTH = 76;
const RECENT_COVER_HEIGHT = 106;

/**
 * 我的。
 *
 * 只放内容与功能入口：资料卡、常用宫格、最近阅读、更多功能；
 * 带取值的设置项都在右上角齿轮进入的「设置」页。
 */
export default function ProfileScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const setThemeMode = useThemeStore((state) => state.setMode);
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);

  const [recentBooks, setRecentBooks] = useState<ReadingHistoryEntry[] | null>(null);
  const [focusedAt, setFocusedAt] = useState<number | null>(null);

  const loadRecentBooks = useCallback(async () => {
    try {
      setRecentBooks(await loadReadingHistory(RECENT_BOOK_LIMIT));
    } catch {
      setRecentBooks([]);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      // 每次回到本页都刷新问候语与最近阅读；数据库就绪前不读，避免把读取失败当成没有记录
      setFocusedAt(Date.now());

      if (bootstrapStatus !== 'ready') {
        return;
      }

      void loadRecentBooks();
    }, [bootstrapStatus, loadRecentBooks]),
  );

  const isDark = theme.scheme === 'dark';
  const greeting = getGreeting(focusedAt);
  const quote = pickDailyQuote(focusedAt);
  // 加载中先占住与书封列表相同的高度，避免下方卡片跳动
  const recentListHeight =
    theme.spacing.md +
    RECENT_COVER_HEIGHT +
    theme.spacing.sm +
    theme.typography.footnote.lineHeight +
    theme.layout.cardPadding;

  const quickItems: readonly FeatureItem[] = [
    { label: '书签', symbol: 'bookmark.fill', onPress: () => router.push('/bookmarks') },
    { label: '划线', symbol: 'highlighter', onPress: () => router.push('/highlights') },
    {
      label: '阅读历史',
      symbol: 'clock.arrow.circlepath',
      onPress: () => router.push('/reading-history'),
    },
    { label: '本地书籍', symbol: 'folder.fill', onPress: () => router.push('/local-books') },
  ];

  const toolItems: readonly FeatureItem[] = [
    {
      label: '替换净化',
      symbol: 'line.3.horizontal.decrease',
      onPress: () => router.push('/replace-rules'),
    },
    {
      label: 'TXT 目录',
      symbol: 'list.bullet.indent',
      onPress: () => router.push('/txt-toc-rules'),
    },
    { label: '高亮标签', symbol: 'tag.fill', onPress: () => router.push('/highlight-tag-rules') },
    {
      label: '词典规则',
      symbol: 'character.book.closed.fill',
      onPress: () => router.push('/dict-rules'),
    },
    {
      label: '朗读引擎',
      symbol: 'speaker.wave.2.fill',
      onPress: () => router.push('/tts-engines'),
    },
    { label: 'RSS 订阅', symbol: 'dot.radiowaves.up.forward', onPress: () => router.push('/rss') },
    {
      label: '离线管理',
      symbol: 'arrow.down.circle.fill',
      onPress: () => router.push('/offline-books'),
    },
    { label: '存储管理', symbol: 'internaldrive.fill', onPress: () => router.push('/storage') },
    { label: '备份恢复', symbol: 'archivebox.fill', onPress: () => router.push('/backup') },
  ];

  return (
    <Screen scroll automaticInsets>
      <View style={[styles.header, { paddingTop: theme.spacing.md }]}>
        <AppText variant="largeTitle">我的</AppText>

        <View
          style={[
            styles.capsule,
            {
              paddingHorizontal: theme.spacing.xs,
              borderRadius: theme.radius.pill,
              borderWidth: theme.layout.hairline,
              borderColor: theme.colors.separator,
              backgroundColor: theme.colors.surface,
            },
          ]}
        >
          <CapsuleButton
            symbol={isDark ? 'moon.fill' : 'sun.max.fill'}
            label={isDark ? '切换到浅色外观' : '切换到深色外观'}
            onPress={() => setThemeMode(isDark ? 'light' : 'dark')}
          />
          <CapsuleButton
            symbol="gearshape.fill"
            label="设置"
            onPress={() => router.push('/settings')}
          />
        </View>
      </View>

      <Card style={{ marginTop: theme.spacing.lg }}>
        <View style={styles.profileRow}>
          <View
            style={[
              styles.appBadge,
              { backgroundColor: theme.colors.accent, borderRadius: theme.radius.md },
            ]}
          >
            <SymbolView name="book.fill" size={26} tintColor={theme.colors.onAccent} />
          </View>

          <View style={[styles.profileInfo, { marginLeft: theme.spacing.md }]}>
            <AppText variant="title3">{greeting}</AppText>
            <AppText variant="footnote" color="secondaryLabel">
              ReadFlow · 本地优先的阅读空间
            </AppText>
          </View>
        </View>

        <View
          style={{
            marginTop: theme.spacing.lg,
            padding: theme.spacing.lg,
            borderRadius: theme.radius.md,
            backgroundColor: theme.colors.accentSoft,
          }}
        >
          <SymbolView name="quote.opening" size={18} tintColor={theme.colors.accent} />
          <AppText variant="callout" style={{ marginTop: theme.spacing.sm }}>
            {quote.text}
          </AppText>
          <AppText
            variant="footnote"
            color="secondaryLabel"
            style={[styles.quoteSource, { marginTop: theme.spacing.sm }]}
          >
            {`—— ${quote.source}`}
          </AppText>
        </View>
      </Card>

      <Card
        padded={false}
        style={{ marginTop: theme.spacing.lg, paddingVertical: theme.spacing.sm }}
      >
        <FeatureGrid items={quickItems} />
      </Card>

      <Card padded={false} style={{ marginTop: theme.spacing.lg }}>
        <CardTitle title="最近阅读" />

        {recentBooks === null ? (
          <View style={{ height: recentListHeight }} />
        ) : recentBooks.length === 0 ? (
          <AppText
            variant="subheadline"
            color="secondaryLabel"
            style={{
              paddingHorizontal: theme.layout.cardPadding,
              paddingTop: theme.spacing.sm,
              paddingBottom: theme.layout.cardPadding,
            }}
          >
            开始阅读后，读过的书会出现在这里
          </AppText>
        ) : (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{
              gap: theme.spacing.md,
              paddingHorizontal: theme.layout.cardPadding,
              paddingTop: theme.spacing.md,
              paddingBottom: theme.layout.cardPadding,
            }}
          >
            {recentBooks.map((entry) => (
              <Pressable
                key={entry.id}
                onPress={() =>
                  router.push({ pathname: '/reader/[id]', params: { id: entry.bookId } })
                }
                accessibilityRole="button"
                accessibilityLabel={`继续阅读 ${entry.bookTitle}`}
                style={({ pressed }) => [styles.recentItem, { opacity: pressed ? 0.6 : 1 }]}
              >
                <BookCover
                  title={entry.bookTitle}
                  author={entry.bookAuthor ?? undefined}
                  coverUrl={entry.bookCoverUrl}
                  toneIndex={coverToneIndex(entry.bookId, theme.coverTones.length)}
                  width={RECENT_COVER_WIDTH}
                  height={RECENT_COVER_HEIGHT}
                  borderRadius={theme.radius.xs}
                />
                <AppText
                  variant="footnote"
                  numberOfLines={1}
                  style={{ marginTop: theme.spacing.sm }}
                >
                  {entry.bookTitle}
                </AppText>
              </Pressable>
            ))}
          </ScrollView>
        )}
      </Card>

      <Card padded={false} style={{ marginTop: theme.spacing.lg, paddingBottom: theme.spacing.sm }}>
        <CardTitle title="更多功能" />
        <FeatureGrid items={toolItems} />
      </Card>
    </Screen>
  );
}

interface CapsuleButtonProps {
  symbol: SymbolName;
  label: string;
  onPress: () => void;
}

/** 标题右侧胶囊里的图标按钮 */
function CapsuleButton({ symbol, label, onPress }: CapsuleButtonProps) {
  const theme = useAppTheme();

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.capsuleButton, { opacity: pressed ? 0.5 : 1 }]}
    >
      <SymbolView name={symbol} size={20} tintColor={theme.colors.label} />
    </Pressable>
  );
}

interface CardTitleProps {
  title: string;
}

/** 卡片内的粗体标题 */
function CardTitle({ title }: CardTitleProps) {
  const theme = useAppTheme();

  return (
    <AppText
      variant="headline"
      style={{ paddingHorizontal: theme.layout.cardPadding, paddingTop: theme.layout.cardPadding }}
    >
      {title}
    </AppText>
  );
}

interface FeatureGridProps {
  items: readonly FeatureItem[];
}

/** 四列图标宫格：单色 SF Symbols 图标加名称 */
function FeatureGrid({ items }: FeatureGridProps) {
  const theme = useAppTheme();

  return (
    <View style={styles.grid}>
      {items.map((item) => (
        <Pressable
          key={item.label}
          onPress={item.onPress}
          accessibilityRole="button"
          accessibilityLabel={item.label}
          style={({ pressed }) => [
            styles.gridItem,
            { paddingVertical: theme.spacing.md, opacity: pressed ? 0.5 : 1 },
          ]}
        >
          <SymbolView name={item.symbol} size={24} weight="medium" tintColor={theme.colors.label} />
          <AppText variant="footnote" numberOfLines={1} style={{ marginTop: theme.spacing.sm }}>
            {item.label}
          </AppText>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  capsule: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  capsuleButton: {
    width: 44,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  appBadge: {
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileInfo: {
    flex: 1,
    gap: 2,
  },
  quoteSource: {
    textAlign: 'right',
  },
  recentItem: {
    width: RECENT_COVER_WIDTH,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  gridItem: {
    width: '25%',
    alignItems: 'center',
  },
});
