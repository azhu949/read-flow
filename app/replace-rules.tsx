import { useFocusEffect, useRouter } from 'expo-router';
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Filter,
  Link2,
  Plus,
  Share,
  Trash,
  X,
} from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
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
  REPLACE_RULE_LIMIT,
  applyReplaceRules,
  fetchReplaceRulesFromUrl,
  isValidReplacePattern,
  type ReplaceRule,
  type ReplaceRuleDraft,
} from '@/services/replaceRules';
import { exportReplaceRules } from '@/services/ruleExport';
import { useReplaceRulesStore } from '@/stores/replaceRulesStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const EMPTY_DRAFT: ReplaceRuleDraft = {
  name: '',
  pattern: '',
  replacement: '',
  isRegex: false,
};

/** 列表行里折叠显示的长文本 */
function compact(value: string, limit = 60): string {
  const flat = value.replace(/\s+/g, ' ').trim();

  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

export default function ReplaceRulesScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const rules = useReplaceRulesStore((state) => state.rules);
  const load = useReplaceRulesStore((state) => state.load);
  const addRule = useReplaceRulesStore((state) => state.addRule);
  const updateRule = useReplaceRulesStore((state) => state.updateRule);
  const removeRule = useReplaceRulesStore((state) => state.removeRule);
  const setRuleEnabled = useReplaceRulesStore((state) => state.setRuleEnabled);
  const moveRule = useReplaceRulesStore((state) => state.moveRule);
  const importRules = useReplaceRulesStore((state) => state.importRules);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<ReplaceRuleDraft>(EMPTY_DRAFT);
  const [sampleText, setSampleText] = useState('');

  const [importOpen, setImportOpen] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const enabledCount = rules.filter((rule) => rule.enabled).length;

  const previewRule = useMemo<ReplaceRule>(
    () => ({
      id: 'preview',
      name: '',
      pattern: draft.pattern,
      replacement: draft.replacement,
      isRegex: draft.isRegex,
      enabled: true,
      order: 0,
    }),
    [draft.isRegex, draft.pattern, draft.replacement],
  );

  const patternUsable = isValidReplacePattern(previewRule.pattern, previewRule.isRegex);

  const preview = useMemo(() => {
    if (!patternUsable || sampleText.length === 0) {
      return null;
    }

    return applyReplaceRules(sampleText, [previewRule]);
  }, [patternUsable, previewRule, sampleText]);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  const openCreate = () => {
    if (rules.length >= REPLACE_RULE_LIMIT) {
      Alert.alert(
        '规则已达上限',
        `最多支持 ${REPLACE_RULE_LIMIT} 条替换规则，请先删除不用的规则。`,
      );
      return;
    }

    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setSampleText('');
    setEditorOpen(true);
  };

  const openEditor = (rule: ReplaceRule) => {
    setEditingId(rule.id);
    setDraft({
      name: rule.name,
      pattern: rule.pattern,
      replacement: rule.replacement,
      isRegex: rule.isRegex,
    });
    setSampleText('');
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    setEditingId(null);
  };

  const handleSave = () => {
    const pattern = draft.pattern.trim();

    if (pattern.length === 0) {
      Alert.alert('无法保存', '请填写要查找的内容。');
      return;
    }

    if (!isValidReplacePattern(pattern, draft.isRegex)) {
      Alert.alert('正则写法有误', '请检查括号、方括号与转义字符。');
      return;
    }

    const payload: ReplaceRuleDraft = { ...draft, pattern };

    if (editingId) {
      updateRule(editingId, payload);
    } else {
      addRule(payload);
    }

    closeEditor();
  };

  const handleDelete = () => {
    if (!editingId) {
      return;
    }

    const target = rules.find((rule) => rule.id === editingId);

    Alert.alert('删除规则', `确定删除「${target?.name || target?.pattern || '这条规则'}」？`, [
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

    setImportBusy(true);

    try {
      const { rules: imported } = await fetchReplaceRulesFromUrl(importUrl);
      const added = importRules(imported);

      setImportOpen(false);
      setImportUrl('');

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
      const result = await exportReplaceRules(rules);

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
        <AppText variant="headline">替换净化</AppText>
        <View style={[styles.headerSide, styles.headerActions]}>
          <IconButton icon={Link2} label="从地址导入" onPress={() => setImportOpen(true)} />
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
        规则按顺序执行，只影响阅读时的显示，不改动缓存正文。替换内容留空表示删除该内容；正则可用 $1
        引用分组。当前启用 {enabledCount} 条，共 {rules.length} 条。
      </AppText>

      {rules.length === 0 ? (
        <EmptyState
          icon={Filter}
          title="还没有替换规则"
          description="用规则去掉广告、水印或重复的求票文字"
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
                accessibilityLabel={`编辑规则 ${rule.name || rule.pattern}`}
                style={styles.ruleMain}
              >
                <AppText
                  variant="body"
                  numberOfLines={1}
                  color={rule.enabled ? 'label' : 'tertiaryLabel'}
                >
                  {rule.name || rule.pattern}
                </AppText>

                <AppText
                  variant="caption1"
                  color="secondaryLabel"
                  numberOfLines={1}
                  style={{ marginTop: 2 }}
                >
                  {rule.isRegex ? '正则' : '文本'} · {compact(rule.pattern, 40)} →{' '}
                  {rule.replacement.length > 0 ? compact(rule.replacement, 30) : '删除'}
                </AppText>
              </Pressable>

              <Pressable
                onPress={() => moveRule(rule.id, -1)}
                disabled={index === 0}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`上移规则 ${rule.name || rule.pattern}`}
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
                accessibilityLabel={`下移规则 ${rule.name || rule.pattern}`}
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
                placeholder="可留空，例如：去掉章节末尾求票"
              />

              <FormField
                label="查找内容"
                value={draft.pattern}
                onChangeText={(pattern) => setDraft((current) => ({ ...current, pattern }))}
                placeholder={draft.isRegex ? '例如：\\n?（本章完）\\s*$' : '例如：求月票'}
                hint={
                  draft.pattern.length > 0 && !patternUsable
                    ? '正则写法有误，请检查括号与转义'
                    : undefined
                }
                multiline
                autoCapitalize="none"
              />

              <View style={styles.switchRow}>
                <View style={styles.switchText}>
                  <AppText variant="body">按正则匹配</AppText>
                  <AppText variant="caption1" color="secondaryLabel" style={{ marginTop: 2 }}>
                    关闭时按纯文本匹配，全文所有相同内容都会被替换
                  </AppText>
                </View>

                <Switch
                  value={draft.isRegex}
                  onValueChange={(isRegex) => setDraft((current) => ({ ...current, isRegex }))}
                  trackColor={{ false: theme.colors.separator, true: theme.colors.accent }}
                />
              </View>

              <FormField
                label="替换为"
                value={draft.replacement}
                onChangeText={(replacement) => setDraft((current) => ({ ...current, replacement }))}
                placeholder="留空表示删除"
                multiline
                autoCapitalize="none"
              />

              <FormField
                label="试运行"
                value={sampleText}
                onChangeText={setSampleText}
                placeholder="粘贴一段正文，验证替换效果"
                multiline
                autoCapitalize="none"
              />

              {preview && preview.hits.length > 0 ? (
                <View
                  style={[
                    styles.previewBox,
                    { backgroundColor: theme.colors.fill, borderRadius: theme.radius.sm },
                  ]}
                >
                  <AppText variant="caption1" color="secondaryLabel">
                    命中 {preview.hits[0]?.count ?? 0} 处，替换后：
                  </AppText>
                  <AppText variant="footnote" style={{ marginTop: theme.spacing.xs }}>
                    {compact(preview.text, 400)}
                  </AppText>
                </View>
              ) : sampleText.length > 0 && patternUsable ? (
                <AppText variant="caption1" color="tertiaryLabel">
                  这段文字里没有命中。
                </AppText>
              ) : null}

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
            accessibilityLabel="关闭在线导入"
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
              <AppText variant="headline">从地址导入</AppText>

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
                label="规则地址"
                value={importUrl}
                onChangeText={setImportUrl}
                placeholder="https://example.com/replace-rules.json"
                hint={`支持 JSON 数组，或 { rules: [...] } / { replaceRules: [...] }；字段可用 pattern（或 rule）、replacement、isRegex、name。总条数上限 ${REPLACE_RULE_LIMIT} 条。`}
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
                    正在下载规则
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
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  switchText: {
    flex: 1,
  },
  previewBox: {
    padding: 12,
  },
  importStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});
