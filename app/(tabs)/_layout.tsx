import { Tabs } from 'expo-router';
import { Compass, House, LibraryBig, Rss, UserRound } from 'lucide-react-native';

import { useAppTheme } from '@/theme';

export default function TabsLayout() {
  const theme = useAppTheme();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.colors.accent,
        tabBarInactiveTintColor: theme.colors.tertiaryLabel,
        tabBarStyle: {
          backgroundColor: theme.colors.tabBar,
          borderTopColor: theme.colors.separator,
          borderTopWidth: theme.layout.hairline,
        },
        tabBarLabelStyle: {
          fontSize: theme.typography.tabLabel.fontSize,
          fontWeight: theme.typography.tabLabel.fontWeight,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: '首页',
          tabBarAccessibilityLabel: '首页',
          tabBarIcon: ({ color, focused }) => (
            <House size={23} color={color} strokeWidth={focused ? 2.2 : 1.8} />
          ),
        }}
      />

      <Tabs.Screen
        name="bookshelf"
        options={{
          title: '书架',
          tabBarAccessibilityLabel: '书架',
          tabBarIcon: ({ color, focused }) => (
            <LibraryBig size={23} color={color} strokeWidth={focused ? 2.2 : 1.8} />
          ),
        }}
      />

      <Tabs.Screen
        name="bookstore"
        options={{
          title: '书城',
          tabBarAccessibilityLabel: '书城',
          tabBarIcon: ({ color, focused }) => (
            <Compass size={23} color={color} strokeWidth={focused ? 2.2 : 1.8} />
          ),
        }}
      />

      <Tabs.Screen
        name="sources"
        options={{
          title: '书源',
          tabBarAccessibilityLabel: '书源',
          tabBarIcon: ({ color, focused }) => (
            <Rss size={23} color={color} strokeWidth={focused ? 2.2 : 1.8} />
          ),
        }}
      />

      <Tabs.Screen
        name="profile"
        options={{
          title: '我的',
          tabBarAccessibilityLabel: '我的',
          tabBarIcon: ({ color, focused }) => (
            <UserRound size={23} color={color} strokeWidth={focused ? 2.2 : 1.8} />
          ),
        }}
      />
    </Tabs>
  );
}
