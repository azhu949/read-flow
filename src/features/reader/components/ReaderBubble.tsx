import { Pressable } from 'react-native';
import { SvgUri } from 'react-native-svg';

import { AppText } from '@/components/ui/AppText';
import type { ChapterBubble } from '@/features/reader/utils/formatChapter';
import type { ReaderPalette } from '@/theme/readerTheme';
import { SafeSvgXml } from './SafeSvgXml';

interface ReaderBubbleProps {
  bubble: ChapterBubble;
  fontSize: number;
  /** 当前正文行高（像素），气泡高度不会超过这个值 */
  lineHeight: number;
  palette: ReaderPalette;
  onOpen: (url: string) => void;
}

/**
 * 段评与本章说气泡。
 *
 * 尺寸限制在行高以内：滚动模式内联在段落后，分页模式占段落下方一行。
 * 这样气泡不会被撑高、不会把正文挤出行外，也不会被页面底部裁掉。
 */
export function ReaderBubble({ bubble, fontSize, lineHeight, palette, onOpen }: ReaderBubbleProps) {
  const iconSize = Math.max(Math.min(fontSize + 6, lineHeight), 12);
  const fallbackSize = Math.max(Math.min(fontSize - 4, lineHeight - 6), 9);
  const chapterImageWidth = Math.round((iconSize * 110) / 33);

  return (
    <Pressable
      onPress={() => {
        if (/^https?:\/\//i.test(bubble.url)) {
          onOpen(bubble.url);
        }
      }}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={bubble.label}
      style={{ marginLeft: 4, marginBottom: 2 }}
    >
      {bubble.kind === 'chapter' ? (
        bubble.image ? (
          <SvgUri
            uri={bubble.image}
            width={chapterImageWidth}
            height={iconSize}
            onError={() => undefined}
            fallback={
              <AppText style={{ color: palette.mutedText, fontSize: fallbackSize }}>本章说</AppText>
            }
          />
        ) : (
          <AppText style={{ color: palette.mutedText, fontSize: fallbackSize }}>本章说</AppText>
        )
      ) : bubble.svg ? (
        <SafeSvgXml
          xml={bubble.svg}
          width={iconSize}
          height={iconSize}
          fallback={
            <AppText style={{ color: palette.mutedText, fontSize: fallbackSize }}>段评</AppText>
          }
        />
      ) : (
        <AppText style={{ color: palette.mutedText, fontSize: fallbackSize }}>段评</AppText>
      )}
    </Pressable>
  );
}
