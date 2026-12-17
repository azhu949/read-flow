import { X } from 'lucide-react-native';
import { Modal, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAppTheme } from '@/theme';

import { AppText } from './AppText';
import { ReviewWebView } from './ReviewWebView';

export interface ReviewSheetProps {
  /** 段评页面地址，null 时关闭 */
  url: string | null;
  title?: string;
  onClose: () => void;
}

/**
 * 段评抽屉。
 *
 * 从底部滑入的网页面板，替代跳出应用打开浏览器：
 * 阅读时不打断当前页面，关闭后回到原来的阅读位置。
 * 加载失败时在面板内重试，不直接关掉整个面板。
 */
export function ReviewSheet({ url, title = '段评', onClose }: ReviewSheetProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();

  if (!url) {
    return null;
  }

  return (
    <Modal transparent animationType="slide" visible statusBarTranslucent onRequestClose={onClose}>
      <View style={[styles.overlay, { backgroundColor: theme.colors.overlay }]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityLabel="关闭段评"
        />

        <View
          style={[
            styles.sheet,
            {
              height: Math.min(height * 0.75, 720),
              paddingBottom: insets.bottom,
              backgroundColor: theme.colors.surface,
              borderTopLeftRadius: theme.radius.xl,
              borderTopRightRadius: theme.radius.xl,
            },
          ]}
        >
          <View style={[styles.header, { borderBottomColor: theme.colors.separator }]}>
            <AppText variant="headline">{title}</AppText>

            <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="关闭段评">
              <X size={20} strokeWidth={2.2} color={theme.colors.secondaryLabel} />
            </Pressable>
          </View>

          <ReviewWebView key={url} uri={url} style={styles.web} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    width: '100%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  web: {
    flex: 1,
  },
});
