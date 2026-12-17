import { Check, Trash2 } from 'lucide-react-native';
import { useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { FormField } from '@/components/ui/FormField';
import type { HighlightColor, HighlightStyle } from '@/domain';
import {
  HIGHLIGHT_COLOR_OPTIONS,
  HIGHLIGHT_STYLE_OPTIONS,
  getHighlightColorValue,
} from '@/features/highlights/highlightStyles';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

export interface HighlightEditInput {
  color: HighlightColor;
  style: HighlightStyle;
  note: string | null;
}

interface HighlightEditPanelProps {
  title: string;
  chapterTitle: string;
  excerpt: string;
  initialColor: HighlightColor;
  initialStyle: HighlightStyle;
  initialNote: string | null;
  onClose: () => void;
  onSave: (input: HighlightEditInput) => Promise<void>;
  /** 编辑已有划线时提供，用于删除该划线 */
  onDelete?: () => Promise<void>;
}

/**
 * 划线编辑面板：选择颜色与样式、填写备注，或删除已有划线。
 *
 * 以绝对定位覆盖层渲染，不新建原生 Modal，便于直接嵌在阅读器目录弹层内，
 * 也用于阅读器选区操作与跨书划线列表页。调用方按划线 id 设置 key，切换时重置草稿。
 */
export function HighlightEditPanel({
  title,
  chapterTitle,
  excerpt,
  initialColor,
  initialStyle,
  initialNote,
  onClose,
  onSave,
  onDelete,
}: HighlightEditPanelProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const [draftColor, setDraftColor] = useState<HighlightColor>(initialColor);
  const [draftStyle, setDraftStyle] = useState<HighlightStyle>(initialStyle);
  const [draftNote, setDraftNote] = useState(initialNote ?? '');
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (saving) {
      return;
    }

    setSaving(true);

    try {
      const trimmed = draftNote.trim();
      await onSave({
        color: draftColor,
        style: draftStyle,
        note: trimmed.length > 0 ? trimmed : null,
      });
    } catch (saveError) {
      Alert.alert('保存划线失败', getErrorMessage(saveError));
      setSaving(false);
    }
  };

  const handleDelete = () => {
    if (saving || !onDelete) {
      return;
    }

    Alert.alert('删除划线', '确定删除这条划线吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          setSaving(true);

          void onDelete().catch((deleteError: unknown) => {
            Alert.alert('删除划线失败', getErrorMessage(deleteError));
            setSaving(false);
          });
        },
      },
    ]);
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[StyleSheet.absoluteFill, styles.root, { backgroundColor: theme.colors.background }]}
    >
      <View
        style={[
          styles.header,
          {
            paddingTop: Math.max(insets.top, 12),
            paddingHorizontal: theme.spacing.xl,
            borderBottomColor: theme.colors.separator,
          },
        ]}
      >
        <Pressable
          onPress={onClose}
          disabled={saving}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="取消编辑划线"
          style={styles.headerAction}
        >
          <AppText variant="body" color="accent">
            取消
          </AppText>
        </Pressable>

        <AppText variant="headline" numberOfLines={1} style={styles.headerTitle}>
          {title}
        </AppText>

        <Pressable
          onPress={() => void handleSave()}
          disabled={saving}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="保存划线"
          style={[styles.headerAction, styles.headerActionEnd]}
        >
          <AppText variant="body" color="accent" style={styles.saveLabel}>
            {saving ? '保存中' : '保存'}
          </AppText>
        </Pressable>
      </View>

      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          padding: theme.spacing.xl,
          paddingBottom: insets.bottom + 32,
          gap: theme.spacing.lg,
        }}
      >
        <View>
          <AppText variant="footnote" color="secondaryLabel">
            章节
          </AppText>
          <AppText variant="body" numberOfLines={2} style={{ marginTop: theme.spacing.xs }}>
            {chapterTitle}
          </AppText>
        </View>

        <View>
          <AppText variant="footnote" color="secondaryLabel">
            划线原文
          </AppText>
          <View
            style={[
              styles.excerptBox,
              {
                backgroundColor: theme.colors.fill,
                borderLeftColor: getHighlightColorValue(draftColor),
                borderRadius: theme.radius.sm,
                padding: theme.spacing.md,
                marginTop: theme.spacing.xs,
              },
            ]}
          >
            <AppText variant="subheadline" color="secondaryLabel" numberOfLines={6}>
              {excerpt}
            </AppText>
          </View>
        </View>

        <View>
          <AppText variant="footnote" color="secondaryLabel">
            颜色
          </AppText>

          <View style={styles.colorRow}>
            {HIGHLIGHT_COLOR_OPTIONS.map((option) => {
              const selected = draftColor === option.value;

              return (
                <Pressable
                  key={option.value}
                  onPress={() => setDraftColor(option.value)}
                  accessibilityRole="button"
                  accessibilityLabel={`${option.label}划线颜色`}
                  accessibilityState={{ selected }}
                  hitSlop={4}
                  style={[
                    styles.colorOption,
                    {
                      borderColor: selected ? theme.colors.label : 'transparent',
                      borderRadius: theme.radius.pill,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.colorSwatch,
                      { backgroundColor: option.color, borderRadius: theme.radius.pill },
                    ]}
                  >
                    {selected ? <Check size={16} color="#FFFFFF" strokeWidth={3} /> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View>
          <AppText variant="footnote" color="secondaryLabel">
            样式
          </AppText>

          <View style={styles.styleRow}>
            {HIGHLIGHT_STYLE_OPTIONS.map((option) => {
              const selected = draftStyle === option.value;

              return (
                <Pressable
                  key={option.value}
                  onPress={() => setDraftStyle(option.value)}
                  accessibilityRole="button"
                  accessibilityLabel={`${option.label}划线样式`}
                  accessibilityState={{ selected }}
                  style={[
                    styles.styleOption,
                    {
                      backgroundColor: selected ? theme.colors.accentSoft : theme.colors.fill,
                      borderColor: selected ? theme.colors.accent : theme.colors.separator,
                      borderRadius: theme.radius.sm,
                    },
                  ]}
                >
                  <AppText
                    variant="caption1"
                    color={selected ? 'accent' : 'secondaryLabel'}
                    style={styles.styleLabel}
                  >
                    {option.label}
                  </AppText>
                </Pressable>
              );
            })}
          </View>

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.xs }}>
            颜色与样式作用于正文划线显示，备注会出现在目录划线与跨书汇总列表
          </AppText>
        </View>

        <FormField
          label="备注"
          value={draftNote}
          onChangeText={setDraftNote}
          placeholder="写下这一处的想法"
          hint="留空则不保存备注"
          multiline
        />

        {onDelete ? (
          <View style={{ marginTop: theme.spacing.sm }}>
            <AppButton
              label="删除划线"
              variant="danger"
              icon={Trash2}
              onPress={handleDelete}
              disabled={saving}
            />
          </View>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    zIndex: 30,
    elevation: 30,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerAction: {
    minWidth: 56,
  },
  headerActionEnd: {
    alignItems: 'flex-end',
  },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
  },
  saveLabel: {
    fontWeight: '600',
  },
  excerptBox: {
    borderLeftWidth: 3,
  },
  colorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
    marginTop: 8,
  },
  colorOption: {
    padding: 3,
    borderWidth: 2,
  },
  colorSwatch: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  styleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
  },
  styleOption: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  styleLabel: {
    fontWeight: '500',
  },
});
