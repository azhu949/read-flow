import { Server, Settings2, Upload } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { Screen } from '@/components/ui/Screen';
import { SearchInput } from '@/components/ui/SearchInput';
import { SourceListItem } from '@/features/source/components/SourceListItem';
import { previewSourceGroups, previewSources } from '@/features/preview/previewData';
import { useAppTheme } from '@/theme';

const ALL_GROUPS = '全部';

export default function SourcesScreen() {
  const theme = useAppTheme();

  const [keyword, setKeyword] = useState('');
  const [group, setGroup] = useState<string>(ALL_GROUPS);

  const enabledCount = previewSources.filter((source) => source.enabled).length;

  const sources = useMemo(() => {
    const normalized = keyword.trim().toLowerCase();

    return previewSources.filter((source) => {
      const matchesKeyword =
        normalized.length === 0 ||
        source.name.toLowerCase().includes(normalized) ||
        source.url.toLowerCase().includes(normalized);

      return matchesKeyword && (group === ALL_GROUPS || source.group === group);
    });
  }, [group, keyword]);

  return (
    <Screen>
      <View style={[styles.header, { paddingTop: theme.spacing.md }]}>
        <AppText variant="largeTitle">书源</AppText>

        <IconButton
          icon={Upload}
          label="导入书源"
          onPress={() =>
            Alert.alert('导入书源', 'Legado 书源 JSON 的导入与格式适配将在第三阶段实现。')
          }
        />
      </View>

      <Card style={{ marginTop: theme.spacing.lg }}>
        <View style={styles.stats}>
          <View style={styles.statItem}>
            <AppText variant="title2">{previewSources.length}</AppText>
            <AppText variant="caption1" color="secondaryLabel">
              书源总数
            </AppText>
          </View>

          <View style={[styles.statDivider, { backgroundColor: theme.colors.separator }]} />

          <View style={styles.statItem}>
            <AppText variant="title2">{enabledCount}</AppText>
            <AppText variant="caption1" color="secondaryLabel">
              已启用
            </AppText>
          </View>

          <View style={[styles.statDivider, { backgroundColor: theme.colors.separator }]} />

          <View style={styles.statItem}>
            <AppText variant="title2">{previewSourceGroups.length}</AppText>
            <AppText variant="caption1" color="secondaryLabel">
              分组
            </AppText>
          </View>
        </View>
      </Card>

      <View style={{ marginTop: theme.spacing.md }}>
        <SearchInput value={keyword} placeholder="搜索书源名称或域名" onChangeText={setKeyword} />
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.spacing.sm, paddingVertical: theme.spacing.md }}
        style={{ flexGrow: 0 }}
      >
        <Chip
          label={ALL_GROUPS}
          selected={group === ALL_GROUPS}
          onPress={() => setGroup(ALL_GROUPS)}
        />

        {previewSourceGroups.map((item) => (
          <Chip key={item} label={item} selected={group === item} onPress={() => setGroup(item)} />
        ))}
      </ScrollView>

      <ScrollView
        showsVerticalScrollIndicator={false}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
      >
        {sources.length > 0 ? (
          <Card padded={false}>
            {sources.map((source, index) => (
              <View key={source.id} style={{ paddingHorizontal: theme.layout.cardPadding }}>
                <SourceListItem
                  source={source}
                  showDivider={index < sources.length - 1}
                  onPress={() => Alert.alert(source.name, '书源编辑与规则调试将在第三阶段接入。')}
                />
              </View>
            ))}
          </Card>
        ) : (
          <EmptyState
            icon={Server}
            title="没有匹配的书源"
            description="调整关键词或分组，或者导入新的书源"
            actionLabel="清除筛选"
            onActionPress={() => {
              setKeyword('');
              setGroup(ALL_GROUPS);
            }}
          />
        )}

        <View style={{ marginTop: theme.layout.sectionGap }}>
          <Card padded={false}>
            <ListRow
              icon={Settings2}
              title="书源规则管理"
              subtitle="搜索、发现、目录与正文规则将在第三、第四阶段开放"
              onPress={() =>
                Alert.alert('规则管理', '规则解析引擎与兼容性测试集属于后续阶段内容。')
              }
            />
          </Card>
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  stats: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  statItem: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  statDivider: {
    width: StyleSheet.hairlineWidth,
    height: 32,
  },
});
