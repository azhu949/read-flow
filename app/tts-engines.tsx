import { useRouter } from 'expo-router';
import { AudioLines, ChevronLeft, Plus, Trash, X } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { HTTP_TTS_PLACEHOLDER_HINT } from '@/features/reader/tts/httpTts';
import { DEFAULT_HTTP_TTS_BODY, HTTP_TTS_ENGINE_LIMIT } from '@/services/preferences';
import {
  HTTP_TTS_METHOD_ORDER,
  type HttpTtsEngineInput,
  type HttpTtsEngineRecord,
  useReaderSettingsStore,
} from '@/stores/readerSettingsStore';
import { useAppTheme } from '@/theme';

const EMPTY_DRAFT: HttpTtsEngineInput = {
  name: '',
  url: '',
  method: 'GET',
  headers: '',
  body: DEFAULT_HTTP_TTS_BODY,
};

/**
 * HTTP TTS 引擎管理。
 *
 * 每条引擎包含名称、接口地址、请求方法、请求头与请求体，
 * 朗读面板选择「HTTP 接口」时会列出这里配置的引擎。
 */
export default function TtsEnginesScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const engines = useReaderSettingsStore((state) => state.httpTtsEngines);
  const activeEngineId = useReaderSettingsStore((state) => state.httpTtsEngineId);
  const addHttpTtsEngine = useReaderSettingsStore((state) => state.addHttpTtsEngine);
  const updateHttpTtsEngine = useReaderSettingsStore((state) => state.updateHttpTtsEngine);
  const removeHttpTtsEngine = useReaderSettingsStore((state) => state.removeHttpTtsEngine);
  const setHttpTtsEngineId = useReaderSettingsStore((state) => state.setHttpTtsEngineId);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<HttpTtsEngineInput>(EMPTY_DRAFT);

  const selectedId = activeEngineId || engines[0]?.id || '';

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  const openCreate = useCallback(() => {
    if (engines.length >= HTTP_TTS_ENGINE_LIMIT) {
      Alert.alert(
        '引擎已达上限',
        `最多支持 ${HTTP_TTS_ENGINE_LIMIT} 个 HTTP TTS 引擎，请先删除不用的引擎。`,
      );
      return;
    }

    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setEditorOpen(true);
  }, [engines.length]);

  const openEditor = (engine: HttpTtsEngineRecord) => {
    setEditingId(engine.id);
    setDraft({
      name: engine.name,
      url: engine.url,
      method: engine.method,
      headers: engine.headers,
      body: engine.body,
    });
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    setEditingId(null);
  };

  const handleSave = () => {
    const url = draft.url.trim();

    if (!/^https?:\/\//i.test(url)) {
      Alert.alert('无法保存', '请填写 http 或 https 开头的接口地址。');
      return;
    }

    const headers = draft.headers.trim();

    if (headers) {
      try {
        const parsed: unknown = JSON.parse(headers);

        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('not object');
        }
      } catch {
        Alert.alert(
          '请求头格式有误',
          '请求头需要是 JSON 对象，例如 {"Authorization":"Bearer ..."}。',
        );
        return;
      }
    }

    const payload: HttpTtsEngineInput = {
      ...draft,
      name: draft.name.trim(),
      url,
      headers,
    };

    if (editingId) {
      updateHttpTtsEngine(editingId, payload);
    } else {
      addHttpTtsEngine(payload);
    }

    closeEditor();
  };

  const handleDelete = () => {
    if (!editingId) {
      return;
    }

    const target = engines.find((engine) => engine.id === editingId);

    Alert.alert('删除引擎', `确定删除「${target?.name || target?.url || '这个引擎'}」？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          removeHttpTtsEngine(editingId);
          closeEditor();
        },
      },
    ]);
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>
        <AppText variant="headline">HTTP TTS 引擎</AppText>
        <View style={[styles.headerSide, styles.headerActions]}>
          <IconButton icon={Plus} label="新建引擎" onPress={openCreate} />
        </View>
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
        朗读面板选择「HTTP 接口」时会列出这里的引擎并逐段请求音频。接口需直接返回音频字节（mp3 / wav
        / m4a / ogg），单段不超过 8MB。
      </AppText>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.xs }}>
        {HTTP_TTS_PLACEHOLDER_HINT}
      </AppText>

      {engines.length === 0 ? (
        <EmptyState
          icon={AudioLines}
          title="还没有 HTTP TTS 引擎"
          description="添加接口地址、请求头与请求体后，即可在朗读面板中选用"
          actionLabel="新建引擎"
          onActionPress={openCreate}
        />
      ) : (
        <Card padded={false} style={{ marginTop: theme.spacing.lg }}>
          {engines.map((engine, index) => {
            const selected = selectedId === engine.id;

            return (
              <View
                key={engine.id}
                style={[
                  styles.engineRow,
                  {
                    paddingVertical: theme.spacing.md,
                    paddingHorizontal: theme.layout.cardPadding,
                    borderBottomWidth: index < engines.length - 1 ? theme.layout.hairline : 0,
                    borderBottomColor: theme.colors.separator,
                  },
                ]}
              >
                <Pressable
                  onPress={() => openEditor(engine)}
                  accessibilityRole="button"
                  accessibilityLabel={`编辑引擎 ${engine.name || engine.url}`}
                  style={styles.engineMain}
                >
                  <AppText variant="body" numberOfLines={1}>
                    {engine.name || '未命名接口'}
                  </AppText>
                  <AppText
                    variant="caption1"
                    color="secondaryLabel"
                    numberOfLines={1}
                    style={{ marginTop: 2 }}
                  >
                    {engine.method} · {engine.url}
                  </AppText>
                </Pressable>

                <Pressable
                  onPress={() => setHttpTtsEngineId(engine.id)}
                  disabled={selected}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={selected ? '当前使用中的引擎' : `设为当前引擎 ${engine.name}`}
                  accessibilityState={{ selected }}
                >
                  <AppText
                    variant="footnote"
                    color={selected ? 'accent' : 'secondaryLabel'}
                    style={{ fontWeight: selected ? '600' : '400' }}
                  >
                    {selected ? '使用中' : '设为当前'}
                  </AppText>
                </Pressable>
              </View>
            );
          })}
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
            accessibilityLabel="关闭引擎编辑"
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
              <AppText variant="headline">{editingId ? '编辑引擎' : '新建引擎'}</AppText>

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
                label="名称"
                value={draft.name}
                onChangeText={(name) => setDraft((current) => ({ ...current, name }))}
                placeholder="例如：本地 TTS 服务"
              />

              <FormField
                label="接口地址"
                value={draft.url}
                onChangeText={(url) => setDraft((current) => ({ ...current, url }))}
                placeholder="https://example.com/tts?text={text}&speed={speed}"
                hint="GET 直接把正文放进地址；正文较长时建议改用 POST 请求体"
                autoCapitalize="none"
                keyboardType="url"
              />

              <View style={{ gap: theme.spacing.sm }}>
                <AppText variant="subheadline" color="secondaryLabel">
                  请求方法
                </AppText>

                <View style={styles.methodRow}>
                  {HTTP_TTS_METHOD_ORDER.map((method) => {
                    const selected = draft.method === method;

                    return (
                      <Pressable
                        key={method}
                        onPress={() => setDraft((current) => ({ ...current, method }))}
                        accessibilityRole="button"
                        accessibilityLabel={`请求方法 ${method}`}
                        accessibilityState={{ selected }}
                        style={[
                          styles.methodChip,
                          {
                            borderColor: selected ? theme.colors.label : theme.colors.separator,
                            backgroundColor: selected ? theme.colors.fill : 'transparent',
                          },
                        ]}
                      >
                        <AppText
                          variant="footnote"
                          color={selected ? 'label' : 'secondaryLabel'}
                          style={{ fontWeight: selected ? '600' : '400' }}
                        >
                          {method}
                        </AppText>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <FormField
                label="请求头（可选）"
                value={draft.headers}
                onChangeText={(headers) => setDraft((current) => ({ ...current, headers }))}
                placeholder='{"Authorization":"Bearer ..."}'
                hint="JSON 对象，键值都是字符串"
                autoCapitalize="none"
                multiline
              />

              {draft.method === 'POST' ? (
                <FormField
                  label="请求体"
                  value={draft.body}
                  onChangeText={(body) => setDraft((current) => ({ ...current, body }))}
                  placeholder={DEFAULT_HTTP_TTS_BODY}
                  hint={HTTP_TTS_PLACEHOLDER_HINT}
                  autoCapitalize="none"
                  multiline
                />
              ) : null}

              <AppButton
                label={editingId ? '保存修改' : '添加引擎'}
                onPress={handleSave}
                fullWidth
              />

              {editingId ? (
                <AppButton
                  label="删除引擎"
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
    width: 96,
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerActions: {
    justifyContent: 'flex-end',
  },
  engineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  engineMain: {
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
  methodRow: {
    flexDirection: 'row',
    gap: 8,
  },
  methodChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
