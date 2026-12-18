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
  clearSourceCookies,
  loadSourceCookies,
  type SourceCookieGroup,
} from '@/services/sourceCookies';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

const CODE_FONT = Platform.select({ ios: 'Menlo', default: 'monospace' }) ?? 'monospace';

interface SourceCookiesModalProps {
  sourceId: string;
  sourceName: string;
  onClose: () => void;
}

/**
 * 书源 Cookie 查看与清除弹层。
 *
 * 按域名列出当前书源会话 CookieJar 里的 Cookie 名与值；
 * 支持清空全部 Cookie，不影响登录信息、书源变量与 java.put 临时数据。
 * 由父组件在需要展示时条件挂载，每次打开都会重新读取最新 Cookie。
 */
export function SourceCookiesModal({ sourceId, sourceName, onClose }: SourceCookiesModalProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [groups, setGroups] = useState<SourceCookieGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;

    loadSourceCookies(sourceId)
      .then((data) => {
        if (cancelled) {
          return;
        }

        setGroups(data);
        setError(null);
      })
      .catch((loadError) => {
        if (cancelled) {
          return;
        }

        setGroups([]);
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

  const cookieCount = groups.reduce((total, group) => total + group.cookies.length, 0);

  const confirmClearAll = () => {
    if (clearing || groups.length === 0) {
      return;
    }

    Alert.alert(
      '清空 Cookie',
      `将清除这本书源在 ${groups.length} 个域名下的全部 Cookie，不退出登录，也不清除书源变量，操作无法撤销。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清空',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setClearing(true);

              try {
                setGroups(await clearSourceCookies(sourceId));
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
              <AppText variant="headline">Cookie 管理</AppText>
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
              label="关闭 Cookie 管理"
              size={15}
              weight="semibold"
              tintColor={theme.colors.tertiaryLabel}
              onPress={onClose}
              boxSize={36}
            />
          </View>

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.sm }}>
            按域名展示 CookieJar 保存的 Cookie；清空只影响 Cookie，不退出登录，也不清除书源变量。
          </AppText>

          {loading ? (
            <View style={[styles.center, { paddingVertical: theme.spacing.xxl }]}>
              <ActivityIndicator color={theme.colors.accent} />
              <AppText variant="footnote" color="secondaryLabel">
                正在读取 Cookie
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
          ) : groups.length === 0 ? (
            <View style={[styles.center, { paddingVertical: theme.spacing.xxl }]}>
              <AppText variant="footnote" color="secondaryLabel">
                暂无 Cookie
              </AppText>

              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.xs, textAlign: 'center' }}
              >
                登录书源或脚本写入 Cookie 后会显示在这里。
              </AppText>
            </View>
          ) : (
            <>
              <AppText
                variant="caption1"
                color="tertiaryLabel"
                style={{ marginTop: theme.spacing.md }}
              >
                共 {groups.length} 个域名 · {cookieCount} 个 Cookie
              </AppText>

              <ScrollView
                style={{
                  marginTop: theme.spacing.xs,
                  flexShrink: 1,
                  maxHeight: Math.min(windowHeight * 0.5, 420),
                }}
              >
                {groups.map((group, groupIndex) => (
                  <View
                    key={group.host}
                    style={{
                      paddingVertical: theme.spacing.md,
                      borderBottomWidth:
                        groupIndex === groups.length - 1 ? 0 : theme.layout.hairline,
                      borderBottomColor: theme.colors.separator,
                    }}
                  >
                    <View style={styles.hostHeader}>
                      <AppText variant="footnote" style={{ fontWeight: '600', flex: 1 }}>
                        {group.host}
                      </AppText>

                      <AppText variant="caption1" color="tertiaryLabel">
                        {group.cookies.length} 个
                      </AppText>
                    </View>

                    <View style={{ marginTop: theme.spacing.sm, gap: theme.spacing.sm }}>
                      {group.cookies.map((cookie, cookieIndex) => (
                        <View key={`${cookie.name}-${cookieIndex}`}>
                          <AppText variant="caption1" color="secondaryLabel" selectable>
                            {cookie.name}
                          </AppText>

                          <AppText
                            selectable
                            style={[
                              styles.cookieValue,
                              {
                                color: cookie.value
                                  ? theme.colors.secondaryLabel
                                  : theme.colors.tertiaryLabel,
                              },
                            ]}
                          >
                            {cookie.value || '（空）'}
                          </AppText>
                        </View>
                      ))}
                    </View>
                  </View>
                ))}
              </ScrollView>
            </>
          )}

          <View style={[styles.actions, { marginTop: theme.spacing.md }]}>
            <SourceActionButton
              label={clearing ? '正在清空' : '清空全部 Cookie'}
              variant="secondary"
              onPress={confirmClearAll}
              disabled={loading || clearing || groups.length === 0}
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
  hostHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  cookieValue: {
    fontFamily: CODE_FONT,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 2,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 12,
  },
});
