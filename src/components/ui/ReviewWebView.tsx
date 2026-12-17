import { CircleAlert, RotateCw } from 'lucide-react-native';
import { useState, type ComponentType } from 'react';
import { ActivityIndicator, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import RawWebView from 'react-native-webview';

import { useAppTheme } from '@/theme';

import { AppButton } from './AppButton';
import { AppText } from './AppText';

interface WebViewProps {
  source: { uri: string };
  style?: StyleProp<ViewStyle>;
  onLoadStart?: () => void;
  onLoadEnd?: () => void;
  onError?: () => void;
  onHttpError?: (event: { nativeEvent?: { statusCode?: number } }) => void;
}

/** react-native-webview 在 React 19 下的 props 声明会收窄成 never，按用到的能力收窄 */
const WebView = RawWebView as unknown as ComponentType<WebViewProps>;

export interface ReviewWebViewProps {
  uri: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * 评论网页视图。
 *
 * 书源评论规则缺失或只提供评论网页时使用。网络错误与非 2xx 状态都会给出明确提示，
 * 并在面板内直接重试，不需要退出应用重新打开。
 */
export function ReviewWebView({ uri, style }: ReviewWebViewProps) {
  const theme = useAppTheme();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const retry = () => {
    setError(null);
    setLoading(true);
    setAttempt((value) => value + 1);
  };

  return (
    <View style={[styles.root, style]}>
      <WebView
        key={`${uri}#${attempt}`}
        style={styles.web}
        source={{ uri }}
        onLoadStart={() => {
          if (!error) {
            setLoading(true);
          }
        }}
        onLoadEnd={() => setLoading(false)}
        onError={() => {
          setLoading(false);
          setError('评论页面加载失败，请检查网络后重试');
        }}
        onHttpError={(event) => {
          const status = event.nativeEvent?.statusCode ?? 0;

          // 原生层只对主文档触发 onHttpError，重定向后最终 URL 变化也应提示
          if (status >= 400) {
            setLoading(false);
            setError(`评论页面加载失败（HTTP ${status}）`);
          }
        }}
      />

      {loading && !error ? (
        <View
          style={[
            StyleSheet.absoluteFill,
            styles.overlay,
            { backgroundColor: theme.colors.surface },
          ]}
        >
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel" style={styles.hint}>
            正在加载评论页面
          </AppText>
        </View>
      ) : null}

      {error ? (
        <View
          style={[
            StyleSheet.absoluteFill,
            styles.overlay,
            styles.errorOverlay,
            { backgroundColor: theme.colors.surface },
          ]}
        >
          <CircleAlert size={30} color={theme.colors.secondaryLabel} strokeWidth={1.8} />
          <AppText variant="subheadline" color="secondaryLabel" style={styles.errorText}>
            {error}
          </AppText>
          <AppButton label="重试" variant="secondary" icon={RotateCw} onPress={retry} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    overflow: 'hidden',
  },
  web: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  overlay: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  errorOverlay: {
    gap: 12,
  },
  hint: {
    marginTop: 10,
  },
  errorText: {
    textAlign: 'center',
  },
});
