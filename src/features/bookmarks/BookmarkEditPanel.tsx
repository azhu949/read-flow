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
import type { Bookmark, BookmarkStyle } from '@/domain';
import { BOOKMARK_STYLE_OPTIONS } from '@/features/bookmarks/bookmarkStyles';
import { removeBookmark, updateBookmark } from '@/services/bookmarks';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * 书签编辑面板：修改备注与颜色样式，或删除书签。
 *
 * 以绝对定位覆盖层渲染，不新建原生 Modal，便于直接嵌在阅读器目录弹层内，
 * 也用于跨书书签列表页。调用方按 bookmark.id 设置 key，切换书签时重置草稿。
 */

interface BookmarkEditPanelProps {
  bookmark: Bookmark;
  chapterTitle: string;
  onClose: () => void;
  /** 保存成功后回调，由调用方同步列表状态 */
  onSaved: (bookmark: Bookmark) => void;
  /** 删除成功后回调，由调用方同步列表状态 */
  onDeleted: (bookmark: Bookmark) => void;
}

export function BookmarkEditPanel({
  bookmark,
  chapterTitle,
  onClose,
  onSaved,
  onDeleted,
}: BookmarkEditPanelProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const [draftNote, setDraftNote] = useState(bookmark.note ?? '');
  const [draftStyle, setDraftStyle] = useState<BookmarkStyle>(bookmark.style);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (saving) {
      return;
    }

    setSaving(true);

    try {
      const updated = await updateBookmark(bookmark, { note: draftNote, style: draftStyle });
      onSaved(updated);
    } catch (saveError) {
      Alert.alert('保存书签失败', getErrorMessage(saveError));
      setSaving(false);
    }
  };

  const handleDelete = () => {
    if (saving) {
      return;
    }

    Alert.alert('删除书签', `确定删除「${chapterTitle}」的书签吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          setSaving(true);

          void removeBookmark(bookmark.id)
            .then(() => {
              onDeleted(bookmark);
            })
            .catch((deleteError: unknown) => {
              Alert.alert('删除书签失败', getErrorMessage(deleteError));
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
          accessibilityLabel="取消编辑书签"
          style={styles.headerAction}
        >
          <AppText variant="body" color="accent">
            取消
          </AppText>
        </Pressable>

        <AppText variant="headline" numberOfLines={1} style={styles.headerTitle}>
          编辑书签
        </AppText>

        <Pressable
          onPress={() => void handleSave()}
          disabled={saving}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="保存书签"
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

        {bookmark.excerpt ? (
          <View>
            <AppText variant="footnote" color="secondaryLabel">
              原文摘录
            </AppText>
            <View
              style={[
                styles.excerptBox,
                {
                  backgroundColor: theme.colors.fill,
                  borderRadius: theme.radius.sm,
                  padding: theme.spacing.md,
                  marginTop: theme.spacing.xs,
                },
              ]}
            >
              <AppText variant="subheadline" color="secondaryLabel">
                {bookmark.excerpt}
              </AppText>
            </View>
          </View>
        ) : null}

        <FormField
          label="备注"
          value={draftNote}
          onChangeText={setDraftNote}
          placeholder="写下这一处的想法"
          hint="留空则不保存备注"
          multiline
        />

        <View>
          <AppText variant="footnote" color="secondaryLabel">
            样式
          </AppText>

          <View style={styles.styleRow}>
            {BOOKMARK_STYLE_OPTIONS.map((option) => {
              const selected = draftStyle === option.value;

              return (
                <Pressable
                  key={option.value}
                  onPress={() => setDraftStyle(option.value)}
                  accessibilityRole="button"
                  accessibilityLabel={`${option.label}书签样式`}
                  accessibilityState={{ selected }}
                  hitSlop={4}
                  style={[
                    styles.styleOption,
                    {
                      borderColor: selected ? theme.colors.label : 'transparent',
                      borderRadius: theme.radius.pill,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.styleSwatch,
                      { backgroundColor: option.color, borderRadius: theme.radius.pill },
                    ]}
                  >
                    {selected ? <Check size={16} color="#FFFFFF" strokeWidth={3} /> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.xs }}>
            颜色用于书签列表标记与分页阅读时的书签角标
          </AppText>
        </View>

        <View style={{ marginTop: theme.spacing.sm }}>
          <AppButton
            label="删除书签"
            variant="danger"
            icon={Trash2}
            onPress={handleDelete}
            disabled={saving}
          />
        </View>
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
  excerptBox: {},
  styleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 8,
  },
  styleOption: {
    padding: 3,
    borderWidth: 2,
  },
  styleSwatch: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
