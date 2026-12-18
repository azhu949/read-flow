import { Button, HStack, Host, Image, Label, Menu, Picker, Section, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  font,
  frame,
  pickerStyle,
  shapes,
  tag,
} from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';
import { StyleSheet } from 'react-native';

import {
  BOOKSHELF_SORT_LABELS,
  BOOKSHELF_SORT_ORDER,
  type BookshelfSortKey,
  type BookshelfViewMode,
} from '@/stores/bookshelfStore';
import { useAppTheme } from '@/theme';
import { BookshelfGlass } from './BookshelfGlass';

/** 胶囊里每个按钮的点击区域边长，即 iOS 要求的 44pt 最小触控尺寸 */
export const BOOKSHELF_CONTROL_SIZE = 44;
/** 图标字号，与系统导航栏按钮一致 */
const ICON_POINT_SIZE = 17;

type SystemImageName = NonNullable<ComponentProps<typeof Image>['systemName']>;

interface BookshelfHeaderActionsProps {
  viewMode: BookshelfViewMode;
  sortKey: BookshelfSortKey;
  onSearch: () => void;
  onImportFile: () => void;
  onImportUrl: () => void;
  onSelectBooks: () => void;
  onViewModeChange: (mode: BookshelfViewMode) => void;
  onSortKeyChange: (key: BookshelfSortKey) => void;
  onManageGroups: () => void;
}

/**
 * 书架右上角的玻璃胶囊：搜索、添加、更多。
 * 「添加」「更多」用 @expo/ui 的 SwiftUI Menu 弹出系统下拉菜单；搜索也放进同一个宿主视图，
 * 三个图标由同一套字号与粗细绘制，大小一致。
 */
export function BookshelfHeaderActions({
  viewMode,
  sortKey,
  onSearch,
  onImportFile,
  onImportUrl,
  onSelectBooks,
  onViewModeChange,
  onSortKeyChange,
  onManageGroups,
}: BookshelfHeaderActionsProps) {
  const theme = useAppTheme();

  // 整个 44pt 方块都响应点击，不只是图标的笔画
  const renderIcon = (name: SystemImageName) => (
    <Image
      systemName={name}
      color={theme.colors.label}
      modifiers={[
        font({ size: ICON_POINT_SIZE, weight: 'medium' }),
        frame({ width: BOOKSHELF_CONTROL_SIZE, height: BOOKSHELF_CONTROL_SIZE }),
        contentShape(shapes.rectangle()),
      ]}
    />
  );

  return (
    <BookshelfGlass style={styles.capsule}>
      <Host matchContents colorScheme={theme.scheme}>
        <HStack spacing={0}>
          <Button
            onPress={onSearch}
            modifiers={[buttonStyle('plain'), accessibilityLabel('搜索书架')]}
          >
            {renderIcon('magnifyingglass')}
          </Button>

          <Menu label={renderIcon('plus')} modifiers={[accessibilityLabel('添加书籍')]}>
            <Button
              label="导入 TXT / EPUB 文件"
              systemImage="doc.badge.plus"
              onPress={onImportFile}
            />
            <Button label="通过书籍链接导入" systemImage="link" onPress={onImportUrl} />
          </Menu>

          <Menu label={renderIcon('ellipsis')} modifiers={[accessibilityLabel('更多操作')]}>
            <Section>
              <Button label="选择书籍" systemImage="checkmark.circle" onPress={onSelectBooks} />
            </Section>

            <Section>
              {/* 内联样式：两种显示方式直接列在菜单里，当前项带勾 */}
              <Picker
                label="显示方式"
                selection={viewMode}
                onSelectionChange={onViewModeChange}
                modifiers={[pickerStyle('inline')]}
              >
                <Label title="网格" systemImage="square.grid.2x2" modifiers={[tag('grid')]} />
                <Label title="列表" systemImage="list.bullet" modifiers={[tag('list')]} />
              </Picker>
            </Section>

            <Section>
              {/* 菜单样式：收成一行二级菜单，展开后当前排序带勾 */}
              <Picker
                label="排序方式"
                systemImage="arrow.up.arrow.down"
                selection={sortKey}
                onSelectionChange={onSortKeyChange}
                modifiers={[pickerStyle('menu')]}
              >
                {BOOKSHELF_SORT_ORDER.map((key) => (
                  <Text key={key} modifiers={[tag(key)]}>
                    {BOOKSHELF_SORT_LABELS[key]}
                  </Text>
                ))}
              </Picker>

              <Button
                label="管理分组"
                systemImage="folder.badge.gearshape"
                onPress={onManageGroups}
              />
            </Section>
          </Menu>
        </HStack>
      </Host>
    </BookshelfGlass>
  );
}

const styles = StyleSheet.create({
  capsule: {
    borderRadius: BOOKSHELF_CONTROL_SIZE / 2,
  },
});
