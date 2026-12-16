import { useFocusEffect, useRouter } from 'expo-router';
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Folder,
  Plus,
  Sparkles,
  Trash,
} from 'lucide-react-native';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import {
  createBookGroup,
  deleteBookGroup,
  loadBookGroups,
  renameBookGroup,
  updateBookGroupOrder,
  type BookGroupWithCount,
} from '@/services/bookGroups';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

/**
 * 书籍分组管理。
 *
 * 点击名称重命名，上下箭头调整书架筛选的展示顺序，
 * 删除分组只把组内书籍移到未分组，不删除书籍本身。
 */
export default function BookGroupManageScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [status, setStatus] = useState<AsyncStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [groups, setGroups] = useState<BookGroupWithCount[]>([]);
  const [busy, setBusy] = useState(false);

  const busyRef = useRef(false);

  const load = useCallback(async () => {
    setStatus((previous) => (previous === 'success' ? previous : 'loading'));

    try {
      setGroups(await loadBookGroups());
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

    router.replace('/(tabs)/bookshelf');
  };

  const submitCreate = async (value: string) => {
    try {
      await createBookGroup(value);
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

  const submitRename = async (group: BookGroupWithCount, value: string) => {
    if (value.trim() === group.name) {
      return;
    }

    try {
      await renameBookGroup(group.id, value);
      await load();
    } catch (renameError) {
      Alert.alert('重命名失败', getErrorMessage(renameError));
    }
  };

  const handleRename = (group: BookGroupWithCount) => {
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

  const submitDelete = async (group: BookGroupWithCount) => {
    try {
      await deleteBookGroup(group.id);
      await load();
    } catch (deleteError) {
      Alert.alert('删除失败', getErrorMessage(deleteError));
    }
  };

  const handleDelete = (group: BookGroupWithCount) => {
    Alert.alert(
      '删除分组',
      `「${group.name}」下的 ${group.bookCount} 本书会移到未分组，书籍本身不会被删除。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            void submitDelete(group);
          },
        },
      ],
    );
  };

  const move = useCallback(
    async (index: number, offset: -1 | 1) => {
      if (busyRef.current) {
        return;
      }

      const target = index + offset;

      if (!groups[index] || !groups[target]) {
        return;
      }

      const previous = groups;
      const next = [...groups];
      const [item] = next.splice(index, 1);

      if (!item) {
        return;
      }

      next.splice(target, 0, item);

      busyRef.current = true;
      setBusy(true);
      setGroups(next);

      try {
        await updateBookGroupOrder(next.map((group) => group.id));
      } catch (moveError) {
        setGroups(previous);
        Alert.alert('保存排序失败', getErrorMessage(moveError));
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [groups],
  );

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        <AppText variant="headline">分组管理</AppText>
        <IconButton icon={Plus} label="新建分组" onPress={handleCreate} />
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
        点击分组可重命名，上下箭头调整展示顺序；删除分组只会把书移到未分组。
      </AppText>

      <View style={{ marginTop: theme.spacing.md }}>
        <AppButton
          label="自动分组"
          icon={Sparkles}
          variant="secondary"
          onPress={() => router.push('/group/auto')}
        />
      </View>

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
          description="新建分组后，可以在书架批量把书移动进去"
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
                    {group.bookCount} 本书
                  </AppText>
                </View>
              </Pressable>

              <View style={styles.arrows}>
                <Pressable
                  onPress={() => {
                    void move(index, -1);
                  }}
                  disabled={index === 0 || busy}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={`上移分组 ${group.name}`}
                  accessibilityState={{ disabled: index === 0 || busy }}
                  style={({ pressed }) => [
                    styles.arrowButton,
                    { backgroundColor: pressed ? theme.colors.fill : 'transparent' },
                  ]}
                >
                  <ChevronUp
                    size={20}
                    strokeWidth={2}
                    color={index === 0 ? theme.colors.tertiaryLabel : theme.colors.label}
                  />
                </Pressable>

                <Pressable
                  onPress={() => {
                    void move(index, 1);
                  }}
                  disabled={index === groups.length - 1 || busy}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={`下移分组 ${group.name}`}
                  accessibilityState={{ disabled: index === groups.length - 1 || busy }}
                  style={({ pressed }) => [
                    styles.arrowButton,
                    { backgroundColor: pressed ? theme.colors.fill : 'transparent' },
                  ]}
                >
                  <ChevronDown
                    size={20}
                    strokeWidth={2}
                    color={
                      index === groups.length - 1 ? theme.colors.tertiaryLabel : theme.colors.label
                    }
                  />
                </Pressable>
              </View>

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
  arrows: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  arrowButton: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 17,
  },
});
