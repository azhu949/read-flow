import { useFocusEffect, useRouter } from 'expo-router';
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Highlighter,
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
import { isValidMarkColor } from '@/features/reader/utils/tagMarks';
import {
  DEFAULT_HIGHLIGHT_TAG_COLOR,
  HIGHLIGHT_TAG_COLORS,
  HIGHLIGHT_TAG_RULE_LIMIT,
  fetchHighlightTagRulesFromUrl,
  isValidTagSelector,
  parseImportedHighlightTagRules,
  type HighlightTagRule,
  type HighlightTagRuleDraft,
} from '@/services/highlightTagRules';
import { exportHighlightTagRules } from '@/services/ruleExport';
import { useHighlightTagRulesStore } from '@/stores/highlightTagRulesStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const EMPTY_DRAFT: HighlightTagRuleDraft = {
  name: '',
  tag: '',
  color: DEFAULT_HIGHLIGHT_TAG_COLOR,
};

export default function HighlightTagRulesScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const rules = useHighlightTagRulesStore((state) => state.rules);
  const load = useHighlightTagRulesStore((state) => state.load);
  const addRule = useHighlightTagRulesStore((state) => state.addRule);
  const updateRule = useHighlightTagRulesStore((state) => state.updateRule);
  const removeRule = useHighlightTagRulesStore((state) => state.removeRule);
  const setRuleEnabled = useHighlightTagRulesStore((state) => state.setRuleEnabled);
  const moveRule = useHighlightTagRulesStore((state) => state.moveRule);
  const importRules = useHighlightTagRulesStore((state) => state.importRules);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<HighlightTagRuleDraft>(EMPTY_DRAFT);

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
  const tagValue = draft.tag.trim();
  const tagUsable = tagValue.length > 0 && isValidTagSelector(tagValue);
  const colorUsable = isValidMarkColor(draft.color);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  const openCreate = () => {
    if (rules.length >= HIGHLIGHT_TAG_RULE_LIMIT) {
      Alert.alert(
        '规则已达上限',
        `最多支持 ${HIGHLIGHT_TAG_RULE_LIMIT} 条高亮标签规则，请先删除不用的规则。`,
      );
      return;
    }

    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setEditorOpen(true);
  };

  const openEditor = (rule: HighlightTagRule) => {
    setEditingId(rule.id);
    setDraft({ name: rule.name, tag: rule.tag, color: rule.color });
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    setEditingId(null);
  };

  const handleSave = () => {
    const tag = draft.tag.trim();
    const color = draft.color.trim();

    if (tag.length === 0) {
      Alert.alert('无法保存', '请填写要高亮的标签，例如 i 或 span.em。');
      return;
    }

    if (!isValidTagSelector(tag)) {
      Alert.alert(
        '标签写法有误',
        '标签只能包含字母、数字与连字符，可以带一个 class，例如 span.em。',
      );
      return;
    }

    if (!isValidMarkColor(color)) {
      Alert.alert('颜色写法有误', '请填写 #RGB、#RRGGBB 或 rgb()、rgba() 形式的颜色。');
      return;
    }

    const payload: HighlightTagRuleDraft = { ...draft, tag, color };

    if (editingId) {
      updateRule(editingId, payload);
    } else if (addRule(payload) === null) {
      Alert.alert(
        '规则已达上限',
        `最多支持 ${HIGHLIGHT_TAG_RULE_LIMIT} 条高亮标签规则，请先删除不用的规则。`,
      );
      return;
    }

    closeEditor();
  };

  const handleDelete = () => {
    if (!editingId) {
      return;
    }

    const target = rules.find((rule) => rule.id === editingId);

    Alert.alert('删除规则', `确定删除「${target?.name || target?.tag || '这条规则'}」？`, [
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
        ? await fetchHighlightTagRulesFromUrl(raw)
        : parseImportedHighlightTagRules(raw);
      const added = importRules(imported);

      setImportOpen(false);
      setImportInput('');

      if (added > 0) {
        const skipped = imported.length - added;

        Alert.alert(
          '导入完成',
          skipped > 0
            ? `新增 ${added} 条，跳过 ${skipped} 条（重复或超出上限）。`
            : `新增 ${added} 条规则。`,
        );
      } else {
        Alert.alert('没有新增规则', '这批规则都已存在，或规则总数已达上限。');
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
      const result = await exportHighlightTagRules(rules);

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
        <AppText variant="headline">高亮标签规则</AppText>
        <View style={[styles.headerSide, styles.headerActions]}>
          <IconButton icon={Link2} label="导入规则" onPress={() => setImportOpen(true)} />
          <IconButton
            icon={Share}
            label="导出规则"
            onPress={() => {
              void handleExport();
            }}
          />
          <IconButton icon={Plus} label="新建规则" onPress={openCreate} />
        </View>
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
        书源正文里的内联标签（如 i、em，或带 class 的
        span）会按这里的规则着色，只影响显示，不改动正文。 标签填 i 或
        span.em；规则只对带标签区间的章节生效，旧缓存章节重新缓存后才会出现颜色。当前启用{' '}
        {enabledCount} 条，共 {rules.length} 条。
      </AppText>

      {rules.length === 0 ? (
        <EmptyState
          icon={Highlighter}
          title="还没有高亮标签规则"
          description="用规则给书源正文里的 <i>、<em> 等标签着色"
          actionLabel="新建规则"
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
                accessibilityLabel={`编辑规则 ${rule.name || rule.tag}`}
                style={styles.ruleMain}
              >
                <View style={styles.ruleTitleRow}>
                  <View
                    style={[
                      styles.colorDot,
                      { backgroundColor: rule.color, borderColor: theme.colors.separator },
                    ]}
                  />
                  <AppText
                    variant="body"
                    numberOfLines={1}
                    color={rule.enabled ? 'label' : 'tertiaryLabel'}
                    style={styles.ruleName}
                  >
                    {rule.name || rule.tag}
                  </AppText>
                </View>

                <AppText
                  variant="caption1"
                  color="secondaryLabel"
                  numberOfLines={1}
                  style={{ marginTop: 2 }}
                >
                  {rule.tag}
                </AppText>
              </Pressable>

              <Pressable
                onPress={() => moveRule(rule.id, -1)}
                disabled={index === 0}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`上移规则 ${rule.name || rule.tag}`}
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
                accessibilityLabel={`下移规则 ${rule.name || rule.tag}`}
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
            accessibilityLabel="关闭规则编辑"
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
              <AppText variant="headline">{editingId ? '编辑规则' : '新建规则'}</AppText>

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
                label="规则名称"
                value={draft.name}
                onChangeText={(name) => setDraft((current) => ({ ...current, name }))}
                placeholder="可留空，例如：作者批注"
              />

              <FormField
                label="高亮标签"
                value={draft.tag}
                onChangeText={(tag) => setDraft((current) => ({ ...current, tag }))}
                placeholder="例如：i、em、span.em"
                hint={
                  tagValue.length > 0 && !tagUsable
                    ? '标签写法有误，只支持标签名或“标签名.class”'
                    : '填标签名匹配所有同名标签；填 span.em 只匹配带 em 类的 span'
                }
                autoCapitalize="none"
              />

              <View style={{ gap: theme.spacing.sm }}>
                <AppText variant="subheadline" color="secondaryLabel">
                  颜色
                </AppText>

                <View style={styles.colorPalette}>
                  {HIGHLIGHT_TAG_COLORS.map((color) => {
                    const selected = draft.color.trim().toLowerCase() === color.value.toLowerCase();

                    return (
                      <Pressable
                        key={color.value}
                        onPress={() => setDraft((current) => ({ ...current, color: color.value }))}
                        accessibilityRole="button"
                        accessibilityLabel={`选择颜色 ${color.label}`}
                        accessibilityState={{ selected }}
                        style={[
                          styles.colorSwatch,
                          {
                            backgroundColor: color.value,
                            borderColor: selected ? theme.colors.label : theme.colors.separator,
                            borderWidth: selected ? 2 : StyleSheet.hairlineWidth,
                          },
                        ]}
                      />
                    );
                  })}
                </View>

                <FormField
                  label="自定义颜色"
                  value={draft.color}
                  onChangeText={(color) => setDraft((current) => ({ ...current, color }))}
                  placeholder="#F0A030"
                  hint={colorUsable ? '支持 #RGB、#RRGGBB 或 rgb()、rgba()' : '颜色写法有误'}
                  autoCapitalize="none"
                />
              </View>

              <AppButton
                label={editingId ? '保存修改' : '添加规则'}
                onPress={handleSave}
                fullWidth
              />

              {editingId ? (
                <AppButton
                  label="删除规则"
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
              <AppText variant="headline">导入规则</AppText>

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
                placeholder="https://example.com/highlight-tag-rules.json 或粘贴 JSON"
                hint={`http(s) 地址会在线拉取；也可以直接粘贴 JSON 数组，字段可用 tag（或 tags 数组）、name、color、enable。总条数上限 ${HIGHLIGHT_TAG_RULE_LIMIT} 条。`}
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
  ruleTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  ruleName: {
    flexShrink: 1,
  },
  colorDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
  },
  colorPalette: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  colorSwatch: {
    width: 34,
    height: 34,
    borderRadius: 17,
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
