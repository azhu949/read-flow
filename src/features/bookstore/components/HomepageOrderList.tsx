import { SymbolView } from 'expo-symbols';
import { useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { useAppTheme } from '@/theme';

const ROW_HEIGHT = 68;

export interface OrderRow {
  id: string;
  title: string;
  subtitle: string;
}

interface Props {
  rows: OrderRow[];
  busy: boolean;
  onOrder: (ids: string[]) => void;
}

/** 与书源排序页一样只在手柄接管拖动，取消手势不提交。 */
export function HomepageOrderList({ rows, busy, onOrder }: Props) {
  const theme = useAppTheme();
  const [drag, setDrag] = useState<{ from: number; to: number; offset: number } | null>(null);
  const startY = useRef(0);
  const target = useRef<number | null>(null);

  const move = (from: number, to: number) => {
    if (busy || from === to || to < 0 || to >= rows.length) return;
    const ids = rows.map((row) => row.id);
    const [item] = ids.splice(from, 1);
    if (!item) return;
    ids.splice(to, 0, item);
    onOrder(ids);
  };
  const finish = (from: number, commit: boolean) => {
    const to = target.current;
    target.current = null;
    setDrag(null);
    if (commit && to !== null) move(from, to);
  };

  return (
    <FlatList
      data={rows}
      keyExtractor={(row) => row.id}
      scrollEnabled={!drag}
      contentContainerStyle={{ paddingBottom: 44 }}
      renderItem={({ item, index }) => {
        const selected = drag?.from === index;
        let offset = 0;
        if (drag) {
          if (selected) offset = drag.offset;
          else if (index > drag.from && index <= drag.to) offset = -ROW_HEIGHT;
          else if (index < drag.from && index >= drag.to) offset = ROW_HEIGHT;
        }
        return (
          <View
            style={[
              styles.row,
              {
                borderBottomColor: theme.colors.separator,
                backgroundColor: selected ? theme.colors.fill : theme.colors.background,
                transform: [{ translateY: offset }],
              },
            ]}
          >
            <View style={styles.label}>
              <AppText variant="body" numberOfLines={1}>
                {item.title}
              </AppText>
              <AppText variant="caption1" color="secondaryLabel" numberOfLines={1}>
                {item.subtitle}
              </AppText>
            </View>
            {([-1, 1] as const).map((step) => {
              const disabled = busy || !!drag || index + step < 0 || index + step >= rows.length;
              return (
                <Pressable
                  key={step}
                  style={styles.control}
                  disabled={disabled}
                  accessibilityRole="button"
                  accessibilityLabel={`${step < 0 ? '上移' : '下移'}${item.title}`}
                  onPress={() => move(index, index + step)}
                >
                  <SymbolView
                    name={step < 0 ? 'chevron.up' : 'chevron.down'}
                    size={16}
                    tintColor={disabled ? theme.colors.tertiaryLabel : theme.colors.accent}
                  />
                </Pressable>
              );
            })}
            <View
              style={styles.control}
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel={`拖动排序 ${item.title}`}
              accessibilityState={{ disabled: busy }}
              accessibilityValue={{ min: 1, max: rows.length, now: index + 1 }}
              accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
              onAccessibilityAction={(event) =>
                move(index, index + (event.nativeEvent.actionName === 'increment' ? 1 : -1))
              }
              onStartShouldSetResponder={() => !busy && target.current === null}
              onResponderTerminationRequest={() => false}
              onResponderGrant={(event) => {
                startY.current = event.nativeEvent.pageY;
                target.current = index;
                setDrag({ from: index, to: index, offset: 0 });
              }}
              onResponderMove={(event) => {
                if (target.current === null) return;
                const dy = event.nativeEvent.pageY - startY.current;
                const offset = Math.min(
                  (rows.length - index - 1) * ROW_HEIGHT,
                  Math.max(-index * ROW_HEIGHT, dy),
                );
                const to = index + Math.round(offset / ROW_HEIGHT);
                target.current = to;
                setDrag({ from: index, to, offset });
              }}
              onResponderRelease={() => finish(index, true)}
              onResponderTerminate={() => finish(index, false)}
            >
              <SymbolView
                name="line.3.horizontal"
                size={20}
                tintColor={theme.colors.secondaryLabel}
              />
            </View>
          </View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  row: {
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 20,
    paddingRight: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  label: { flex: 1, gap: 4 },
  control: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
