import { Clock3, Compass, Sparkles } from 'lucide-react-native';
import { useState } from 'react';
import { Alert, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { previewBookCategories } from '@/features/preview/previewData';
import { useAppStore } from '@/stores/appStore';
import { useAppTheme } from '@/theme';

export default function BookstoreScreen() {
  const theme = useAppTheme();

  const [query, setQuery] = useState('');
  const [submittedKeyword, setSubmittedKeyword] = useState<string | null>(null);

  const searchHistory = useAppStore((state) => state.searchHistory);
  const addSearchHistory = useAppStore((state) => state.addSearchHistory);
  const clearSearchHistory = useAppStore((state) => state.clearSearchHistory);

  const handleSubmit = (value: string) => {
    const keyword = value.trim();

    if (!keyword) {
      return;
    }

    addSearchHistory(keyword);
    setSubmittedKeyword(keyword);
  };

  const handleCategoryPress = (category: string) => {
    Alert.alert('分类浏览', `「${category}」分类需要接入书源发现规则后才能使用。`);
  };

  return (
    <Screen scroll>
      <View style={{ paddingTop: theme.spacing.md }}>
        <AppText variant="largeTitle">书城</AppText>
      </View>

      <View style={{ marginTop: theme.spacing.lg }}>
        <SearchInput
          value={query}
          placeholder="搜索书名、作者"
          onChangeText={setQuery}
          onSubmit={handleSubmit}
        />
      </View>

      {submittedKeyword ? (
        <Card style={{ marginTop: theme.spacing.md }}>
          <AppText variant="headline">尚未接入书源搜索</AppText>
          <AppText
            variant="subheadline"
            color="secondaryLabel"
            style={{ marginTop: theme.spacing.xs }}
          >
            已记录关键词「{submittedKeyword}
            」。多书源并发搜索会在书源解析引擎完成后开放，当前不接入任何未经授权的书籍内容服务。
          </AppText>
        </Card>
      ) : null}

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <SectionHeader title="分类" />

        <View style={[styles.categoryGrid, { gap: theme.spacing.sm }]}>
          {previewBookCategories.map((category) => (
            <Chip key={category} label={category} onPress={() => handleCategoryPress(category)} />
          ))}
        </View>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <SectionHeader
          title="搜索历史"
          actionLabel={searchHistory.length > 0 ? '清空' : undefined}
          onActionPress={searchHistory.length > 0 ? clearSearchHistory : undefined}
        />

        {searchHistory.length > 0 ? (
          <View style={[styles.historyRow, { gap: theme.spacing.sm }]}>
            {searchHistory.map((keyword) => (
              <Chip key={keyword} label={keyword} onPress={() => setQuery(keyword)} />
            ))}
          </View>
        ) : (
          <EmptyState
            icon={Clock3}
            title="暂无搜索历史"
            description="搜索过的关键词会保存在这里，方便再次查找"
          />
        )}
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <SectionHeader title="推荐" />

        <Card>
          <View style={[styles.recommendHeader, { gap: theme.spacing.sm }]}>
            <Sparkles size={20} color={theme.colors.accent} strokeWidth={2} />
            <AppText variant="headline">推荐区域占位</AppText>
          </View>

          <AppText
            variant="subheadline"
            color="secondaryLabel"
            style={{ marginTop: theme.spacing.xs }}
          >
            推荐内容会在接入经授权的数据源后展示。第一阶段只搭建页面框架，不接入内容服务。
          </AppText>

          <View style={{ marginTop: theme.spacing.md }}>
            <AppButton
              label="了解书源机制"
              variant="secondary"
              icon={Compass}
              onPress={() =>
                Alert.alert('书源机制', '在「书源」页面导入 Legado 书源后，可使用搜索与发现能力。')
              }
            />
          </View>
        </Card>
      </View>
    </Screen>
  );
}

const styles = {
  categoryGrid: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
  },
  historyRow: {
    flexDirection: 'row' as const,
    flexWrap: 'wrap' as const,
  },
  recommendHeader: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
  },
};
