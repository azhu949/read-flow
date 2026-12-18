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
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { SourceIconButton } from '@/features/source/components/SourceIconButton';
import {
  clearSourceVariables,
  loadSourceVariables,
  removeSourceVariable,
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
  onClose: () => void;
}

/**
 * 书源变量查看与清除弹层。
 *
 * 列出当前书源会话里的 variables，显示类型与格式化取值；
 * 支持清除单个变量与清空全部变量，不影响登录信息与 Cookie。
 * 由父组件在需要展示时条件挂载，每次打开都会重新读取最新变量。
 */
export function SourceVariablesModal({ sourceId, sourceName, onClose }: SourceVariablesModalProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [entries, setEntries] = useState<SourceVariableEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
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

    return () => {
      cancelled = true;
    };
  }, [reloadToken, sourceId]);

  const retry = () => {
    setLoading(true);
    setError(null);
    setReloadToken((value) => value + 1);
  };

  const busy = clearing || busyKey !== null;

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

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.sm }}>
            脚本通过 source.getVariable() / source.setVariable()
            读写；这里只清除变量，不退出登录，也不清除 Cookie。
          </AppText>

          {loading ? (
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

          <View style={[styles.actions, { marginTop: theme.spacing.md }]}>
            <SourceActionButton
              label={clearing ? '正在清空' : '清空全部变量'}
              variant="secondary"
              onPress={confirmClearAll}
              disabled={loading || busy || entries.length === 0}
            />

            <SourceActionButton label="关闭" onPress={onClose} />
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
