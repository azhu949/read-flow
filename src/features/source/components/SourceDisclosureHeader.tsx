import { Button, HStack, Host, Image, Spacer, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  font,
  foregroundStyle,
  frame,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { StyleSheet } from 'react-native';

import { useAppTheme } from '@/theme';

const ROW_MAX_WIDTH = 10000;

interface SourceDisclosureHeaderProps {
  title: string;
  /** 右侧数量说明，例如「3 项」 */
  meta: string;
  expanded: boolean;
  onPress: () => void;
}

/**
 * 可折叠区块的标题行（SwiftUI 原生 Button）：标题、数量说明与展开/收起箭头。
 */
export function SourceDisclosureHeader({
  title,
  meta,
  expanded,
  onPress,
}: SourceDisclosureHeaderProps) {
  const theme = useAppTheme();

  return (
    <Host
      matchContents={{ vertical: true }}
      colorScheme={theme.scheme}
      seedColor={theme.colors.accent}
      style={styles.host}
    >
      <Button onPress={onPress} modifiers={[buttonStyle('plain'), accessibilityLabel(title)]}>
        <HStack
          spacing={theme.spacing.md}
          alignment="center"
          modifiers={[frame({ maxWidth: ROW_MAX_WIDTH }), contentShape(shapes.rectangle())]}
        >
          <Text
            modifiers={[
              font({ size: theme.typography.headline.fontSize, weight: 'semibold' }),
              foregroundStyle(theme.colors.label),
            ]}
          >
            {title}
          </Text>

          <Spacer />

          <Text
            modifiers={[
              font({ size: theme.typography.footnote.fontSize, weight: 'regular' }),
              foregroundStyle(theme.colors.secondaryLabel),
            ]}
          >
            {meta}
          </Text>

          <Image
            systemName={expanded ? 'chevron.down' : 'chevron.right'}
            color={theme.colors.tertiaryLabel}
            modifiers={[font({ size: 15, weight: 'semibold' })]}
          />
        </HStack>
      </Button>
    </Host>
  );
}

const styles = StyleSheet.create({
  host: {
    alignSelf: 'stretch',
  },
});
