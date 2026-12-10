import { StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { useAppTheme } from '@/theme';

interface BookCoverProps {
  title: string;
  author?: string;
  toneIndex?: number;
  width: number;
  height: number;
  /** 圆角，默认使用卡片圆角的一半 */
  borderRadius?: number;
}

/**
 * 书籍封面占位。
 * Phase 1 没有真实封面，用配色块 + 书名保证书架观感完整。
 */
export function BookCover({
  title,
  author,
  toneIndex = 0,
  width,
  height,
  borderRadius,
}: BookCoverProps) {
  const theme = useAppTheme();
  const background = theme.coverTones[toneIndex % theme.coverTones.length];

  return (
    <View
      style={[
        styles.cover,
        {
          width,
          height,
          borderRadius: borderRadius ?? theme.radius.sm,
          backgroundColor: background,
          padding: Math.max(6, Math.round(width * 0.1)),
        },
      ]}
    >
      <AppText
        numberOfLines={3}
        style={[styles.title, { fontSize: Math.max(11, Math.round(width * 0.15)) }]}
      >
        {title}
      </AppText>

      {author ? (
        <AppText numberOfLines={1} style={[styles.author, { fontSize: Math.max(9, width * 0.1) }]}>
          {author}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  cover: {
    justifyContent: 'space-between',
  },
  title: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  author: {
    color: 'rgba(255, 255, 255, 0.78)',
    fontWeight: '500',
  },
});
