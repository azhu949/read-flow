import { NativeTabs } from 'expo-router/native-tabs';

import { useAppTheme } from '@/theme';

/**
 * 底部 Tab 使用系统原生 Tab 栏。
 *
 * iOS 26 起由系统绘制悬浮的液态玻璃胶囊，玻璃材质、选中底块与切换动效都交给系统；
 * 更低版本退回贴底 Tab 栏，backgroundColor 与 disableTransparentOnScrollEdge 只在这时生效。
 * 未选中的图标与文字保持系统默认颜色，玻璃随背后内容在深浅之间切换时才能自动适配；
 * 选中态使用主题强调色。
 *
 * 根路径 `/` 对应的 index 不声明 Trigger：原生 Tabs 会把命中它的导航替换到第一个 Tab（书架）。
 */
export default function TabsLayout() {
  const theme = useAppTheme();

  return (
    <NativeTabs
      tintColor={theme.colors.accent}
      backgroundColor={theme.colors.tabBar}
      disableTransparentOnScrollEdge
    >
      <NativeTabs.Trigger name="bookshelf">
        <NativeTabs.Trigger.Icon sf="books.vertical.fill" />
        <NativeTabs.Trigger.Label>书架</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="bookstore">
        <NativeTabs.Trigger.Icon sf="safari.fill" />
        <NativeTabs.Trigger.Label>书城</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="sources">
        <NativeTabs.Trigger.Icon sf="antenna.radiowaves.left.and.right" />
        <NativeTabs.Trigger.Label>书源</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="profile">
        <NativeTabs.Trigger.Icon sf="person.fill" />
        <NativeTabs.Trigger.Label>我的</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
