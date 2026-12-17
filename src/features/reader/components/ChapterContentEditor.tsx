import { RotateCcw } from 'lucide-react-native';
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { useAppTheme } from '@/theme';

export interface ChapterContentEditorProps {
  chapterTitle: string;
  /** 打开编辑器时的章节正文 */
  initialContent: string;
  /** 当前章节是否处于手动编辑状态 */
  editedByUser: boolean;
  saving: boolean;
  restoring: boolean;
  onCancel: () => void;
  onSave: (content: string) => void;
  onRestore: () => void;
}

/**
 * 章节正文编辑面板。
 *
 * 全屏编辑当前章节的正文缓存，用于修改错字与删除广告内容；
 * 支持保存与恢复原文，未保存退出前会二次确认。
 */
export function ChapterContentEditor({
  chapterTitle,
  initialContent,
  editedByUser,
  saving,
  restoring,
  onCancel,
  onSave,
  onRestore,
}: ChapterContentEditorProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState(initialContent);
  const busy = saving || restoring;
  const canSave = !busy && draft.trim().length > 0 && draft !== initialContent;
  const dirty = draft !== initialContent;

  const handleCancel = (): void => {
    if (busy) {
      return;
    }

    if (!dirty) {
      onCancel();
      return;
    }

    Alert.alert('放弃修改', '当前修改尚未保存，确定退出编辑？', [
      { text: '继续编辑', style: 'cancel' },
      { text: '放弃修改', style: 'destructive', onPress: onCancel },
    ]);
  };

  const handleRestore = (): void => {
    if (busy) {
      return;
    }

    Alert.alert('恢复原文', '将丢弃已保存的编辑并重新获取本章原文，确定继续？', [
      { text: '取消', style: 'cancel' },
      { text: '恢复原文', style: 'destructive', onPress: onRestore },
    ]);
  };

  return (
    <Modal
      visible
      animationType="slide"
      statusBarTranslucent
      presentationStyle="fullScreen"
      onRequestClose={handleCancel}
    >
      <KeyboardAvoidingView
        style={[styles.root, { backgroundColor: theme.colors.background }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View
          style={[
            styles.header,
            {
              paddingTop: insets.top + 8,
              borderBottomColor: theme.colors.separator,
            },
          ]}
        >
          <Pressable
            onPress={handleCancel}
            disabled={busy}
            hitSlop={10}
            style={styles.headerButton}
            accessibilityRole="button"
            accessibilityLabel="取消编辑"
          >
            <AppText
              style={{
                color: busy ? theme.colors.tertiaryLabel : theme.colors.label,
                fontSize: 15,
              }}
            >
              取消
            </AppText>
          </Pressable>

          <View style={styles.headerTitle}>
            <AppText
              numberOfLines={1}
              style={{ color: theme.colors.label, fontSize: 16, fontWeight: '600' }}
            >
              编辑正文
            </AppText>
            <AppText
              numberOfLines={1}
              style={{ color: theme.colors.secondaryLabel, fontSize: 12, marginTop: 2 }}
            >
              {chapterTitle}
            </AppText>
          </View>

          <Pressable
            onPress={() => onSave(draft)}
            disabled={!canSave}
            hitSlop={10}
            style={styles.headerButton}
            accessibilityRole="button"
            accessibilityLabel="保存正文"
          >
            {saving ? (
              <ActivityIndicator size="small" color={theme.colors.accent} />
            ) : (
              <AppText
                style={{
                  color: canSave ? theme.colors.accent : theme.colors.tertiaryLabel,
                  fontSize: 15,
                  fontWeight: '600',
                }}
              >
                保存
              </AppText>
            )}
          </Pressable>
        </View>

        <View style={[styles.notice, { borderBottomColor: theme.colors.separator }]}>
          <AppText
            style={{ color: theme.colors.secondaryLabel, fontSize: 12, lineHeight: 18, flex: 1 }}
          >
            {editedByUser
              ? '本章正文已手动编辑，刷新章节时不会覆盖。'
              : '修改仅保存在本机本章正文，不影响书源或原始文件。'}
            {'\n'}
            正文中的特殊标记（如 {'{{IMG|...}}'}）请保持原样。
          </AppText>

          <Pressable
            onPress={handleRestore}
            disabled={busy}
            hitSlop={8}
            style={styles.restoreButton}
            accessibilityRole="button"
            accessibilityLabel="恢复原文"
          >
            {restoring ? (
              <ActivityIndicator size="small" color={theme.colors.secondaryLabel} />
            ) : (
              <>
                <RotateCcw size={14} color={theme.colors.secondaryLabel} strokeWidth={2} />
                <AppText style={{ color: theme.colors.secondaryLabel, fontSize: 13 }}>
                  恢复原文
                </AppText>
              </>
            )}
          </Pressable>
        </View>

        <TextInput
          value={draft}
          onChangeText={setDraft}
          editable={!busy}
          multiline
          autoCorrect={false}
          autoCapitalize="none"
          textAlignVertical="top"
          placeholder="正文内容"
          placeholderTextColor={theme.colors.tertiaryLabel}
          style={[styles.editor, { color: theme.colors.label }]}
        />
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerButton: {
    minWidth: 52,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: 8,
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  restoreButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 32,
    paddingHorizontal: 4,
  },
  editor: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 24,
    fontSize: 15,
    lineHeight: 23,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
  },
});
