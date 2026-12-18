import { useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Alert, StyleSheet, Switch, View } from 'react-native';

import { ActionSheet } from '@/components/ui/ActionSheet';
import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { Screen } from '@/components/ui/Screen';
import {
  BOOKSHELF_UPDATE_COUNT_DEFAULT,
  BOOKSHELF_UPDATE_COUNT_MAX,
  BOOKSHELF_UPDATE_COUNT_MIN,
  DEFAULT_BOOKSHELF_UPDATE_SETTINGS,
  loadBookshelfUpdateSettings,
  saveBookshelfUpdateSettings,
} from '@/services/bookshelfUpdate';
import {
  DEFAULT_STARTUP_SETTINGS,
  STARTUP_HOME_PAGE_LABELS,
  STARTUP_HOME_PAGE_ORDER,
  loadStartupSettings,
  saveStartupSettings,
  type StartupHomePage,
} from '@/services/startupSettings';
import {
  BOOKSHELF_SORT_LABELS,
  BOOKSHELF_SORT_ORDER,
  useBookshelfStore,
  type BookshelfSortKey,
} from '@/stores/bookshelfStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

type SheetKey = 'homePage' | 'sortKey' | null;

/**
 * 书架设置。
 *
 * 启动行为控制冷启动进入的页面与书架初始排序（默认排序只在书架未手动切换过排序时生效）；
 * 启动自动更新在每次冷启动、数据库就绪后于后台检查在线书的新章节，可只检查已读至最新章的书；
 * 自动下载新章随后只缓存本次发现的新章，每本数量受上限约束。
 */
export default function BookshelfSettingsScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [startupHomePage, setStartupHomePage] = useState<StartupHomePage>(
    DEFAULT_STARTUP_SETTINGS.defaultHomePage,
  );
  const [defaultSortKey, setDefaultSortKey] = useState<BookshelfSortKey>(
    DEFAULT_STARTUP_SETTINGS.defaultBookshelfSortKey,
  );
  const [autoUpdateOnLaunch, setAutoUpdateOnLaunch] = useState(
    DEFAULT_BOOKSHELF_UPDATE_SETTINGS.autoUpdateOnLaunch,
  );
  const [onlyUpdateRead, setOnlyUpdateRead] = useState(
    DEFAULT_BOOKSHELF_UPDATE_SETTINGS.onlyUpdateRead,
  );
  const [autoDownloadNewChapters, setAutoDownloadNewChapters] = useState(
    DEFAULT_BOOKSHELF_UPDATE_SETTINGS.autoDownloadNewChapters,
  );
  const [countText, setCountText] = useState(
    `${DEFAULT_BOOKSHELF_UPDATE_SETTINGS.autoDownloadCount}`,
  );
  const [sheet, setSheet] = useState<SheetKey>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    let active = true;

    Promise.all([loadBookshelfUpdateSettings(), loadStartupSettings()])
      .then(([updateSettings, startupSettings]) => {
        if (!active) {
          return;
        }

        setAutoUpdateOnLaunch(updateSettings.autoUpdateOnLaunch);
        setOnlyUpdateRead(updateSettings.onlyUpdateRead);
        setAutoDownloadNewChapters(updateSettings.autoDownloadNewChapters);
        setCountText(`${updateSettings.autoDownloadCount}`);
        setStartupHomePage(startupSettings.defaultHomePage);
        setDefaultSortKey(startupSettings.defaultBookshelfSortKey);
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

    const autoDownloadCount = Number.parseInt(countText.trim(), 10);

    if (
      !Number.isFinite(autoDownloadCount) ||
      autoDownloadCount < BOOKSHELF_UPDATE_COUNT_MIN ||
      autoDownloadCount > BOOKSHELF_UPDATE_COUNT_MAX
    ) {
      Alert.alert(
        '自动下载章节数',
        `请填写 ${BOOKSHELF_UPDATE_COUNT_MIN} 到 ${BOOKSHELF_UPDATE_COUNT_MAX} 之间的整数`,
      );
      return;
    }

    setSaving(true);

    try {
      const [savedUpdate, savedStartup] = await Promise.all([
        saveBookshelfUpdateSettings({
          autoUpdateOnLaunch,
          onlyUpdateRead,
          autoDownloadNewChapters,
          autoDownloadCount,
        }),
        saveStartupSettings({
          defaultHomePage: startupHomePage,
          defaultBookshelfSortKey: defaultSortKey,
        }),
      ]);

      setAutoUpdateOnLaunch(savedUpdate.autoUpdateOnLaunch);
      setOnlyUpdateRead(savedUpdate.onlyUpdateRead);
      setAutoDownloadNewChapters(savedUpdate.autoDownloadNewChapters);
      setCountText(`${savedUpdate.autoDownloadCount}`);
      setStartupHomePage(savedStartup.defaultHomePage);
      setDefaultSortKey(savedStartup.defaultBookshelfSortKey);

      // 用户还没在书架手动切换过排序时，新的默认排序立即生效
      if (!useBookshelfStore.getState().sortCustomized) {
        useBookshelfStore.setState({ sortKey: savedStartup.defaultBookshelfSortKey });
      }

      setStatus('已保存，启动页在下次启动生效');
    } catch (error) {
      Alert.alert('保存失败', getErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>

        <AppText variant="headline">书架设置</AppText>

        <View style={styles.headerSide} />
      </View>

      <View style={{ marginTop: theme.spacing.md }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          启动行为
        </AppText>

        <Card padded={false}>
          <ListRow
            title="启动页面"
            trailing={STARTUP_HOME_PAGE_LABELS[startupHomePage]}
            showDivider
            onPress={() => setSheet('homePage')}
          />
          <ListRow
            title="默认书架排序"
            subtitle="仅在书架未手动切换过排序时生效"
            trailing={BOOKSHELF_SORT_LABELS[defaultSortKey]}
            onPress={() => setSheet('sortKey')}
          />
        </Card>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          自动更新
        </AppText>

        <Card padded={false}>
          <ListRow
            title="启动时自动更新"
            subtitle="每次打开应用后在后台检查在线书的新章节"
            showDivider
            accessory={
              <Switch
                value={autoUpdateOnLaunch}
                onValueChange={(value) => {
                  setAutoUpdateOnLaunch(value);
                  setStatus('');
                }}
                trackColor={{ false: theme.colors.separator, true: theme.colors.accent }}
                accessibilityLabel="启动时自动更新"
              />
            }
          />

          <ListRow
            title="仅更新已读至最新章的书"
            subtitle="已经读到最后一章的在线书才会检查更新"
            showDivider
            accessory={
              <Switch
                value={onlyUpdateRead}
                disabled={!autoUpdateOnLaunch}
                onValueChange={(value) => {
                  setOnlyUpdateRead(value);
                  setStatus('');
                }}
                style={{ opacity: autoUpdateOnLaunch ? 1 : 0.4 }}
                trackColor={{ false: theme.colors.separator, true: theme.colors.accent }}
                accessibilityLabel="自动更新仅检查已读至最新章的书"
              />
            }
          />

          <ListRow
            title="自动下载新章"
            subtitle="发现新章节后自动缓存正文，无需打开阅读页"
            accessory={
              <Switch
                value={autoDownloadNewChapters}
                onValueChange={(value) => {
                  setAutoDownloadNewChapters(value);
                  setStatus('');
                }}
                trackColor={{ false: theme.colors.separator, true: theme.colors.accent }}
                accessibilityLabel="自动下载新章"
              />
            }
          />
        </Card>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          下载范围
        </AppText>

        <Card>
          <FormField
            label="每本最多下载章节数"
            value={countText}
            onChangeText={(value) => {
              setCountText(value);
              setStatus('');
            }}
            keyboardType="number-pad"
            hint={`${BOOKSHELF_UPDATE_COUNT_MIN}-${BOOKSHELF_UPDATE_COUNT_MAX} 章，默认 ${BOOKSHELF_UPDATE_COUNT_DEFAULT} 章；只缓存本次检查发现的新章节`}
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

      <AppText
        variant="caption1"
        color="tertiaryLabel"
        style={{ marginTop: theme.spacing.lg, marginLeft: theme.spacing.xs }}
      >
        自动更新只在冷启动时执行一次；书架页的「检查更新」仍可随时手动检查全部在线书。
      </AppText>

      <ActionSheet<StartupHomePage>
        visible={sheet === 'homePage'}
        title="启动页面"
        options={STARTUP_HOME_PAGE_ORDER.map((page) => ({
          value: page,
          label: STARTUP_HOME_PAGE_LABELS[page],
        }))}
        value={startupHomePage}
        onSelect={(page) => {
          setStartupHomePage(page);
          setStatus('');
        }}
        onClose={() => setSheet(null)}
      />

      <ActionSheet<BookshelfSortKey>
        visible={sheet === 'sortKey'}
        title="默认书架排序"
        options={BOOKSHELF_SORT_ORDER.map((key) => ({
          value: key,
          label: BOOKSHELF_SORT_LABELS[key],
        }))}
        value={defaultSortKey}
        onSelect={(key) => {
          setDefaultSortKey(key);
          setStatus('');
        }}
        onClose={() => setSheet(null)}
      />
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
});
