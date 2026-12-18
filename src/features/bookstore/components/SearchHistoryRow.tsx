import { Button, HStack, Host, Image, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  disabled as disabledModifier,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  padding,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/theme';

/** 占满父容器宽度时给 frame 的上限，远大于屏宽即可 */
const ROW_MAX_WIDTH = 10000;
/** 历史行左侧图标槽宽度，分隔线从文字起始处开始 */
const ICON_SLOT = 22;
/** 点击区域高度，按 iOS 列表行取值 */
const ROW_HEIGHT = 52;

interface SearchHistoryRowProps {
  keyword: string;
  disabled?: boolean;
  showDivider?: boolean;
  onPress: () => void;
  onRemove: () => void;
}

/**
 * 搜索历史行（SwiftUI 原生 Button）：左侧时钟图标与关键词，右侧删除图标。
 * 与 SourceEntryRow 一样，分隔线从文字起始处开始绘制。
 */
export function SearchHistoryRow({
  keyword,
  disabled = false,
  showDivider = false,
  onPress,
  onRemove,
}: SearchHistoryRowProps) {
  const theme = useAppTheme();
  const dividerInset = theme.layout.cardPadding + ICON_SLOT + theme.spacing.md;

  return (
    <View>
      <Host
        matchContents={{ vertical: true }}
        colorScheme={theme.scheme}
        seedColor={theme.colors.accent}
        style={styles.host}
      >
        <HStack
          spacing={0}
          alignment="center"
          modifiers={[
            padding({ horizontal: theme.layout.cardPadding }),
            frame({ maxWidth: ROW_MAX_WIDTH }),
          ]}
        >
          <Button
            onPress={onPress}
            modifiers={[
              buttonStyle('plain'),
              disabledModifier(disabled),
              accessibilityLabel(`搜索 ${keyword}`),
            ]}
          >
            <HStack
              spacing={theme.spacing.md}
              alignment="center"
              modifiers={[
                frame({
                  maxWidth: ROW_MAX_WIDTH,
                  minHeight: ROW_HEIGHT,
                  alignment: 'leading',
                }),
                contentShape(shapes.rectangle()),
              ]}
            >
              <Image
                systemName="clock"
                color={theme.colors.tertiaryLabel}
                modifiers={[font({ size: 16 }), frame({ width: ICON_SLOT, alignment: 'center' })]}
              />

              <Text
                modifiers={[
                  font({ size: theme.typography.body.fontSize, weight: 'regular' }),
                  foregroundStyle(theme.colors.label),
                  lineLimit(1),
                ]}
              >
                {keyword}
              </Text>
            </HStack>
          </Button>

          <Button
            onPress={onRemove}
            modifiers={[buttonStyle('plain'), accessibilityLabel(`删除搜索历史 ${keyword}`)]}
          >
            <Image
              systemName="xmark.circle.fill"
              color={theme.colors.tertiaryLabel}
              modifiers={[
                font({ size: 18 }),
                frame({ width: 36, height: 36 }),
                contentShape(shapes.circle()),
              ]}
            />
          </Button>
        </HStack>
      </Host>

      {showDivider ? (
        <View
          pointerEvents="none"
          style={[
            styles.divider,
            {
              left: dividerInset,
              height: theme.layout.hairline,
              backgroundColor: theme.colors.separator,
            },
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    alignSelf: 'stretch',
  },
  divider: {
    position: 'absolute',
    right: 0,
    bottom: 0,
  },
});
