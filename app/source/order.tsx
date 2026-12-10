import { useFocusEffect, useRouter } from 'expo-router';
import { ChevronDown, ChevronLeft, ChevronUp, Server } from 'lucide-react-native';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import type { BookSource } from '@/domain';
import { loadSourceOrder, updateSourceWeights } from '@/services/bookSources';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

/**
 * 书源排序。
 *
 * 顺序由 book_sources.weight 决定：列表按 weight 倒序展示，
 * 每次上下移动交换相邻两项的 weight 并立即写库。
 */
export default function SourceOrderScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [status, setStatus] = useState<AsyncStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [sources, setSources] = useState<BookSource[]>([]);
  const [groupNames, setGroupNames] = useState<Map<string, string>>(new Map());
  const [busy, setBusy] = useState(false);

  const busyRef = useRef(false);

  const load = useCallback(async () => {
    setStatus((previous) => (previous === 'success' ? previous : 'loading'));

    try {
      const data = await loadSourceOrder();
      const names = new Map<string, string>();

      data.groups.forEach((group) => names.set(group.id, group.name));

      setSources(data.sources);
      setGroupNames(names);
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

  const move = useCallback(
    async (index: number, offset: -1 | 1) => {
      if (busyRef.current) {
        return;
      }

      const target = index + offset;
      const first = sources[index];
      const second = sources[target];

      if (!first || !second) {
        return;
      }

      const previous = sources;
      const next = [...sources];
      next[index] = { ...second, weight: first.weight };
      next[target] = { ...first, weight: second.weight };

      busyRef.current = true;
      setBusy(true);
      setSources(next);

      try {
        await updateSourceWeights([
          { id: first.id, weight: second.weight },
          { id: second.id, weight: first.weight },
        ]);
      } catch (moveError) {
        setSources(previous);
        Alert.alert('保存排序失败', getErrorMessage(moveError));
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [sources],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: BookSource; index: number }) => {
      const isFirst = index === 0;
      const isLast = index === sources.length - 1;
      const groupName = item.groupId ? (groupNames.get(item.groupId) ?? '未分组') : '未分组';

      return (
        <View
          style={[
            styles.row,
            {
              paddingHorizontal: theme.layout.cardPadding,
              borderBottomWidth: index < sources.length - 1 ? theme.layout.hairline : 0,
              borderBottomColor: theme.colors.separator,
            },
          ]}
        >
          <AppText variant="footnote" color="tertiaryLabel" style={styles.orderIndex}>
            {index + 1}
          </AppText>

          <View style={styles.rowText}>
            <AppText variant="body" numberOfLines={1}>
              {item.name}
            </AppText>
            <AppText
              variant="caption1"
              color="secondaryLabel"
              numberOfLines={1}
              style={styles.meta}
            >
              {groupName}
              {item.enabled ? '' : ' · 已停用'}
            </AppText>
          </View>

          <View style={styles.arrows}>
            <Pressable
              onPress={() => {
                void move(index, -1);
              }}
              disabled={isFirst || busy}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`上移 ${item.name}`}
              accessibilityState={{ disabled: isFirst || busy }}
              style={({ pressed }) => [
                styles.arrowButton,
                { backgroundColor: pressed ? theme.colors.fill : 'transparent' },
              ]}
            >
              <ChevronUp
                size={20}
                strokeWidth={2}
                color={isFirst ? theme.colors.tertiaryLabel : theme.colors.label}
              />
            </Pressable>

            <Pressable
              onPress={() => {
                void move(index, 1);
              }}
              disabled={isLast || busy}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`下移 ${item.name}`}
              accessibilityState={{ disabled: isLast || busy }}
              style={({ pressed }) => [
                styles.arrowButton,
                { backgroundColor: pressed ? theme.colors.fill : 'transparent' },
              ]}
            >
              <ChevronDown
                size={20}
                strokeWidth={2}
                color={isLast ? theme.colors.tertiaryLabel : theme.colors.label}
              />
            </Pressable>
          </View>
        </View>
      );
    },
    [busy, groupNames, move, sources.length, theme],
  );

  return (
    <Screen>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        <AppText variant="headline">排序管理</AppText>
        <View style={styles.headerSpacer} />
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={styles.hint}>
        上下箭头调整顺序，越靠前的书源越优先使用。
      </AppText>

      {status === 'error' ? (
        <EmptyState
          icon={Server}
          title="书源加载失败"
          description={error ?? '请稍后重试'}
          actionLabel="重试"
          onActionPress={load}
        />
      ) : status !== 'success' ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            正在读取书源
          </AppText>
        </View>
      ) : sources.length === 0 ? (
        <EmptyState icon={Server} title="还没有书源" description="导入书源后即可调整搜索顺序" />
      ) : (
        <FlatList
          data={sources}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          style={[
            styles.list,
            { backgroundColor: theme.colors.surface, borderRadius: theme.radius.md },
          ]}
          showsVerticalScrollIndicator={false}
        />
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
    width: 44,
  },
  hint: {
    marginTop: 12,
    marginBottom: 12,
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  list: {
    flex: 1,
    overflow: 'hidden',
  },
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  orderIndex: {
    width: 22,
    textAlign: 'center',
  },
  rowText: {
    flex: 1,
  },
  meta: {
    marginTop: 2,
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
