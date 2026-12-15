import { useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { Screen } from '@/components/ui/Screen';
import {
  NETWORK_CONCURRENCY_DEFAULT,
  NETWORK_CONCURRENCY_MAX,
  NETWORK_CONCURRENCY_MIN,
  NETWORK_DEFAULT_USER_AGENT,
  NETWORK_TIMEOUT_DEFAULT_SECONDS,
  NETWORK_TIMEOUT_MAX_SECONDS,
  NETWORK_TIMEOUT_MIN_SECONDS,
  loadNetworkSettings,
} from '@/services/networkSettings';
import { useNetworkSettingsStore } from '@/stores/networkSettingsStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * 网络设置。
 *
 * 只提供能在 JS 网络层真正生效的项：全局 User-Agent、请求超时与多书源搜索并发。
 * 全局代理、自定义 Hosts 与忽略证书错误改的是系统网络栈，当前客户端无法在应用内
 * 生效，因此只列出说明，不给开关，避免看起来已开启却不起作用。
 */

const USER_AGENT_PRESETS: readonly { label: string; value: string }[] = [
  { label: '安卓 Chrome', value: NETWORK_DEFAULT_USER_AGENT },
  {
    label: 'iPhone Safari',
    value:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  },
  {
    label: '桌面 Chrome',
    value:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  },
];

export default function NetworkSettingsScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const save = useNetworkSettingsStore((state) => state.save);

  const [userAgent, setUserAgent] = useState('');
  const [timeoutText, setTimeoutText] = useState(`${NETWORK_TIMEOUT_DEFAULT_SECONDS}`);
  const [concurrencyText, setConcurrencyText] = useState(`${NETWORK_CONCURRENCY_DEFAULT}`);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');

  // 回填已保存的取值；设置层未加载过时会顺带读一次 app_settings
  useEffect(() => {
    let active = true;

    loadNetworkSettings()
      .then((value) => {
        if (!active) {
          return;
        }

        setUserAgent(value.userAgent);
        setTimeoutText(`${value.requestTimeoutSeconds}`);
        setConcurrencyText(`${value.searchConcurrency}`);
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, []);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/profile');
  };

  const handleSave = async () => {
    if (saving) {
      return;
    }

    const timeoutSeconds = Number.parseInt(timeoutText.trim(), 10);

    if (
      !Number.isFinite(timeoutSeconds) ||
      timeoutSeconds < NETWORK_TIMEOUT_MIN_SECONDS ||
      timeoutSeconds > NETWORK_TIMEOUT_MAX_SECONDS
    ) {
      Alert.alert(
        '请求超时',
        `请填写 ${NETWORK_TIMEOUT_MIN_SECONDS} 到 ${NETWORK_TIMEOUT_MAX_SECONDS} 之间的整数秒数`,
      );
      return;
    }

    const searchConcurrency = Number.parseInt(concurrencyText.trim(), 10);

    if (
      !Number.isFinite(searchConcurrency) ||
      searchConcurrency < NETWORK_CONCURRENCY_MIN ||
      searchConcurrency > NETWORK_CONCURRENCY_MAX
    ) {
      Alert.alert(
        '搜索并发数',
        `请填写 ${NETWORK_CONCURRENCY_MIN} 到 ${NETWORK_CONCURRENCY_MAX} 之间的整数`,
      );
      return;
    }

    setSaving(true);

    try {
      const saved = await save({
        userAgent,
        requestTimeoutSeconds: timeoutSeconds,
        searchConcurrency,
      });

      // 回填规范化后的取值：UA 去掉换行、超时与并发已夹到合法区间
      setUserAgent(saved.userAgent);
      setTimeoutText(`${saved.requestTimeoutSeconds}`);
      setConcurrencyText(`${saved.searchConcurrency}`);
      setStatus('已保存，下一次请求开始生效');
    } catch (error) {
      Alert.alert('保存失败', getErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const updateUserAgent = (value: string) => {
    setUserAgent(value);
    setStatus('');
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>

        <AppText variant="headline">网络设置</AppText>

        <View style={styles.headerSide} />
      </View>

      <View style={{ marginTop: theme.spacing.md }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          请求头
        </AppText>

        <Card style={{ gap: theme.spacing.md }}>
          <FormField
            label="User-Agent"
            value={userAgent}
            onChangeText={updateUserAgent}
            placeholder={NETWORK_DEFAULT_USER_AGENT}
            autoCapitalize="none"
            multiline
            hint="留空使用内置的安卓 Chrome UA。所有书源、目录与正文请求都会带上；书源自己写的 UA 仍然优先"
          />

          <View style={[styles.presets, { gap: theme.spacing.sm }]}>
            {USER_AGENT_PRESETS.map((preset) => (
              <Chip
                key={preset.label}
                label={preset.label}
                selected={userAgent.trim() === preset.value}
                onPress={() => updateUserAgent(preset.value)}
              />
            ))}

            {userAgent.length > 0 ? (
              <Chip label="恢复默认" onPress={() => updateUserAgent('')} />
            ) : null}
          </View>
        </Card>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          请求
        </AppText>

        <Card style={{ gap: theme.spacing.lg }}>
          <FormField
            label="请求超时（秒）"
            value={timeoutText}
            onChangeText={(value) => {
              setTimeoutText(value);
              setStatus('');
            }}
            keyboardType="number-pad"
            hint={`${NETWORK_TIMEOUT_MIN_SECONDS}-${NETWORK_TIMEOUT_MAX_SECONDS} 秒，默认 ${NETWORK_TIMEOUT_DEFAULT_SECONDS} 秒；书源规则自带的超时优先`}
          />

          <FormField
            label="搜索并发数"
            value={concurrencyText}
            onChangeText={(value) => {
              setConcurrencyText(value);
              setStatus('');
            }}
            keyboardType="number-pad"
            hint={`${NETWORK_CONCURRENCY_MIN}-${NETWORK_CONCURRENCY_MAX}，默认 ${NETWORK_CONCURRENCY_DEFAULT}：同时请求多少个书源，越高越快，也越容易被站点限流`}
          />
        </Card>
      </View>

      <View style={{ marginTop: theme.spacing.lg, gap: theme.spacing.sm }}>
        <AppButton
          label={saving ? '保存中' : '保存'}
          fullWidth
          onPress={() => void handleSave()}
          disabled={saving}
        />

        {status ? (
          <AppText variant="footnote" color="secondaryLabel">
            {status}
          </AppText>
        ) : null}
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          需要原生支持
        </AppText>

        <Card padded={false}>
          <ListRow
            title="全局代理"
            subtitle="HTTP / HTTPS / SOCKS5 转发，需要原生网络模块"
            showDivider
          />
          <ListRow
            title="自定义 Hosts"
            subtitle="把域名指向指定 IP，需要原生网络模块与证书例外"
            showDivider
          />
          <ListRow title="忽略证书错误" subtitle="自签名或过期证书的站点，需要原生网络模块" />
        </Card>

        <AppText
          variant="caption1"
          color="tertiaryLabel"
          style={{ marginTop: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          这三项改的是系统网络栈，当前客户端通过 JS 网络层发请求，在应用内无法生效，因此不提供开关。
        </AppText>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerSide: {
    width: 96,
    flexDirection: 'row',
    alignItems: 'center',
  },
  presets: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
});
