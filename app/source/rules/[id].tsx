import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Button, Host, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  disabled as disabledModifier,
  font,
  foregroundStyle,
  padding,
} from '@expo/ui/swift-ui/modifiers';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { FormField } from '@/components/ui/FormField';
import { Screen } from '@/components/ui/Screen';
import { SegmentedControl, type SegmentOption } from '@/components/ui/SegmentedControl';
import { RuleCodeField } from '@/features/source/components/RuleCodeField';
import { SourceEmptyState } from '@/features/source/components/SourceEmptyState';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import {
  ruleFieldKey,
  validateSourceRuleValues,
  type RuleEditorTabKey,
} from '@/features/source/ruleValidation';
import { loadBookSource } from '@/services/bookSources';
import {
  SOURCE_RULE_GROUPS,
  countFilledRuleFields,
  readSourceRuleValues,
  saveSourceRuleValues,
  type SourceRuleGroupKey,
  type SourceRuleValues,
} from '@/services/sourceRules';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

type TabKey = 'base' | SourceRuleGroupKey;

const TABS: readonly SegmentOption<TabKey>[] = [
  { value: 'base', label: '基础' },
  ...SOURCE_RULE_GROUPS.map((group) => ({ value: group.key, label: group.title })),
];

/** 表达式类字段用较高输入框，短字段保持较矮 */
const MULTILINE_FIELDS = new Set(['bookList', 'init', 'content', 'chapterList', 'updateTime']);

/**
 * 书源规则编辑器。
 *
 * 只编辑引擎真正会读取的常用字段：地址、请求头、变量说明与五类规则。
 * 源变量值存在书源会话里，段评、发现按钮等其余字段保存在原始 JSON 里，保存时原样保留。
 * 规则类输入框带轻量语法高亮，每个字段失焦或保存时独立校验。
 */
export default function SourceRulesScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const sourceId = typeof params.id === 'string' ? params.id : '';

  const [status, setStatus] = useState<AsyncStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [sourceName, setSourceName] = useState('');
  const [values, setValues] = useState<SourceRuleValues | null>(null);
  const [baseline, setBaseline] = useState<SourceRuleValues | null>(null);
  const [tab, setTab] = useState<TabKey>('base');
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [showAllErrors, setShowAllErrors] = useState(false);

  const load = useCallback(async () => {
    if (!sourceId) {
      setStatus('error');
      setError('缺少书源参数');
      return;
    }

    setStatus((previous) => (previous === 'success' ? previous : 'loading'));

    try {
      const detail = await loadBookSource(sourceId);
      const nextValues = readSourceRuleValues(detail.source.rawConfig);
      setSourceName(detail.source.name);
      setValues(nextValues);
      setBaseline(nextValues);
      setTouched({});
      setShowAllErrors(false);
      setError(null);
      setStatus('success');
    } catch (loadError) {
      setError(getErrorMessage(loadError));
      setStatus('error');
    }
  }, [sourceId]);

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

  const filledCount = useMemo(() => (values ? countFilledRuleFields(values) : 0), [values]);

  const issues = useMemo(
    () =>
      values ? validateSourceRuleValues(values, { originalValues: baseline ?? undefined }) : [],
    [values, baseline],
  );

  const issueMap = useMemo(() => {
    const map: Record<string, string> = {};

    issues.forEach((issue) => {
      map[ruleFieldKey(issue.tab, issue.field)] = issue.message;
    });

    return map;
  }, [issues]);

  const markTouched = useCallback((key: string) => {
    setTouched((current) => (current[key] ? current : { ...current, [key]: true }));
  }, []);

  const errorFor = (fieldTab: RuleEditorTabKey, field: string): string | null => {
    const key = ruleFieldKey(fieldTab, field);

    if (!showAllErrors && !touched[key]) {
      return null;
    }

    return issueMap[key] ?? null;
  };

  const patchBase = (patch: Partial<SourceRuleValues>) => {
    setValues((current) => (current ? { ...current, ...patch } : current));
  };

  const patchRule = (group: SourceRuleGroupKey, key: string, value: string) => {
    setValues((current) => {
      if (!current) {
        return current;
      }

      return {
        ...current,
        rules: {
          ...current.rules,
          [group]: { ...current.rules[group], [key]: value },
        },
      };
    });
  };

  const handleSave = async () => {
    if (!values || saving || !sourceId) {
      return;
    }

    if (issues.length > 0) {
      setShowAllErrors(true);
      const first = issues[0];

      if (first) {
        setTab(first.tab);
        Alert.alert(
          '无法保存',
          `有 ${issues.length} 个字段校验未通过：\n${first.label}：${first.message}`,
        );
      }

      return;
    }

    setSaving(true);

    try {
      const next = await saveSourceRuleValues(sourceId, values);
      const nextValues = readSourceRuleValues(next.rawConfig);
      setValues(nextValues);
      setBaseline(nextValues);
      setTouched({});
      setShowAllErrors(false);
      Alert.alert('已保存', '规则已写入书源，下次搜索与阅读立即生效。');
    } catch (saveError) {
      Alert.alert('保存失败', getErrorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };

  const activeGroup = tab === 'base' ? null : SOURCE_RULE_GROUPS.find((group) => group.key === tab);

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <SourceNavButton symbol="chevron.left" label="返回" onPress={goBack} />
        </View>

        <AppText variant="headline">规则编辑</AppText>

        <View style={[styles.headerSide, styles.headerRight]}>
          {values ? (
            <Host matchContents colorScheme={theme.scheme} seedColor={theme.colors.accent}>
              <Button
                onPress={() => {
                  void handleSave();
                }}
                modifiers={[
                  buttonStyle('plain'),
                  disabledModifier(saving),
                  accessibilityLabel('保存规则'),
                ]}
              >
                <Text
                  modifiers={[
                    font({ size: theme.typography.body.fontSize, weight: 'semibold' }),
                    foregroundStyle(saving ? theme.colors.tertiaryLabel : theme.colors.accent),
                    padding({ vertical: 10 }),
                  ]}
                >
                  {saving ? '保存中' : '保存'}
                </Text>
              </Button>
            </Host>
          ) : null}
        </View>
      </View>

      {status === 'error' ? (
        <SourceEmptyState
          symbol="doc.text"
          title="书源加载失败"
          description={error ?? '请稍后重试'}
          actionLabel="重试"
          onAction={() => {
            void load();
          }}
        />
      ) : !values ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            正在读取书源规则
          </AppText>
        </View>
      ) : (
        <>
          <AppText
            variant="footnote"
            color="secondaryLabel"
            numberOfLines={1}
            style={{ marginTop: theme.spacing.md }}
          >
            {sourceName}
          </AppText>

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: 2 }}>
            已填写 {filledCount} 个规则字段；未展示的字段仍按原始 JSON 保留。
          </AppText>

          <View style={{ marginTop: theme.spacing.md }}>
            <SegmentedControl options={TABS} value={tab} onChange={setTab} />
          </View>

          {tab === 'base' ? (
            <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.lg }}>
              <RuleCodeField
                label="搜索地址 searchUrl"
                value={values.searchUrl}
                onChangeText={(searchUrl) => patchBase({ searchUrl })}
                mode="url"
                placeholder="/search?q={{key}}"
                hint={'支持 {{key}} / {{page}} 占位，也可带 ,{"method":"POST"} 选项或 @js: 脚本'}
                minHeight={64}
                error={errorFor('base', 'searchUrl')}
                onEndEditing={() => markTouched(ruleFieldKey('base', 'searchUrl'))}
              />

              <RuleCodeField
                label="发现地址 exploreUrl"
                value={values.exploreUrl}
                onChangeText={(exploreUrl) => patchBase({ exploreUrl })}
                mode="url"
                placeholder="发现页脚本，返回分类数组"
                hint="通常为 <js>...</js> 或 @js: 脚本"
                minHeight={110}
                error={errorFor('base', 'exploreUrl')}
                onEndEditing={() => markTouched(ruleFieldKey('base', 'exploreUrl'))}
              />

              <RuleCodeField
                label="首页模块 homepageModules"
                value={values.homepageModules}
                onChangeText={(homepageModules) => patchBase({ homepageModules })}
                mode="json"
                placeholder="书源首页模块 JSON 数组"
                hint="在书城发现分类中展示，支持 title、type、url 和临时参数 args"
                minHeight={86}
                error={errorFor('base', 'homepageModules')}
                onEndEditing={() => markTouched(ruleFieldKey('base', 'homepageModules'))}
              />

              <FormField
                label="字符集 charset"
                value={values.charset}
                onChangeText={(charset) => patchBase({ charset })}
                placeholder="留空表示自动识别，例如 gbk"
                autoCapitalize="none"
                error={errorFor('base', 'charset')}
                onEndEditing={() => markTouched(ruleFieldKey('base', 'charset'))}
              />

              <RuleCodeField
                label="请求头 header"
                value={values.headerText}
                onChangeText={(headerText) => patchBase({ headerText })}
                mode="json"
                placeholder={'{\n  "User-Agent": "Mozilla/5.0 ..."\n}'}
                hint="JSON 对象；留空表示删除自定义请求头"
                minHeight={110}
                error={errorFor('base', 'headerText')}
                onEndEditing={() => markTouched(ruleFieldKey('base', 'headerText'))}
              />

              <FormField
                label="登录地址 / 登录说明 loginUrl"
                value={values.loginUrl}
                onChangeText={(loginUrl) => patchBase({ loginUrl })}
                placeholder="https://example.com/login"
                hint="填写后书源详情页可用「登录书源」保存凭证"
                autoCapitalize="none"
                error={errorFor('base', 'loginUrl')}
                onEndEditing={() => markTouched(ruleFieldKey('base', 'loginUrl'))}
              />

              <FormField
                label="变量说明 variableComment"
                value={values.variableComment}
                onChangeText={(variableComment) => patchBase({ variableComment })}
                placeholder="描述源变量的用途与格式，可留空"
                hint="保存后显示在「书源变量」弹层；脚本用 source.getVariable() / source.setVariable() 读写"
                multiline
                autoCapitalize="none"
                error={errorFor('base', 'variableComment')}
                onEndEditing={() => markTouched(ruleFieldKey('base', 'variableComment'))}
              />
            </Card>
          ) : null}

          {activeGroup ? (
            <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.lg }}>
              <AppText variant="caption1" color="tertiaryLabel">
                {activeGroup.description}
              </AppText>

              {activeGroup.fields.map((field) => (
                <RuleCodeField
                  key={`${activeGroup.key}-${field.key}`}
                  label={field.label}
                  value={values.rules[activeGroup.key][field.key] ?? ''}
                  onChangeText={(value) => patchRule(activeGroup.key, field.key, value)}
                  mode={field.key === 'relatedBooks' ? 'json' : 'rule'}
                  placeholder={`${activeGroup.key}.${field.key}`}
                  hint={field.hint}
                  minHeight={MULTILINE_FIELDS.has(field.key) ? 96 : 48}
                  error={errorFor(activeGroup.key, field.key)}
                  onEndEditing={() => markTouched(ruleFieldKey(activeGroup.key, field.key))}
                />
              ))}
            </Card>
          ) : null}

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
            保存后建议到「测试搜索」验证一遍；规则写错时会在书源日志里留下失败原因。
          </AppText>
        </>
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
  headerSide: {
    width: 72,
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerRight: {
    justifyContent: 'flex-end',
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
});
