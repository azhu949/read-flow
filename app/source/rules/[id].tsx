import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, Server } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { SegmentedControl, type SegmentOption } from '@/components/ui/SegmentedControl';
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

/** 表达式类字段用多行输入，短字段保持单行 */
const MULTILINE_FIELDS = new Set(['bookList', 'init', 'content', 'chapterList', 'updateTime']);

/**
 * 书源规则编辑器。
 *
 * 只编辑引擎真正会读取的常用字段：地址、请求头与五类规则。
 * 其余字段（书源变量、段评、发现按钮等）保存在原始 JSON 里，保存时原样保留。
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
  const [tab, setTab] = useState<TabKey>('base');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!sourceId) {
      setStatus('error');
      setError('缺少书源参数');
      return;
    }

    setStatus((previous) => (previous === 'success' ? previous : 'loading'));

    try {
      const detail = await loadBookSource(sourceId);
      setSourceName(detail.source.name);
      setValues(readSourceRuleValues(detail.source.rawConfig));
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

    setSaving(true);

    try {
      const next = await saveSourceRuleValues(sourceId, values);
      setValues(readSourceRuleValues(next.rawConfig));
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
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>

        <AppText variant="headline">规则编辑</AppText>

        <View style={[styles.headerSide, styles.headerRight]}>
          {values ? (
            <Pressable
              onPress={() => {
                void handleSave();
              }}
              disabled={saving}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="保存规则"
            >
              <AppText variant="body" color="accent">
                {saving ? '保存中' : '保存'}
              </AppText>
            </Pressable>
          ) : null}
        </View>
      </View>

      {status === 'error' ? (
        <EmptyState
          icon={Server}
          title="书源加载失败"
          description={error ?? '请稍后重试'}
          actionLabel="重试"
          onActionPress={() => {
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
              <FormField
                label="搜索地址 searchUrl"
                value={values.searchUrl}
                onChangeText={(searchUrl) => patchBase({ searchUrl })}
                placeholder="/search?q={{key}}"
                hint={'支持 {{key}} / {{page}} 占位，也可带 ,{"method":"POST"} 选项或 @js: 脚本'}
                autoCapitalize="none"
              />

              <FormField
                label="发现地址 exploreUrl"
                value={values.exploreUrl}
                onChangeText={(exploreUrl) => patchBase({ exploreUrl })}
                placeholder="发现页脚本，返回分类数组"
                multiline
                autoCapitalize="none"
              />

              <FormField
                label="字符集 charset"
                value={values.charset}
                onChangeText={(charset) => patchBase({ charset })}
                placeholder="留空表示自动识别，例如 gbk"
                autoCapitalize="none"
              />

              <FormField
                label="请求头 header"
                value={values.headerText}
                onChangeText={(headerText) => patchBase({ headerText })}
                placeholder={'{\n  "User-Agent": "Mozilla/5.0 ..."\n}'}
                hint="JSON 对象；留空表示删除自定义请求头"
                multiline
                autoCapitalize="none"
              />

              <FormField
                label="登录地址 / 登录说明 loginUrl"
                value={values.loginUrl}
                onChangeText={(loginUrl) => patchBase({ loginUrl })}
                placeholder="https://example.com/login"
                hint="填写后书源详情页可用「登录书源」保存凭证"
                autoCapitalize="none"
              />
            </Card>
          ) : null}

          {activeGroup ? (
            <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.lg }}>
              <AppText variant="caption1" color="tertiaryLabel">
                {activeGroup.description}
              </AppText>

              {activeGroup.fields.map((field) => (
                <FormField
                  key={`${activeGroup.key}-${field.key}`}
                  label={field.label}
                  value={values.rules[activeGroup.key][field.key] ?? ''}
                  onChangeText={(value) => patchRule(activeGroup.key, field.key, value)}
                  placeholder={`${activeGroup.key}.${field.key}`}
                  hint={field.hint}
                  multiline={MULTILINE_FIELDS.has(field.key)}
                  autoCapitalize="none"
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
