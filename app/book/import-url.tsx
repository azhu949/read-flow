import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { FormField } from '@/components/ui/FormField';
import { Screen } from '@/components/ui/Screen';
import { Spinner } from '@/components/ui/Spinner';
import { SourceActionButton } from '@/features/source/components/SourceActionButton';
import { SourceNavButton } from '@/features/source/components/SourceNavButton';
import { importBookFromUrl } from '@/services/bookUrlImport';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * 通过书籍链接添加在线书籍。
 *
 * 输入书源详情页地址，按书源地址或书源配置的书籍地址规则自动匹配启用书源，
 * 解析详情与目录后加入书架；也支持 Legado 的「地址, {origin}」分享文本。
 */
export default function BookImportUrlScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/bookshelf');
  };

  const handleImport = async () => {
    if (busy) {
      return;
    }

    const value = url.trim();

    if (!value) {
      Alert.alert('缺少书籍地址', '请填写书源书籍详情页的完整地址。');
      return;
    }

    setBusy(true);

    try {
      const result = await importBookFromUrl(value);
      setUrl('');

      const detail = result.author
        ? `《${result.title}》 · ${result.author}`
        : `《${result.title}》`;
      const summary = result.existed
        ? `${detail}\n这本书已经在书架中（${result.sourceName}）。`
        : `${detail}\n已通过「${result.sourceName}」保存 ${result.chapterCount} 章目录。`;

      Alert.alert(result.existed ? '已在书架' : '已加入书架', summary, [
        { text: '留在本页', style: 'cancel' },
        {
          text: '查看书籍',
          onPress: () => {
            router.replace({ pathname: '/book/[id]', params: { id: result.bookId } });
          },
        },
      ]);
    } catch (error) {
      Alert.alert('导入失败', getErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <SourceNavButton symbol="chevron.left" label="返回" onPress={goBack} />
        <AppText variant="headline">链接添加书籍</AppText>
        <View style={styles.headerSpacer} />
      </View>

      <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
        按书源地址或书源的「书籍地址规则」自动匹配已启用书源，解析详情与目录后加入书架。
      </AppText>

      <Card style={{ marginTop: theme.spacing.lg, gap: theme.spacing.lg }}>
        <View>
          <AppText variant="footnote" color="secondaryLabel">
            书籍地址
          </AppText>

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: 2 }}>
            支持 http 或 https 的书籍详情页地址，也支持 Legado 分享文本 （地址后附带{' '}
            {'{"origin":"书源地址"}'}）。
          </AppText>
        </View>

        <FormField
          label="粘贴书籍链接"
          value={url}
          onChangeText={setUrl}
          placeholder="https://example.com/book/123"
          autoCapitalize="none"
          keyboardType="url"
          multiline
        />

        <SourceActionButton
          label={busy ? '正在解析并加入书架' : '解析并加入书架'}
          symbol="link"
          busy={busy}
          onPress={() => {
            void handleImport();
          }}
          disabled={url.trim().length === 0}
          fullWidth
        />
      </Card>

      {busy ? (
        <View style={[styles.busy, { marginTop: theme.spacing.lg }]}>
          <Spinner size="small" />
          <AppText variant="footnote" color="secondaryLabel">
            正在匹配书源并读取书籍详情与目录
          </AppText>
        </View>
      ) : null}

      <Card style={{ marginTop: theme.spacing.lg, gap: theme.spacing.xs }}>
        <AppText variant="footnote" color="secondaryLabel">
          匹配顺序
        </AppText>

        <AppText variant="caption1" color="tertiaryLabel">
          1. 分享文本中指定的书源
        </AppText>
        <AppText variant="caption1" color="tertiaryLabel">
          2. 已启用书源中与书籍地址同协议、域名与端口的书源
        </AppText>
        <AppText variant="caption1" color="tertiaryLabel">
          3. 已启用书源中「书籍地址规则」能完整匹配该地址的书源
        </AppText>
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerSpacer: {
    width: 44,
  },
  busy: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});
