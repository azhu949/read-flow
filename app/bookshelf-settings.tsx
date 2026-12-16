import { useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Alert, StyleSheet, Switch, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import {
  BOOKSHELF_UPDATE_COUNT_DEFAULT,
  BOOKSHELF_UPDATE_COUNT_MAX,
  BOOKSHELF_UPDATE_COUNT_MIN,
  DEFAULT_BOOKSHELF_UPDATE_SETTINGS,
  loadBookshelfUpdateSettings,
  saveBookshelfUpdateSettings,
} from '@/services/bookshelfUpdate';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * 书架设置。
 *
 * 启动自动更新在每次冷启动、数据库就绪后于后台检查在线书的新章节；
 * 自动下载新章随后只缓存本次发现的新章，每本数量受上限约束。
 */
export default function BookshelfSettingsScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [autoUpdateOnLaunch, setAutoUpdateOnLaunch] = useState(
    DEFAULT_BOOKSHELF_UPDATE_SETTINGS.autoUpdateOnLaunch,
  );
  const [autoDownloadNewChapters, setAutoDownloadNewChapters] = useState(
    DEFAULT_BOOKSHELF_UPDATE_SETTINGS.autoDownloadNewChapters,
  );
  const [countText, setCountText] = useState(
    `${DEFAULT_BOOKSHELF_UPDATE_SETTINGS.autoDownloadCount}`,
  );
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    let active = true;

    loadBookshelfUpdateSettings()
      .then((value) => {
        if (!active) {
          return;
        }

        setAutoUpdateOnLaunch(value.autoUpdateOnLaunch);
        setAutoDownloadNewChapters(value.autoDownloadNewChapters);
        setCountText(`${value.autoDownloadCount}`);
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
      const saved = await saveBookshelfUpdateSettings({
        autoUpdateOnLaunch,
        autoDownloadNewChapters,
        autoDownloadCount,
      });

      setAutoUpdateOnLaunch(saved.autoUpdateOnLaunch);
      setAutoDownloadNewChapters(saved.autoDownloadNewChapters);
      setCountText(`${saved.autoDownloadCount}`);
      setStatus('已保存，下次启动生效');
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
          自动更新
        </AppText>

        <Card padded={false}>
          <View
            style={[
              styles.optionRow,
              {
                paddingVertical: theme.spacing.md,
                paddingHorizontal: theme.layout.cardPadding,
                borderBottomWidth: theme.layout.hairline,
                borderBottomColor: theme.colors.separator,
              },
            ]}
          >
            <View style={styles.optionText}>
              <AppText variant="body">启动时自动更新</AppText>
              <AppText variant="caption1" color="secondaryLabel" style={{ marginTop: 2 }}>
                每次打开应用后在后台检查在线书的新章节
              </AppText>
            </View>

            <Switch
              value={autoUpdateOnLaunch}
              onValueChange={(value) => {
                setAutoUpdateOnLaunch(value);
                setStatus('');
              }}
              trackColor={{ false: theme.colors.separator, true: theme.colors.accent }}
              accessibilityLabel="启动时自动更新"
            />
          </View>

          <View
            style={[
              styles.optionRow,
              {
                paddingVertical: theme.spacing.md,
                paddingHorizontal: theme.layout.cardPadding,
              },
            ]}
          >
            <View style={styles.optionText}>
              <AppText variant="body">自动下载新章</AppText>
              <AppText variant="caption1" color="secondaryLabel" style={{ marginTop: 2 }}>
                发现新章节后自动缓存正文，无需打开阅读页
              </AppText>
            </View>

            <Switch
              value={autoDownloadNewChapters}
              onValueChange={(value) => {
                setAutoDownloadNewChapters(value);
                setStatus('');
              }}
              trackColor={{ false: theme.colors.separator, true: theme.colors.accent }}
              accessibilityLabel="自动下载新章"
            />
          </View>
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
        自动更新只在冷启动时执行一次；书架页的「检查更新」仍可随时手动触发。
      </AppText>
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
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  optionText: {
    flex: 1,
  },
});
