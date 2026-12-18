import { Button, Host, Image, Menu } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  contentShape,
  disabled,
  font,
  frame,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { useFocusEffect, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  FlatList,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import type { BookSource } from '@/domain';
import { BookshelfEmptyState } from '@/features/bookshelf/components/BookshelfEmptyState';
import { BookshelfGlass } from '@/features/bookshelf/components/BookshelfGlass';
import { SourceGlassIconButton } from '@/features/source/components/SourceGlassIconButton';
import { SourceIconButton } from '@/features/source/components/SourceIconButton';
import { loadSourceOrder, updateSourceWeights } from '@/services/bookSources';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

/** 玻璃胶囊里按钮的点击区域边长，即 iOS 要求的 44pt 最小触控尺寸 */
const CONTROL_SIZE = 44;
/** 图标字号，与系统导航栏按钮一致 */
const ICON_POINT_SIZE = 17;
/** 每行固定高度，拖拽时按位移换算目标位置 */
const ROW_HEIGHT = 60;

type QuickSortMode = 'weight' | 'name';

function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);

  if (!item) {
    return next;
  }

  next.splice(to, 0, item);
  return next;
}

interface DragInfo {
  item: BookSource;
  fromIndex: number;
  targetIndex: number;
  baseTop: number;
}

/**
 * 书源排序。
 *
 * 顺序由 book_sources.weight 决定：列表按 weight 倒序展示，
 * 上下箭头、拖拽与一键排序都会把顺序重写为连续递减的权重并立即写库。
 */
export default function SourceOrderScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [status, setStatus] = useState<AsyncStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [sources, setSources] = useState<BookSource[]>([]);
  const [groupNames, setGroupNames] = useState<Map<string, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState<DragInfo | null>(null);

  const busyRef = useRef(false);
  const sourcesRef = useRef<BookSource[]>([]);
  const scrollOffsetRef = useRef(0);
  const dragInfoRef = useRef<{ fromIndex: number; currentTarget: number } | null>(null);
  const dragTranslateY = useMemo(() => new Animated.Value(0), []);

  const applySources = useCallback((next: BookSource[]) => {
    sourcesRef.current = next;
    setSources(next);
  }, []);

  const load = useCallback(async () => {
    setStatus((previous) => (previous === 'success' ? previous : 'loading'));

    try {
      const data = await loadSourceOrder();
      const names = new Map<string, string>();

      data.groups.forEach((group) => names.set(group.id, group.name));

      applySources(data.sources);
      setGroupNames(names);
      setError(null);
      setStatus('success');
    } catch (loadError) {
      setError(getErrorMessage(loadError));
      setStatus('error');
    }
  }, [applySources]);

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

  const persistOrder = useCallback(
    async (previous: BookSource[], next: BookSource[]) => {
      const total = next.length;
      const normalized = next.map((source, index) => ({ ...source, weight: total - index }));
      const previousWeights = new Map(previous.map((source) => [source.id, source.weight]));
      const entries = normalized
        .filter((source) => previousWeights.get(source.id) !== source.weight)
        .map((source) => ({ id: source.id, weight: source.weight }));

      if (entries.length === 0) {
        applySources(normalized);
        return;
      }

      busyRef.current = true;
      setBusy(true);
      applySources(normalized);

      try {
        await updateSourceWeights(entries);
      } catch (saveError) {
        applySources(previous);
        Alert.alert('保存排序失败', getErrorMessage(saveError));
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [applySources],
  );

  const move = useCallback(
    async (index: number, offset: -1 | 1) => {
      if (busyRef.current || drag) {
        return;
      }

      const target = index + offset;
      const current = sourcesRef.current;
      const first = current[index];
      const second = current[target];

      if (!first || !second) {
        return;
      }

      const next = [...current];
      next[index] = second;
      next[target] = first;

      await persistOrder(current, next);
    },
    [drag, persistOrder],
  );

  const handleQuickSort = useCallback(
    async (mode: QuickSortMode) => {
      if (busyRef.current || drag) {
        return;
      }

      const current = sourcesRef.current;

      if (current.length < 2) {
        return;
      }

      const next =
        mode === 'weight'
          ? [...current].sort(
              (a, b) =>
                b.weight - a.weight || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
            )
          : [...current].sort(
              (a, b) =>
                a.name.localeCompare(b.name) || b.weight - a.weight || a.id.localeCompare(b.id),
            );
      const sameOrder = next.every((source, index) => source.id === current[index]?.id);
      const alreadyNormalized = current.every(
        (source, index) => source.weight === current.length - index,
      );

      if (sameOrder && alreadyNormalized) {
        Alert.alert(
          mode === 'weight' ? '已是权重顺序' : '已是名称顺序',
          mode === 'weight' ? '当前书源已按权重从高到低排列。' : '当前书源已按名称升序排列。',
        );
        return;
      }

      await persistOrder(current, next);
    },
    [drag, persistOrder],
  );

  const startDrag = useCallback(
    (index: number) => {
      if (busyRef.current) {
        return;
      }

      const current = sourcesRef.current;
      const item = current[index];

      if (!item) {
        return;
      }

      dragInfoRef.current = { fromIndex: index, currentTarget: index };
      dragTranslateY.setValue(0);
      setDrag({
        item,
        fromIndex: index,
        targetIndex: index,
        baseTop: index * ROW_HEIGHT - scrollOffsetRef.current,
      });
    },
    [dragTranslateY],
  );

  const updateDrag = useCallback(
    (dy: number) => {
      dragTranslateY.setValue(dy);
      const info = dragInfoRef.current;

      if (!info) {
        return;
      }

      const total = sourcesRef.current.length;
      const target = Math.min(Math.max(Math.round(info.fromIndex + dy / ROW_HEIGHT), 0), total - 1);

      if (target === info.currentTarget) {
        return;
      }

      info.currentTarget = target;
      setDrag((previous) => (previous ? { ...previous, targetIndex: target } : previous));
    },
    [dragTranslateY],
  );

  const finishDrag = useCallback(() => {
    const info = dragInfoRef.current;
    dragInfoRef.current = null;
    dragTranslateY.setValue(0);
    setDrag(null);

    if (!info || info.currentTarget === info.fromIndex) {
      return;
    }

    const current = sourcesRef.current;
    const next = moveItem(current, info.fromIndex, info.currentTarget);
    void persistOrder(current, next);
  }, [dragTranslateY, persistOrder]);

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
  }, []);

  const renderItem = useCallback(
    ({ item, index }: { item: BookSource; index: number }) => {
      const isFirst = index === 0;
      const isLast = index === sources.length - 1;
      const groupName = item.groupId ? (groupNames.get(item.groupId) ?? '未分组') : '未分组';
      const isActive = drag?.item.id === item.id;
      const isTarget = drag !== null && index === drag.targetIndex && index !== drag.fromIndex;
      const controlsDisabled = busy || drag !== null;

      return (
        <View
          style={[
            styles.row,
            {
              paddingHorizontal: theme.layout.cardPadding,
              backgroundColor: isTarget ? theme.colors.fill : 'transparent',
              opacity: isActive ? 0.25 : 1,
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
              variant="footnote"
              color="secondaryLabel"
              numberOfLines={1}
              style={styles.meta}
            >
              {groupName}
              {item.enabled ? '' : ' · 已停用'}
            </AppText>
          </View>

          <View style={styles.arrows}>
            <SourceIconButton
              symbol="chevron.up"
              label={`上移 ${item.name}`}
              disabled={isFirst || controlsDisabled}
              tintColor={
                isFirst || controlsDisabled ? theme.colors.tertiaryLabel : theme.colors.label
              }
              size={14}
              weight="semibold"
              boxSize={34}
              onPress={() => {
                void move(index, -1);
              }}
            />
            <SourceIconButton
              symbol="chevron.down"
              label={`下移 ${item.name}`}
              disabled={isLast || controlsDisabled}
              tintColor={
                isLast || controlsDisabled ? theme.colors.tertiaryLabel : theme.colors.label
              }
              size={14}
              weight="semibold"
              boxSize={34}
              onPress={() => {
                void move(index, 1);
              }}
            />
          </View>

          <DragHandle
            itemName={item.name}
            disabled={controlsDisabled}
            onStart={() => startDrag(index)}
            onMove={updateDrag}
            onEnd={finishDrag}
          />

          {!isLast ? (
            <View
              pointerEvents="none"
              style={[
                styles.divider,
                {
                  left: theme.layout.cardPadding,
                  height: theme.layout.hairline,
                  backgroundColor: theme.colors.separator,
                },
              ]}
            />
          ) : null}
        </View>
      );
    },
    [busy, drag, finishDrag, groupNames, move, sources.length, startDrag, theme, updateDrag],
  );

  const dragGroupName =
    drag && drag.item.groupId ? (groupNames.get(drag.item.groupId) ?? '未分组') : '未分组';

  return (
    <Screen>
      <View style={[styles.headerRow, { paddingTop: theme.spacing.md }]}>
        <SourceGlassIconButton symbol="chevron.left" label="返回" onPress={goBack} />

        <OrderHeaderMenu
          onSortWeight={() => {
            void handleQuickSort('weight');
          }}
          onSortName={() => {
            void handleQuickSort('name');
          }}
          unavailable={busy || drag !== null || sources.length < 2}
        />
      </View>

      <AppText variant="largeTitle" style={{ marginTop: theme.spacing.md }}>
        排序管理
      </AppText>

      <AppText
        variant="footnote"
        color="tertiaryLabel"
        style={{
          marginTop: theme.spacing.sm,
          marginBottom: theme.spacing.lg,
          marginHorizontal: theme.spacing.xs,
        }}
      >
        拖动右侧手柄或使用上下箭头调整顺序，越靠前的书源越优先使用。
      </AppText>

      {status === 'error' ? (
        <BookshelfEmptyState
          symbol="exclamationmark.triangle"
          title="书源加载失败"
          description={error ?? '请稍后重试'}
          actionLabel="重试"
          onAction={() => void load()}
        />
      ) : status !== 'success' ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.secondaryLabel} />
          <AppText variant="footnote" color="secondaryLabel">
            正在读取书源
          </AppText>
        </View>
      ) : sources.length === 0 ? (
        <BookshelfEmptyState
          symbol="antenna.radiowaves.left.and.right"
          title="还没有书源"
          description="导入书源后即可调整搜索顺序"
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
              <AppText variant="title3">书源顺序</AppText>
              <AppText variant="footnote" color="secondaryLabel">
                {sources.length} 个
              </AppText>
            </View>
          </View>

          <Card padded={false} style={[styles.listWrapper, { marginBottom: theme.spacing.lg }]}>
            <FlatList
              data={sources}
              keyExtractor={(item) => item.id}
              renderItem={renderItem}
              style={styles.list}
              onScroll={handleScroll}
              scrollEventThrottle={16}
              scrollEnabled={drag === null}
              showsVerticalScrollIndicator={false}
            />

            {drag ? (
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.overlayRow,
                  {
                    top: drag.baseTop,
                    paddingHorizontal: theme.layout.cardPadding,
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.accent,
                    borderRadius: theme.radius.md,
                    shadowColor: theme.colors.shadow,
                    transform: [{ translateY: dragTranslateY }],
                  },
                ]}
              >
                <AppText variant="footnote" color="accent" style={styles.orderIndex}>
                  {drag.targetIndex + 1}
                </AppText>

                <View style={styles.rowText}>
                  <AppText variant="body" numberOfLines={1}>
                    {drag.item.name}
                  </AppText>
                  <AppText
                    variant="footnote"
                    color="secondaryLabel"
                    numberOfLines={1}
                    style={styles.meta}
                  >
                    {dragGroupName}
                    {drag.item.enabled ? '' : ' · 已停用'}
                  </AppText>
                </View>

                <View style={styles.dragHandle}>
                  <SymbolView name="line.3.horizontal" size={18} tintColor={theme.colors.accent} />
                </View>
              </Animated.View>
            ) : null}
          </Card>
        </>
      )}
    </Screen>
  );
}

interface OrderHeaderMenuProps {
  onSortWeight: () => void;
  onSortName: () => void;
  unavailable: boolean;
}

/** 排序管理右上角的玻璃菜单：按权重排序、按名称排序 */
function OrderHeaderMenu({ onSortWeight, onSortName, unavailable }: OrderHeaderMenuProps) {
  const theme = useAppTheme();

  return (
    <BookshelfGlass style={styles.actionCapsule}>
      <Host matchContents colorScheme={theme.scheme}>
        <Menu
          label={
            <Image
              systemName="arrow.up.arrow.down"
              color={theme.colors.label}
              modifiers={[
                font({ size: ICON_POINT_SIZE, weight: 'medium' }),
                frame({ width: CONTROL_SIZE, height: CONTROL_SIZE }),
                contentShape(shapes.rectangle()),
              ]}
            />
          }
          modifiers={[disabled(unavailable), accessibilityLabel('排序方式')]}
        >
          <Button label="按权重排序" systemImage="arrow.up.arrow.down" onPress={onSortWeight} />
          <Button label="按名称排序" systemImage="textformat" onPress={onSortName} />
        </Menu>
      </Host>
    </BookshelfGlass>
  );
}

function DragHandle({
  itemName,
  disabled: dragDisabled,
  onStart,
  onMove,
  onEnd,
}: {
  itemName: string;
  disabled: boolean;
  onStart: () => void;
  onMove: (dy: number) => void;
  onEnd: () => void;
}) {
  const theme = useAppTheme();
  const startPageYRef = useRef(0);

  return (
    <View
      onStartShouldSetResponder={() => !dragDisabled}
      onMoveShouldSetResponder={() => !dragDisabled}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event) => {
        startPageYRef.current = event.nativeEvent.pageY;
        onStart();
      }}
      onResponderMove={(event) => {
        onMove(event.nativeEvent.pageY - startPageYRef.current);
      }}
      onResponderRelease={onEnd}
      onResponderTerminate={onEnd}
      accessible
      accessibilityRole="button"
      accessibilityLabel={`拖动排序 ${itemName}`}
      accessibilityState={{ disabled: dragDisabled }}
      style={[styles.dragHandle, { opacity: dragDisabled ? 0.35 : 1 }]}
    >
      <SymbolView name="line.3.horizontal" size={18} tintColor={theme.colors.tertiaryLabel} />
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  actionCapsule: {
    borderRadius: CONTROL_SIZE / 2,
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
  listWrapper: {
    flex: 1,
  },
  list: {
    flex: 1,
  },
  row: {
    height: ROW_HEIGHT,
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
  dragHandle: {
    width: 34,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  divider: {
    position: 'absolute',
    right: 0,
    bottom: 0,
  },
  overlayRow: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    shadowOpacity: 0.18,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
    zIndex: 10,
  },
});
