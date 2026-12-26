import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, Globe, Rss, Star, StarOff } from 'lucide-react-native';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

import { AppText } from '@/components/ui/AppText';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { RssWebView } from '@/components/ui/RssWebView';
import { ChapterVideoPlayer } from '@/features/reader/components/ChapterVideoPlayer';
import { rssBrowserUrl } from '@/features/reader/utils/videoSource';
import { resolveRssChapterBody, resolveRssVideo, type RssWebPage } from '@/services/rss';
import { prepareRssWebRequest } from '@/services/rssRuntime';
import {
  backfillRssFavoriteBody,
  loadRssFavorites,
  markRssArticleRead,
  toggleRssFavorite,
  type RssFavoriteArticle,
} from '@/services/rssFavorites';
import { loadRssSources, type RssSource } from '@/services/rssSources';
import { useReaderSettingsStore } from '@/stores/readerSettingsStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * RSS 文章阅读页。
 *
 * 正文优先使用收藏快照，其次按订阅源规则抓取文章页；
 * 内容按段落排版在 WebView 里滚动显示，字号与行距跟随阅读设置。
 */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface ArticleHtmlInput {
  title: string;
  meta: string;
  body: string;
  background: string;
  text: string;
  muted: string;
  fontSize: number;
  lineHeight: number;
}

function buildArticleHtml(input: ArticleHtmlInput): string {
  const paragraphs = input.body
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const heading = input.title.trim();
  const headingSize = Math.round(input.fontSize * 1.3);
  const metaSize = Math.round(input.fontSize * 0.72);

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no"><style>
html, body { margin: 0; padding: 0; background: ${input.background}; color: ${input.text}; }
body {
  padding: 18px 20px 48px;
  font-size: ${input.fontSize}px;
  line-height: ${input.lineHeight}px;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
  word-break: break-word;
}
h1 { font-size: ${headingSize}px; line-height: 1.4; font-weight: 600; margin: 0 0 10px; }
.meta { font-size: ${metaSize}px; color: ${input.muted}; margin-bottom: 18px; }
p { margin: 0 0 0.85em; text-indent: 2em; white-space: pre-wrap; }
</style></head><body>${heading ? `<h1>${escapeHtml(heading)}</h1>` : ''}${
    input.meta ? `<div class="meta">${escapeHtml(input.meta)}</div>` : ''
  }${paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')}</body></html>`;
}

export default function RssArticleScreen() {
  const params = useLocalSearchParams<{
    sourceId?: string;
    link?: string;
    title?: string;
    pubDate?: string;
  }>();

  const sourceId = typeof params.sourceId === 'string' ? params.sourceId : '';
  const link = typeof params.link === 'string' ? params.link : '';
  const title = typeof params.title === 'string' ? params.title : '';
  const pubDate = typeof params.pubDate === 'string' ? params.pubDate : '';

  return (
    <ArticleContent
      key={JSON.stringify([sourceId, link])}
      {...{ sourceId, link, title, pubDate }}
    />
  );
}

function ArticleContent({
  sourceId,
  link,
  title,
  pubDate,
}: {
  sourceId: string;
  link: string;
  title: string;
  pubDate: string;
}) {
  const theme = useAppTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const fontSize = useReaderSettingsStore((state) => state.fontSize);
  const lineHeight = useReaderSettingsStore((state) => state.lineHeight);

  const [body, setBody] = useState('');
  const [source, setSource] = useState<RssSource | null>(null);
  const [webPage, setWebPage] = useState<RssWebPage | null>(null);
  const [ruleHtml, setRuleHtml] = useState('');
  const [video, setVideo] = useState<Awaited<ReturnType<typeof resolveRssVideo>> | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [sourceName, setSourceName] = useState('');
  const [favorite, setFavorite] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** 正文只是 feed 摘要：可显示，但不写入收藏正文快照 */
  const [summaryOnly, setSummaryOnly] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!link) {
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;

    const run = async () => {
      let snapshot: RssFavoriteArticle | undefined;

      // 收藏读取失败只影响收藏状态，不能连带阻止正文阅读
      try {
        const favorites = await loadRssFavorites();
        snapshot = favorites.find((item) => item.link === link);
      } catch (unknownError) {
        if (!signal.aborted) {
          Alert.alert('收藏数据读取失败', getErrorMessage(unknownError));
        }
      }

      if (signal.aborted) {
        return;
      }

      // 收藏状态与已知来源名先落地：后面源数据读取失败也不该显示成「未收藏」
      setFavorite(snapshot !== undefined);
      setSourceName(snapshot?.sourceName ?? '');

      try {
        // 离线收藏仍可在源已删除或无法读取时打开。未知配置时不写阅读记录。
        const sources = await loadRssSources().catch((err) => {
          if (snapshot?.body) return [];
          throw err;
        });
        if (signal.aborted) return;
        const current = sources.find((item) => item.id === sourceId) ?? null;
        setSource(current);
        setWebPage(null);
        setRuleHtml('');
        setSourceName(snapshot?.sourceName || current?.sourceName || '');

        const meta = {
          title: snapshot?.title || title || undefined,
          pubDate: snapshot?.pubDate || pubDate || null,
          summary: snapshot?.summary ?? null,
          image: snapshot?.image ?? null,
        };
        // 收藏的文字快照可能只是视频说明。重新解析媒体，不把临时地址和请求头写入收藏。
        if (current?.type === 2) {
          const result = await resolveRssVideo(current, link, meta, signal, reloadKey > 0);
          if (signal.aborted) return;
          setVideo(result);
          setLoading(false);
          return;
        }
        setVideo(null);

        if (snapshot?.body) {
          setBody(snapshot.body);
          setSummaryOnly(false);
          setLoading(false);
          return;
        }
        if (!current) throw new Error('订阅源不存在或已被删除，无法抓取正文');
        if (current.singleUrl || (current.ruleArticles && !current.ruleContent)) {
          const request = await prepareRssWebRequest(current, link, signal);
          if (!signal.aborted) {
            setWebPage({ kind: 'web', request });
            setLoading(false);
          }
          return;
        }

        const result = await resolveRssChapterBody(current, link, meta, { signal });

        if (signal.aborted) {
          return;
        }

        if (!result.text && !result.html) {
          if (current.ruleContent) throw new Error('没有抓到正文，可以点右上角用浏览器打开原文');
          const request = await prepareRssWebRequest(current, link, signal);
          if (!signal.aborted) {
            setWebPage({ kind: 'web', request });
            setLoading(false);
          }
          return;
        }
        if (result.html && /<[a-z][\s\S]*?>/i.test(result.html) && result.kind === 'rule') {
          setRuleHtml(result.html);
        }
        setBody(result.text);
        setSummaryOnly(result.kind === 'summary');
        setLoading(false);

        // 摘要不是正文，不能写进收藏快照，否则之后即使有全文也看不到
        if (result.kind !== 'summary' && result.text) {
          void backfillRssFavoriteBody(link, result.text);
        }
      } catch (unknownError) {
        if (!signal.aborted) {
          setError(getErrorMessage(unknownError));
          setLoading(false);
        }
      }
    };

    void run();

    return () => controller.abort();
  }, [link, pubDate, reloadKey, sourceId, title]);

  const html = useMemo(
    () =>
      buildArticleHtml({
        title,
        meta: [sourceName, pubDate].filter((item) => item.length > 0).join(' · '),
        body,
        background: theme.colors.background,
        text: theme.colors.label,
        muted: theme.colors.secondaryLabel,
        fontSize,
        lineHeight: Math.round(fontSize * lineHeight),
      }),
    [body, fontSize, lineHeight, pubDate, sourceName, theme.colors, title],
  );

  const reload = () => {
    setFullscreen(false);
    setLoading(true);
    setError(null);
    setReloadKey((current) => current + 1);
  };

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/rss');
  };

  const handleToggleFavorite = async () => {
    try {
      const next = await toggleRssFavorite(
        {
          link,
          title: title || link,
          sourceId,
          sourceName,
          pubDate: pubDate || null,
          summary: null,
          body: summaryOnly ? null : body || null,
          image: null,
        },
        !favorite,
      );

      setFavorite(next);
    } catch (unknownError) {
      Alert.alert('收藏失败', getErrorMessage(unknownError));
    }
  };

  const openExternalUrl = (target: string) => {
    const url = rssBrowserUrl(target);
    if (!url) {
      Alert.alert('无法打开原文', '链接格式不支持，仅支持 http 或 https 地址。');
      return;
    }

    void WebBrowser.openBrowserAsync(url).catch((err) =>
      Alert.alert('无法打开原文', getErrorMessage(err)),
    );
  };

  const openOriginal = () => {
    openExternalUrl(link);
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View
        style={[
          styles.header,
          fullscreen && { display: 'none' },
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
            {title || '文章'}
          </AppText>

          {sourceName || pubDate ? (
            <AppText variant="caption1" color="secondaryLabel" numberOfLines={1}>
              {[sourceName, pubDate].filter((item) => item.length > 0).join(' · ')}
            </AppText>
          ) : null}
        </View>

        <View style={styles.headerActions}>
          <IconButton
            icon={favorite ? StarOff : Star}
            label={favorite ? '取消收藏' : '收藏文章'}
            onPress={() => {
              void handleToggleFavorite();
            }}
          />
          <IconButton icon={Globe} label="用浏览器打开原文" onPress={openOriginal} />
        </View>
      </View>

      {!link ? (
        <EmptyState icon={Rss} title="缺少文章地址" description="请从订阅列表重新打开这篇文章" />
      ) : loading ? (
        <View style={styles.centered}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText
            variant="footnote"
            color="secondaryLabel"
            style={{ marginTop: theme.spacing.sm }}
          >
            {source?.type === 2 ? '正在获取视频' : '正在获取正文'}
          </AppText>
        </View>
      ) : error ? (
        <EmptyState
          icon={Rss}
          title={source?.type === 2 ? '视频加载失败' : '正文加载失败'}
          description={error}
          actionLabel="重试"
          onActionPress={reload}
        />
      ) : video ? (
        <ChapterVideoPlayer
          key={reloadKey}
          title={title || '视频'}
          content={video.content}
          fallbackUrl={rssBrowserUrl(link)}
          headers={video.headers}
          accent={theme.colors.accent}
          onRetry={reload}
          onFullscreenChange={setFullscreen}
          onPlayStart={() => {
            if (source?.enableReadRecord) void markRssArticleRead(link);
          }}
          onOpenExternal={openExternalUrl}
        />
      ) : (
        <>
          {summaryOnly ? (
            <View
              style={[
                styles.summaryNotice,
                {
                  backgroundColor: theme.colors.surface,
                  borderBottomColor: theme.colors.separator,
                },
              ]}
            >
              <AppText variant="caption1" color="secondaryLabel">
                当前只抓到订阅源摘要，完整正文可点右上角用浏览器打开原文。
              </AppText>
            </View>
          ) : null}

          {source ? (
            <RssWebView
              key={link + reloadKey}
              source={source}
              page={webPage ?? { kind: 'article', url: link, html: ruleHtml || html }}
              onRead={() => {
                if (source.enableReadRecord) void markRssArticleRead(link);
              }}
            />
          ) : (
            <WebView source={{ html }} javaScriptEnabled={false} />
          )}
        </>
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
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  summaryNotice: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
