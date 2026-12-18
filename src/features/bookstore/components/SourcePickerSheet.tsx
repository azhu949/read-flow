import { BottomSheet, RNHostView } from '@expo/ui';
import { Button, HStack, Host, Image, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  disabled as disabledModifier,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  opacity,
  padding,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { SourceIconButton } from '@/features/source/components/SourceIconButton';
import { useAppTheme } from '@/theme';

/** 占满父容器宽度时给 frame 的上限，远大于屏宽即可 */
const ROW_MAX_WIDTH = 10000;

export interface SourcePickerItem {
  key: string;
  title: string;
  meta: string;
  disabled?: boolean;
  accessibilityLabel: string;
  onPress: () => void;
}

interface SourcePickerSheetProps {
  title: string;
  subtitle: string;
  items: readonly SourcePickerItem[];
  onClose: () => void;
}

/**
 * 选择书源查看详情的底部面板（原生 BottomSheet）。
 * 由父组件在需要展示时条件挂载：系统提供下滑关闭与背景遮罩，
 * 面板内为书源列表，点击任意一项进入详情。
 */
export function SourcePickerSheet({ title, subtitle, items, onClose }: SourcePickerSheetProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();

  return (
    <BottomSheet
      isPresented
      onDismiss={onClose}
      containerColor={theme.colors.surface}
      contentPadding={{ top: 16, bottom: 0 }}
    >
      <RNHostView matchContents={{ vertical: true }}>
        <View
          style={{
            backgroundColor: theme.colors.surface,
            paddingBottom: insets.bottom + theme.spacing.md,
          }}
        >
          <View
            style={[
              styles.header,
              {
                paddingHorizontal: theme.layout.cardPadding,
                paddingBottom: theme.spacing.md,
              },
            ]}
          >
            <View style={{ flex: 1 }}>
              <AppText variant="headline" numberOfLines={2}>
                {title}
              </AppText>

              <AppText
                variant="footnote"
                color="secondaryLabel"
                numberOfLines={1}
                style={{ marginTop: theme.spacing.xs }}
              >
                {subtitle}
              </AppText>
            </View>

            <SourceIconButton
              symbol="xmark"
              label="关闭书源选择"
              size={15}
              weight="semibold"
              tintColor={theme.colors.tertiaryLabel}
              onPress={onClose}
              boxSize={36}
            />
          </View>

          <ScrollView
            style={{ maxHeight: Math.min(windowHeight * 0.5, 420) }}
            showsVerticalScrollIndicator={false}
          >
            {items.map((item, index) => (
              <SourcePickerRow key={item.key} item={item} showDivider={index < items.length - 1} />
            ))}
          </ScrollView>
        </View>
      </RNHostView>
    </BottomSheet>
  );
}

function SourcePickerRow({ item, showDivider }: { item: SourcePickerItem; showDivider: boolean }) {
  const theme = useAppTheme();

  return (
    <View>
      <Host
        matchContents={{ vertical: true }}
        colorScheme={theme.scheme}
        seedColor={theme.colors.accent}
        style={styles.rowHost}
      >
        <Button
          onPress={item.onPress}
          modifiers={[
            buttonStyle('plain'),
            disabledModifier(item.disabled === true),
            ...(item.disabled ? [opacity(0.6)] : []),
            accessibilityLabel(item.accessibilityLabel),
          ]}
        >
          <HStack
            spacing={theme.spacing.md}
            alignment="center"
            modifiers={[
              padding({
                horizontal: theme.layout.cardPadding,
                vertical: theme.spacing.md,
              }),
              frame({ maxWidth: ROW_MAX_WIDTH, minHeight: 64 }),
              contentShape(shapes.rectangle()),
            ]}
          >
            <VStack
              alignment="leading"
              spacing={2}
              modifiers={[frame({ maxWidth: ROW_MAX_WIDTH, alignment: 'leading' })]}
            >
              <Text
                modifiers={[
                  font({ size: theme.typography.body.fontSize, weight: 'regular' }),
                  foregroundStyle(theme.colors.label),
                  lineLimit(1),
                ]}
              >
                {item.title}
              </Text>

              <Text
                modifiers={[
                  font({ size: theme.typography.footnote.fontSize, weight: 'regular' }),
                  foregroundStyle(theme.colors.secondaryLabel),
                  lineLimit(1),
                ]}
              >
                {item.meta || '无附加信息'}
              </Text>
            </VStack>

            <Image
              systemName="chevron.right"
              color={theme.colors.tertiaryLabel}
              modifiers={[font({ size: 13, weight: 'semibold' })]}
            />
          </HStack>
        </Button>
      </Host>

      {showDivider ? (
        <View
          pointerEvents="none"
          style={[
            styles.divider,
            {
              left: theme.layout.cardPadding,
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
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  rowHost: {
    alignSelf: 'stretch',
  },
  divider: {
    position: 'absolute',
    right: 0,
    bottom: 0,
  },
});
