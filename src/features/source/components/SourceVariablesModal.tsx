import { BottomSheet, RNHostView } from '@expo/ui';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { RuleCodeField } from '@/features/source/components/RuleCodeField';
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { SourceIconButton } from '@/features/source/components/SourceIconButton';
import {
  clearSourceVariables,
  formatSourceVariables,
  loadSourceLocals,
  loadSourceVariables,
  removeSourceVariable,
  saveSourceVariablesText,
  type SourceLocalEntry,
  type SourceVariableEntry,
  type SourceVariableType,
} from '@/services/sourceVariables';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const CODE_FONT = Platform.select({ ios: 'Menlo', default: 'monospace' }) ?? 'monospace';

const TYPE_LABELS: Record<SourceVariableType, string> = {
  string: '文本',
  number: '数字',
  boolean: '布尔',
  object: '对象',
  array: '数组',
  null: '空值',
};

interface SourceVariablesModalProps {
  sourceId: string;
  sourceName: string;
  /** 书源的 variableComment，显示在弹层顶部作为变量说明 */
  variableComment?: string | null;
  onClose: () => void;
}

/**
 * 书源变量查看、编辑与清除弹层。
 *
 * 列出当前书源会话里的 variables，显示类型与格式化取值；
 * 支持以 JSON 对象整体编辑（新增或修改变量，等价于脚本里的 source.setVariable）、
 * 清除单个变量与清空全部变量，不影响登录信息与 Cookie；顶部显示书源的变量说明。
 * 另有只读的「会话临时变量（locals）」分区，展示 java.put 等写入的临时数据，没有数据时不显示。
 * 由父组件在需要展示时条件挂载，每次打开都会重新读取最新变量。
 */
export function SourceVariablesModal({
  sourceId,
  sourceName,
  variableComment,
  onClose,
}: SourceVariablesModalProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [entries, setEntries] = useState<SourceVariableEntry[]>([]);
  /** 会话临时变量（locals）只读条目；为空时不显示该分区 */
  const [localEntries, setLocalEntries] = useState<SourceLocalEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;

    loadSourceVariables(sourceId)
      .then((data) => {
        if (cancelled) {
          return;
        }

        setEntries(data);
        setError(null);
      })
      .catch((loadError) => {
        if (cancelled) {
          return;
        }

        setEntries([]);
        setError(getErrorMessage(loadError));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    // 临时变量只读展示：读取失败不影响 variables 的展示，按没有数据处理
    loadSourceLocals(sourceId)
      .then((data) => {
        if (!cancelled) {
          setLocalEntries(data);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLocalEntries([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [reloadToken, sourceId]);

  const retry = () => {
    setLoading(true);
    setError(null);
    setReloadToken((value) => value + 1);
  };

  const busy = clearing || busyKey !== null || saving;

  const confirmRemove = (entry: SourceVariableEntry) => {
    if (busy) {
      return;
    }

    Alert.alert('清除变量', `将删除变量「${entry.key}」，操作无法撤销。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '清除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setBusyKey(entry.key);

            try {
              setEntries(await removeSourceVariable(sourceId, entry.key));
            } catch (removeError) {
              Alert.alert('清除失败', getErrorMessage(removeError));
            } finally {
              setBusyKey(null);
            }
          })();
        },
      },
    ]);
  };

  const confirmClearAll = () => {
    if (busy || entries.length === 0) {
      return;
    }

    Alert.alert(
      '清空变量',
      `将清除这本书源的全部 ${entries.length} 个变量，不影响登录信息与 Cookie，操作无法撤销。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清空',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setClearing(true);

              try {
                setEntries(await clearSourceVariables(sourceId));
              } catch (clearError) {
                Alert.alert('清空失败', getErrorMessage(clearError));
              } finally {
                setClearing(false);
              }
            })();
          },
        },
      ],
    );
  };

  const commentText = [
    variableComment?.trim() || null,
    '脚本通过 source.getVariable() / source.setVariable() 读写；这里可以查看、编辑与清除变量，不退出登录，也不清除 Cookie。',
  ]
    .filter(Boolean)
    .join('\n');

  const startEdit = () => {
    if (loading || busy || error) {
      return;
    }

    setDraft(formatSourceVariables(entries));
    setEditError(null);
    setEditing(true);
  };

  const cancelEdit = () => {
    if (saving) {
      return;
    }

    setEditing(false);
    setDraft('');
    setEditError(null);
  };

  const saveEdit = () => {
    if (saving) {
      return;
    }

    setSaving(true);
    setEditError(null);

    void (async () => {
      try {
        const next = await saveSourceVariablesText(sourceId, draft);
        setEntries(next);
        setEditing(false);
        setDraft('');
      } catch (saveError) {
        setEditError(getErrorMessage(saveError));
      } finally {
        setSaving(false);
      }
    })();
  };

  return (
    <BottomSheet
      isPresented
      onDismiss={onClose}
      containerColor={theme.colors.surface}
      contentPadding={{ top: 16, bottom: 0 }}
    >
      <RNHostView matchContents={{ vertical: true }}>
        <View
          style={{
            backgroundColor: theme.colors.surface,
            padding: theme.layout.cardPadding,
            paddingBottom: insets.bottom + theme.layout.cardPadding,
          }}
        >
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <AppText variant="headline">书源变量</AppText>
              <AppText
                variant="caption1"
                color="secondaryLabel"
                numberOfLines={1}
                style={{ marginTop: 2 }}
              >
                {sourceName || '当前书源'}
              </AppText>
            </View>

            <SourceIconButton
              symbol="xmark"
              label="关闭书源变量"
              size={15}
              weight="semibold"
              tintColor={theme.colors.tertiaryLabel}
              onPress={onClose}
              boxSize={36}
            />
          </View>

          <AppText
            variant="caption1"
            color="tertiaryLabel"
            selectable
            style={{ marginTop: theme.spacing.sm }}
          >
            {commentText}
          </AppText>

          {editing ? (
            <ScrollView
              style={{ marginTop: theme.spacing.md, maxHeight: Math.min(windowHeight * 0.4, 320) }}
              keyboardShouldPersistTaps="handled"
            >
              <RuleCodeField
                label="书源变量 JSON"
                value={draft}
                onChangeText={setDraft}
                mode="json"
                placeholder={'{\n  "token": ""\n}'}
                hint="必须是 JSON 对象；保存会整体替换当前源变量，不影响登录信息与 Cookie。"
                minHeight={140}
                error={editError}
              />
            </ScrollView>
          ) : loading ? (
            <View style={[styles.center, { paddingVertical: theme.spacing.xxl }]}>
              <ActivityIndicator color={theme.colors.accent} />
              <AppText variant="footnote" color="secondaryLabel">
                正在读取变量
              </AppText>
            </View>
          ) : error ? (
            <View style={{ marginTop: theme.spacing.lg }}>
              <AppText variant="footnote" color="danger">
                {error}
              </AppText>

              <View style={{ marginTop: theme.spacing.sm }}>
                <SourceActionButton label="重试" variant="secondary" onPress={retry} />
              </View>
            </View>
          ) : entries.length === 0 ? (
            <View style={[styles.center, { paddingVertical: theme.spacing.xxl }]}>
              <AppText variant="footnote" color="secondaryLabel">
                暂无书源变量
              </AppText>

              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.xs, textAlign: 'center' }}
              >
                脚本写入变量后会显示在这里。
              </AppText>
            </View>
          ) : (
            <>
              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.md }}
              >
                共 {entries.length} 个变量
              </AppText>

              <ScrollView
                style={{
                  marginTop: theme.spacing.xs,
                  flexShrink: 1,
                  maxHeight: Math.min(windowHeight * 0.5, 420),
                }}
              >
                {entries.map((entry, index) => (
                  <View
                    key={entry.key}
                    style={{
                      paddingVertical: theme.spacing.md,
                      borderBottomWidth: index === entries.length - 1 ? 0 : theme.layout.hairline,
                      borderBottomColor: theme.colors.separator,
                    }}
                  >
                    <View style={styles.entryHeader}>
                      <View style={{ flex: 1 }}>
                        <AppText variant="footnote" style={{ fontWeight: '600' }}>
                          {entry.key}
                        </AppText>

                        <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: 2 }}>
                          {TYPE_LABELS[entry.type]}
                        </AppText>
                      </View>

                      <SourceIconButton
                        symbol="trash"
                        label={`清除变量 ${entry.key}`}
                        disabled={busy}
                        tintColor={theme.colors.danger}
                        size={16}
                        weight="regular"
                        onPress={() => confirmRemove(entry)}
                        boxSize={32}
                      />
                    </View>

                    <AppText
                      selectable
                      style={[
                        styles.value,
                        {
                          color: entry.displayValue
                            ? theme.colors.secondaryLabel
                            : theme.colors.tertiaryLabel,
                          marginTop: theme.spacing.xs,
                        },
                      ]}
                    >
                      {entry.displayValue || '（空字符串）'}
                    </AppText>
                  </View>
                ))}
              </ScrollView>
            </>
          )}

          {!editing && localEntries.length > 0 ? (
            <View style={{ marginTop: theme.spacing.lg }}>
              <View style={styles.localsHeader}>
                <AppText variant="subheadline" style={{ flex: 1 }}>
                  会话临时变量（locals）
                </AppText>

                <AppText variant="caption1" color="tertiaryLabel">
                  共 {localEntries.length} 项
                </AppText>
              </View>

              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.xs }}
              >
                脚本通过 java.put / source.put 写入的会话数据，只读展示，不随「清空变量」清除。
              </AppText>

              <ScrollView
                style={{
                  marginTop: theme.spacing.xs,
                  maxHeight: Math.min(windowHeight * 0.25, 220),
                }}
              >
                {localEntries.map((entry, index) => (
                  <View
                    key={entry.key}
                    style={{
                      paddingVertical: theme.spacing.md,
                      borderBottomWidth:
                        index === localEntries.length - 1 ? 0 : theme.layout.hairline,
                      borderBottomColor: theme.colors.separator,
                    }}
                  >
                    <View style={styles.localsHeader}>
                      <AppText variant="footnote" style={{ fontWeight: '600' }}>
                        {entry.key}
                      </AppText>

                      <AppText variant="caption1" color="tertiaryLabel">
                        {TYPE_LABELS[entry.type]}
                        {entry.truncated ? '，已截断' : ''}
                      </AppText>
                    </View>

                    <AppText
                      selectable
                      style={[
                        styles.value,
                        {
                          color: entry.displayValue
                            ? theme.colors.secondaryLabel
                            : theme.colors.tertiaryLabel,
                          marginTop: theme.spacing.xs,
                        },
                      ]}
                    >
                      {entry.displayValue || '（空字符串）'}
                    </AppText>
                  </View>
                ))}
              </ScrollView>
            </View>
          ) : null}

          <View style={[styles.actions, { marginTop: theme.spacing.md }]}>
            {editing ? (
              <>
                <SourceActionButton
                  label={saving ? '正在保存' : '保存变量'}
                  onPress={saveEdit}
                  disabled={saving}
                />

                <SourceActionButton
                  label="取消"
                  variant="secondary"
                  onPress={cancelEdit}
                  disabled={saving}
                />
              </>
            ) : (
              <>
                <SourceActionButton
                  label="编辑变量"
                  variant="secondary"
                  onPress={startEdit}
                  disabled={loading || busy || Boolean(error)}
                />

                <SourceActionButton
                  label={clearing ? '正在清空' : '清空全部变量'}
                  variant="secondary"
                  onPress={confirmClearAll}
                  disabled={loading || busy || entries.length === 0}
                />

                <SourceActionButton label="关闭" onPress={onClose} />
              </>
            )}
          </View>
        </View>
      </RNHostView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  center: {
    alignItems: 'center',
    gap: 8,
  },
  entryHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  localsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  value: {
    fontFamily: CODE_FONT,
    fontSize: 11,
    lineHeight: 16,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 12,
  },
});
