import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, Globe } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

import { AppText } from '@/components/ui/AppText';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { useAppTheme } from '@/theme';

/**
 * 词典查询结果页。
 *
 * 只负责把词典规则生成的地址放进内置 WebView；
 * 页面脚本、编码与排版都由目标站点自己处理。
 */
export default function DictQueryScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ url?: string; title?: string; keyword?: string }>();

  const url = typeof params.url === 'string' ? params.url.trim() : '';
  const title = typeof params.title === 'string' ? params.title : '词典';
  const keyword = typeof params.keyword === 'string' ? params.keyword : '';
  const validUrl = /^https?:\/\//i.test(url);

  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  /** 重试时递增，让 WebView 重新挂载并重新请求页面 */
  const [reloadKey, setReloadKey] = useState(0);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  const retry = () => {
    setFailed(false);
    setLoading(true);
    setReloadKey((current) => current + 1);
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + 6,
            backgroundColor: theme.colors.surface,
            borderBottomColor: theme.colors.separator,
          },
        ]}
      >
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />

        <View style={styles.titleWrap}>
          <AppText variant="headline" numberOfLines={1}>
            {title}
          </AppText>

          {keyword ? (
            <AppText variant="caption1" color="secondaryLabel" numberOfLines={1}>
              {keyword}
            </AppText>
          ) : null}
        </View>
      </View>

      {!validUrl || failed ? (
        <EmptyState
          icon={Globe}
          title={validUrl ? '页面加载失败' : '查询地址无效'}
          description={
            validUrl ? '请检查网络后重试，或换一个词典。' : '词典规则需要 http(s) 地址。'
          }
          actionLabel={validUrl ? '重试' : undefined}
          onActionPress={validUrl ? retry : undefined}
        />
      ) : (
        <View style={styles.webWrap}>
          {/* Android 默认拦截 window.open，词典站点的词条常用 target="_blank"，
              关掉多窗口支持让这类链接直接在当前页打开 */}
          <WebView
            key={reloadKey}
            source={{ uri: url }}
            style={styles.web}
            setSupportMultipleWindows={false}
            onLoadEnd={() => setLoading(false)}
            onError={() => setFailed(true)}
            onHttpError={() => setFailed(true)}
          />

          {loading ? (
            <View style={styles.loading} pointerEvents="none">
              <ActivityIndicator color={theme.colors.accent} />
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  titleWrap: {
    flex: 1,
    gap: 2,
  },
  webWrap: {
    flex: 1,
  },
  web: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  loading: {
    position: 'absolute',
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
