import { useFocusEffect, useRouter } from 'expo-router';
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  FileText,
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
  isValidTxtTocRulePattern,
  parseTxtChapterTitles,
  type TxtTocRule,
} from '@/features/local-books/txt/tocRules';
import {
  MAX_TXT_TOC_RULE_LENGTH,
  TXT_TOC_RULE_LIMIT,
  fetchTxtTocRulesFromUrl,
  parseImportedTxtTocRules,
  type TxtTocRuleDraft,
} from '@/services/txtTocRules';
import { exportTxtTocRules } from '@/services/ruleExport';
import { useTxtTocRulesStore } from '@/stores/txtTocRulesStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const EMPTY_DRAFT: TxtTocRuleDraft = {
  name: '',
  rule: '',
  example: '',
};

/** 试运行最多展示的标题数 */
const PREVIEW_TITLE_LIMIT = 8;

function compact(value: string, limit = 60): string {
  const flat = value.replace(/\s+/g, ' ').trim();

  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

export default function TxtTocRulesScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const rules = useTxtTocRulesStore((state) => state.rules);
  const load = useTxtTocRulesStore((state) => state.load);
  const addRule = useTxtTocRulesStore((state) => state.addRule);
  const updateRule = useTxtTocRulesStore((state) => state.updateRule);
  const removeRule = useTxtTocRulesStore((state) => state.removeRule);
  const setRuleEnabled = useTxtTocRulesStore((state) => state.setRuleEnabled);
  const moveRule = useTxtTocRulesStore((state) => state.moveRule);
  const importRules = useTxtTocRulesStore((state) => state.importRules);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<TxtTocRuleDraft>(EMPTY_DRAFT);
  const [sampleText, setSampleText] = useState('');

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

  const patternValue = draft.rule.trim();
  const patternUsable = patternValue.length > 0 && isValidTxtTocRulePattern(draft.rule);

  const previewRule = useMemo<TxtTocRule>(
    () => ({
      id: 'preview',
      name: '',
      rule: draft.rule,
      example: '',
      enabled: true,
      order: 0,
    }),
    [draft.rule],
  );

  const previewTitles = useMemo(() => {
    if (!patternUsable || sampleText.trim().length === 0) {
      return null;
    }

    return parseTxtChapterTitles(sampleText, [previewRule]);
  }, [patternUsable, previewRule, sampleText]);
  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  const openCreate = () => {
    if (rules.length >= TXT_TOC_RULE_LIMIT) {
      Alert.alert(
        '规则已达上限',
        `最多支持 ${TXT_TOC_RULE_LIMIT} 条目录规则，请先删除不用的规则。`,
      );
      return;
    }

    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setSampleText('');
    setEditorOpen(true);
  };

  const openEditor = (rule: TxtTocRule) => {
    setEditingId(rule.id);
    setDraft({
      name: rule.name,
      rule: rule.rule,
      volumeRule: rule.volumeRule,
      example: rule.example,
    });
    setSampleText('');
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    setEditingId(null);
  };

  const handleSave = () => {
    const pattern = draft.rule.trim();

    if (pattern.length === 0) {
      Alert.alert('无法保存', '请填写匹配章节标题的正则。');
      return;
    }

    if (pattern.length > MAX_TXT_TOC_RULE_LENGTH) {
      Alert.alert(
        '规则过长',
        `单条正则最多 ${MAX_TXT_TOC_RULE_LENGTH} 个字符，请拆成多条更具体的规则。`,
      );
      return;
    }

    if (!isValidTxtTocRulePattern(pattern)) {
      Alert.alert('正则写法有误', '请检查括号、方括号与转义字符。');
      return;
    }

    const volume = draft.volumeRule?.trim();
    if (volume && (volume.length > MAX_TXT_TOC_RULE_LENGTH || !isValidTxtTocRulePattern(volume))) {
      Alert.alert('分卷正则有误', '请检查分卷正则的长度和写法。');
      return;
    }
    const payload: TxtTocRuleDraft = { ...draft, rule: pattern };

    if (editingId) {
      updateRule(editingId, payload);
    } else if (addRule(payload) === null) {
      Alert.alert(
        '规则已达上限',
        `最多支持 ${TXT_TOC_RULE_LIMIT} 条目录规则，请先删除不用的规则。`,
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

    Alert.alert('删除规则', `确定删除「${target?.name || target?.rule || '这条规则'}」？`, [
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
        ? await fetchTxtTocRulesFromUrl(raw)
        : parseImportedTxtTocRules(raw);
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
      const result = await exportTxtTocRules(rules);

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
        <AppText variant="headline">TXT 目录规则</AppText>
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
        规则是逐行匹配的正则，按顺序执行，命中后整行作为章节标题；带捕获组时取第一个捕获组。
        为避免把正文段落误认成标题，超过 50 字或以句号、逗号等收尾的行会被跳过。导入 TXT
        与「重新分章」都会使用这里启用的规则。当前启用 {enabledCount} 条，共 {rules.length}{' '}
        条；全部关闭时整篇会作为一章导入。
      </AppText>

      {rules.length === 0 ? (
        <EmptyState
          icon={FileText}
          title="还没有目录规则"
          description="没有规则时，TXT 会整篇作为一章导入"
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
                accessibilityLabel={`编辑规则 ${rule.name || rule.rule}`}
                style={styles.ruleMain}
              >
                <AppText
                  variant="body"
                  numberOfLines={1}
                  color={rule.enabled ? 'label' : 'tertiaryLabel'}
                >
                  {rule.name || rule.rule}
                </AppText>

                <AppText
                  variant="caption1"
                  color="secondaryLabel"
                  numberOfLines={1}
                  style={{ marginTop: 2 }}
                >
                  {compact(rule.rule, 52)}
                </AppText>
              </Pressable>

              <Pressable
                onPress={() => moveRule(rule.id, -1)}
                disabled={index === 0}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`上移规则 ${rule.name || rule.rule}`}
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
                accessibilityLabel={`下移规则 ${rule.name || rule.rule}`}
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
                placeholder="可留空，例如：数字章节"
              />

              <FormField
                label="章节标题正则"
                value={draft.rule}
                onChangeText={(rule) => setDraft((current) => ({ ...current, rule }))}
                placeholder="例如：^第[0-9]+章"
                hint={
                  patternValue.length > 0 && !patternUsable
                    ? '正则写法有误，请检查括号与转义'
                    : '按行匹配，命中后整行作为章节标题'
                }
                multiline
                autoCapitalize="none"
              />

              <FormField
                label="分卷正则（可选）"
                value={draft.volumeRule ?? ''}
                onChangeText={(volumeRule) => setDraft((current) => ({ ...current, volumeRule }))}
                placeholder="例如 ^第.+卷"
                hint="在已识别的标题里匹配卷名，留空时自动识别"
                autoCapitalize="none"
              />

              <FormField
                label="示例标题"
                value={draft.example}
                onChangeText={(example) => setDraft((current) => ({ ...current, example }))}
                placeholder="仅用于说明，例如：第 12 章 归来"
              />

              <FormField
                label="试运行"
                value={sampleText}
                onChangeText={setSampleText}
                placeholder="粘贴一段 TXT 内容，查看能识别出哪些章节"
                multiline
                autoCapitalize="none"
              />

              {previewTitles === null ? null : previewTitles.length === 0 ? (
                <AppText variant="caption1" color="tertiaryLabel">
                  这段内容里没有识别到章节标题。
                </AppText>
              ) : (
                <View
                  style={[
                    styles.previewBox,
                    { backgroundColor: theme.colors.fill, borderRadius: theme.radius.sm },
                  ]}
                >
                  <AppText variant="caption1" color="secondaryLabel">
                    识别出 {previewTitles.length} 章，前{' '}
                    {Math.min(PREVIEW_TITLE_LIMIT, previewTitles.length)} 个标题：
                  </AppText>

                  {previewTitles.slice(0, PREVIEW_TITLE_LIMIT).map((title, index) => (
                    <AppText
                      key={`${title}-${index}`}
                      variant="footnote"
                      numberOfLines={1}
                      style={{ marginTop: theme.spacing.xs }}
                    >
                      {index + 1}. {title}
                    </AppText>
                  ))}
                </View>
              )}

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
                placeholder="https://example.com/txt-toc-rules.json 或粘贴 JSON"
                hint={`http(s) 地址会在线拉取；也可以直接粘贴 JSON 数组，字段可用 rule（或 pattern）、name、example、enable。总条数上限 ${TXT_TOC_RULE_LIMIT} 条。`}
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
  previewBox: {
    padding: 12,
  },
  importStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});
