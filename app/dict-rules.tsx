import { useFocusEffect, useRouter } from 'expo-router';
import {
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Link2,
  Plus,
  Share,
  Trash,
  X,
} from 'lucide-react-native';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import {
  DICT_RULE_LIMIT,
  fetchDictRulesFromUrl,
  isValidDictUrlRule,
  parseImportedDictRules,
  type DictRule,
  type DictRuleDraft,
} from '@/services/dictRules';
import { exportDictRules } from '@/services/ruleExport';
import { useDictRulesStore } from '@/stores/dictRulesStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const EMPTY_DRAFT: DictRuleDraft = {
  name: '',
  urlRule: '',
};

function compact(value: string, limit = 60): string {
  const flat = value.replace(/\s+/g, ' ').trim();

  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

export default function DictRulesScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const rules = useDictRulesStore((state) => state.rules);
  const load = useDictRulesStore((state) => state.load);
  const addRule = useDictRulesStore((state) => state.addRule);
  const updateRule = useDictRulesStore((state) => state.updateRule);
  const removeRule = useDictRulesStore((state) => state.removeRule);
  const setRuleEnabled = useDictRulesStore((state) => state.setRuleEnabled);
  const moveRule = useDictRulesStore((state) => state.moveRule);
  const importRules = useDictRulesStore((state) => state.importRules);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<DictRuleDraft>(EMPTY_DRAFT);

  const [importOpen, setImportOpen] = useState(false);
  const [importInput, setImportInput] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const enabledCount = rules.filter((rule) => rule.enabled).length;
  const urlValue = draft.urlRule.trim();
  const urlUsable = urlValue.length > 0 && isValidDictUrlRule(urlValue);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  const openCreate = () => {
    if (rules.length >= DICT_RULE_LIMIT) {
      Alert.alert('规则已达上限', `最多支持 ${DICT_RULE_LIMIT} 个词典，请先删除不用的词典。`);
      return;
    }

    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setEditorOpen(true);
  };

  const openEditor = (rule: DictRule) => {
    setEditingId(rule.id);
    setDraft({ name: rule.name, urlRule: rule.urlRule });
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    setEditingId(null);
  };

  const handleSave = () => {
    const name = draft.name.trim();
    const urlRule = draft.urlRule.trim();

    if (name.length === 0) {
      Alert.alert('无法保存', '请填写词典名称，例如：百科。');
      return;
    }

    if (!urlValue) {
      Alert.alert('无法保存', '请填写查询地址，并用 %s 表示关键词位置。');
      return;
    }

    if (!urlUsable) {
      Alert.alert('地址写法有误', '查询地址必须以 http(s):// 开头，并包含 %s 占位符。');
      return;
    }

    const payload: DictRuleDraft = { name, urlRule };

    if (editingId) {
      updateRule(editingId, payload);
    } else if (addRule(payload) === null) {
      Alert.alert('规则已达上限', `最多支持 ${DICT_RULE_LIMIT} 个词典，请先删除不用的词典。`);
      return;
    }

    closeEditor();
  };

  const handleDelete = () => {
    if (!editingId) {
      return;
    }

    const target = rules.find((rule) => rule.id === editingId);

    Alert.alert('删除词典', `确定删除「${target?.name || '这个词典'}」？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          removeRule(editingId);
          closeEditor();
        },
      },
    ]);
  };

  const handleImport = async () => {
    if (importBusy) {
      return;
    }

    const raw = importInput.trim();

    if (raw.length === 0) {
      Alert.alert('无法导入', '请填写规则地址或粘贴规则 JSON。');
      return;
    }

    setImportBusy(true);

    try {
      const { rules: imported } = /^https?:\/\//i.test(raw)
        ? await fetchDictRulesFromUrl(raw)
        : parseImportedDictRules(raw);
      const added = importRules(imported);

      setImportOpen(false);
      setImportInput('');

      if (added > 0) {
        const skipped = imported.length - added;

        Alert.alert(
          '导入完成',
          skipped > 0
            ? `新增 ${added} 个，跳过 ${skipped} 个（重复或超出上限）。`
            : `新增 ${added} 个词典。`,
        );
      } else {
        Alert.alert('没有新增词典', '这批规则都已存在，或词典总数已达上限。');
      }
    } catch (error) {
      Alert.alert('导入失败', getErrorMessage(error));
    } finally {
      setImportBusy(false);
    }
  };

  const handleExport = async () => {
    if (exportBusy) {
      return;
    }

    if (rules.length === 0) {
      Alert.alert('没有可导出的规则');
      return;
    }

    setExportBusy(true);

    try {
      const result = await exportDictRules(rules);

      if (result === 'unavailable') {
        Alert.alert('无法导出', '当前设备不支持系统分享');
      }
    } catch (error) {
      Alert.alert('导出失败', getErrorMessage(error));
    } finally {
      setExportBusy(false);
    }
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>
        <AppText variant="headline">词典规则</AppText>
        <View style={[styles.headerSide, styles.headerActions]}>
          <IconButton icon={Link2} label="导入规则" onPress={() => setImportOpen(true)} />
          <IconButton
            icon={Share}
            label="导出规则"
            onPress={() => {
              void handleExport();
            }}
          />
          <IconButton icon={Plus} label="新建词典" onPress={openCreate} />
        </View>
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
        阅读时长按选中文字后点「词典」，会用这里的查询地址在内置浏览器打开结果页。地址里的 %s
        会被替换成选中的词，并按 URL 规则编码。当前启用 {enabledCount} 个，共 {rules.length} 个。
      </AppText>

      {rules.length === 0 ? (
        <EmptyState
          icon={BookOpen}
          title="还没有词典"
          description="添加查询地址后，长按正文选词即可查词典"
          actionLabel="新建词典"
          onActionPress={openCreate}
        />
      ) : (
        <Card padded={false} style={{ marginTop: theme.spacing.lg }}>
          {rules.map((rule, index) => (
            <View
              key={rule.id}
              style={[
                styles.ruleRow,
                {
                  paddingVertical: theme.spacing.md,
                  paddingHorizontal: theme.layout.cardPadding,
                  borderBottomWidth: index < rules.length - 1 ? theme.layout.hairline : 0,
                  borderBottomColor: theme.colors.separator,
                },
              ]}
            >
              <Pressable
                onPress={() => openEditor(rule)}
                accessibilityRole="button"
                accessibilityLabel={`编辑词典 ${rule.name}`}
                style={styles.ruleMain}
              >
                <AppText
                  variant="body"
                  numberOfLines={1}
                  color={rule.enabled ? 'label' : 'tertiaryLabel'}
                >
                  {rule.name || rule.urlRule}
                </AppText>

                <AppText
                  variant="caption1"
                  color="secondaryLabel"
                  numberOfLines={1}
                  style={{ marginTop: 2 }}
                >
                  {compact(rule.urlRule, 52)}
                </AppText>
              </Pressable>

              <Pressable
                onPress={() => moveRule(rule.id, -1)}
                disabled={index === 0}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`上移词典 ${rule.name}`}
                accessibilityState={{ disabled: index === 0 }}
              >
                <ChevronUp
                  size={18}
                  strokeWidth={2}
                  color={index === 0 ? theme.colors.tertiaryLabel : theme.colors.label}
                />
              </Pressable>

              <Pressable
                onPress={() => moveRule(rule.id, 1)}
                disabled={index === rules.length - 1}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`下移词典 ${rule.name}`}
                accessibilityState={{ disabled: index === rules.length - 1 }}
              >
                <ChevronDown
                  size={18}
                  strokeWidth={2}
                  color={
                    index === rules.length - 1 ? theme.colors.tertiaryLabel : theme.colors.label
                  }
                />
              </Pressable>

              <Switch
                value={rule.enabled}
                onValueChange={(enabled) => setRuleEnabled(rule.id, enabled)}
                trackColor={{ false: theme.colors.separator, true: theme.colors.accent }}
              />
            </View>
          ))}
        </Card>
      )}

      <Modal
        transparent
        animationType="slide"
        visible={editorOpen}
        statusBarTranslucent
        onRequestClose={closeEditor}
      >
        <View style={[styles.overlay, { backgroundColor: theme.colors.overlay }]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={closeEditor}
            accessibilityLabel="关闭词典编辑"
          />

          <View
            style={[
              styles.sheet,
              {
                backgroundColor: theme.colors.surface,
                borderTopColor: theme.colors.separator,
                paddingBottom: insets.bottom + theme.spacing.lg,
                borderTopLeftRadius: theme.radius.xl,
                borderTopRightRadius: theme.radius.xl,
              },
            ]}
          >
            <View style={[styles.sheetHeader, { borderBottomColor: theme.colors.separator }]}>
              <AppText variant="headline">{editingId ? '编辑词典' : '新建词典'}</AppText>

              <Pressable onPress={closeEditor} hitSlop={10} accessibilityLabel="关闭">
                <X size={20} color={theme.colors.label} strokeWidth={2} />
              </Pressable>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: theme.spacing.lg, paddingTop: theme.spacing.lg }}
            >
              <FormField
                label="词典名称"
                value={draft.name}
                onChangeText={(name) => setDraft((current) => ({ ...current, name }))}
                placeholder="例如：百科"
              />

              <FormField
                label="查询地址"
                value={draft.urlRule}
                onChangeText={(urlRule) => setDraft((current) => ({ ...current, urlRule }))}
                placeholder="https://example.com/search?q=%s"
                hint={
                  urlValue.length > 0 && !urlUsable
                    ? '地址必须以 http(s):// 开头，并包含 %s'
                    : '用 %s 表示关键词位置，选中文字会做 URL 编码后替换'
                }
                multiline
                autoCapitalize="none"
              />

              <AppButton
                label={editingId ? '保存修改' : '添加词典'}
                onPress={handleSave}
                fullWidth
              />

              {editingId ? (
                <AppButton
                  label="删除词典"
                  icon={Trash}
                  variant="danger"
                  onPress={handleDelete}
                  fullWidth
                />
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal
        transparent
        animationType="slide"
        visible={importOpen}
        statusBarTranslucent
        onRequestClose={() => setImportOpen(false)}
      >
        <View style={[styles.overlay, { backgroundColor: theme.colors.overlay }]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setImportOpen(false)}
            accessibilityLabel="关闭导入"
          />

          <View
            style={[
              styles.sheet,
              {
                backgroundColor: theme.colors.surface,
                borderTopColor: theme.colors.separator,
                paddingBottom: insets.bottom + theme.spacing.lg,
                borderTopLeftRadius: theme.radius.xl,
                borderTopRightRadius: theme.radius.xl,
              },
            ]}
          >
            <View style={[styles.sheetHeader, { borderBottomColor: theme.colors.separator }]}>
              <AppText variant="headline">导入词典</AppText>

              <Pressable
                onPress={() => setImportOpen(false)}
                hitSlop={10}
                accessibilityLabel="关闭"
              >
                <X size={20} color={theme.colors.label} strokeWidth={2} />
              </Pressable>
            </View>

            <View style={{ gap: theme.spacing.lg, paddingTop: theme.spacing.lg }}>
              <FormField
                label="规则地址或 JSON"
                value={importInput}
                onChangeText={setImportInput}
                placeholder="https://example.com/dict-rules.json 或粘贴 JSON"
                hint={`http(s) 地址会在线拉取；也可以直接粘贴 JSON 数组，字段可用 name、urlRule（或 url）、enable。总条数上限 ${DICT_RULE_LIMIT} 个。`}
                multiline
                autoCapitalize="none"
              />

              <AppButton
                label={importBusy ? '正在导入' : '开始导入'}
                onPress={() => {
                  void handleImport();
                }}
                disabled={importBusy}
                fullWidth
              />

              {importBusy ? (
                <View style={styles.importStatus}>
                  <ActivityIndicator color={theme.colors.accent} />
                  <AppText variant="footnote" color="secondaryLabel">
                    正在处理规则
                  </AppText>
                </View>
              ) : null}
            </View>
          </View>
        </View>
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerActions: {
    justifyContent: 'flex-end',
  },
  headerSide: {
    width: 112,
    flexDirection: 'row',
    alignItems: 'center',
  },
  ruleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  ruleMain: {
    flex: 1,
  },
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '90%',
    paddingHorizontal: 20,
    paddingTop: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  importStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});
