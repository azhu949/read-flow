import * as Clipboard from 'expo-clipboard';
import { Check, X } from 'lucide-react-native';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/theme';
import { AppButton } from './AppButton';
import { AppText } from './AppText';

interface MessageDialogProps {
  visible: boolean;
  title: string;
  message: string;
  tone?: 'default' | 'danger';
  onClose: () => void;
}

/**
 * 结果弹框。
 *
 * 书源脚本的提示可能很长，直接摊在页面上既占空间又无法复制，
 * 这里用弹框承载，内容可选、可一键复制。
 */
export function MessageDialog({
  visible,
  title,
  message,
  tone = 'default',
  onClose,
}: MessageDialogProps) {
  const theme = useAppTheme();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await Clipboard.setStringAsync(message);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View
          style={[
            styles.card,
            {
              backgroundColor: theme.colors.surface,
              borderRadius: theme.radius.card,
              padding: theme.layout.cardPadding,
              maxHeight: '72%',
            },
          ]}
        >
          <View style={styles.header}>
            <AppText variant="headline" color={tone === 'danger' ? 'danger' : 'label'}>
              {title}
            </AppText>

            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="关闭"
              hitSlop={8}
            >
              <X size={18} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
            </Pressable>
          </View>

          <ScrollView
            style={{ marginTop: theme.spacing.md }}
            contentContainerStyle={{ paddingBottom: theme.spacing.sm }}
            showsVerticalScrollIndicator
          >
            <AppText selectable variant="footnote" color="secondaryLabel">
              {message || '没有返回内容'}
            </AppText>
          </ScrollView>

          <View style={[styles.actions, { marginTop: theme.spacing.md, gap: theme.spacing.sm }]}>
            <AppButton
              label={copied ? '已复制' : '复制'}
              variant="secondary"
              icon={copied ? Check : undefined}
              onPress={() => void handleCopy()}
            />
            <AppButton label="关闭" onPress={onClose} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 480,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
});
