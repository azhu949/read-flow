import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { StyleSheet, View } from 'react-native';
import RawWebView from 'react-native-webview';

import {
  setSourceWebViewExecutor,
  type SourceWebViewRequest,
  type SourceWebViewResult,
} from '@/engine/network/webView';
import { AppError } from '@/utils/errors';

interface WebViewHandle {
  injectJavaScript: (script: string) => void;
}

interface WebViewProps {
  ref?: { current: WebViewHandle | null };
  source: { uri?: string; html?: string; baseUrl?: string; headers?: Record<string, string> };
  originWhitelist?: string[];
  javaScriptEnabled?: boolean;
  domStorageEnabled?: boolean;
  sharedCookiesEnabled?: boolean;
  setSupportMultipleWindows?: boolean;
  onLoadEnd?: () => void;
  onError?: () => void;
  onMessage?: (event: { nativeEvent: { data: string } }) => void;
  onShouldStartLoadWithRequest?: (event: { url: string }) => boolean;
  style?: object;
}

/**
 * react-native-webview 在 React 19 下的 props 声明会收窄成 never，
 * 这里按实际用到的能力收窄成本地接口，与 SourceWebPage 的处理保持一致。
 */
const WebView = RawWebView as unknown as ComponentType<WebViewProps>;

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_SETTLE_MS = 750;
const RESULT_TYPE = 'rf-webview-result';
const RESOURCES_TYPE = 'rf-webview-resources';
const ERROR_TYPE = 'rf-webview-error';

interface WebViewJob {
  id: number;
  request: SourceWebViewRequest;
  resolve: (result: SourceWebViewResult) => void;
  reject: (error: Error) => void;
  done: boolean;
  cleanup?: () => void;
}

/** 在页面里执行 JS 表达式并把结果连同 cookie、地址一起回传 */
function buildResultScript(code: string, request: SourceWebViewRequest): string {
  const prelude: string[] = [];

  if (request.result !== undefined) {
    prelude.push(`window.result=${request.result};`);
  }

  if (request.isRule) {
    const sourceStub = request.sourceUrl
      ? `{getKey:function(){return ${JSON.stringify(request.sourceUrl)};}}`
      : '{}';
    prelude.push(
      `try{var cache=window.cache||{},source=window.source||${sourceStub},java=window.java||{};}catch(e){}`,
    );
  }

  const scriptBody = prelude.length > 0 ? `${prelude.join('')}\n${code}` : code;

  return (
    '(function(){try{' +
    `var __v=eval(${JSON.stringify(scriptBody)});` +
    "var __t=__v==null?'':(typeof __v==='string'?__v:String(__v));" +
    'var __p={type:"' +
    RESULT_TYPE +
    '",value:__t,url:location.href};' +
    // 纯 HTML 位图页面可能没有可读 Cookie 的源，仍需返回画布执行结果。
    'try{__p["cookie"]=document.cookie;}catch(_){}' +
    'window.ReactNativeWebView.postMessage(JSON.stringify(__p));' +
    '}catch(e){window.ReactNativeWebView.postMessage(JSON.stringify({type:"' +
    ERROR_TYPE +
    '",message:String(e)}));}})(); true;'
  );
}

/** 收集页面已加载的资源地址与当前地址，用于 webViewGetSource / webViewGetOverrideUrl */
function buildResourceScript(): string {
  return (
    '(function(){try{' +
    'var __list=[];' +
    "try{var __entries=performance.getEntriesByType('resource');" +
    'for(var i=0;i<__entries.length;i++){__list.push(__entries[i].name);}}catch(e){}' +
    'var __p={type:"' +
    RESOURCES_TYPE +
    '",resources:__list,url:location.href};' +
    '__p["cookie"]=document.cookie;' +
    'window.ReactNativeWebView.postMessage(JSON.stringify(__p));' +
    '}catch(e){window.ReactNativeWebView.postMessage(JSON.stringify({type:"' +
    ERROR_TYPE +
    '",message:String(e)}));}})(); true;'
  );
}

/** 全串匹配，对齐 Android String.matches 的语义 */
function matchesFull(pattern: string, value: string): boolean {
  if (!pattern) {
    return false;
  }

  try {
    return new RegExp(`^(?:${pattern})$`).test(value);
  } catch {
    return value.includes(pattern);
  }
}

/**
 * 后台隐藏 WebView 宿主。
 *
 * 挂在根布局，负责执行 java.webView / java.webViewGetSource /
 * java.webViewGetOverrideUrl 以及规则 URL 选项 webView 的页面渲染。
 * 请求按顺序排队执行，结果通过引擎层的执行器协议回传。
 */
export function SourceWebViewHost() {
  const webRef = useRef<WebViewHandle | null>(null);
  const [session, setSession] = useState<{ id: number; source: WebViewProps['source'] } | null>(
    null,
  );
  const jobRef = useRef<WebViewJob | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navUrlsRef = useRef<string[]>([]);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  const cleanupTimers = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  const settleJob = useCallback(
    (result: SourceWebViewResult, error?: string, cancelled = false) => {
      const job = jobRef.current;

      if (!job || job.done) {
        return;
      }

      job.done = true;
      jobRef.current = null;
      job.cleanup?.();
      cleanupTimers();
      setSession(null);

      if (cancelled) {
        job.reject(new AppError('CANCELLED', '已停止测试'));
        return;
      }

      if (error) {
        job.reject(new Error(error));
        return;
      }

      job.resolve(result);
    },
    [cleanupTimers],
  );

  const execute = useCallback(
    (request: SourceWebViewRequest) =>
      new Promise<SourceWebViewResult>((resolve, reject) => {
        if (request.signal?.aborted) {
          reject(new AppError('CANCELLED', '已停止测试'));
          return;
        }

        seqRef.current += 1;
        const id = seqRef.current;
        const job: WebViewJob = { id, request, resolve, reject, done: false };

        jobRef.current = job;
        navUrlsRef.current = request.url ? [request.url] : [];

        const signal = request.signal;

        if (signal) {
          const onAbort = () => {
            settleJob({ url: request.url ?? '', body: '' }, undefined, true);
          };

          signal.addEventListener('abort', onAbort, { once: true });
          job.cleanup = () => signal.removeEventListener('abort', onAbort);

          if (signal.aborted) {
            onAbort();
            return;
          }
        }

        const timeoutMs = Math.min(
          Math.max(request.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1000),
          MAX_TIMEOUT_MS,
        );

        timerRef.current = setTimeout(() => {
          settleJob({ url: request.url ?? '', body: '' }, 'WebView 加载超时');
        }, timeoutMs);

        const source: WebViewProps['source'] =
          request.html && request.html.trim()
            ? { html: request.html, baseUrl: request.url || 'about:blank' }
            : { uri: request.url ?? 'about:blank', headers: request.headers };

        setSession({ id, source });
      }),
    [settleJob],
  );

  const enqueueJob = useCallback(
    (request: SourceWebViewRequest) => {
      const task = queueRef.current.then(() => {
        if (!mountedRef.current) {
          return Promise.reject(new Error('WebView 宿主已卸载'));
        }

        if (request.signal?.aborted) {
          return Promise.reject(new AppError('CANCELLED', '已停止测试'));
        }

        return execute(request);
      });
      queueRef.current = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
    [execute],
  );

  useEffect(() => {
    mountedRef.current = true;
    setSourceWebViewExecutor(enqueueJob);

    return () => {
      mountedRef.current = false;
      setSourceWebViewExecutor(null);
      cleanupTimers();

      const job = jobRef.current;

      if (job && !job.done) {
        job.done = true;
        job.cleanup?.();
        jobRef.current = null;
        job.reject(new Error('WebView 宿主已卸载'));
      }
    };
  }, [cleanupTimers, enqueueJob]);

  const handleLoaded = useCallback(() => {
    const job = jobRef.current;

    if (!job || job.done) {
      return;
    }

    const delay = job.request.delayMs ?? 0;
    const settleDelay = delay > 0 ? delay : DEFAULT_SETTLE_MS;

    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
    }

    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      const active = jobRef.current;

      if (!active || active.done || !webRef.current) {
        return;
      }

      if (active.request.sourceRegex || active.request.overrideUrlRegex) {
        webRef.current.injectJavaScript(buildResourceScript());
        return;
      }

      const code =
        active.request.js && active.request.js.trim()
          ? active.request.js
          : 'document.documentElement.outerHTML';

      webRef.current.injectJavaScript(buildResultScript(code, active.request));
    }, settleDelay);
  }, []);

  const handleMessage = useCallback(
    (event: { nativeEvent: { data: string } }) => {
      const job = jobRef.current;

      if (!job || job.done) {
        return;
      }

      let payload: unknown;

      try {
        payload = JSON.parse(event.nativeEvent.data);
      } catch {
        return;
      }

      if (!payload || typeof payload !== 'object') {
        return;
      }

      const data = payload as {
        type?: unknown;
        value?: unknown;
        resources?: unknown;
        message?: unknown;
        url?: unknown;
        cookie?: unknown;
      };
      const url = typeof data.url === 'string' ? data.url : (job.request.url ?? '');
      const cookie = typeof data.cookie === 'string' ? data.cookie : undefined;

      if (data.type === ERROR_TYPE) {
        settleJob(
          { url, body: '', cookie },
          typeof data.message === 'string' ? data.message : 'WebView 脚本执行失败',
        );
        return;
      }

      if (data.type === RESULT_TYPE) {
        settleJob({ url, body: typeof data.value === 'string' ? data.value : '', cookie });
        return;
      }

      if (data.type === RESOURCES_TYPE) {
        if (job.request.sourceRegex) {
          const list = Array.isArray(data.resources)
            ? data.resources.map((item) => String(item))
            : [];
          const matched =
            list.find((item) => matchesFull(job.request.sourceRegex ?? '', item)) ?? '';
          settleJob({ url, body: matched, cookie });
          return;
        }

        if (job.request.overrideUrlRegex) {
          const urls = [...navUrlsRef.current, url];
          const matched =
            urls.find((item) => matchesFull(job.request.overrideUrlRegex ?? '', item)) ?? '';
          settleJob({ url, body: matched, cookie });
          return;
        }

        settleJob({ url, body: '', cookie });
      }
    },
    [settleJob],
  );

  const handleShouldStart = useCallback((event: { url: string }) => {
    if (event.url) {
      navUrlsRef.current = [...navUrlsRef.current, event.url];
    }

    return true;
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
          onLoadEnd={handleLoaded}
          onError={() =>
            settleJob({ url: jobRef.current?.request.url ?? '', body: '' }, 'WebView 加载失败')
          }
          onMessage={handleMessage}
          onShouldStartLoadWithRequest={handleShouldStart}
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
