import { useFocusEffect, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import type { BookSourceGroup } from '@/domain';
import { BookshelfEmptyState } from '@/features/bookshelf/components/BookshelfEmptyState';
import { SourceGlassIconButton } from '@/features/source/components/SourceGlassIconButton';
import { SourceIconButton } from '@/features/source/components/SourceIconButton';
import {
  createSourceGroup,
  deleteSourceGroup,
  loadSources,
  renameSourceGroup,
} from '@/services/bookSources';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

/** 分组行左侧图标槽宽度，分隔线从文字起始处开始 */
const ICON_SLOT = 26;

export default function SourceGroupsScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [status, setStatus] = useState<AsyncStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [groups, setGroups] = useState<BookSourceGroup[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});

  const load = useCallback(async () => {
    setStatus('loading');

    try {
      const data = await loadSources({ limit: 10000 });
      const nextCounts: Record<string, number> = {};

      data.sources.forEach((source) => {
        if (source.groupId) {
          nextCounts[source.groupId] = (nextCounts[source.groupId] ?? 0) + 1;
        }
      });

      setGroups(data.groups);
      setCounts(nextCounts);
      setError(null);
      setStatus('success');
    } catch (loadError) {
      setError(getErrorMessage(loadError));
      setStatus('error');
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  };

  const submitCreate = async (value: string) => {
    const name = value.trim();

    if (!name) {
      return;
    }

    try {
      await createSourceGroup(name);
      await load();
    } catch (createError) {
      Alert.alert('新建失败', getErrorMessage(createError));
    }
  };

  const handleCreate = () => {
    Alert.prompt(
      '新建分组',
      '输入分组名称',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '确定',
          onPress: (value) => {
            void submitCreate(value ?? '');
          },
        },
      ],
      'plain-text',
      '',
    );
  };

  const submitRename = async (group: BookSourceGroup, value: string) => {
    const name = value.trim();

    if (!name || name === group.name) {
      return;
    }

    try {
      await renameSourceGroup(group.id, name);
      await load();
    } catch (renameError) {
      Alert.alert('重命名失败', getErrorMessage(renameError));
    }
  };

  const handleRename = (group: BookSourceGroup) => {
    Alert.prompt(
      '重命名分组',
      '输入新的分组名称',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '确定',
          onPress: (value) => {
            void submitRename(group, value ?? '');
          },
        },
      ],
      'plain-text',
      group.name,
    );
  };

  const submitDelete = async (group: BookSourceGroup) => {
    try {
      await deleteSourceGroup(group.id);
      await load();
    } catch (deleteError) {
      Alert.alert('删除失败', getErrorMessage(deleteError));
    }
  };

  const handleDelete = (group: BookSourceGroup) => {
    Alert.alert('删除分组', `「${group.name}」下的书源会移动到未分组，书源本身不会被删除。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void submitDelete(group);
        },
      },
    ]);
  };

  return (
    <Screen scroll>
      <View style={[styles.headerRow, { paddingTop: theme.spacing.md }]}>
        <SourceGlassIconButton symbol="chevron.left" label="返回" onPress={goBack} />
        <SourceGlassIconButton symbol="plus" label="新建分组" onPress={handleCreate} />
      </View>

      <AppText variant="largeTitle" style={{ marginTop: theme.spacing.md }}>
        分组管理
      </AppText>

      <AppText
        variant="footnote"
        color="tertiaryLabel"
        style={{ marginTop: theme.spacing.sm, marginHorizontal: theme.spacing.xs }}
      >
        点击分组可重命名；删除分组只会把书源移到未分组。
      </AppText>

      <View style={{ marginTop: theme.spacing.xl }}>
        {status === 'error' ? (
          <BookshelfEmptyState
            symbol="exclamationmark.triangle"
            title="分组加载失败"
            description={error ?? '请稍后重试'}
            actionLabel="重试"
            onAction={() => void load()}
          />
        ) : status !== 'success' ? (
          <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
            <ActivityIndicator color={theme.colors.secondaryLabel} />
            <AppText variant="footnote" color="secondaryLabel">
              正在读取分组
            </AppText>
          </View>
        ) : groups.length === 0 ? (
          <BookshelfEmptyState
            symbol="folder"
            title="还没有分组"
            description="新建分组后，可以在编辑书源时选择"
            actionLabel="新建分组"
            onAction={handleCreate}
          />
        ) : (
          <>
            <View
              style={[
                styles.sectionHeader,
                { marginBottom: theme.spacing.md, marginHorizontal: theme.spacing.xs },
              ]}
            >
              <View style={[styles.sectionTitle, { gap: theme.spacing.sm }]}>
                <AppText variant="title3">分组</AppText>
                <AppText variant="footnote" color="secondaryLabel">
                  {groups.length} 个
                </AppText>
              </View>
            </View>

            <Card padded={false}>
              {groups.map((group, index) => (
                <GroupRow
                  key={group.id}
                  group={group}
                  count={counts[group.id] ?? 0}
                  last={index === groups.length - 1}
                  onRename={() => handleRename(group)}
                  onDelete={() => handleDelete(group)}
                />
              ))}
            </Card>
          </>
        )}
      </View>
    </Screen>
  );
}

interface GroupRowProps {
  group: BookSourceGroup;
  count: number;
  last: boolean;
  onRename: () => void;
  onDelete: () => void;
}

/** 单个分组行：点按重命名，行尾删除 */
function GroupRow({ group, count, last, onRename, onDelete }: GroupRowProps) {
  const theme = useAppTheme();
  // 分隔线与 iOS 列表一样从文字起始处开始
  const dividerInset = theme.layout.cardPadding + ICON_SLOT + theme.spacing.md;

  return (
    <View
      style={[
        styles.row,
        {
          paddingHorizontal: theme.layout.cardPadding,
          paddingVertical: theme.spacing.md,
        },
      ]}
    >
      <Pressable
        onPress={onRename}
        accessibilityRole="button"
        accessibilityLabel={`重命名分组 ${group.name}，${count} 个书源`}
        style={({ pressed }) => [styles.rowMain, { opacity: pressed ? 0.55 : 1 }]}
      >
        <View style={[styles.iconSlot, { marginRight: theme.spacing.md }]}>
          <SymbolView name="folder.fill" size={21} tintColor={theme.colors.accent} />
        </View>

        <View style={styles.rowText}>
          <AppText variant="body" numberOfLines={1}>
            {group.name}
          </AppText>
          <AppText
            variant="footnote"
            color="secondaryLabel"
            numberOfLines={1}
            style={{ marginTop: 2 }}
          >
            {count} 个书源
          </AppText>
        </View>
      </Pressable>

      <SourceIconButton
        symbol="trash"
        label={`删除分组 ${group.name}`}
        tintColor={theme.colors.danger}
        size={17}
        weight="regular"
        boxSize={36}
        onPress={onDelete}
      />

      {!last ? (
        <View
          pointerEvents="none"
          style={[
            styles.divider,
            {
              left: dividerInset,
              height: theme.layout.hairline,
              backgroundColor: theme.colors.separator,
            },
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexShrink: 1,
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconSlot: {
    width: ICON_SLOT,
    alignItems: 'center',
  },
  rowText: {
    flex: 1,
  },
  divider: {
    position: 'absolute',
    right: 0,
    bottom: 0,
  },
});
