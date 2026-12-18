import { Button, Host, Image, ProgressView } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  controlSize,
  disabled,
  font,
  frame,
  progressViewStyle,
  shapes,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';
import { StyleSheet } from 'react-native';

import { BookshelfGlass } from '@/features/bookshelf/components/BookshelfGlass';
import { useAppTheme } from '@/theme';

/** 圆形玻璃按钮的直径，即 iOS 要求的 44pt 最小触控尺寸 */
const CONTROL_SIZE = 44;
/** 图标字号，与系统导航栏按钮一致 */
const ICON_POINT_SIZE = 17;

type SystemImageName = NonNullable<ComponentProps<typeof Image>['systemName']>;

interface SourceGlassIconButtonProps {
  symbol: SystemImageName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** 进行中：图标换成原生环形进度指示器 */
  busy?: boolean;
}

/**
 * 推入页顶部栏的圆形玻璃图标按钮：返回、刷新等单个操作。
 * 与书架右上角玻璃胶囊共用同一套图标字号与点击区域。
 */
export function SourceGlassIconButton({
  symbol,
  label,
  onPress,
  disabled: unavailable = false,
  busy = false,
}: SourceGlassIconButtonProps) {
  const theme = useAppTheme();
  const inactive = unavailable || busy;

  return (
    <BookshelfGlass style={styles.circle}>
      <Host matchContents colorScheme={theme.scheme}>
        <Button
          onPress={onPress}
          modifiers={[buttonStyle('plain'), disabled(inactive), accessibilityLabel(label)]}
        >
          {busy ? (
            <ProgressView
              modifiers={[
                progressViewStyle('circular'),
                controlSize('small'),
                tint(theme.colors.accent),
                frame({ width: CONTROL_SIZE, height: CONTROL_SIZE }),
              ]}
            />
          ) : (
            <Image
              systemName={symbol}
              color={unavailable ? theme.colors.tertiaryLabel : theme.colors.label}
              modifiers={[
                font({ size: ICON_POINT_SIZE, weight: 'medium' }),
                frame({ width: CONTROL_SIZE, height: CONTROL_SIZE }),
                contentShape(shapes.rectangle()),
              ]}
            />
          )}
        </Button>
      </Host>
    </BookshelfGlass>
  );
}

const styles = StyleSheet.create({
  circle: {
    borderRadius: CONTROL_SIZE / 2,
  },
});
