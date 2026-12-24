import { X } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState, type ComponentType, type Ref } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import RawWebView from 'react-native-webview';

import { base64Decode } from '@/engine/legado-js/encoding';
import { useAppTheme } from '@/theme';

import { AppButton } from './AppButton';
import { AppText } from './AppText';

interface WebViewHandle {
  injectJavaScript: (script: string) => void;
}

interface WebViewProps {
  ref?: Ref<WebViewHandle>;
  source: { uri?: string; html?: string; baseUrl?: string };
  originWhitelist?: string[];
  javaScriptEnabled?: boolean;
  domStorageEnabled?: boolean;
  sharedCookiesEnabled?: boolean;
  setSupportMultipleWindows?: boolean;
  onLoadEnd?: () => void;
  onMessage?: (event: { nativeEvent: { data: string } }) => void;
  style?: StyleProp<ViewStyle>;
}

/**
 * react-native-webview 的声明在 React 19 下把 props 收窄成 never，
 * 这里按实际用到的能力收窄成本地接口，避免整页类型失效。
 */
const WebView = RawWebView as unknown as ComponentType<WebViewProps>;

export interface SourceWebPageRequest {
  /** data:text/html 伪地址，或真实的 http(s) 地址 */
  url: string;
  title: string;
  /** startBrowser / startBrowserAwait 传入的初始 HTML，优先于地址加载 */
  html?: string;
}

interface SourceWebPageProps {
  page: SourceWebPageRequest | null;
  /** 书源是否在等待页面结果（startBrowserAwait） */
  capture?: boolean;
  /** capture 模式下来源页面的提示语；不传使用设置页默认文案 */
  captureHint?: string;
  /** 关闭时回传最终 HTML 与页面 Cookie、地址；点右上角关闭回传空串 */
  onClose: (html: string, meta?: { cookie?: string; url?: string }) => void;
}

/**
 * 解析 data: 网页。
 *
 * 书源把设置页整页塞进 data:text/html;base64，地址尾部还可能带
 * 一个选项 JSON（如 ,{"js":...}），这里一并剥掉。
 */
function decodeDataPage(url: string): string | null {
  if (!url.trim().startsWith('data:')) {
    return null;
  }

  const comma = url.indexOf(',');

  if (comma < 0) {
    return null;
  }

  const meta = url.slice(5, comma);
  let payload = url.slice(comma + 1);
  const optionIndex = payload.lastIndexOf(',{');

  if (optionIndex >= 0) {
    payload = payload.slice(0, optionIndex);
  }

  if (meta.includes('base64')) {
    try {
      return base64Decode(payload);
    } catch {
      return '';
    }
  }

  try {
    return decodeURIComponent(payload);
  } catch {
    return payload;
  }
}

/**
 * 书源网页弹层。
 *
 * 对应 Legado 的 startBrowser / startBrowserAwait：设置页里的改动写在
 * 页面元素上，脚本需要把最终 HTML 取回去解析，所以这里提供「完成并返回」，
 * 由 WebView 回传 documentElement.outerHTML。
 */
export function SourceWebPage({ page, capture = false, captureHint, onClose }: SourceWebPageProps) {
  const theme = useAppTheme();
  const webRef = useRef<WebViewHandle>(null);
  const settledRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);

  useEffect(() => {
    settledRef.current = false;

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [page]);

  const dataHtml = page ? decodeDataPage(page.url) : null;
  const html = dataHtml ?? (page?.html && page.html.trim() ? page.html : null);
  const source =
    html !== null
      ? {
          html,
          baseUrl: page?.url && !page.url.startsWith('data:') ? page.url : 'about:blank',
        }
      : page
        ? { uri: page.url }
        : null;
  const loading = page !== null && loadedUrl !== page.url;

  const settle = useCallback(
    (resultHtml: string, meta?: { cookie?: string; url?: string }) => {
      if (settledRef.current) {
        return;
      }

      settledRef.current = true;

      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }

      onClose(resultHtml, meta);
    },
    [onClose],
  );

  const finish = useCallback(() => {
    // 只是浏览的页面不需要回传内容，直接关掉
    if (!capture || !webRef.current) {
      settle('');
      return;
    }

    const resultScript = [
      '(function(){try{',
      'var ck=document.cookie;',
      'var payload={type:"rf-source-page",html:document.documentElement.outerHTML,url:location.href};',
      'payload["cookie"]=ck;',
      'window.ReactNativeWebView.postMessage(JSON.stringify(payload));',
      '}catch(e){window.ReactNativeWebView.postMessage(document.documentElement.outerHTML);}})(); true;',
    ].join('');
    webRef.current.injectJavaScript(resultScript);

    // 注入失败时回传页面原始内容：书源解析到的是打开时的默认值，
    // 不会把它误当成"用户清空了设置"。
    timerRef.current = setTimeout(() => settle(html ?? ''), 2500);
  }, [capture, html, settle]);

  return (
    <Modal visible={page !== null} animationType="slide" onRequestClose={finish}>
      <SafeAreaView
        style={[styles.container, { backgroundColor: theme.colors.background }]}
        edges={['top', 'bottom']}
      >
        <View
          style={[
            styles.header,
            {
              borderBottomColor: theme.colors.separator,
              paddingHorizontal: theme.spacing.md,
              paddingVertical: theme.spacing.sm,
            },
          ]}
        >
          <AppText variant="headline" numberOfLines={1} style={styles.title}>
            {page?.title || '书源页面'}
          </AppText>

          <Pressable
            onPress={finish}
            accessibilityRole="button"
            accessibilityLabel="关闭"
            hitSlop={8}
          >
            <X size={20} strokeWidth={2.2} color={theme.colors.secondaryLabel} />
          </Pressable>
        </View>

        {capture ? (
          <AppText
            variant="caption1"
            color="tertiaryLabel"
            style={{ paddingHorizontal: theme.spacing.md, paddingTop: theme.spacing.xs }}
          >
            {captureHint ?? '页面里的修改需要点「完成并返回」才会交给书源'}
          </AppText>
        ) : null}

        <View style={styles.body}>
          {page && source ? (
            <WebView
              ref={webRef}
              source={source}
              originWhitelist={['*']}
              javaScriptEnabled
              domStorageEnabled
              sharedCookiesEnabled
              setSupportMultipleWindows={false}
              onLoadEnd={() => setLoadedUrl(page.url)}
              onMessage={(event) => {
                const raw = event.nativeEvent.data;

                try {
                  const parsed: unknown = JSON.parse(raw);

                  if (
                    parsed &&
                    typeof parsed === 'object' &&
                    (parsed as { type?: unknown }).type === 'rf-source-page'
                  ) {
                    const result = parsed as {
                      html?: unknown;
                      cookie?: unknown;
                      url?: unknown;
                    };

                    settle(typeof result.html === 'string' ? result.html : raw, {
                      cookie: typeof result.cookie === 'string' ? result.cookie : undefined,
                      url: typeof result.url === 'string' ? result.url : undefined,
                    });
                    return;
                  }
                } catch {
                  // 非 JSON 消息按页面 HTML 处理
                }

                settle(raw);
              }}
              style={styles.web}
            />
          ) : null}

          {loading ? (
            <View style={styles.loading} pointerEvents="none">
              <ActivityIndicator color={theme.colors.accent} />
            </View>
          ) : null}
        </View>

        <View style={{ padding: theme.spacing.md }}>
          <AppButton fullWidth label="完成并返回" onPress={finish} />
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    flex: 1,
  },
  body: {
    flex: 1,
  },
  web: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  loading: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
