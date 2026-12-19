import {
  DarkTheme,
  DefaultTheme,
  Stack,
  ThemeProvider as NavigationThemeProvider,
  usePathname,
} from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo } from 'react';
import { View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { SourceBrowserHost } from '@/components/ui/SourceBrowserHost';
import { SourceWebViewHost } from '@/components/ui/SourceWebViewHost';
import { useDatabaseBootstrap } from '@/hooks/useDatabaseBootstrap';
import { lockPortraitOrientation } from '@/services/screenOrientation';
import { AppThemeProvider, useAppTheme } from '@/theme';
import { installGlobalErrorLogging } from '@/utils/logger';

SplashScreen.preventAutoHideAsync().catch(() => {
  // 启动屏可能已经隐藏，忽略重复调用
});

installGlobalErrorLogging();

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AppThemeProvider>
          <RootNavigator />
        </AppThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function RootNavigator() {
  const theme = useAppTheme();
  const { status, error, retry } = useDatabaseBootstrap();
  const pathname = usePathname();
  const isReaderRoute = pathname.startsWith('/reader/');

  // 应用默认竖屏；阅读页在聚焦时按设置自行切换方向，离开后这里重新锁回竖屏
  useEffect(() => {
    if (isReaderRoute) {
      return;
    }

    void lockPortraitOrientation();
  }, [isReaderRoute]);

  useEffect(() => {
    if (status === 'ready' || status === 'error') {
      SplashScreen.hideAsync().catch(() => {
        // 启动屏已隐藏时忽略
      });
    }
  }, [status]);

  const navigationTheme = useMemo(() => {
    const baseTheme = theme.scheme === 'dark' ? DarkTheme : DefaultTheme;

    return {
      ...baseTheme,
      colors: {
        ...baseTheme.colors,
        primary: theme.colors.accent,
        background: theme.colors.background,
        card: theme.colors.surface,
        text: theme.colors.label,
        border: theme.colors.separator,
        notification: theme.colors.accent,
      },
    };
  }, [theme]);

  if (status === 'error') {
    return (
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          padding: theme.spacing.xxl,
          backgroundColor: theme.colors.background,
        }}
      >
        <AppText variant="title2" style={{ textAlign: 'center' }}>
          无法打开本地数据库
        </AppText>

        <AppText
          variant="subheadline"
          color="secondaryLabel"
          style={{ marginTop: theme.spacing.sm, textAlign: 'center' }}
        >
          {error ?? '请稍后重试'}
        </AppText>

        <View style={{ marginTop: theme.spacing.xl }}>
          <AppButton label="重试" onPress={retry} />
        </View>
      </View>
    );
  }

  return (
    <NavigationThemeProvider value={navigationTheme}>
      <StatusBar style={theme.scheme === 'dark' ? 'light' : 'dark'} />

      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.colors.background },
        }}
      >
        <Stack.Screen name="index" />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="book/[id]" />
        <Stack.Screen name="book/switch-source" />
        <Stack.Screen name="book/batch-switch-source" />
        <Stack.Screen name="book/import-url" />
        <Stack.Screen name="group/manage" />
        <Stack.Screen name="group/auto" />
        {/*
          阅读页保留系统侧滑返回：正文中间的横滑归 WebView 翻页，左边缘由系统手势接管。
          iOS 26 起系统返回手势默认全屏响应，会把工具栏里拖动语速滑块的横滑误判成返回，
          这里限定只有屏幕左边缘 40pt 内起手才触发返回。
        */}
        <Stack.Screen
          name="reader/[id]"
          options={{ gestureResponseDistance: { start: 0, end: 40 } }}
        />
        <Stack.Screen name="source/[id]" />
        <Stack.Screen name="source/groups" />
        <Stack.Screen name="source/order" />
        <Stack.Screen name="source/test/[id]" />
        <Stack.Screen name="source/search/[id]" />
        <Stack.Screen name="source/login/[id]" />
        <Stack.Screen name="source/explore/[id]" />
        <Stack.Screen name="source/logs/[id]" />
        <Stack.Screen name="source/preview" />
        <Stack.Screen name="source/switch" />
        <Stack.Screen name="source/edit/[id]" />
        <Stack.Screen name="source/import" />
        <Stack.Screen name="source/scan" />
        <Stack.Screen name="source/batch-test" />
        <Stack.Screen name="source/subscriptions" />
        <Stack.Screen name="source/rules/[id]" />
        <Stack.Screen name="replace-rules" />
        <Stack.Screen name="txt-toc-rules" />
        <Stack.Screen name="highlight-tag-rules" />
        <Stack.Screen name="dict-rules" />
        <Stack.Screen name="dict-query" />
        <Stack.Screen name="rss" />
        <Stack.Screen name="rss-sources" />
        <Stack.Screen name="rss-source-edit" />
        <Stack.Screen name="rss-favorites" />
        <Stack.Screen name="rss-article" />
        <Stack.Screen name="backup" />
        <Stack.Screen name="storage" />
        <Stack.Screen name="diagnostics" />
        <Stack.Screen name="webdav" />
        <Stack.Screen name="network" />
        <Stack.Screen name="bookshelf-settings" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="bookmarks" />
        <Stack.Screen name="highlights" />
      </Stack>

      {/* 全局书源网页弹层与后台 WebView，任意入口的 startBrowser / java.webView 共用 */}
      <SourceBrowserHost />
      <SourceWebViewHost />
    </NavigationThemeProvider>
  );
}
