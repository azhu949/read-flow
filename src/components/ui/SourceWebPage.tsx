import { X } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState, type ComponentType, type Ref } from 'react';
import {
  ActivityIndicator,
  Modal,
  PixelRatio,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type GestureResponderEvent,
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
  injectedJavaScriptBeforeContentLoaded?: string;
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
  /** 让队列中连续两次打开相同地址的请求也各自挂载新页面。 */
  requestId?: number;
  /** data:text/html 伪地址，或真实的 http(s) 地址 */
  url: string;
  title: string;
  /** startBrowser / startBrowserAwait 传入的初始 HTML，优先于地址加载 */
  html?: string;
  /** showBrowser 页面初始化时执行的脚本 */
  preloadJs?: string;
  notice?: string;
  /** showBrowser 的底部网页配置 JSON */
  config?: string;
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

interface BrowserPageConfig {
  widthPercentage?: number;
  heightPercentage?: number;
  dialogHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
  shouldDimBackground?: boolean;
  backgroundDimAmount?: number;
  expandedCornersRadius?: number;
  dismissOnTouchOutside?: boolean;
  isDraggable?: boolean;
  isHideable?: boolean;
}

function parseBrowserPageConfig(value: string | undefined): BrowserPageConfig {
  if (!value?.trim()) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(value);

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }

    const source = parsed as Record<string, unknown>;
    const config: BrowserPageConfig = {};
    const numberKeys = [
      'widthPercentage',
      'heightPercentage',
      'dialogHeight',
      'maxWidth',
      'maxHeight',
      'backgroundDimAmount',
      'expandedCornersRadius',
    ] as const;

    for (const key of numberKeys) {
      const raw = source[key];
      if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) {
        continue;
      }
      const number = Number(raw);

      if (
        Number.isFinite(number) &&
        (number > 0 || (key === 'backgroundDimAmount' && number === 0))
      ) {
        config[key] = number;
      }
    }

    for (const key of [
      'shouldDimBackground',
      'dismissOnTouchOutside',
      'isDraggable',
      'isHideable',
    ] as const) {
      if (typeof source[key] === 'boolean') config[key] = source[key];
    }

    return config;
  } catch {
    return {};
  }
}

/** Android 配置使用 0..1 比例，同时兼容旧书源的百分数写法。 */
function percentage(value?: number): `${number}%` | undefined {
  if (!value || value > 100) {
    return undefined;
  }
  return `${value <= 1 ? value * 100 : value}%`;
}

function pixels(value?: number): number | undefined {
  return value === undefined ? undefined : value / PixelRatio.get();
}

function buildPreloadScript(
  preloadJs: string | undefined,
  pageId: number,
  capture: boolean,
): string | undefined {
  if (!preloadJs?.trim()) {
    return undefined;
  }

  // showBrowser 的预载有时直接引用 java。网页只获得本弹层内的提示和关闭能力，
  // 不导出书源运行时、登录态、HTTP、脚本执行或任意路由。等待结果的页面不启用。
  const bridge = capture
    ? ''
    : `
    function send(type, text) {
      window.ReactNativeWebView.postMessage(JSON.stringify({type:type, id:${pageId}, text:text}));
    }
    function toast(value) { send('rf-source-notice', String(value == null ? '' : value).slice(0, 512)); }
    window.java = {toast:toast, longToast:toast};
    window.close = function () { send('rf-source-close'); };
  `;
  return `(function(){${bridge}})(); (function(){${preloadJs}\n})(); true;`;
}

function PageNotice({ text }: { text: string }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), 3200);
    return () => clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <View style={styles.notice} pointerEvents="none">
      <AppText
        variant="footnote"
        numberOfLines={3}
        style={styles.noticeText}
        accessibilityLiveRegion="polite"
      >
        {text}
      </AppText>
    </View>
  );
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
  const captureIdRef = useRef(0);
  const activePageRef = useRef(page);
  const dragStart = useRef(0);
  const [drag, setDrag] = useState<{ page: SourceWebPageRequest; offset: number } | null>(null);
  const [notice, setNotice] = useState<{
    page: SourceWebPageRequest;
    text: string;
    sequence: number;
  } | null>(null);
  const [loadedPage, setLoadedPage] = useState<SourceWebPageRequest | null>(null);

  useEffect(() => {
    activePageRef.current = page;
    settledRef.current = false;

    return () => {
      activePageRef.current = null;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [page]);

  const dataHtml = page ? decodeDataPage(page.url) : null;
  const pageConfig = parseBrowserPageConfig(page?.config);
  const pageId = page?.requestId ?? 0;
  const preloadScript = buildPreloadScript(page?.preloadJs, pageId, capture);
  const currentNotice = notice && notice.page === page ? notice : null;
  const noticeText = currentNotice?.text ?? page?.notice;
  const width = percentage(pageConfig.widthPercentage) ?? '100%';
  const height =
    percentage(pageConfig.heightPercentage) ?? pixels(pageConfig.dialogHeight) ?? '100%';
  const dimAmount =
    pageConfig.shouldDimBackground === false
      ? 0
      : Math.min(1, pageConfig.backgroundDimAmount ?? 0.45);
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
  const loading = page !== null && loadedPage !== page;

  const settle = useCallback(
    (resultHtml: string, meta?: { cookie?: string; url?: string }) => {
      if (settledRef.current || activePageRef.current !== page) {
        return;
      }

      settledRef.current = true;

      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }

      onClose(resultHtml, meta);
    },
    [onClose, page],
  );

  // 手势只属于标题栏，不与网页滚动或关闭按钮争用。
  const dragHandlers =
    page && pageConfig.isDraggable && pageConfig.isHideable !== false
      ? {
          onTouchStart: (event: GestureResponderEvent) => {
            dragStart.current = event.nativeEvent.pageY;
          },
          onMoveShouldSetResponder: (event: GestureResponderEvent) =>
            event.nativeEvent.pageY - dragStart.current > 8,
          onResponderMove: (event: GestureResponderEvent) => {
            setDrag({ page, offset: Math.max(0, event.nativeEvent.pageY - dragStart.current) });
          },
          onResponderTerminate: () => setDrag(null),
          onResponderRelease: (event: GestureResponderEvent) => {
            setDrag(null);
            if (event.nativeEvent.pageY - dragStart.current >= 72) settle('');
          },
        }
      : undefined;

  const finish = useCallback(() => {
    // 只是浏览的页面不需要回传内容，直接关掉
    if (!capture || !webRef.current) {
      settle('');
      return;
    }

    if (settledRef.current || timerRef.current !== null) return;
    const captureId = ++captureIdRef.current;
    const resultScript = [
      '(function(){',
      `var payload={type:"rf-source-page",id:${captureId},html:document.documentElement.outerHTML,url:location.href};`,
      'try{payload.cookie=document.cookie;}catch(_){}',
      'window.ReactNativeWebView.postMessage(JSON.stringify(payload));',
      '})(); true;',
    ].join('');
    // 注入未响应时保留页面初始内容，避免把默认值误当成用户清空。
    timerRef.current = setTimeout(() => settle(html ?? ''), 2500);
    webRef.current.injectJavaScript(resultScript);
  }, [capture, html, settle]);

  return (
    <Modal
      visible={page !== null}
      animationType="slide"
      onRequestClose={() => settle('')}
      transparent
    >
      <View style={[styles.modalRoot, { backgroundColor: `rgba(0, 0, 0, ${dimAmount})` }]}>
        {pageConfig.dismissOnTouchOutside ? (
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => settle('')}
            accessibilityRole="button"
            accessibilityLabel="关闭书源页面"
          />
        ) : null}
        <SafeAreaView
          style={[
            styles.container,
            {
              backgroundColor: theme.colors.background,
              width,
              height,
              maxWidth: pixels(pageConfig.maxWidth) ?? '100%',
              maxHeight: pixels(pageConfig.maxHeight) ?? '100%',
              borderTopLeftRadius: pageConfig.expandedCornersRadius,
              borderTopRightRadius: pageConfig.expandedCornersRadius,
              transform: drag && drag.page === page ? [{ translateY: drag.offset }] : undefined,
            },
          ]}
          edges={['top', 'bottom']}
        >
          <View
            {...dragHandlers}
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
              onPress={() => settle('')}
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
                key={page.requestId ?? page.url}
                ref={webRef}
                source={source}
                originWhitelist={['*']}
                javaScriptEnabled
                injectedJavaScriptBeforeContentLoaded={preloadScript}
                domStorageEnabled
                sharedCookiesEnabled
                setSupportMultipleWindows={false}
                onLoadEnd={() => {
                  if (activePageRef.current === page) setLoadedPage(page);
                }}
                onMessage={(event) => {
                  if (activePageRef.current !== page || settledRef.current) return;
                  if (
                    capture
                      ? timerRef.current === null
                      : !preloadScript || event.nativeEvent.data.length > 4096
                  )
                    return;
                  let result: Record<string, unknown>;
                  try {
                    result = JSON.parse(event.nativeEvent.data);
                  } catch {
                    return;
                  }
                  if (!capture) {
                    if (result?.id !== pageId) return;
                    if (result.type === 'rf-source-close') settle('');
                    if (result.type === 'rf-source-notice' && typeof result.text === 'string') {
                      const text = result.text.trim().slice(0, 512);
                      if (text)
                        setNotice((previous) => ({
                          page,
                          text,
                          sequence: (previous?.sequence ?? 0) + 1,
                        }));
                    }
                    return;
                  }
                  if (
                    result?.type !== 'rf-source-page' ||
                    result.id !== captureIdRef.current ||
                    typeof result.html !== 'string'
                  )
                    return;
                  settle(result.html, {
                    cookie: typeof result.cookie === 'string' ? result.cookie : undefined,
                    url: typeof result.url === 'string' ? result.url : undefined,
                  });
                }}
                style={styles.web}
              />
            ) : null}

            {loading ? (
              <View style={styles.loading} pointerEvents="none">
                <ActivityIndicator color={theme.colors.accent} />
              </View>
            ) : null}
            {noticeText ? (
              <PageNotice
                key={`${pageId}:${currentNotice?.sequence ?? 0}:${noticeText}`}
                text={noticeText}
              />
            ) : null}
          </View>

          <View style={{ padding: theme.spacing.md }}>
            <AppButton fullWidth label={capture ? '完成并返回' : '关闭'} onPress={finish} />
          </View>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  container: {
    overflow: 'hidden',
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
  notice: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: 12,
    maxWidth: '90%',
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.82)',
  },
  noticeText: { color: '#fff', textAlign: 'center' },
});
