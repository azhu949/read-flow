import { useFocusEffect, useRouter } from 'expo-router';
import { ChevronLeft, Folder, Plus, Trash } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import type { BookSourceGroup } from '@/domain';
import {
  createSourceGroup,
  deleteSourceGroup,
  loadSources,
  renameSourceGroup,
} from '@/services/bookSources';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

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
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        <AppText variant="headline">分组管理</AppText>
        <IconButton icon={Plus} label="新建分组" onPress={handleCreate} />
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
        点击分组可重命名；删除分组只会把书源移到未分组。
      </AppText>

      {status === 'error' ? (
        <EmptyState
          icon={Folder}
          title="分组加载失败"
          description={error ?? '请稍后重试'}
          actionLabel="重试"
          onActionPress={load}
        />
      ) : status !== 'success' ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            正在读取分组
          </AppText>
        </View>
      ) : groups.length === 0 ? (
        <EmptyState
          icon={Folder}
          title="还没有分组"
          description="新建分组后，可以在编辑书源时选择"
          actionLabel="新建分组"
          onActionPress={handleCreate}
        />
      ) : (
        <Card padded={false} style={{ marginTop: theme.spacing.lg }}>
          {groups.map((group, index) => (
            <View
              key={group.id}
              style={[
                styles.row,
                {
                  paddingVertical: theme.spacing.md,
                  paddingHorizontal: theme.layout.cardPadding,
                  borderBottomWidth: index < groups.length - 1 ? theme.layout.hairline : 0,
                  borderBottomColor: theme.colors.separator,
                },
              ]}
            >
              <Pressable
                onPress={() => handleRename(group)}
                accessibilityRole="button"
                accessibilityLabel={`重命名分组 ${group.name}`}
                style={styles.rowMain}
              >
                <Folder size={18} strokeWidth={1.9} color={theme.colors.accent} />

                <View style={styles.rowText}>
                  <AppText variant="body" numberOfLines={1}>
                    {group.name}
                  </AppText>
                  <AppText variant="caption1" color="secondaryLabel" style={{ marginTop: 2 }}>
                    {counts[group.id] ?? 0} 个书源
                  </AppText>
                </View>
              </Pressable>

              <Pressable
                onPress={() => handleDelete(group)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={`删除分组 ${group.name}`}
              >
                <Trash size={18} strokeWidth={1.9} color={theme.colors.danger} />
              </Pressable>
            </View>
          ))}
        </Card>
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
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowText: {
    flex: 1,
  },
});
