import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import {
  Bookmark,
  BookOpen,
  CircleUserRound,
  Clock,
  Database,
  Download,
  FileText,
  Filter,
  Globe,
  HardDrive,
  Highlighter,
  Layers,
  LibraryBig,
  MoonStar,
  Palette,
  Rss,
  RefreshCw,
  Type,
  Volume2,
} from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { ActionSheet, type ActionSheetOption } from '@/components/ui/ActionSheet';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { ListRow } from '@/components/ui/ListRow';
import { Screen } from '@/components/ui/Screen';
import { useAppStore } from '@/stores/appStore';
import {
  AUTO_CACHE_COUNT_OPTIONS,
  READER_MODE_LABELS,
  READER_MODE_ORDER,
  READER_THEME_LABELS,
  READER_THEME_ORDER,
  useReaderSettingsStore,
} from '@/stores/readerSettingsStore';
import { useDictRulesStore } from '@/stores/dictRulesStore';
import { useHighlightTagRulesStore } from '@/stores/highlightTagRulesStore';
import { useNetworkSettingsStore } from '@/stores/networkSettingsStore';
import { useReplaceRulesStore } from '@/stores/replaceRulesStore';
import { useRssSourcesStore } from '@/stores/rssSourcesStore';
import { useTxtTocRulesStore } from '@/stores/txtTocRulesStore';
import {
  THEME_MODE_LABELS,
  THEME_MODE_ORDER,
  useThemeStore,
  type ThemeMode,
} from '@/stores/themeStore';
import { useAppTheme } from '@/theme';

type SheetKey =
  'readerMode' | 'readerTheme' | 'fontSize' | 'appearance' | 'autoCache' | 'cacheCount' | null;

const FONT_SIZE_OPTIONS: readonly ActionSheetOption[] = [14, 16, 18, 20, 22, 24].map((size) => ({
  value: `${size}`,
  label: `${size} pt`,
}));

const THEME_OPTIONS: readonly ActionSheetOption<ThemeMode>[] = THEME_MODE_ORDER.map((mode) => ({
  value: mode,
  label: THEME_MODE_LABELS[mode],
}));

export default function ProfileScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [sheet, setSheet] = useState<SheetKey>(null);

  const appVersion = Constants.expoConfig?.version ?? '0.1.6';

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
  const setAutoCacheEnabled = useReaderSettingsStore((state) => state.setAutoCacheEnabled);
  const setAutoCacheCount = useReaderSettingsStore((state) => state.setAutoCacheCount);

  const bootstrapStatus = useAppStore((state) => state.bootstrapStatus);
  const databaseInfo = useAppStore((state) => state.databaseInfo);

  const replaceRules = useReplaceRulesStore((state) => state.rules);
  const loadReplaceRules = useReplaceRulesStore((state) => state.load);

  useEffect(() => {
    // 与 TXT 目录规则一致：数据库就绪后再读，避免读取失败被当成「没有规则」
    if (bootstrapStatus !== 'ready') {
      return;
    }

    void loadReplaceRules();
  }, [bootstrapStatus, loadReplaceRules]);

  const enabledReplaceRuleCount = replaceRules.filter((rule) => rule.enabled).length;

  const txtTocRules = useTxtTocRulesStore((state) => state.rules);
  const loadTxtTocRules = useTxtTocRulesStore((state) => state.load);

  useEffect(() => {
    // 数据库就绪后再读，避免首次读取失败被当成「没有规则」而回退内置规则
    if (bootstrapStatus !== 'ready') {
      return;
    }

    void loadTxtTocRules();
  }, [bootstrapStatus, loadTxtTocRules]);

  const enabledTxtTocRuleCount = txtTocRules.filter((rule) => rule.enabled).length;

  const highlightTagRules = useHighlightTagRulesStore((state) => state.rules);
  const loadHighlightTagRules = useHighlightTagRulesStore((state) => state.load);

  useEffect(() => {
    if (bootstrapStatus !== 'ready') {
      return;
    }

    void loadHighlightTagRules();
  }, [bootstrapStatus, loadHighlightTagRules]);

  const enabledHighlightTagCount = highlightTagRules.filter((rule) => rule.enabled).length;

  const dictRules = useDictRulesStore((state) => state.rules);
  const loadDictRules = useDictRulesStore((state) => state.load);

  useEffect(() => {
    if (bootstrapStatus !== 'ready') {
      return;
    }

    void loadDictRules();
  }, [bootstrapStatus, loadDictRules]);

  const enabledDictCount = dictRules.filter((rule) => rule.enabled).length;

  const rssSources = useRssSourcesStore((state) => state.sources);
  const loadRssSources = useRssSourcesStore((state) => state.load);

  useEffect(() => {
    if (bootstrapStatus !== 'ready') {
      return;
    }

    void loadRssSources();
  }, [bootstrapStatus, loadRssSources]);

  const enabledRssSourceCount = rssSources.filter((source) => source.enabled).length;

  const networkSettings = useNetworkSettingsStore((state) => state.settings);
  const loadNetworkSettings = useNetworkSettingsStore((state) => state.load);

  useEffect(() => {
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

  return (
    <Screen scroll>
      <View style={{ paddingTop: theme.spacing.md }}>
        <AppText variant="largeTitle">我的</AppText>
      </View>

      <Card style={[styles.profileCard, { marginTop: theme.spacing.lg }]}>
        <View
          style={[
            styles.avatar,
            { backgroundColor: theme.colors.accentSoft, borderRadius: theme.radius.pill },
          ]}
        >
          <CircleUserRound size={28} color={theme.colors.accent} strokeWidth={1.9} />
        </View>

        <View style={[styles.profileInfo, { marginLeft: theme.spacing.md }]}>
          <AppText variant="title3">ReadFlow</AppText>
          <AppText variant="footnote" color="secondaryLabel">
            本地优先的阅读空间
          </AppText>
        </View>

        <AppText variant="caption1" color="tertiaryLabel">
          v{appVersion}
        </AppText>
      </Card>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          阅读
        </AppText>

        <Card padded={false}>
          <ListRow
            icon={BookOpen}
            title="翻页模式"
            trailing={READER_MODE_LABELS[readerMode]}
            showDivider
            onPress={() => setSheet('readerMode')}
          />
          <ListRow
            icon={Type}
            title="字号"
            trailing={`${fontSize} pt`}
            showDivider
            onPress={() => setSheet('fontSize')}
          />
          <ListRow
            icon={Palette}
            title="阅读主题"
            trailing={READER_THEME_LABELS[readerTheme]}
            showDivider
            onPress={() => setSheet('readerTheme')}
          />
          <ListRow
            icon={MoonStar}
            title="外观"
            trailing={THEME_MODE_LABELS[themeMode]}
            showDivider
            onPress={() => setSheet('appearance')}
          />
          <ListRow
            icon={Filter}
            title="替换净化"
            subtitle="按规则去掉广告、水印与重复内容"
            trailing={`${enabledReplaceRuleCount} 条`}
            showDivider
            onPress={() => router.push('/replace-rules')}
          />
          <ListRow
            icon={FileText}
            title="TXT 目录规则"
            subtitle="导入 TXT 时的分章正则"
            trailing={`${enabledTxtTocRuleCount} 条`}
            showDivider
            onPress={() => router.push('/txt-toc-rules')}
          />
          <ListRow
            icon={Highlighter}
            title="高亮标签规则"
            subtitle="按书源正文里的内联标签着色"
            trailing={`${enabledHighlightTagCount} 条`}
            showDivider
            onPress={() => router.push('/highlight-tag-rules')}
          />
          <ListRow
            icon={BookOpen}
            title="词典规则"
            subtitle="长按选词后用内置浏览器查询"
            trailing={`${enabledDictCount} 个`}
            showDivider
            onPress={() => router.push('/dict-rules')}
          />
          <ListRow
            icon={Volume2}
            title="朗读引擎"
            subtitle="Edge 在线语音与自定义 HTTP TTS 引擎"
            showDivider
            onPress={() => router.push('/tts-engines')}
          />
          <ListRow
            icon={Rss}
            title="RSS 订阅"
            subtitle="订阅源管理、文章阅读、收藏与转书籍"
            trailing={`${enabledRssSourceCount} 个`}
            showDivider
            onPress={() => router.push('/rss')}
          />
          <ListRow
            icon={LibraryBig}
            title="本地书籍"
            subtitle="TXT / EPUB 导入的书籍"
            showDivider
            onPress={() => router.push('/local-books')}
          />
          <ListRow
            icon={Clock}
            title="阅读历史"
            subtitle="按最近阅读时间查看各本书的记录"
            showDivider
            onPress={() => router.push('/reading-history')}
          />
          <ListRow
            icon={Bookmark}
            title="书签"
            subtitle="全部书籍的书签、原文摘录与备注"
            showDivider
            onPress={() => router.push('/bookmarks')}
          />
          <ListRow
            icon={Highlighter}
            title="划线"
            subtitle="全部书籍的划线、样式与备注"
            onPress={() => router.push('/highlights')}
          />
        </Card>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          缓存
        </AppText>

        <Card padded={false}>
          <ListRow
            icon={Download}
            title="自动缓存"
            subtitle="阅读时自动缓存后续章节"
            trailing={autoCacheEnabled ? '已开启' : '已关闭'}
            showDivider
            onPress={() => setSheet('autoCache')}
          />
          <ListRow
            icon={Layers}
            title="缓存章节数"
            trailing={`${autoCacheCount} 章`}
            showDivider
            onPress={() => setSheet('cacheCount')}
          />
          <ListRow
            icon={Download}
            title="离线管理"
            subtitle="整本书离线缓存、取消任务与占用管理"
            showDivider
            onPress={() => router.push('/offline-books')}
          />
          <ListRow
            icon={RefreshCw}
            title="书架设置"
            subtitle="启动自动更新与自动下载新章"
            showDivider
            onPress={() => router.push('/bookshelf-settings')}
          />
          <ListRow
            icon={HardDrive}
            title="存储管理"
            subtitle="正文缓存、文件占用与数据库整理"
            onPress={() => router.push('/storage')}
          />
        </Card>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          网络
        </AppText>

        <Card padded={false}>
          <ListRow
            icon={Globe}
            title="网络设置"
            subtitle="User-Agent、请求超时与搜索并发"
            trailing={`超时 ${networkSettings.requestTimeoutSeconds} 秒 · 并发 ${networkSettings.searchConcurrency}`}
            onPress={() => router.push('/network')}
          />
        </Card>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          数据
        </AppText>

        <Card padded={false}>
          <ListRow
            icon={Database}
            title="本地数据库"
            subtitle="SQLite · 迁移版本随应用升级"
            trailing={databaseSummary}
            showDivider
            onPress={() => Alert.alert('本地数据库', databaseSummary)}
          />
          <ListRow
            icon={HardDrive}
            title="数据备份与恢复"
            subtitle="本地备份、WebDAV、导入安卓备份与书单"
            onPress={() => router.push('/backup')}
          />
        </Card>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          关于
        </AppText>

        <Card padded={false}>
          <ListRow title="应用版本" trailing={`v${appVersion}`} showDivider />
          <ListRow title="架构版本" trailing="V1.0 · Phase 1" />
        </Card>
      </View>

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
        visible={sheet === 'autoCache'}
        title="自动缓存"
        options={[
          { value: 'on', label: '开启' },
          { value: 'off', label: '关闭' },
        ]}
        value={autoCacheEnabled ? 'on' : 'off'}
        onSelect={(value) => setAutoCacheEnabled(value === 'on')}
        onClose={() => setSheet(null)}
      />

      <ActionSheet
        visible={sheet === 'cacheCount'}
        title="自动缓存的章节数"
        options={AUTO_CACHE_COUNT_OPTIONS.map((count) => ({
          value: `${count}`,
          label: `${count} 章`,
        }))}
        value={`${autoCacheCount}`}
        onSelect={(value) => setAutoCacheCount(Number(value))}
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

const styles = StyleSheet.create({
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatar: {
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileInfo: {
    flex: 1,
    gap: 2,
  },
});
