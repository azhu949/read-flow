import { Redirect } from 'expo-router';

/**
 * 根路径兜底。
 * 首页已移除，打开 App 与命中 `/` 时都直接落到书架。
 */
export default function IndexRedirect() {
  return <Redirect href="/(tabs)/bookshelf" />;
}
