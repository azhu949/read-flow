import { useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import {
  WEBDAV_DEFAULT_DIRECTORY,
  createEmptyWebDavConfig,
  loadWebDavConfig,
  saveWebDavConfig,
  testWebDavConnection,
  type WebDavConfig,
} from '@/services/webdav';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * WebDAV 连接设置。
 *
 * 服务器地址、用户名与远程目录保存在本机 app_settings，密码保存在系统安全存储，
 * 都不会写进备份包；密码输入框不显示明文，保存后也只有本机的备份上传/下载会读取。
 */
export default function WebDavScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [config, setConfig] = useState<WebDavConfig>(createEmptyWebDavConfig());
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    let active = true;

    loadWebDavConfig()
      .then((value) => {
        if (active) {
          setConfig(value);
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, []);

  const update = (patch: Partial<WebDavConfig>) => {
    setConfig((current) => ({ ...current, ...patch }));
    setStatus('');
  };

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/backup');
  };

  const handleSave = async () => {
    if (saving) {
      return;
    }

    setSaving(true);

    try {
      await saveWebDavConfig(config);
      setStatus('已保存');
    } catch (error) {
      Alert.alert('保存失败', getErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (testing) {
      return;
    }

    setTesting(true);

    try {
      const result = await testWebDavConnection(config);
      setStatus('连接成功');
      Alert.alert(
        '连接成功',
        result.directoryExists
          ? 'WebDAV 目录可以访问，可以上传或下载备份了。'
          : '服务器连接正常，远程目录尚不存在；上传备份时会自动创建。',
      );
    } catch (error) {
      Alert.alert('连接失败', getErrorMessage(error));
    } finally {
      setTesting(false);
    }
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>

        <AppText variant="headline">WebDAV 设置</AppText>

        <View style={styles.headerSide} />
      </View>

      <Card style={{ marginTop: theme.spacing.md, gap: theme.spacing.lg }}>
        <FormField
          label="服务器地址"
          value={config.url}
          onChangeText={(value) => update({ url: value })}
          placeholder="https://dav.jianguoyun.com/dav"
          autoCapitalize="none"
          keyboardType="url"
          hint="填服务根地址，不要带备份目录；目录由下一项决定"
        />

        <FormField
          label="用户名"
          value={config.username}
          onChangeText={(value) => update({ username: value })}
          placeholder="账号或邮箱"
          autoCapitalize="none"
        />

        <FormField
          label="密码"
          value={config.secret}
          onChangeText={(value) => update({ secret: value })}
          placeholder="WebDAV 密码或应用专用密码"
          autoCapitalize="none"
          secureTextEntry
        />

        <FormField
          label="远程目录"
          value={config.directory}
          onChangeText={(value) => update({ directory: value })}
          placeholder={WEBDAV_DEFAULT_DIRECTORY}
          autoCapitalize="none"
          hint="默认 readflow，目录不存在时上传会自动创建"
        />
      </Card>

      <View style={[styles.actions, { marginTop: theme.spacing.lg, gap: theme.spacing.sm }]}>
        <AppButton
          label={saving ? '保存中' : '保存'}
          onPress={() => void handleSave()}
          disabled={saving || testing}
        />

        <AppButton
          label={testing ? '正在连接' : '测试连接'}
          variant="secondary"
          onPress={() => void handleTest()}
          disabled={saving || testing}
        />
      </View>

      {status ? (
        <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: theme.spacing.sm }}>
          {status}
        </AppText>
      ) : null}

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <Card>
          <AppText variant="footnote" color="secondaryLabel">
            备份上传会把当前书架、书源、规则与阅读设置打包成 zip
            放进远程目录；下载恢复会先在本机自动备份一份当前数据。账号、密码与服务器地址只保存在本机，不会写进备份包。
          </AppText>
        </Card>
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
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
});
