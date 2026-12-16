import { useFocusEffect, usePreventRemove, useRouter } from 'expo-router';
import { ChevronLeft, Folder, Sparkles } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Switch, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import {
  applyAutoGroupPlan,
  AUTO_GROUP_RULES,
  AUTO_GROUP_RULE_DESCRIPTIONS,
  AUTO_GROUP_RULE_LABELS,
  DEFAULT_AUTO_GROUP_RULES,
  loadAutoGroupPlan,
  type AutoGroupPlan,
  type AutoGroupRuleFlags,
  type AutoGroupRuleKey,
} from '@/services/bookAutoGroup';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * 自动分组预览页。
 *
 * 只对未分组书籍生成方案，可分别开关系列、来源、字数三类规则；
 * 确认前不会写入数据库，已有分组的书籍始终跳过。
 */
export default function AutoGroupScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [rules, setRules] = useState<AutoGroupRuleFlags>(DEFAULT_AUTO_GROUP_RULES);
  const [plan, setPlan] = useState<AutoGroupPlan | null>(null);
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading');
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  const focusedRef = useRef(true);

  useEffect(() => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;

    loadAutoGroupPlan(rules)
      .then((nextPlan) => {
        if (requestRef.current !== requestId) {
          return;
        }

        setPlan(nextPlan);
        setError(null);
        setStatus('success');
      })
      .catch((loadError: unknown) => {
        if (requestRef.current !== requestId) {
          return;
        }

        setError(getErrorMessage(loadError));
        setPlan(null);
        setStatus('error');
      })
      .finally(() => {
        if (requestRef.current !== requestId) {
          return;
        }

        setRefreshing(false);
      });
  }, [reloadToken, rules]);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;

      return () => {
        focusedRef.current = false;
      };
    }, []),
  );

  const alertApplying = useCallback(() => {
    Alert.alert('正在应用分组', '应用完成前无法返回，请稍候。', [
      { text: '继续等待', style: 'cancel' },
    ]);
  }, []);

  const disablePrevention = usePreventRemove(applying, alertApplying);

  const leaveNow = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/group/manage');
  }, [router]);

  const goBack = useCallback(() => {
    if (applying) {
      alertApplying();
      return;
    }

    leaveNow();
  }, [alertApplying, applying, leaveNow]);

  const toggleRule = (rule: AutoGroupRuleKey) => {
    if (applying) {
      return;
    }

    setRefreshing(true);
    setRules((previous) => ({ ...previous, [rule]: !previous[rule] }));
  };

  const retry = () => {
    setStatus('loading');
    setRefreshing(true);
    setReloadToken((value) => value + 1);
  };

  const anyRuleEnabled = AUTO_GROUP_RULES.some((rule) => rules[rule]);
  const assignedCount = plan
    ? plan.groups.reduce((total, group) => total + group.bookIds.length, 0)
    : 0;

  const handleApply = async () => {
    if (!plan || applying || assignedCount === 0) {
      return;
    }

    setApplying(true);

    try {
      const result = await applyAutoGroupPlan(plan);

      if (!mountedRef.current) {
        return;
      }

      const lines = [
        `新建 ${result.createdGroups} 个分组，复用 ${result.reusedGroups} 个分组`,
        `归类 ${result.updatedBooks} 本未分组书籍`,
      ];

      if (result.skippedBooks > 0) {
        lines.push(`${result.skippedBooks} 本状态已变化，已跳过`);
      }

      if (focusedRef.current) {
        Alert.alert('自动分组完成', lines.join('\n'), [
          {
            text: '好',
            onPress: () => {
              if (!mountedRef.current) {
                return;
              }

              disablePrevention();
              leaveNow();
            },
          },
        ]);
      }
    } catch (applyError) {
      if (mountedRef.current && focusedRef.current) {
        Alert.alert('应用失败', getErrorMessage(applyError));
      }
    } finally {
      if (mountedRef.current) {
        setApplying(false);
      }
    }
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        <AppText variant="headline">自动分组</AppText>
        <View style={styles.headerSpacer} />
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
        仅处理未分组书籍，已有分组的书不会被覆盖。同一本书按 系列 &gt; 来源 &gt; 字数
        的顺序匹配第一条启用的规则。
      </AppText>

      <Card padded={false} style={{ marginTop: theme.spacing.lg }}>
        {AUTO_GROUP_RULES.map((rule, index) => (
          <View
            key={rule}
            style={[
              styles.ruleRow,
              {
                paddingVertical: theme.spacing.md,
                paddingHorizontal: theme.layout.cardPadding,
                borderBottomWidth: index < AUTO_GROUP_RULES.length - 1 ? theme.layout.hairline : 0,
                borderBottomColor: theme.colors.separator,
              },
            ]}
          >
            <View style={styles.ruleText}>
              <AppText variant="body">{AUTO_GROUP_RULE_LABELS[rule]}</AppText>
              <AppText
                variant="caption1"
                color="secondaryLabel"
                style={{ marginTop: 2 }}
              >
                {AUTO_GROUP_RULE_DESCRIPTIONS[rule]}
              </AppText>
            </View>

            <Switch
              value={rules[rule]}
              onValueChange={() => toggleRule(rule)}
              disabled={applying}
              trackColor={{ false: theme.colors.separator, true: theme.colors.accent }}
              accessibilityLabel={`${AUTO_GROUP_RULE_LABELS[rule]}分组`}
            />
          </View>
        ))}
      </Card>

      {status === 'error' && !plan ? (
        <EmptyState
          icon={Folder}
          title="方案生成失败"
          description={error ?? '请稍后重试'}
          actionLabel="重试"
          onActionPress={retry}
        />
      ) : !plan || (status === 'loading' && !refreshing) ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            正在生成分组方案
          </AppText>
        </View>
      ) : (
        <>
          <Card style={{ marginTop: theme.spacing.lg }}>
            <View style={styles.summaryRow}>
              <AppText variant="subheadline">未分组 {plan.ungroupedBooks} 本</AppText>
              {refreshing ? <ActivityIndicator size="small" color={theme.colors.accent} /> : null}
            </View>
            <AppText
              variant="footnote"
              color="secondaryLabel"
              style={{ marginTop: theme.spacing.xs }}
            >
              已分组 {plan.groupedBooks} 本保持不动 · 共 {plan.totalBooks} 本
            </AppText>

            {anyRuleEnabled ? (
              <AppText variant="footnote" color="accent" style={{ marginTop: theme.spacing.sm }}>
                将归入 {plan.groups.length} 个分组 · 归类 {assignedCount} 本
                {plan.unassigned.length > 0 ? ` · ${plan.unassigned.length} 本未归类` : ''}
              </AppText>
            ) : (
              <AppText variant="footnote" color="warning" style={{ marginTop: theme.spacing.sm }}>
                至少启用一个规则才能生成分组方案
              </AppText>
            )}
          </Card>

          {plan.ungroupedBooks === 0 ? (
            <EmptyState
              icon={Folder}
              title="没有未分组的书"
              description="书架里的书都已归入分组，或书架还是空的"
            />
          ) : !anyRuleEnabled ? null : plan.groups.length === 0 ? (
            <EmptyState
              icon={Folder}
              title="没有可归类的书籍"
              description="可以放宽规则，或先为书籍补充字数、来源信息"
            />
          ) : (
            <>
              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.lg, marginBottom: theme.spacing.xs }}
              >
                分组方案
              </AppText>

              {plan.groups.map((group) => (
                <Card key={group.name} style={{ marginTop: theme.spacing.sm }}>
                  <View style={styles.groupHeader}>
                    <Folder size={18} strokeWidth={1.9} color={theme.colors.accent} />
                    <AppText variant="body" numberOfLines={1} style={styles.groupName}>
                      {group.name}
                    </AppText>
                    {group.existing ? (
                      <View
                        style={[
                          styles.badge,
                          {
                            backgroundColor: theme.colors.accentSoft,
                            borderRadius: theme.radius.pill,
                          },
                        ]}
                      >
                        <AppText variant="caption2" color="accent">
                          复用已有
                        </AppText>
                      </View>
                    ) : null}
                  </View>

                  <AppText
                    variant="footnote"
                    color="secondaryLabel"
                    style={{ marginTop: theme.spacing.xs }}
                  >
                    {AUTO_GROUP_RULE_LABELS[group.rule]} · {group.bookIds.length} 本
                  </AppText>

                  <AppText
                    variant="caption1"
                    color="tertiaryLabel"
                    numberOfLines={2}
                    style={{ marginTop: 4 }}
                  >
                    {group.bookTitles.slice(0, 3).join('、')}
                    {group.bookTitles.length > 3 ? ` 等 ${group.bookTitles.length} 本` : ''}
                  </AppText>
                </Card>
              ))}
            </>
          )}

          {anyRuleEnabled && plan.unassigned.length > 0 ? (
            <>
              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.lg, marginBottom: theme.spacing.xs }}
              >
                未归类 {plan.unassigned.length} 本
              </AppText>

              <Card>
                <AppText variant="footnote" color="secondaryLabel" numberOfLines={4}>
                  {plan.unassigned
                    .slice(0, 8)
                    .map((book) => book.title)
                    .join('、')}
                  {plan.unassigned.length > 8 ? ` 等 ${plan.unassigned.length} 本` : ''}
                </AppText>
              </Card>
            </>
          ) : null}

          <View style={{ marginTop: theme.spacing.xl }}>
            <AppButton
              label={applying ? '正在应用' : `应用分组（${assignedCount} 本）`}
              icon={Sparkles}
              onPress={() => {
                void handleApply();
              }}
              disabled={applying || assignedCount === 0}
              fullWidth
            />
          </View>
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
  headerSpacer: {
    width: 40,
  },
  ruleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  ruleText: {
    flex: 1,
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  groupName: {
    flex: 1,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
});
