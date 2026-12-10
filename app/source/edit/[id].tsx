import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, ChevronRight, Server } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';

import { ActionSheet, type ActionSheetOption } from '@/components/ui/ActionSheet';
import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import type { BookSourceGroup } from '@/domain';
import { loadBookSource, loadSourceGroups, updateBookSource } from '@/services/bookSources';
import { useAppTheme } from '@/theme';
import type { AsyncStatus } from '@/types';
import { getErrorMessage } from '@/utils/errors';

const NO_GROUP = '__none__';

export default function SourceEditScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const sourceId = typeof params.id === 'string' ? params.id : '';
  const missingSource = sourceId.length === 0;

  const [loadState, setLoadState] = useState<{ status: AsyncStatus; error: string | null }>({
    status: 'idle',
    error: null,
  });
  const [reloadToken, setReloadToken] = useState(0);
  const [groups, setGroups] = useState<BookSourceGroup[]>([]);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [groupId, setGroupId] = useState<string | null>(null);
  const [weight, setWeight] = useState('0');
  const [groupSheetOpen, setGroupSheetOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!sourceId) {
      return;
    }

    let active = true;

    Promise.all([loadBookSource(sourceId), loadSourceGroups()])
      .then(([detail, groupList]) => {
        if (!active) {
          return;
        }

        setGroups(groupList);
        setName(detail.source.name);
        setUrl(detail.source.url);
        setGroupId(detail.source.groupId);
        setWeight(String(detail.source.weight));
        setLoadState({ status: 'success', error: null });
      })
      .catch((loadError) => {
        if (!active) {
          return;
        }

        setLoadState({ status: 'error', error: getErrorMessage(loadError) });
      });

    return () => {
      active = false;
    };
  }, [sourceId, reloadToken]);

  const status: AsyncStatus = missingSource
    ? 'error'
    : loadState.status === 'error'
      ? 'error'
      : loadState.status === 'success'
        ? 'success'
        : 'loading';
  const error = missingSource ? '缺少书源参数' : loadState.error;

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/sources');
  };

  const retry = () => {
    setLoadState({ status: 'loading', error: null });
    setReloadToken((token) => token + 1);
  };

  const groupOptions = useMemo<ActionSheetOption<string>[]>(
    () => [
      { value: NO_GROUP, label: '未分组' },
      ...groups.map((group) => ({ value: group.id, label: group.name })),
    ],
    [groups],
  );

  const groupLabel = groupId
    ? (groups.find((group) => group.id === groupId)?.name ?? '未分组')
    : '未分组';

  const handleSave = async () => {
    if (saving || missingSource) {
      return;
    }

    const trimmedName = name.trim();
    const trimmedUrl = url.trim();

    if (!trimmedName) {
      Alert.alert('无法保存', '书源名称不能为空');
      return;
    }

    if (!trimmedUrl) {
      Alert.alert('无法保存', '书源地址不能为空');
      return;
    }

    const parsedWeight = Number.parseInt(weight.trim(), 10);

    setSaving(true);

    try {
      await updateBookSource(sourceId, {
        name: trimmedName,
        url: trimmedUrl,
        groupId,
        weight: Number.isFinite(parsedWeight) ? parsedWeight : 0,
      });
      router.back();
    } catch (saveError) {
      Alert.alert('保存失败', getErrorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        <AppText variant="headline">编辑书源</AppText>
        <View style={styles.headerPlaceholder} />
      </View>

      {status === 'error' ? (
        <EmptyState
          icon={Server}
          title="书源加载失败"
          description={error ?? '请稍后重试'}
          actionLabel="重试"
          onActionPress={retry}
        />
      ) : status !== 'success' ? (
        <View style={[styles.loading, { paddingVertical: theme.spacing.huge }]}>
          <ActivityIndicator color={theme.colors.accent} />
          <AppText variant="footnote" color="secondaryLabel">
            正在读取书源
          </AppText>
        </View>
      ) : (
        <>
          <Card style={{ marginTop: theme.spacing.xl, gap: theme.spacing.lg }}>
            <FormField
              label="书源名称"
              value={name}
              onChangeText={setName}
              placeholder="书源名称"
            />

            <FormField
              label="书源地址"
              value={url}
              onChangeText={setUrl}
              placeholder="https://example.com"
              keyboardType="url"
              autoCapitalize="none"
            />

            <View>
              <AppText variant="footnote" color="secondaryLabel">
                分组
              </AppText>

              <Pressable
                onPress={() => setGroupSheetOpen(true)}
                accessibilityRole="button"
                accessibilityLabel="选择分组"
                style={({ pressed }) => [
                  styles.groupRow,
                  {
                    backgroundColor: theme.colors.fill,
                    borderRadius: theme.radius.sm,
                    paddingHorizontal: theme.spacing.md,
                    marginTop: theme.spacing.xs,
                    opacity: pressed ? 0.65 : 1,
                  },
                ]}
              >
                <AppText variant="body">{groupLabel}</AppText>
                <ChevronRight size={18} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
              </Pressable>
            </View>

            <FormField
              label="权重"
              value={weight}
              onChangeText={setWeight}
              placeholder="0"
              keyboardType="number-pad"
              hint="数字越大，在书源列表中越靠前"
            />
          </Card>

          <View style={{ marginTop: theme.spacing.xl }}>
            <AppButton
              label={saving ? '保存中' : '保存修改'}
              onPress={handleSave}
              disabled={saving}
            />
          </View>

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: theme.spacing.md }}>
            名称、地址、分组与权重会同步写入原始配置；搜索、目录、正文等规则字段保持不变。
          </AppText>
        </>
      )}

      <ActionSheet<string>
        visible={groupSheetOpen}
        title="选择分组"
        options={groupOptions}
        value={groupId ?? NO_GROUP}
        onSelect={(value) => setGroupId(value === NO_GROUP ? null : value)}
        onClose={() => setGroupSheetOpen(false)}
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
  headerPlaceholder: {
    width: 36,
    height: 36,
  },
  loading: {
    alignItems: 'center',
    gap: 8,
  },
  groupRow: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
});
