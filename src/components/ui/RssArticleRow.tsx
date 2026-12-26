import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { truncateRssSummary, type RssArticle } from '@/services/rss';
import { decodeRssCover } from '@/services/rssRuntime';
import type { RssSource } from '@/services/rssSources';
import { useAppTheme } from '@/theme';
import { AppText } from './AppText';

function Cover({ source, url }: { source: RssSource; url: string }) {
  const [uri, setUri] = useState(source.coverDecodeJs ? '' : url);
  const [ratio, setRatio] = useState(0.75);
  useEffect(() => {
    if (!source.coverDecodeJs) return;
    const controller = new AbortController();
    void decodeRssCover(source, url, controller.signal)
      .catch(() => url)
      .then((decoded) => {
        if (!controller.signal.aborted) setUri(decoded || url);
      });
    return () => controller.abort();
  }, [source, url]);
  const layout = source.articleStyle;
  return (
    <Image
      source={uri || null}
      contentFit="cover"
      onLoad={({ source: image }) => {
        if (layout === 3 && image.width && image.height) {
          setRatio(Math.min(2, Math.max(0.4, image.width / image.height)));
        }
      }}
      style={[
        styles.image,
        layout === 0
          ? styles.thumbnail
          : {
              width: '100%',
              aspectRatio: layout === 1 ? 1.65 : layout === 3 ? ratio : 0.68,
            },
      ]}
    />
  );
}

/** 瀑布布局分小批排两列，保留 FlatList 的虚拟化，避免整页图片同时解码。 */
export function rssArticleRows(articles: RssArticle[], layout: number) {
  const size = layout === 3 ? 10 : layout === 2 ? 2 : layout === 4 ? 3 : 1;
  const rows: RssArticle[][] = [];
  for (let i = 0; i < articles.length; i += size) rows.push(articles.slice(i, i + size));
  return rows;
}

export function RssArticleRow({
  items,
  source,
  readLinks,
  onOpen,
}: {
  items: RssArticle[];
  source: RssSource;
  readLinks: Set<string>;
  onOpen: (item: RssArticle) => void;
}) {
  const theme = useAppTheme();
  const layout = source.articleStyle;
  const columns = layout === 4 ? 3 : layout >= 2 ? 2 : 1;
  const renderItem = (item: RssArticle) => {
    const read = source.enableReadRecord && readLinks.has(item.link);
    const summary = layout === 0 ? truncateRssSummary(item.summary, 120) : '';
    const cover =
      item.image && /^(?:https?:\/\/|data:image\/)/i.test(item.image) ? (
        <Cover key={item.image} source={source} url={item.image} />
      ) : null;
    return (
      <Pressable
        key={item.link}
        onPress={() => onOpen(item)}
        accessibilityRole="button"
        accessibilityLabel={(read ? '已读，' : '') + item.title}
        style={({ pressed }) => [
          styles.cell,
          layout === 0 && styles.list,
          {
            borderBottomColor: theme.colors.separator,
            borderBottomWidth: columns === 1 ? theme.layout.hairline : 0,
            opacity: pressed ? 0.65 : 1,
            paddingVertical: columns === 1 ? theme.spacing.md : theme.spacing.sm,
          },
        ]}
      >
        {layout !== 0 && cover}
        <View style={[styles.text, layout === 0 && styles.column]}>
          <AppText
            variant={columns === 1 ? 'body' : 'footnote'}
            numberOfLines={2}
            color={read ? 'tertiaryLabel' : 'label'}
          >
            {item.title}
          </AppText>
          {summary ? (
            <AppText variant="caption1" color="secondaryLabel" numberOfLines={2}>
              {summary}
            </AppText>
          ) : null}
          {item.pubDate || read ? (
            <AppText variant="caption2" color="tertiaryLabel" numberOfLines={1}>
              {[read ? '已读' : '', item.pubDate].filter(Boolean).join(' · ')}
            </AppText>
          ) : null}
        </View>
        {layout === 0 && cover}
      </Pressable>
    );
  };
  return (
    <View style={[styles.row, { paddingHorizontal: theme.layout.cardPadding }]}>
      {Array.from({ length: columns }, (_, column) => (
        <View key={column} style={styles.column}>
          {items.filter((_, index) => index % columns === column).map(renderItem)}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 12 },
  column: { flex: 1, minWidth: 0 },
  cell: { gap: 8 },
  list: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  text: { gap: 4 },
  image: { borderRadius: 6 },
  thumbnail: { width: 96, height: 64 },
});
