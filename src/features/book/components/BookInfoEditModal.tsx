import { ImagePlus, X } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { FormField } from '@/components/ui/FormField';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { deleteBookCoverFile, pickBookCoverFromLibrary } from '@/services/bookCover';
import { updateBookInfo } from '@/services/bookshelf';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * 书籍信息编辑弹层。
 *
 * 书籍详情页与书源预览页共用：修改书名、作者、封面与简介，
 * 保存时把从相册选择并复制到本地的封面写入书籍，并清理被替换的旧封面文件。
 * 需要编辑的书籍必须已存在于书架。
 */

export interface BookInfoEditValues {
  title: string;
  author: string | null;
  coverUrl: string | null;
  intro: string | null;
}

interface BookInfoEditModalProps {
  bookId: string;
  book: BookInfoEditValues;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}

export function BookInfoEditModal({ bookId, book, onClose, onSaved }: BookInfoEditModalProps) {
  const theme = useAppTheme();

  const [draftTitle, setDraftTitle] = useState(book.title);
  const [draftAuthor, setDraftAuthor] = useState(book.author ?? '');
  const [draftCoverUrl, setDraftCoverUrl] = useState(book.coverUrl ?? '');
  const [draftIntro, setDraftIntro] = useState(book.intro ?? '');
  const [saving, setSaving] = useState(false);
  const [coverPicking, setCoverPicking] = useState(false);
  /** 本次编辑里从相册选择、尚未保存的临时封面文件 */
  const pendingCoverRef = useRef<string | null>(null);

  const discardPendingCover = () => {
    const pendingCoverUri = pendingCoverRef.current;
    pendingCoverRef.current = null;

    if (pendingCoverUri) {
      void deleteBookCoverFile(pendingCoverUri);
    }
  };

  const closeEdit = () => {
    if (saving) {
      return;
    }

    discardPendingCover();
    onClose();
  };

  const handlePickCover = async () => {
    if (coverPicking || saving) {
      return;
    }

    setCoverPicking(true);

    try {
      const result = await pickBookCoverFromLibrary(bookId);

      if (result.status === 'denied') {
        Alert.alert('无法访问相册', '请在系统设置中允许 ReadFlow 访问照片后重试。');
        return;
      }

      if (result.status === 'canceled') {
        return;
      }

      discardPendingCover();
      pendingCoverRef.current = result.uri;
      setDraftCoverUrl(result.uri);
    } catch (pickError) {
      Alert.alert('选择封面失败', getErrorMessage(pickError));
    } finally {
      setCoverPicking(false);
    }
  };

  const handleClearCover = () => {
    if (saving) {
      return;
    }

    discardPendingCover();
    setDraftCoverUrl('');
  };

  const handleSaveInfo = async () => {
    if (saving) {
      return;
    }

    if (!draftTitle.trim()) {
      Alert.alert('书名不能为空', '请填写书名后再保存。');
      return;
    }

    const previousCoverUrl = book.coverUrl ?? null;
    const pendingCoverUri = pendingCoverRef.current;
    const nextCoverUrl = draftCoverUrl.trim() || null;

    setSaving(true);

    try {
      await updateBookInfo(bookId, {
        title: draftTitle,
        author: draftAuthor || null,
        coverUrl: draftCoverUrl || null,
        intro: draftIntro || null,
      });

      pendingCoverRef.current = null;

      if (pendingCoverUri && pendingCoverUri !== nextCoverUrl) {
        await deleteBookCoverFile(pendingCoverUri);
      }

      if (previousCoverUrl && previousCoverUrl !== nextCoverUrl) {
        await deleteBookCoverFile(previousCoverUrl);
      }

      await onSaved();
      setSaving(false);
      onClose();
    } catch (saveError) {
      Alert.alert('保存失败', getErrorMessage(saveError));
      setSaving(false);
    }
  };

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={closeEdit}
      onDismiss={discardPendingCover}
    >
      <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
        <View
          style={[
            styles.modalHeader,
            {
              borderBottomColor: theme.colors.separator,
              paddingHorizontal: theme.spacing.xl,
            },
          ]}
        >
          <Pressable
            onPress={closeEdit}
            disabled={saving}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="取消编辑"
            style={styles.modalAction}
          >
            <AppText variant="body" color="accent">
              取消
            </AppText>
          </Pressable>

          <AppText variant="headline" numberOfLines={1} style={styles.modalTitle}>
            编辑书籍信息
          </AppText>

          <Pressable
            onPress={() => void handleSaveInfo()}
            disabled={saving}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="保存书籍信息"
            style={[styles.modalAction, styles.modalActionEnd]}
          >
            <AppText variant="body" color="accent" style={styles.modalSave}>
              {saving ? '保存中' : '保存'}
            </AppText>
          </Pressable>
        </View>

        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: theme.spacing.xl, gap: theme.spacing.lg }}
        >
          <FormField
            label="书名"
            value={draftTitle}
            onChangeText={setDraftTitle}
            placeholder="必填"
            hint="书名会显示在书架与阅读器中"
          />

          <FormField
            label="作者"
            value={draftAuthor}
            onChangeText={setDraftAuthor}
            placeholder="未知作者"
          />

          <View>
            <AppText variant="footnote" color="secondaryLabel">
              封面
            </AppText>

            <View style={styles.coverEditor}>
              <BookCover
                title={draftTitle.trim() || book.title}
                author={draftAuthor.trim() || undefined}
                coverUrl={draftCoverUrl.trim() || null}
                toneIndex={coverToneIndex(bookId, theme.coverTones.length)}
                width={72}
                height={99}
                borderRadius={theme.radius.sm}
              />

              <View style={styles.coverActions}>
                <AppButton
                  label={coverPicking ? '选择中' : '从相册选择'}
                  variant="secondary"
                  icon={ImagePlus}
                  onPress={() => void handlePickCover()}
                  disabled={coverPicking || saving}
                />

                {draftCoverUrl ? (
                  <AppButton
                    label="清除封面"
                    variant="plain"
                    icon={X}
                    onPress={handleClearCover}
                    disabled={saving}
                  />
                ) : null}
              </View>
            </View>

            <AppText
              variant="caption1"
              color="tertiaryLabel"
              style={{ marginTop: theme.spacing.xs }}
            >
              从相册选择后会进入系统裁剪
            </AppText>
          </View>

          <FormField
            label="封面地址"
            value={draftCoverUrl}
            onChangeText={setDraftCoverUrl}
            placeholder="https://"
            autoCapitalize="none"
            hint="可粘贴图片地址，也可从相册选择；留空时使用配色封面"
          />

          <FormField
            label="简介"
            value={draftIntro}
            onChangeText={setDraftIntro}
            placeholder="这本书讲了什么"
            multiline
          />
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  coverEditor: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginTop: 8,
  },
  coverActions: {
    flex: 1,
    alignItems: 'flex-start',
    gap: 4,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalAction: {
    minWidth: 56,
  },
  modalActionEnd: {
    alignItems: 'flex-end',
  },
  modalTitle: {
    flex: 1,
    textAlign: 'center',
  },
  modalSave: {
    fontWeight: '600',
  },
});
