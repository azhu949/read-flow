import { useEffect, useRef, useState, type ComponentType } from 'react';
import { StyleSheet, View } from 'react-native';
import RawWebView from 'react-native-webview';

import { setSourceWebViewExecutor } from '@/engine/network/webView';
import { createSourceWebViewQueue, type SourceWebViewSession } from '@/engine/network/webViewQueue';

interface WebViewHandle {
  injectJavaScript: (script: string) => void;
}

interface WebViewProps {
  ref?: { current: WebViewHandle | null };
  source: SourceWebViewSession['source'];
  injectedJavaScriptBeforeContentLoaded?: string;
  originWhitelist?: string[];
  javaScriptEnabled?: boolean;
  domStorageEnabled?: boolean;
  sharedCookiesEnabled?: boolean;
  setSupportMultipleWindows?: boolean;
  onLoad?: () => void;
  onContentProcessDidTerminate?: () => void;
  onError?: () => void;
  onMessage?: (event: { nativeEvent: { data: string } }) => void;
  onShouldStartLoadWithRequest?: (event: { url: string; isTopFrame?: boolean }) => boolean;
  style?: object;
}

/**
 * react-native-webview 在 React 19 下的 props 声明会收窄成 never，
 * 这里按实际用到的能力收窄成本地接口，与 SourceWebPage 的处理保持一致。
 */
const WebView = RawWebView as unknown as ComponentType<WebViewProps>;

/** 挂在根布局，依次执行书源的后台页面请求。 */
export function SourceWebViewHost() {
  const webRef = useRef<WebViewHandle | null>(null);
  const [session, setSession] = useState<SourceWebViewSession | null>(null);

  useEffect(() => {
    const queue = createSourceWebViewQueue(setSession);
    setSourceWebViewExecutor(queue.execute);
    return () => {
      setSourceWebViewExecutor(null);
      queue.dispose();
    };
  }, []);

  return (
    <View style={styles.host} pointerEvents="none">
      {session ? (
        <WebView
          key={session.id}
          ref={webRef}
          source={session.source}
          originWhitelist={['*']}
          javaScriptEnabled
          domStorageEnabled
          sharedCookiesEnabled
          setSupportMultipleWindows={false}
          injectedJavaScriptBeforeContentLoaded={session.startScript}
          onLoad={() => session.loaded((script) => webRef.current?.injectJavaScript(script))}
          onError={session.failed}
          onContentProcessDidTerminate={session.failed}
          onMessage={({ nativeEvent }) => session.message(nativeEvent.data)}
          onShouldStartLoadWithRequest={({ url, isTopFrame }) =>
            session.shouldStart(url, isTopFrame)
          }
          style={styles.web}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 1,
    height: 1,
    opacity: 0,
  },
  web: {
    width: 1,
    height: 1,
    backgroundColor: 'transparent',
  },
});
