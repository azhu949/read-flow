import { FlatList, Pressable, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { BookCover } from '@/features/bookshelf/components/BookCover';
import { coverToneIndex } from '@/features/bookshelf/utils/coverTone';
import { useAppTheme } from '@/theme';

interface BookItem {
  name: string;
  coverUrl: string | null;
  author?: string | null;
}

interface Props<T> {
  title: string;
  subtitle?: string;
  books: T[];
  onOpen: (item: T) => void;
  canOpen?: (item: T) => boolean;
  opening?: T | null;
}

/** 详情页关联书单和网页简介里的站内推荐共用同一套书封与跳转反馈。 */
export function BookStrip<T extends BookItem>({
  title,
  subtitle,
  books,
  onOpen,
  canOpen,
  opening,
}: Props<T>) {
  const theme = useAppTheme();
  return (
    <View style={{ marginTop: theme.layout.sectionGap }}>
      <AppText
        variant="title3"
        accessibilityRole="header"
        style={{ marginBottom: subtitle ? theme.spacing.xs : theme.spacing.sm }}
      >
        {title.trim() || '关联书籍'}
      </AppText>
      {subtitle ? (
        <AppText
          variant="caption1"
          color="secondaryLabel"
          numberOfLines={1}
          style={{ marginBottom: theme.spacing.sm }}
        >
          {subtitle}
        </AppText>
      ) : null}
      <FlatList
        horizontal
        data={books}
        extraData={opening}
        keyExtractor={(item, position) => `${item.name}:${position}`}
        contentContainerStyle={{ gap: theme.spacing.md }}
        showsHorizontalScrollIndicator={false}
        renderItem={({ item }) => {
          const enabled = !canOpen || canOpen(item);
          const busy = item === opening;
          const disabled = !enabled || !!opening;
          return (
            <Pressable
              disabled={disabled}
              accessibilityRole={enabled ? 'button' : 'text'}
              accessibilityState={{ disabled, busy }}
              accessibilityLabel={[item.name, item.author].filter(Boolean).join('，')}
              onPress={() => {
                if (!disabled) return onOpen(item);
              }}
              style={({ pressed }) => ({ width: 96, opacity: pressed || busy ? 0.65 : 1 })}
            >
              <BookCover
                title={item.name}
                coverUrl={item.coverUrl}
                width={96}
                height={132}
                toneIndex={coverToneIndex(item.name, theme.coverTones.length)}
              />
              <AppText
                variant="subheadline"
                numberOfLines={2}
                style={{ marginTop: theme.spacing.xs }}
              >
                {item.name}
              </AppText>
              {busy || item.author ? (
                <AppText color="secondaryLabel" variant="caption1" numberOfLines={1}>
                  {busy ? '正在打开…' : item.author}
                </AppText>
              ) : null}
            </Pressable>
          );
        }}
      />
    </View>
  );
}
