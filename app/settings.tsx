import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { StyleSheet, Switch, View } from 'react-native';

import { ActionSheet, type ActionSheetOption } from '@/components/ui/ActionSheet';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { Screen } from '@/components/ui/Screen';
import { useAppStore } from '@/stores/appStore';
import { useNetworkSettingsStore } from '@/stores/networkSettingsStore';
import {
  AUTO_CACHE_COUNT_OPTIONS,
  READER_MODE_LABELS,
  READER_MODE_ORDER,
  READER_THEME_LABELS,
  READER_THEME_ORDER,
  useReaderSettingsStore,
} from '@/stores/readerSettingsStore';
import {
  THEME_MODE_LABELS,
  THEME_MODE_ORDER,
  useThemeStore,
  type ThemeMode,
} from '@/stores/themeStore';
import { useAppTheme } from '@/theme';

type SheetKey =
  | 'readerMode'
  | 'readerTheme'
  | 'fontSize'
  | 'appearance'
  | 'cacheCount'
  | 'previousCacheCount'
  | null;

const FONT_SIZE_OPTIONS: readonly ActionSheetOption[] = [14, 16, 18, 20, 22, 24].map((size) => ({
  value: `${size}`,
  label: `${size} pt`,
}));

const THEME_OPTIONS: readonly ActionSheetOption<ThemeMode>[] = THEME_MODE_ORDER.map((mode) => ({
  value: mode,
  label: THEME_MODE_LABELS[mode],
}));

/**
 * 设置。
 *
 * 集中放带取值的设置项（阅读、外观、缓存、网络）与应用信息；
 * 「我的」页只保留内容与功能入口，从右上角齿轮进入这里。
 */
export default function SettingsScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [sheet, setSheet] = useState<SheetKey>(null);

  const appVersion = Constants.expoConfig?.version ?? '0.1.11';

  const themeMode = useThemeStore((state) => state.mode);
  const setThemeMode = useThemeStore((state) => state.setMode);

  const readerMode = useReaderSettingsStore((state) => state.mode);
  const readerTheme = useReaderSettingsStore((state) => state.theme);
  const fontSize = useReaderSettingsStore((state) => state.fontSize);
  const setReaderMode = useReaderSettingsStore((state) => state.setMode);
  const setReaderTheme = useReaderSettingsStore((state) => state.setTheme);
  const setFontSize = useReaderSettingsStore((state) => state.setFontSize);
  const autoCacheEnabled = useReaderSettingsStore((state) => state.autoCacheEnabled);
  const autoCacheCount = useReaderSettingsStore((state) => state.autoCacheCount);
  const autoCachePreviousCount = useReaderSettingsStore((state) => state.autoCachePreviousCount);
  const setAutoCacheEnabled = useReaderSettingsStore((state) => state.setAutoCacheEnabled);
  const setAutoCacheCount = useReaderSettingsStore((state) => state.setAutoCacheCount);
  const setAutoCachePreviousCount = useReaderSettingsStore(
    (state) => state.setAutoCachePreviousCount,
  );

  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);
  const databaseInfo = useAppStore((state) => state.databaseInfo);

  const networkSettings = useNetworkSettingsStore((state) => state.settings);
  const loadNetworkSettings = useNetworkSettingsStore((state) => state.load);

  useEffect(() => {
    // 数据库就绪后再读，避免读取失败时展示成默认值
    if (bootstrapStatus !== 'ready') {
      return;
    }

    void loadNetworkSettings();
  }, [bootstrapStatus, loadNetworkSettings]);

  const databaseSummary =
    bootstrapStatus === 'ready'
      ? databaseInfo
        ? `已就绪 · ${databaseInfo.tableCount} 张表`
        : '当前平台未启用'
      : bootstrapStatus === 'error'
        ? '初始化失败'
        : '初始化中';

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/profile');
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>

        <AppText variant="headline">设置</AppText>

        <View style={styles.headerSide} />
      </View>

      <SettingsSection title="阅读" first>
        <ListRow
          title="翻页模式"
          trailing={READER_MODE_LABELS[readerMode]}
          showDivider
          onPress={() => setSheet('readerMode')}
        />
        <ListRow
          title="字号"
          trailing={`${fontSize} pt`}
          showDivider
          onPress={() => setSheet('fontSize')}
        />
        <ListRow
          title="阅读主题"
          trailing={READER_THEME_LABELS[readerTheme]}
          onPress={() => setSheet('readerTheme')}
        />
      </SettingsSection>

      <SettingsSection title="通用">
        <ListRow
          title="外观"
          trailing={THEME_MODE_LABELS[themeMode]}
          showDivider
          onPress={() => setSheet('appearance')}
        />
        <ListRow title="书架设置" onPress={() => router.push('/bookshelf-settings')} />
      </SettingsSection>

      <SettingsSection title="缓存">
        <ListRow
          title="自动缓存"
          subtitle="阅读时自动预读后续与前向章节"
          showDivider={autoCacheEnabled}
          accessory={
            <Switch
              value={autoCacheEnabled}
              onValueChange={setAutoCacheEnabled}
              trackColor={{ false: theme.colors.separator, true: theme.colors.accent }}
              accessibilityLabel="自动缓存"
            />
          }
        />
        {autoCacheEnabled ? (
          <>
            <ListRow
              title="后续预读章数"
              trailing={`${autoCacheCount} 章`}
              showDivider
              onPress={() => setSheet('cacheCount')}
            />
            <ListRow
              title="前向预读章数"
              trailing={`${autoCachePreviousCount} 章`}
              onPress={() => setSheet('previousCacheCount')}
            />
          </>
        ) : null}
      </SettingsSection>

      <SettingsSection title="网络">
        <ListRow
          title="网络设置"
          trailing={`超时 ${networkSettings.requestTimeoutSeconds} 秒 · 并发 ${networkSettings.searchConcurrency}`}
          onPress={() => router.push('/network')}
        />
      </SettingsSection>

      <SettingsSection title="关于">
        <ListRow title="应用版本" trailing={`v${appVersion}`} showDivider />
        <ListRow title="本地数据库" trailing={databaseSummary} showDivider />
        <ListRow
          title="运行日志"
          subtitle="查看运行日志并导出诊断报告"
          onPress={() => router.push('/diagnostics')}
        />
      </SettingsSection>

      <ActionSheet
        visible={sheet === 'readerMode'}
        title="翻页模式"
        options={READER_MODE_ORDER.map((mode) => ({
          value: mode,
          label: READER_MODE_LABELS[mode],
        }))}
        value={readerMode}
        onSelect={setReaderMode}
        onClose={() => setSheet(null)}
      />

      <ActionSheet
        visible={sheet === 'readerTheme'}
        title="阅读主题"
        options={READER_THEME_ORDER.map((key) => ({ value: key, label: READER_THEME_LABELS[key] }))}
        value={readerTheme}
        onSelect={setReaderTheme}
        onClose={() => setSheet(null)}
      />

      <ActionSheet
        visible={sheet === 'fontSize'}
        title="正文字号"
        options={FONT_SIZE_OPTIONS}
        value={`${fontSize}`}
        onSelect={(value) => setFontSize(Number(value))}
        onClose={() => setSheet(null)}
      />

      <ActionSheet
        visible={sheet === 'cacheCount'}
        title="后续预读章数"
        options={AUTO_CACHE_COUNT_OPTIONS.map((count) => ({
          value: `${count}`,
          label: `${count} 章`,
        }))}
        value={`${autoCacheCount}`}
        onSelect={(value) => setAutoCacheCount(Number(value))}
        onClose={() => setSheet(null)}
      />

      <ActionSheet
        visible={sheet === 'previousCacheCount'}
        title="前向预读章数"
        options={AUTO_CACHE_COUNT_OPTIONS.map((count) => ({
          value: `${count}`,
          label: `${count} 章`,
        }))}
        value={`${autoCachePreviousCount}`}
        onSelect={(value) => setAutoCachePreviousCount(Number(value))}
        onClose={() => setSheet(null)}
      />

      <ActionSheet<ThemeMode>
        visible={sheet === 'appearance'}
        title="外观"
        options={THEME_OPTIONS}
        value={themeMode}
        onSelect={setThemeMode}
        onClose={() => setSheet(null)}
      />
    </Screen>
  );
}

interface SettingsSectionProps {
  title: string;
  /** 第一组紧挨标题栏，间距小一些 */
  first?: boolean;
}

function SettingsSection({
  title,
  first = false,
  children,
}: PropsWithChildren<SettingsSectionProps>) {
  const theme = useAppTheme();

  return (
    <View style={{ marginTop: first ? theme.spacing.md : theme.layout.sectionGap }}>
      <AppText
        variant="footnote"
        color="secondaryLabel"
        style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
      >
        {title}
      </AppText>

      <Card padded={false}>{children}</Card>
    </View>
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
});
