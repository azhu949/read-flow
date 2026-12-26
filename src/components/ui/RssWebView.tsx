import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { Globe } from 'lucide-react-native';

import { readRssWebSorts, type RssWebPage } from '@/services/rss';
import { runRssPageScript } from '@/services/rssRuntime';
import type { RssSource } from '@/services/rssSources';
import {
  readRssArticlesMessage,
  readRssWebLog,
  rssResourcePolicy,
  rssWebScripts,
  styleRssHtml,
} from '@/services/rssWeb';
import { getErrorMessage } from '@/utils/errors';
import { useAppTheme } from '@/theme';
import { logger } from '@/utils/logger';
import { EmptyState } from './EmptyState';

interface Props {
  source: RssSource;
  page: RssWebPage | { kind: 'article'; url: string; html: string };
  onRead?: () => void;
}

export function RssWebView({ source, page, onRead }: Props) {
  const theme = useAppTheme();
  const router = useRouter();
  const canNavigate = useRef(true);
  useFocusEffect(
    useCallback(() => {
      canNavigate.current = true;
      return () => {
        canNavigate.current = false;
      };
    }, []),
  );
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const sequence = useRef(0);
  const ready = useRef(false);
  const logs = useRef(0);
  const firstRead = useRef(false);
  const policy = useMemo(() => rssResourcePolicy(source), [source]);
  const start = page.kind === 'start';
  // 规则抓取的文章 HTML 只读渲染：不执行页面脚本、不注入桥接，也不共享订阅源 Cookie。
  const articlePage = page.kind === 'article';
  const allowScripts = !articlePage && source.enableJs;
  const shareCookies = !articlePage && source.enabledCookieJar;
  const request = useMemo(() => {
    const input =
      page.kind === 'web'
        ? page.request
        : {
            html: styleRssHtml(
              page.html,
              start ? source.startStyle || source.style : source.style,
              start,
            ),
            baseUrl:
              source.loadWithBaseUrl && /^https?:\/\//i.test(page.url) ? page.url : undefined,
          };
    return {
      ...input,
      readFlowContentRules: policy.encoded,
      readFlowCachePolicy: source.cacheFirst ? 'cacheFirst' : undefined,
    };
  }, [page, policy, source, start]);

  useEffect(
    () => () => {
      sequence.current += 1;
    },
    [],
  );

  const blocked = 'uri' in request && !policy.allows(request.uri);
  if (error || blocked) {
    return (
      <EmptyState
        icon={Globe}
        title={blocked ? '订阅源已拦截此地址' : '网页加载失败'}
        description={blocked ? '请检查订阅源的网页资源过滤规则。' : error}
        actionLabel={blocked ? undefined : '重试'}
        onActionPress={() => {
          ready.current = false;
          setError('');
          setReload((value) => value + 1);
        }}
      />
    );
  }

  return (
    <WebView
      key={reload}
      source={request}
      originWhitelist={['*']}
      javaScriptEnabled={allowScripts}
      {...(allowScripts ? rssWebScripts(source, start) : {})}
      sharedCookiesEnabled={shareCookies}
      incognito={!shareCookies}
      setSupportMultipleWindows={false}
      allowsBackForwardNavigationGestures
      startInLoadingState
      renderLoading={() => (
        <View style={styles.loading}>
          <ActivityIndicator color={theme.colors.accent} />
        </View>
      )}
      onShouldStartLoadWithRequest={({ url, isTopFrame, navigationType }) => {
        if (url === 'about:blank') return true;
        const permitted = /^https?:\/\//i.test(url) && policy.allows(url);
        if (isTopFrame === false) return permitted;
        if (!ready.current && navigationType === 'other') {
          if ('html' in request && url === request.baseUrl) return true;
          return permitted;
        }
        const script = source.shouldOverrideUrlLoading.trim();
        if (!script || navigationType === 'backforward' || navigationType === 'reload')
          return permitted;
        // iOS 补丁等待脚本后再答复原导航，避免把表单 POST 重建为无请求体的 GET。
        const ticket = ++sequence.current;
        return runRssPageScript(source, script, url)
          .catch(() => false)
          .then(
            (result) =>
              ticket === sequence.current &&
              permitted &&
              !/^(?:true|1)$/i.test(String(result).trim()),
          );
      }}
      onLoad={() => {
        ready.current = true;
        if (!firstRead.current) {
          firstRead.current = true;
          onRead?.();
        }
      }}
      onError={(event) => setError(event.nativeEvent.description || '请检查地址和网络连接')}
      onMessage={({ nativeEvent }) => {
        if (!source.enableJs) return;
        const sortUrl = readRssArticlesMessage(nativeEvent.data);
        if (sortUrl !== null && canNavigate.current) {
          try {
            readRssWebSorts(source, sortUrl);
            canNavigate.current = false;
            router.push({
              pathname: '/rss',
              params: { articlesFor: source.id, articleSort: sortUrl },
            });
          } catch (reason) {
            canNavigate.current = true;
            Alert.alert('无法打开文章列表', getErrorMessage(reason));
          }
          return;
        }
        if (!source.showWebLog || logs.current >= 80) return;
        const line = readRssWebLog(nativeEvent.data);
        if (line) {
          logs.current += 1;
          logger.info('[RSS]', source.sourceName, line);
        }
      }}
      style={{ backgroundColor: theme.colors.background }}
      containerStyle={{ backgroundColor: theme.colors.background }}
    />
  );
}

const styles = StyleSheet.create({
  loading: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
});
