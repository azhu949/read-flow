import { Redirect, type Href } from 'expo-router';
import { useEffect, useState } from 'react';

import { loadStartupSettings, startupHomeHref } from '@/services/startupSettings';
import { useAppStore } from '@/stores/appStore';

/**
 * 根路径入口。
 *
 * 首页已移除，打开 App 与命中 `/` 时按「启动页面」设置落到对应 Tab，默认书架。
 * 根路径不放在 `(tabs)` 内：原生 Tab 会把未声明 Trigger 的 index 自动替换为第一个 Tab，
 * 因此这里等数据库启动完成后再重定向到设置的目标 Tab。
 */
export default function IndexRedirect() {
  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);
  const [href, setHref] = useState<Href | null>(null);

  useEffect(() => {
    if (bootstrapStatus !== 'ready') {
      return;
    }

    let active = true;

    loadStartupSettings()
      .then((settings) => {
        if (active) {
          setHref(startupHomeHref(settings.defaultHomePage));
        }
      })
      .catch(() => {
        if (active) {
          setHref('/(tabs)/bookshelf');
        }
      });

    return () => {
      active = false;
    };
  }, [bootstrapStatus]);

  if (!href) {
    return null;
  }

  return <Redirect href={href} />;
}
