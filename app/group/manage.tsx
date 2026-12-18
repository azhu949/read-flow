import { useFocusEffect, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useRef, useState, type ComponentProps } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { BookshelfEmptyState } from '@/features/bookshelf/components/BookshelfEmptyState';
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

/** SF Symbols 名称（iOS 原生图标） */
type SymbolName = Extract<ComponentProps<typeof SymbolView>['name'], string>;

/** 顶部导航按钮的可点区域 */
const NAV_BUTTON_SIZE = 44;
/** 分组行左侧图标槽宽度，分隔线从文字起始处开始 */
const ICON_SLOT = 26;
/** 行内上下箭头排序控件 */
const STEPPER_WIDTH = 68;
const STEPPER_HEIGHT = 34;
/** 行尾删除按钮 */
const TRASH_BUTTON_SIZE = 36;

/**
 * 书籍分组管理。
 *
 * iOS 风格的分组列表：右上角「+」新建，点按分组行重命名，
 * 行内上下箭头调整书架筛选的展示顺序，行尾删除；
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
        <NavButton symbol="chevron.left" label="返回" onPress={goBack} />
        <AppText variant="headline" numberOfLines={1} style={styles.headerTitle}>
          分组管理
        </AppText>
        <NavButton symbol="plus" label="新建分组" onPress={handleCreate} />
      </View>

      <View style={{ marginTop: theme.spacing.xl }}>
        <Card padded={false}>
          <Pressable
            onPress={() => router.push('/group/auto')}
            accessibilityRole="button"
            accessibilityLabel="自动分组"
            style={({ pressed }) => [
              styles.autoRow,
              {
                paddingHorizontal: theme.layout.cardPadding,
                paddingVertical: theme.spacing.md,
                opacity: pressed ? 0.55 : 1,
              },
            ]}
          >
            <View style={[styles.iconSlot, { marginRight: theme.spacing.md }]}>
              <SymbolView name="sparkles" size={20} tintColor={theme.colors.accent} />
            </View>

            <View style={styles.autoText}>
              <AppText variant="body">自动分组</AppText>
              <AppText
                variant="footnote"
                color="secondaryLabel"
                numberOfLines={2}
                style={{ marginTop: 2 }}
              >
                按系列、来源或字数为未分组的书归类
              </AppText>
            </View>

            <SymbolView
              name="chevron.right"
              size={13}
              weight="semibold"
              tintColor={theme.colors.tertiaryLabel}
            />
          </Pressable>
        </Card>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <View
          style={[
            styles.sectionHeader,
            { marginBottom: theme.spacing.sm, marginHorizontal: theme.spacing.xs },
          ]}
        >
          <AppText variant="footnote" color="secondaryLabel">
            分组
          </AppText>

          {status === 'success' && groups.length > 0 ? (
            <AppText variant="footnote" color="tertiaryLabel">
              {groups.length} 个
            </AppText>
          ) : null}
        </View>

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
            description="新建分组后，可以在书架批量把书移动进去"
            actionLabel="新建分组"
            onAction={handleCreate}
          />
        ) : (
          <>
            <Card padded={false}>
              {groups.map((group, index) => (
                <GroupRow
                  key={group.id}
                  group={group}
                  first={index === 0}
                  last={index === groups.length - 1}
                  busy={busy}
                  onRename={() => handleRename(group)}
                  onMoveUp={() => {
                    void move(index, -1);
                  }}
                  onMoveDown={() => {
                    void move(index, 1);
                  }}
                  onDelete={() => handleDelete(group)}
                />
              ))}
            </Card>

            <AppText
              variant="footnote"
              color="tertiaryLabel"
              style={[
                styles.footer,
                { marginTop: theme.spacing.sm, marginHorizontal: theme.spacing.xs },
              ]}
            >
              点按分组可重命名；上下箭头调整展示顺序，删除分组只会把书移到未分组。
            </AppText>
          </>
        )}
      </View>
    </Screen>
  );
}

interface NavButtonProps {
  symbol: SymbolName;
  label: string;
  onPress: () => void;
}

/** 顶部导航按钮：44 的可点区域，按下时填充浅底色 */
function NavButton({ symbol, label, onPress }: NavButtonProps) {
  const theme = useAppTheme();

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.navButton,
        {
          borderRadius: NAV_BUTTON_SIZE / 2,
          backgroundColor: pressed ? theme.colors.fill : 'transparent',
        },
      ]}
    >
      <SymbolView name={symbol} size={20} weight="medium" tintColor={theme.colors.label} />
    </Pressable>
  );
}

interface GroupRowProps {
  group: BookGroupWithCount;
  first: boolean;
  last: boolean;
  busy: boolean;
  onRename: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDelete: () => void;
}

/** 单个分组行：点按重命名，右侧为排序箭头与删除 */
function GroupRow({
  group,
  first,
  last,
  busy,
  onRename,
  onMoveUp,
  onMoveDown,
  onDelete,
}: GroupRowProps) {
  const theme = useAppTheme();
  const upDisabled = first || busy;
  const downDisabled = last || busy;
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
        accessibilityLabel={`重命名分组 ${group.name}，${group.bookCount} 本书`}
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
            {group.bookCount} 本书
          </AppText>
        </View>
      </Pressable>

      <View
        style={[
          styles.stepper,
          {
            marginLeft: theme.spacing.sm,
            borderRadius: theme.radius.sm,
            backgroundColor: theme.colors.fill,
          },
        ]}
      >
        <StepperButton
          symbol="chevron.up"
          label={`上移分组 ${group.name}`}
          disabled={upDisabled}
          onPress={onMoveUp}
        />
        <View style={[styles.stepperDivider, { backgroundColor: theme.colors.separator }]} />
        <StepperButton
          symbol="chevron.down"
          label={`下移分组 ${group.name}`}
          disabled={downDisabled}
          onPress={onMoveDown}
        />
      </View>

      <Pressable
        onPress={onDelete}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={`删除分组 ${group.name}`}
        style={({ pressed }) => [
          styles.trashButton,
          {
            marginLeft: theme.spacing.xs,
            borderRadius: theme.radius.pill,
            backgroundColor: pressed ? theme.colors.fill : 'transparent',
          },
        ]}
      >
        <SymbolView name="trash" size={17} tintColor={theme.colors.danger} />
      </Pressable>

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

interface StepperButtonProps {
  symbol: SymbolName;
  label: string;
  disabled: boolean;
  onPress: () => void;
}

function StepperButton({ symbol, label, disabled, onPress }: StepperButtonProps) {
  const theme = useAppTheme();

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.stepperButton,
        { backgroundColor: pressed && !disabled ? theme.colors.separator : 'transparent' },
      ]}
    >
      <SymbolView
        name={symbol}
        size={13}
        weight="semibold"
        tintColor={disabled ? theme.colors.tertiaryLabel : theme.colors.label}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
  },
  navButton: {
    width: NAV_BUTTON_SIZE,
    height: NAV_BUTTON_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  autoRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  autoText: {
    flex: 1,
  },
  iconSlot: {
    width: ICON_SLOT,
    alignItems: 'center',
  },
  sectionHeader: {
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
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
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
  stepper: {
    flexDirection: 'row',
    alignItems: 'stretch',
    width: STEPPER_WIDTH,
    height: STEPPER_HEIGHT,
    overflow: 'hidden',
  },
  stepperButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperDivider: {
    width: StyleSheet.hairlineWidth,
  },
  trashButton: {
    width: TRASH_BUTTON_SIZE,
    height: TRASH_BUTTON_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footer: {
    lineHeight: 18,
  },
});
