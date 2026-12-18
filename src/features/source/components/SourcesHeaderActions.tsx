import { Button, HStack, Host, Image, Menu, Section } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  font,
  frame,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';
import { StyleSheet } from 'react-native';

import { BookshelfGlass } from '@/features/bookshelf/components/BookshelfGlass';
import { useAppTheme } from '@/theme';

/** 胶囊里每个按钮的点击区域边长，即 iOS 要求的 44pt 最小触控尺寸 */
const CONTROL_SIZE = 44;
/** 图标字号，与系统导航栏按钮一致 */
const ICON_POINT_SIZE = 17;

type SystemImageName = NonNullable<ComponentProps<typeof Image>['systemName']>;

export type SourceImportOption = 'file' | 'clipboard' | 'url' | 'scan';

interface SourcesHeaderActionsProps {
  onSearch: () => void;
  onImport: (option: SourceImportOption) => void;
  onSelectSources: () => void;
  onExport: () => void;
}

/**
 * 书源页右上角的玻璃胶囊：搜索、导入、更多。
 * 导入与更多用 @expo/ui 的 SwiftUI Menu 弹出系统下拉菜单，三个图标由同一套字号与粗细绘制。
 */
export function SourcesHeaderActions({
  onSearch,
  onImport,
  onSelectSources,
  onExport,
}: SourcesHeaderActionsProps) {
  const theme = useAppTheme();

  // 整个 44pt 方块都响应点击，不只是图标的笔画
  const renderIcon = (name: SystemImageName) => (
    <Image
      systemName={name}
      color={theme.colors.label}
      modifiers={[
        font({ size: ICON_POINT_SIZE, weight: 'medium' }),
        frame({ width: CONTROL_SIZE, height: CONTROL_SIZE }),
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
            modifiers={[buttonStyle('plain'), accessibilityLabel('搜索书源')]}
          >
            {renderIcon('magnifyingglass')}
          </Button>

          <Menu label={renderIcon('plus')} modifiers={[accessibilityLabel('导入书源')]}>
            <Button
              label="从文件导入"
              systemImage="doc.badge.plus"
              onPress={() => onImport('file')}
            />
            <Button
              label="从剪贴板读取"
              systemImage="doc.on.clipboard"
              onPress={() => onImport('clipboard')}
            />
            <Button label="从地址导入" systemImage="link" onPress={() => onImport('url')} />
            <Button
              label="扫码导入"
              systemImage="qrcode.viewfinder"
              onPress={() => onImport('scan')}
            />
          </Menu>

          <Menu label={renderIcon('ellipsis')} modifiers={[accessibilityLabel('更多操作')]}>
            <Section>
              <Button label="选择书源" systemImage="checkmark.circle" onPress={onSelectSources} />
            </Section>

            <Section>
              <Button label="导出书源" systemImage="square.and.arrow.up" onPress={onExport} />
            </Section>
          </Menu>
        </HStack>
      </Host>
    </BookshelfGlass>
  );
}

const styles = StyleSheet.create({
  capsule: {
    borderRadius: CONTROL_SIZE / 2,
  },
});
