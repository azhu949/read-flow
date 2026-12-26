import { SymbolView } from 'expo-symbols';
import { useRef, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import {
  assignHomepageModuleToSet,
  createHomepageCustomSet,
  deleteHomepageCustomSet,
  homepageModuleId,
  removeHomepageModuleFromSet,
  renameHomepageCustomSet,
  reorderHomepageCustomSets,
  reorderHomepageModules,
  setHomepageModuleCustomTitle,
  type HomepageCustomModuleRef,
  type HomepageCustomSet,
} from '@/services/homepageCustomSets';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

import { HomepageOrderList, type OrderRow } from './HomepageOrderList';

interface Props {
  sets: HomepageCustomSet[];
  sourceNames: Map<string, string>;
  currentModule: (HomepageCustomModuleRef & { title: string }) | null;
  onClose: () => void;
  onOpen: (id: string) => void;
  onChanged: () => Promise<void>;
}

export function HomepageCustomSetManager({
  sets,
  sourceNames,
  currentModule,
  onClose,
  onOpen,
  onChanged,
}: Props) {
  const theme = useAppTheme();
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [sorting, setSorting] = useState(false);
  const editing = sets.find((set) => set.id === editingId);

  const run = async (task: () => Promise<unknown>) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      await task();
      await onChanged();
    } catch (error) {
      Alert.alert('合集操作失败', getErrorMessage(error));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const create = () => {
    Alert.prompt('新建合集', '合集名称最多 80 个字符', (name) => {
      void run(() => createHomepageCustomSet(name));
    });
  };

  const manage = (set: HomepageCustomSet) => {
    Alert.alert(set.name, undefined, [
      { text: '管理模块', onPress: () => setEditingId(set.id) },
      {
        text: '重命名合集',
        onPress: () =>
          Alert.prompt(
            '重命名合集',
            '请输入新的名称',
            (name) => {
              void run(() => renameHomepageCustomSet(set.id, name));
            },
            'plain-text',
            set.name,
          ),
      },
      {
        text: '删除合集',
        style: 'destructive',
        onPress: () =>
          Alert.alert(
            '删除合集',
            `确定删除「${set.name}」和其中的 ${set.modules.length} 个模块引用吗？书源会保留。`,
            [
              { text: '取消', style: 'cancel' },
              {
                text: '删除',
                style: 'destructive',
                onPress: () => void run(() => deleteHomepageCustomSet(set.id)),
              },
            ],
          ),
      },
      { text: '取消', style: 'cancel' },
    ]);
  };

  const editModule = (set: HomepageCustomSet, ref: HomepageCustomModuleRef) => {
    Alert.prompt(
      '修改模块标题',
      '只在这个合集中生效，留空恢复书源标题。',
      (name) => {
        void run(() => setHomepageModuleCustomTitle(set.id, ref, name));
      },
      'plain-text',
      ref.customTitle ?? ref.title ?? ref.moduleKey,
    );
  };

  const rows: OrderRow[] = editing
    ? editing.modules.map((ref) => ({
        id: homepageModuleId(ref),
        title: ref.customTitle || ref.title || ref.moduleKey,
        subtitle: sourceNames.get(ref.sourceId) ?? '书源不可用',
      }))
    : sets.map((set) => ({
        id: set.id,
        title: set.name,
        subtitle: `${set.modules.length} 个模块`,
      }));

  const back = () => {
    if (busy) return;
    if (sorting) setSorting(false);
    else if (editing) setEditingId(null);
    else onClose();
  };

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={back}>
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <View style={[styles.header, { borderBottomColor: theme.colors.separator }]}>
          <Pressable
            onPress={back}
            disabled={busy}
            style={styles.control}
            accessibilityRole="button"
          >
            <AppText variant="body" color="accent">
              {editing && !sorting ? '返回' : '完成'}
            </AppText>
          </Pressable>
          <AppText variant="headline" numberOfLines={1} style={styles.heading}>
            {sorting ? (editing ? '模块排序' : '合集排序') : (editing?.name ?? '首页合集')}
          </AppText>
          {rows.length > 1 && !sorting ? (
            <Pressable
              onPress={() => setSorting(true)}
              disabled={busy}
              style={styles.control}
              accessibilityRole="button"
              accessibilityLabel={editing ? '模块排序' : '合集排序'}
            >
              <AppText variant="body" color="accent">
                排序
              </AppText>
            </Pressable>
          ) : (
            <View style={styles.control} />
          )}
        </View>
        {sorting ? (
          <HomepageOrderList
            rows={rows}
            busy={busy}
            onOrder={(ids) =>
              void run(() =>
                editing ? reorderHomepageModules(editing.id, ids) : reorderHomepageCustomSets(ids),
              )
            }
          />
        ) : (
          <FlatList
            key={editing?.id ?? 'sets'}
            data={rows}
            keyExtractor={(row) => row.id}
            contentContainerStyle={styles.content}
            ListHeaderComponent={
              editing ? (
                <AppText variant="footnote" color="secondaryLabel" style={styles.hint}>
                  轻点模块可改标题。要添加模块，请先在发现页选中它，再打开合集。
                </AppText>
              ) : (
                <>
                  <View style={styles.summary}>
                    <View style={styles.label}>
                      <AppText variant="caption1" color="secondaryLabel">
                        {currentModule
                          ? `当前模块 · ${sourceNames.get(currentModule.sourceId) ?? ''}`
                          : '添加模块'}
                      </AppText>
                      <AppText variant="subheadline" numberOfLines={2}>
                        {currentModule ? currentModule.title : '请先在单个书源中选择发现分类'}
                      </AppText>
                    </View>
                    <Pressable
                      onPress={create}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel="新建合集"
                      style={styles.control}
                    >
                      <AppText variant="body" color="accent">
                        新建合集
                      </AppText>
                    </Pressable>
                  </View>
                  {sets.length ? (
                    <AppText variant="footnote" color="secondaryLabel" style={styles.hint}>
                      轻点合集查看书单，点右侧更多按钮管理模块或改名。
                    </AppText>
                  ) : null}
                </>
              )
            }
            ListEmptyComponent={
              <AppText variant="body" color="secondaryLabel" style={styles.empty}>
                {editing ? '还没有模块' : '还没有合集'}
              </AppText>
            }
            renderItem={({ item, index }) => {
              const set = sets[index];
              const ref = editing?.modules[index];
              const assigned =
                !!currentModule &&
                set?.modules.some(
                  (module) => homepageModuleId(module) === homepageModuleId(currentModule),
                );
              const open = () => {
                if (editing && ref) editModule(editing, ref);
                else if (set) onOpen(set.id);
              };
              return (
                <View style={[styles.row, { borderBottomColor: theme.colors.separator }]}>
                  <Pressable
                    style={styles.label}
                    disabled={busy}
                    onPress={open}
                    accessibilityRole="button"
                    accessibilityLabel={
                      editing ? `修改${item.title}的标题` : `查看合集${item.title}`
                    }
                  >
                    <AppText variant="body" numberOfLines={2}>
                      {item.title}
                    </AppText>
                    <AppText variant="caption1" color="secondaryLabel" numberOfLines={1}>
                      {item.subtitle}
                      {!editing && assigned ? ' · 已加入' : ''}
                    </AppText>
                  </Pressable>
                  {editing && ref ? (
                    <Pressable
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel={`移除${item.title}`}
                      style={styles.control}
                      onPress={() =>
                        Alert.alert('移除模块', `从「${editing.name}」移除「${item.title}」吗？`, [
                          { text: '取消', style: 'cancel' },
                          {
                            text: '移除',
                            style: 'destructive',
                            onPress: () =>
                              void run(() => removeHomepageModuleFromSet(editing.id, ref)),
                          },
                        ])
                      }
                    >
                      <AppText variant="subheadline" style={{ color: theme.colors.danger }}>
                        移除
                      </AppText>
                    </Pressable>
                  ) : set ? (
                    <>
                      {currentModule ? (
                        <Pressable
                          disabled={busy}
                          accessibilityRole="button"
                          style={styles.control}
                          accessibilityLabel={
                            assigned ? `从${set.name}移除当前模块` : `将当前模块加入${set.name}`
                          }
                          onPress={() =>
                            void run(() =>
                              assigned
                                ? removeHomepageModuleFromSet(set.id, currentModule)
                                : assignHomepageModuleToSet(set.id, currentModule),
                            )
                          }
                        >
                          <AppText variant="subheadline" color="accent">
                            {assigned ? '移除' : '加入'}
                          </AppText>
                        </Pressable>
                      ) : null}
                      <Pressable
                        disabled={busy}
                        accessibilityRole="button"
                        accessibilityLabel={`管理${set.name}`}
                        style={styles.control}
                        onPress={() => manage(set)}
                      >
                        <SymbolView
                          name="ellipsis.circle"
                          size={22}
                          tintColor={theme.colors.accent}
                        />
                      </Pressable>
                    </>
                  ) : null}
                </View>
              );
            }}
          />
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    paddingHorizontal: 16,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  heading: { flex: 1, textAlign: 'center' },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 44 },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  label: { flex: 1, gap: 4, paddingVertical: 12 },
  control: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  hint: { paddingVertical: 12 },
  empty: { paddingVertical: 32, textAlign: 'center' },
});
