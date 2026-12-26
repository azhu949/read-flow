import { useFocusEffect, useRouter } from 'expo-router';
import { ChevronDown, ChevronLeft, ChevronUp, Link2, Plus, Rss, X } from 'lucide-react-native';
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
  RSS_SOURCE_LIMIT,
  fetchRssSourcesFromUrl,
  parseImportedRssSources,
} from '@/services/rssSources';
import { sourceHasLogin } from '@/services/sourceLogin';
import { useRssSourcesStore } from '@/stores/rssSourcesStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * RSS 源管理。
 *
 * 列表支持启停、排序与编辑；导入兼容 Legado 导出的订阅源数组，
 * 粘贴 JSON 或填一个 http(s) 地址都可以。
 */

export default function RssSourcesScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const sources = useRssSourcesStore((state) => state.sources);
  const loaded = useRssSourcesStore((state) => state.loaded);
  const load = useRssSourcesStore((state) => state.load);
  const loadError = useRssSourcesStore((state) => state.loadError);
  const setSourceEnabled = useRssSourcesStore((state) => state.setSourceEnabled);
  const moveSource = useRssSourcesStore((state) => state.moveSource);
  const importSources = useRssSourcesStore((state) => state.importSources);

  const [importOpen, setImportOpen] = useState(false);
  const [importInput, setImportInput] = useState('');
  const [importBusy, setImportBusy] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const enabledCount = sources.filter((source) => source.enabled).length;

  const reportSaveError = (unknownError: unknown) => {
    Alert.alert('保存失败', getErrorMessage(unknownError));
  };

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  const openCreate = () => {
    if (sources.length >= RSS_SOURCE_LIMIT) {
      Alert.alert('订阅源已达上限', `最多支持 ${RSS_SOURCE_LIMIT} 个订阅源，请先删除不用的源。`);
      return;
    }

    router.push('/rss-source-edit');
  };

  const openEditor = (id: string) => {
    router.push({ pathname: '/rss-source-edit', params: { id } });
  };

  const handleImport = async () => {
    if (importBusy) {
      return;
    }

    const raw = importInput.trim();

    if (raw.length === 0) {
      Alert.alert('无法导入', '请填写订阅源地址或粘贴订阅源 JSON。');
      return;
    }

    setImportBusy(true);

    try {
      const { sources: imported, skipped: skippedInvalid } = /^https?:\/\//i.test(raw)
        ? await fetchRssSourcesFromUrl(raw)
        : parseImportedRssSources(raw);
      const added = await importSources(imported);

      setImportOpen(false);
      setImportInput('');

      if (added > 0) {
        const skipped = imported.length - added + skippedInvalid;

        Alert.alert(
          '导入完成',
          skipped > 0
            ? `新增 ${added} 个，跳过 ${skipped} 个（地址重复、规则不完整或超出上限）。`
            : `新增 ${added} 个订阅源。`,
        );
      } else {
        Alert.alert(
          '没有新增订阅源',
          '这些源都已存在，或订阅源总数已达上限；规则不完整的源会在导入时跳过。',
        );
      }
    } catch (error) {
      Alert.alert('导入失败', getErrorMessage(error));
    } finally {
      setImportBusy(false);
    }
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>
        <AppText variant="headline">RSS 源</AppText>
        <View style={[styles.headerSide, styles.headerActions]}>
          <IconButton icon={Link2} label="导入订阅源" onPress={() => setImportOpen(true)} />
          <IconButton icon={Plus} label="新建订阅源" onPress={openCreate} />
        </View>
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
        规则与 Legado 的订阅源一致：留空列表规则时按标准 RSS/Atom
        解析；填写列表、标题、链接等规则时按选择器或脚本抓取。当前启用 {enabledCount} 个，共{' '}
        {sources.length} 个。
      </AppText>

      {loadError ? (
        <AppText variant="caption1" color="danger" style={{ marginTop: theme.spacing.sm }}>
          订阅源读取失败：{loadError}
        </AppText>
      ) : null}

      {sources.length === 0 ? (
        !loaded && !loadError ? (
          <View style={styles.loading}>
            <ActivityIndicator color={theme.colors.accent} />
          </View>
        ) : (
          <EmptyState
            icon={Rss}
            title={loadError ? '订阅源读取失败' : '还没有订阅源'}
            description={
              loadError
                ? '请稍后重试；读取失败时不会写入，已有数据不会被覆盖'
                : '填入 RSS/Atom 地址，或导入 Legado 的订阅源文件'
            }
            actionLabel={loadError ? '重试' : '新建订阅源'}
            onActionPress={loadError ? () => void load() : openCreate}
          />
        )
      ) : (
        <Card padded={false} style={{ marginTop: theme.spacing.lg }}>
          {sources.map((source, index) => (
            <View
              key={source.id}
              style={[
                styles.sourceRow,
                {
                  paddingVertical: theme.spacing.md,
                  paddingHorizontal: theme.layout.cardPadding,
                  borderBottomWidth: index < sources.length - 1 ? theme.layout.hairline : 0,
                  borderBottomColor: theme.colors.separator,
                },
              ]}
            >
              <View style={styles.sourceMain}>
                <Pressable
                  onPress={() => openEditor(source.id)}
                  accessibilityRole="button"
                  accessibilityLabel={`编辑订阅源 ${source.sourceName}`}
                >
                  <AppText
                    variant="body"
                    numberOfLines={1}
                    color={source.enabled ? 'label' : 'tertiaryLabel'}
                  >
                    {source.sourceName || source.sourceUrl}
                  </AppText>

                  <AppText
                    variant="caption1"
                    color="secondaryLabel"
                    numberOfLines={1}
                    style={{ marginTop: 2 }}
                  >
                    {source.sourceGroup ? `${source.sourceGroup} · ` : ''}
                    {source.sourceUrl}
                  </AppText>
                </Pressable>
                {sourceHasLogin(source.loginUrl, source.loginUi, source.loginUrl, source.jsLib) ? (
                  <Pressable
                    onPress={() =>
                      router.push({
                        pathname: '/source/login/[id]',
                        params: { id: source.id, kind: 'rss' },
                      })
                    }
                    accessibilityRole="button"
                    accessibilityLabel={'登录订阅源 ' + source.sourceName}
                    style={styles.login}
                  >
                    <AppText variant="footnote" color="accent">
                      登录与设置
                    </AppText>
                  </Pressable>
                ) : null}
              </View>

              <Pressable
                onPress={() => {
                  void moveSource(source.id, -1).catch(reportSaveError);
                }}
                disabled={index === 0}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`上移订阅源 ${source.sourceName}`}
                accessibilityState={{ disabled: index === 0 }}
              >
                <ChevronUp
                  size={18}
                  strokeWidth={2}
                  color={index === 0 ? theme.colors.tertiaryLabel : theme.colors.label}
                />
              </Pressable>

              <Pressable
                onPress={() => {
                  void moveSource(source.id, 1).catch(reportSaveError);
                }}
                disabled={index === sources.length - 1}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`下移订阅源 ${source.sourceName}`}
                accessibilityState={{ disabled: index === sources.length - 1 }}
              >
                <ChevronDown
                  size={18}
                  strokeWidth={2}
                  color={
                    index === sources.length - 1 ? theme.colors.tertiaryLabel : theme.colors.label
                  }
                />
              </Pressable>

              <Switch
                value={source.enabled}
                onValueChange={(enabled) => {
                  void setSourceEnabled(source.id, enabled).catch(reportSaveError);
                }}
                trackColor={{ false: theme.colors.separator, true: theme.colors.accent }}
              />
            </View>
          ))}
        </Card>
      )}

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
              <AppText variant="headline">导入订阅源</AppText>

              <Pressable
                onPress={() => setImportOpen(false)}
                hitSlop={10}
                accessibilityLabel="关闭"
              >
                <X size={20} color={theme.colors.label} strokeWidth={2} />
              </Pressable>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: theme.spacing.lg, paddingTop: theme.spacing.lg }}
            >
              <FormField
                label="订阅源地址或 JSON"
                value={importInput}
                onChangeText={setImportInput}
                placeholder="https://example.com/rss-sources.json 或粘贴 JSON"
                hint={`http(s) 地址会在线拉取；也可以粘贴 Legado 导出的订阅源数组或 { rssSources: [...] }，按订阅地址去重。上限 ${RSS_SOURCE_LIMIT} 个。`}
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
                    正在处理订阅源
                  </AppText>
                </View>
              ) : null}
            </ScrollView>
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
    width: 96,
    flexDirection: 'row',
    alignItems: 'center',
  },
  sourceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  login: { alignSelf: 'flex-start', paddingTop: 8, paddingBottom: 4 },
  sourceMain: {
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
  loading: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
  },
});
