import { Alert, Platform } from 'react-native';

import { isInsecureSourceUrl } from '@/services/bookSources';

const INSECURE_TITLE = '该地址使用明文 http';
const INSECURE_MESSAGE =
  'http 下载的书源规则可能被中间人替换，其中的脚本会在本地执行。建议改用 https 地址，确认地址可靠再继续。';

/**
 * 明文 http 书源地址的二次确认。
 *
 * 下载的书源规则可能含 @js / jsLib，会在本地脚本引擎里执行并可能带着 Cookie 发请求，
 * 明文 http 下整份规则都可能被中间人替换，所以导入、扫码与订阅入口在下载前确认一次。
 *
 * 地址不是明文 http 时直接返回 true，调用方只判断结果即可。
 */
export function confirmInsecureSourceUrl(url: string): Promise<boolean> {
  if (!isInsecureSourceUrl(url)) {
    return Promise.resolve(true);
  }

  // react-native-web 的 Alert.alert 是空实现，Web 端改用浏览器原生确认框
  if (Platform.OS === 'web') {
    if (typeof window === 'undefined' || typeof window.confirm !== 'function') {
      return Promise.resolve(false);
    }

    try {
      return Promise.resolve(window.confirm(`${INSECURE_TITLE}\n\n${INSECURE_MESSAGE}`));
    } catch {
      return Promise.resolve(false);
    }
  }

  return new Promise((resolve) => {
    try {
      Alert.alert(
        INSECURE_TITLE,
        INSECURE_MESSAGE,
        [
          { text: '取消', style: 'cancel', onPress: () => resolve(false) },
          { text: '继续下载', style: 'destructive', onPress: () => resolve(true) },
        ],
        { cancelable: false, onDismiss: () => resolve(false) },
      );
    } catch {
      resolve(false);
    }
  });
}
