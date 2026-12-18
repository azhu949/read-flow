import { Button, HStack, Host, Image, Menu, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  disabled,
  font,
  foregroundStyle,
  frame,
  menuOrder,
  padding,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { BookshelfGlass } from '@/features/bookshelf/components/BookshelfGlass';
import { useAppTheme } from '@/theme';

/** 工具栏高度：图标与文字两行，再留出上下边距 */
export const SOURCE_SELECTION_TOOLBAR_HEIGHT = 58;
/** 让五个按钮平分整行宽度，上限取一个远大于屏宽的值即可 */
const ITEM_MAX_WIDTH = 10000;
const ICON_POINT_SIZE = 19;
/** 图标统一占同样的高度，不同形状的图标下方文字仍然对齐 */
const ICON_BOX_HEIGHT = 24;
const TITLE_POINT_SIZE = 11;

type SystemImageName = NonNullable<ComponentProps<typeof Image>['systemName']>;

interface SourceGroupOption {
  id: string;
  name: string;
}

interface SourcesSelectionToolbarProps {
  /** 自定义分组，「分组」菜单里排在「未分组」之后 */
  groups: readonly SourceGroupOption[];
  selectedCount: number;
  /** 批量操作进行中的提示文字；不为空时用加载提示代替按钮 */
  busyLabel: string | null;
  onEnable: () => void;
  onDisable: () => void;
  onTest: () => void;
  /** groupId 为 null 表示移到未分组 */
  onMoveToGroup: (groupId: string | null) => void;
  onDelete: () => void;
}

/**
 * 批量选择书源时悬浮在底部的玻璃工具栏：启用、停用、测源、分组、删除五个图标按钮。
 * 「分组」用 SwiftUI Menu 弹出分组列表；五个按钮放在同一个宿主视图里，图标与文字的排版一致。
 */
export function SourcesSelectionToolbar({
  groups,
  selectedCount,
  busyLabel,
  onEnable,
  onDisable,
  onTest,
  onMoveToGroup,
  onDelete,
}: SourcesSelectionToolbarProps) {
  const theme = useAppTheme();
  const inactive = selectedCount === 0 || busyLabel !== null;
  const tint = inactive ? theme.colors.tertiaryLabel : theme.colors.label;
  const dangerTint = inactive ? theme.colors.tertiaryLabel : theme.colors.danger;

  // 每个按钮占满等分后的整块区域，整块都响应点击
  const renderItem = (symbol: SystemImageName, title: string, color: string) => (
    <VStack
      spacing={3}
      modifiers={[
        frame({ maxWidth: ITEM_MAX_WIDTH, minHeight: theme.layout.minTouchTarget }),
        contentShape(shapes.rectangle()),
      ]}
    >
      <Image
        systemName={symbol}
        color={color}
        modifiers={[
          font({ size: ICON_POINT_SIZE, weight: 'medium' }),
          frame({ height: ICON_BOX_HEIGHT }),
        ]}
      />
      <Text
        modifiers={[font({ size: TITLE_POINT_SIZE, weight: 'medium' }), foregroundStyle(color)]}
      >
        {title}
      </Text>
    </VStack>
  );

  return (
    <BookshelfGlass style={styles.toolbar}>
      {busyLabel ? (
        <View style={[styles.busy, { gap: theme.spacing.sm }]}>
          <ActivityIndicator size="small" color={theme.colors.secondaryLabel} />
          <AppText variant="subheadline" color="secondaryLabel">
            {busyLabel}
          </AppText>
        </View>
      ) : (
        <Host matchContents={{ vertical: true }} colorScheme={theme.scheme} style={styles.host}>
          <HStack spacing={0} modifiers={[padding({ horizontal: theme.spacing.sm })]}>
            <Button
              onPress={onEnable}
              modifiers={[
                buttonStyle('plain'),
                disabled(inactive),
                accessibilityLabel('启用选中书源'),
              ]}
            >
              {renderItem('power', '启用', tint)}
            </Button>

            <Button
              onPress={onDisable}
              modifiers={[
                buttonStyle('plain'),
                disabled(inactive),
                accessibilityLabel('停用选中书源'),
              ]}
            >
              {renderItem('poweroff', '停用', tint)}
            </Button>

            <Button
              onPress={onTest}
              modifiers={[
                buttonStyle('plain'),
                disabled(inactive),
                accessibilityLabel('测试选中书源'),
              ]}
            >
              {renderItem('testtube.2', '测源', tint)}
            </Button>

            {/* 菜单从底部向上弹出，固定顺序让「未分组」始终排在最上面 */}
            <Menu
              label={renderItem('folder', '分组', tint)}
              modifiers={[menuOrder('fixed'), disabled(inactive), accessibilityLabel('移动到分组')]}
            >
              <Button label="未分组" onPress={() => onMoveToGroup(null)} />
              {groups.map((group) => (
                <Button key={group.id} label={group.name} onPress={() => onMoveToGroup(group.id)} />
              ))}
            </Menu>

            <Button
              onPress={onDelete}
              modifiers={[
                buttonStyle('plain'),
                disabled(inactive),
                accessibilityLabel('删除选中书源'),
              ]}
            >
              {renderItem('trash', '删除', dangerTint)}
            </Button>
          </HStack>
        </Host>
      )}
    </BookshelfGlass>
  );
}

const styles = StyleSheet.create({
  toolbar: {
    height: SOURCE_SELECTION_TOOLBAR_HEIGHT,
    borderRadius: SOURCE_SELECTION_TOOLBAR_HEIGHT / 2,
    justifyContent: 'center',
  },
  busy: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  host: {
    alignSelf: 'stretch',
  },
});
