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
import type { BookGroup } from '@/domain';
import { useAppTheme } from '@/theme';
import { BookshelfGlass } from './BookshelfGlass';

/** 工具栏高度：图标与文字两行，再留出上下边距 */
export const BOOKSHELF_SELECTION_TOOLBAR_HEIGHT = 58;
/** 让四个按钮平分整行宽度，上限取一个远大于屏宽的值即可 */
const ITEM_MAX_WIDTH = 10000;
const ICON_POINT_SIZE = 19;
/** 图标统一占同样的高度，不同形状的图标下方文字仍然对齐 */
const ICON_BOX_HEIGHT = 24;
const TITLE_POINT_SIZE = 11;

type SystemImageName = NonNullable<ComponentProps<typeof Image>['systemName']>;

interface BookshelfSelectionToolbarProps {
  /** 自定义分组，「移动」菜单里排在「未分组」之后 */
  groups: readonly BookGroup[];
  selectedCount: number;
  /** 批量操作进行中的提示文字；不为空时用加载提示代替按钮 */
  busyLabel: string | null;
  /** groupId 为 null 表示移出分组，回到「未分组」 */
  onMoveToGroup: (groupId: string | null) => void;
  onExport: () => void;
  onSwitchSource: () => void;
  onRemove: () => void;
}

/**
 * 批量选择时悬浮在底部的玻璃工具栏：移动、导出、换源、移出四个图标按钮。
 * 「移动」用 SwiftUI Menu 弹出分组列表；四个按钮放在同一个宿主视图里，图标与文字的排版一致。
 */
export function BookshelfSelectionToolbar({
  groups,
  selectedCount,
  busyLabel,
  onMoveToGroup,
  onExport,
  onSwitchSource,
  onRemove,
}: BookshelfSelectionToolbarProps) {
  const theme = useAppTheme();
  const inactive = selectedCount === 0;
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
            {/* 菜单从底部向上弹出，固定顺序让「未分组」始终排在最上面 */}
            <Menu
              label={renderItem('folder', '移动', tint)}
              modifiers={[menuOrder('fixed'), disabled(inactive), accessibilityLabel('移动到分组')]}
            >
              <Button label="未分组" onPress={() => onMoveToGroup(null)} />
              {groups.map((group) => (
                <Button key={group.id} label={group.name} onPress={() => onMoveToGroup(group.id)} />
              ))}
            </Menu>

            <Button
              onPress={onExport}
              modifiers={[
                buttonStyle('plain'),
                disabled(inactive),
                accessibilityLabel('导出选中书籍'),
              ]}
            >
              {renderItem('square.and.arrow.up', '导出', tint)}
            </Button>

            <Button
              onPress={onSwitchSource}
              modifiers={[buttonStyle('plain'), disabled(inactive), accessibilityLabel('批量换源')]}
            >
              {renderItem('arrow.triangle.2.circlepath', '换源', tint)}
            </Button>

            <Button
              onPress={onRemove}
              modifiers={[buttonStyle('plain'), disabled(inactive), accessibilityLabel('移出书架')]}
            >
              {renderItem('trash', '移出', dangerTint)}
            </Button>
          </HStack>
        </Host>
      )}
    </BookshelfGlass>
  );
}

const styles = StyleSheet.create({
  toolbar: {
    height: BOOKSHELF_SELECTION_TOOLBAR_HEIGHT,
    borderRadius: BOOKSHELF_SELECTION_TOOLBAR_HEIGHT / 2,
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
