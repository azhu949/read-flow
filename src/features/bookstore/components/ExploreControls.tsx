import { useLayoutEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, TextInput, View, type ViewStyle } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Spinner } from '@/components/ui/Spinner';
import type { ExploreEntry } from '@/engine/source/legadoExplore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

import {
  nextExploreFilterChar,
  type ExploreButtonItem,
  type ExploreCategoryItem,
  type ExploreFilterBar,
  type ExploreFilterItem,
} from '../exploreFilterBar';
import { PillTabs } from './PillTabs';

interface ExploreControlsProps {
  bar: ExploreFilterBar;
  onSelectEntry?: (entry: ExploreEntry) => void;
  onApplyFilter: (entry: ExploreEntry, value: string) => Promise<string>;
  onEntryAction: (entry: ExploreEntry) => Promise<string>;
  disabled?: boolean;
}

type EntryTab = ExploreCategoryItem | ExploreButtonItem;
type Control = EntryTab | ExploreFilterItem;
type TextAlign = 'left' | 'center' | 'right';
type Pending = 'filter' | 'button';
type Notice = { text: string; error: boolean };

/** 仅清理展示标签，InfoMap 键和提交内容始终使用原值。 */
function plainLabel(value: string): string {
  return value
    .replace(
      /[\u{1F1E6}-\u{1F1FF}\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}\u{200D}]/gu,
      '',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function labelOf(item: Control): string {
  return plainLabel(item.label) || plainLabel(item.entry.title) || `条目 ${item.index + 1}`;
}

function textAlignment(item: Control): TextAlign {
  switch (item.entry.style?.layout_justifySelf) {
    case 'flex_start':
      return 'left';
    case 'flex_end':
    case 'right':
      return 'right';
    case 'center':
      return 'center';
    default:
      return item.type?.toLowerCase() === 'text' ? 'left' : 'center';
  }
}

function cellLayout(item: Control): ViewStyle {
  const style = item.entry.style;
  const align = style?.layout_alignSelf;
  const basis = style?.layout_flexBasisPercent ?? -1;

  return {
    flexGrow: style?.layout_flexGrow ?? 0,
    flexShrink: style?.layout_flexShrink ?? 1,
    alignSelf: align === 'flex_start' ? 'flex-start' : align === 'flex_end' ? 'flex-end' : align,
    flexBasis: basis >= 0 ? `${basis * 100}%` : 'auto',
  };
}

/** 每段仍可自然折行；wrapBefore 开启新段，不插入占满整行的空白节点。 */
function layoutRows(items: Control[]): Control[][] {
  const rows: Control[][] = [];
  let row: Control[] = [];

  for (const item of items.sort((a, b) => a.index - b.index)) {
    if (row.length === 0 || item.entry.style?.layout_wrapBefore) {
      row = [];
      rows.push(row);
    }
    row.push(item);
  }

  return rows;
}

/** SwiftUI 的横向 PillTabs 不能单项折行；有布局声明时用同主题的可换行胶囊。 */
function LayoutPill({
  label,
  selected,
  disabled,
  onPress,
  textAlign = 'center',
}: {
  label: string;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
  textAlign?: TextAlign;
}) {
  const theme = useAppTheme();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.pill,
        {
          paddingHorizontal: theme.spacing.sm,
          paddingVertical: theme.spacing.xs,
          borderRadius: theme.radius.pill,
          backgroundColor: selected ? theme.colors.accent : theme.colors.fill,
          opacity: disabled ? 0.55 : pressed ? 0.7 : 1,
        },
      ]}
    >
      <AppText
        variant="subheadline"
        color={selected ? 'onAccent' : 'label'}
        style={{ textAlign, fontWeight: '500' }}
      >
        {label}
      </AppText>
    </Pressable>
  );
}

function TextFilter({
  item,
  disabled,
  onApply,
}: {
  item: ExploreFilterItem;
  disabled: boolean;
  onApply: (value: string) => void;
}) {
  const theme = useAppTheme();
  const [draft, setDraft] = useState(item.value);
  const label = labelOf(item);
  const textAlign = textAlignment(item);

  const submit = (value: string) => {
    if (!disabled) {
      Keyboard.dismiss();
      onApply(value);
    }
  };

  return (
    <View style={{ gap: theme.spacing.xs }}>
      <AppText variant="caption1" color="secondaryLabel" style={{ textAlign }}>
        {label}
      </AppText>
      <View style={[styles.row, { gap: theme.spacing.xs }]}>
        <TextInput
          accessibilityLabel={label}
          accessibilityState={{ disabled }}
          editable={!disabled}
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={({ nativeEvent }) => submit(nativeEvent.text)}
          returnKeyType="done"
          clearButtonMode={disabled ? 'never' : 'while-editing'}
          autoCorrect={false}
          autoCapitalize="none"
          selectionColor={theme.colors.accent}
          style={[
            styles.input,
            {
              textAlign,
              fontSize: theme.typography.callout.fontSize,
              color: theme.colors.label,
              backgroundColor: theme.colors.fill,
              borderRadius: theme.radius.sm,
              paddingHorizontal: theme.spacing.sm,
              opacity: disabled ? 0.55 : 1,
            },
          ]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`应用${label}筛选`}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={() => submit(draft)}
          style={({ pressed }) => ({
            minWidth: theme.layout.minTouchTarget,
            alignItems: 'center',
            paddingVertical: theme.spacing.sm,
            opacity: disabled ? 0.55 : pressed ? 0.7 : 1,
          })}
        >
          <AppText variant="subheadline" color="accent" style={{ fontWeight: '600' }}>
            应用
          </AppText>
        </Pressable>
      </View>
    </View>
  );
}

/** 按书源挂载；聚合视图不传 onSelectEntry，分类由外层统一管理。 */
export function ExploreControls({
  bar,
  onSelectEntry,
  onApplyFilter,
  onEntryAction,
  disabled = false,
}: ExploreControlsProps) {
  const theme = useAppTheme();
  const inFlight = useRef<symbol | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const locked = disabled || pending !== null;

  useLayoutEffect(
    () => () => {
      inFlight.current = null;
    },
    [],
  );

  const categories = onSelectEntry ? bar.categories : [];
  const items = [...categories, ...bar.filters, ...bar.buttons];
  if (!items.length) {
    return null;
  }

  const styled = items.some((item) => item.entry.style != null);

  // 同步占锁，覆盖同一帧内的连点和键盘重复提交。切源卸载后旧回调不再更新提示。
  const run = async (kind: Pending, task: () => Promise<string>) => {
    if (locked || inFlight.current) {
      return;
    }

    const token = Symbol();
    inFlight.current = token;
    setPending(kind);
    setNotice(null);

    let result: Notice | null = null;
    try {
      const text = (await task()).trim();
      if (text) {
        result = { text, error: false };
      }
    } catch (error) {
      result = { text: getErrorMessage(error).trim() || '操作失败', error: true };
    }

    if (inFlight.current === token) {
      inFlight.current = null;
      setPending(null);
      setNotice(result);
    }
  };

  const selectTab = (item: EntryTab) => {
    if (locked || inFlight.current) {
      return;
    }
    if (item.kind === 'category') {
      setNotice(null);
      onSelectEntry?.(item.entry);
    } else {
      void run('button', () => onEntryAction(item.entry));
    }
  };

  const renderTabs = (tabs: EntryTab[]) =>
    tabs.length > 0 ? (
      <PillTabs
        tabs={tabs.map((item) => ({
          key: item.key,
          label: labelOf(item),
          selected: item.kind === 'category' && item.selected,
        }))}
        disabled={locked}
        onSelect={(key) => {
          const item = tabs.find((tab) => tab.key === key);
          if (item) {
            selectTab(item);
          }
        }}
      />
    ) : null;

  const renderFilter = (item: ExploreFilterItem) => {
    const type = item.type?.toLowerCase();
    const apply = (value: string) => void run('filter', () => onApplyFilter(item.entry, value));

    if (type === 'text') {
      // 仅该字段的已保存值变化时重建其草稿，标题求值或其他字段回写不会重置输入。
      return <TextFilter key={item.value} item={item} disabled={locked} onApply={apply} />;
    }

    const selectOption = (key: string) => {
      const option = item.options.find((candidate) => candidate.key === key);
      if (!option) {
        return;
      }
      const value =
        type === 'toggle' && option.selected
          ? nextExploreFilterChar(item.entry, item.value)
          : option.value;
      if (value !== item.value) {
        apply(value);
      }
    };

    const options = item.options.map((option, index) => ({
      key: option.key,
      selected: option.selected,
      label: plainLabel(option.label) || `选项 ${index + 1}`,
    }));
    const align = textAlignment(item);

    return (
      <View
        style={[
          styles.row,
          { gap: theme.spacing.sm },
          styled && {
            flexWrap: 'wrap',
            justifyContent:
              align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center',
          },
        ]}
      >
        <AppText
          variant="caption1"
          color="secondaryLabel"
          style={styled ? { textAlign: align } : styles.label}
        >
          {labelOf(item)}
        </AppText>
        {styled ? (
          options.map((option) => (
            <LayoutPill
              key={option.key}
              label={option.label}
              selected={option.selected}
              disabled={locked}
              onPress={() => selectOption(option.key)}
            />
          ))
        ) : (
          <PillTabs tabs={options} onSelect={selectOption} disabled={locked} style={styles.tabs} />
        )}
      </View>
    );
  };

  return (
    <View style={{ gap: theme.spacing.sm }}>
      {styled ? (
        layoutRows(items).map((row) => (
          <View
            key={row[0].key}
            style={[
              styles.row,
              { flexWrap: 'wrap', rowGap: theme.spacing.sm, marginHorizontal: -theme.spacing.xs },
            ]}
          >
            {row.map((item) => (
              <View
                key={item.key}
                style={[
                  cellLayout(item),
                  {
                    // 列距放入单元格内部，两列 50% 不会因额外的 gap 被挤成两行。
                    paddingHorizontal: theme.spacing.xs,
                    minWidth:
                      item.kind === 'filter' ? 120 : theme.layout.minTouchTarget + theme.spacing.sm,
                    maxWidth: '100%',
                    justifyContent: 'center',
                  },
                ]}
              >
                {item.kind === 'filter' ? (
                  renderFilter(item)
                ) : (
                  <LayoutPill
                    label={labelOf(item)}
                    selected={item.kind === 'category' && item.selected}
                    disabled={locked}
                    textAlign={textAlignment(item)}
                    onPress={() => selectTab(item)}
                  />
                )}
              </View>
            ))}
          </View>
        ))
      ) : (
        <>
          {renderTabs(categories)}
          {bar.filters.map((item) => (
            <View key={item.key}>{renderFilter(item)}</View>
          ))}
          {renderTabs(bar.buttons)}
        </>
      )}
      {pending ? (
        <View style={[styles.row, { gap: theme.spacing.xs }]}>
          <Spinner size="small" color={theme.colors.secondaryLabel} />
          <AppText variant="caption1" color="secondaryLabel" accessibilityLiveRegion="polite">
            {pending === 'filter' ? '正在应用筛选条件' : '正在执行书源动作'}
          </AppText>
        </View>
      ) : null}
      {notice ? (
        <AppText
          variant="caption1"
          color={notice.error ? 'danger' : 'secondaryLabel'}
          accessibilityLiveRegion="polite"
        >
          {notice.text}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  label: { minWidth: 48, maxWidth: '35%' },
  tabs: { flex: 1, minWidth: 0 },
  pill: { minHeight: 34, maxWidth: '100%', justifyContent: 'center' },
  input: { flex: 1, minWidth: 0, minHeight: 36, paddingVertical: 0 },
});
