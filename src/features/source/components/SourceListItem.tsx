import { Pressable, StyleSheet, Switch, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { BookSource } from '@/domain';
import {
  BOOK_SELECTION_MARK_SIZE,
  BookSelectionMark,
} from '@/features/bookshelf/components/BookSelectionMark';
import {
  describeSourceHealthLevel,
  getSourceHealthLevel,
  type SourceHealthRecord,
} from '@/services/sourceHealth';
import { removeErrorCommentSegments } from '@/services/bookSources';
import { useAppTheme } from '@/theme';
import { withReaderColorAlpha } from '@/theme/readerTheme';
import { normalizeRespondTime } from '@/utils/timestamp';

interface SourceListItemProps {
  /** 只用到名称、地址、启用状态与最近错误，轻量选择列表的书源投影也能直接传入 */
  source: Pick<BookSource, 'id' | 'name' | 'url' | 'enabled'> & {
    lastError?: string | null;
    respondTime?: number | null;
    bookSourceComment?: string | null;
  };
  /** 连续失败次数与自动停用标记；不传时只按最近错误显示等级 */
  health?: SourceHealthRecord | null;
  groupName: string | null;
  showDivider?: boolean;
  onPress?: () => void;
  onToggle?: (enabled: boolean) => void;
  /** 选择模式下显示勾选标记并隐藏启用开关 */
  selectable?: boolean;
  selected?: boolean;
}

function stripScheme(url: string): string {
  return url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
}

/**
 * 书源列表项，版式对齐书架的列表项：
 * 第一行书源名称，第二行地址与分组，异常状态用小胶囊标出；普通模式右侧为启用开关，选择模式行首为勾选标记。
 * 自带左右内边距，放在无内边距的卡片里可直接铺满整行。
 */
export function SourceListItem({
  source,
  health = null,
  groupName,
  showDivider = false,
  onPress,
  onToggle,
  selectable = false,
  selected = false,
}: SourceListItemProps) {
  const theme = useAppTheme();
  const respondTime = normalizeRespondTime(source.respondTime);
  const respondText = respondTime !== null ? `${respondTime} ms` : null;
  const comment = removeErrorCommentSegments(source.bookSourceComment);
  const subtitle = [stripScheme(source.url), groupName ?? '未分组', respondText]
    .filter((item): item is string => Boolean(item))
    .join(' · ');
  const healthLevel = getSourceHealthLevel(
    { lastError: source.lastError ?? null },
    health ?? undefined,
  );
  const healthLabel = healthLevel === 'healthy' ? null : describeSourceHealthLevel(healthLevel);
  const healthColor = healthLevel === 'failed' ? 'danger' : 'warning';
  const isAutoDisabled = Boolean(health?.autoDisabled) && !source.enabled;
  // 分隔线与 iOS 列表一样从文字起始处开始，选择模式下行首多出勾选标记
  const markInset = selectable ? BOOK_SELECTION_MARK_SIZE + theme.spacing.md : 0;
  const dividerInset = theme.layout.cardPadding + markInset;

  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={`${source.name}，${source.enabled ? '已启用' : '已停用'}${
        healthLabel ? `，状态${healthLabel}` : ''
      }${isAutoDisabled ? '，已自动停用' : ''}`}
      accessibilityState={selectable ? { selected } : undefined}
      style={({ pressed }) => [
        styles.container,
        {
          paddingHorizontal: theme.layout.cardPadding,
          paddingVertical: theme.spacing.md,
          backgroundColor: pressed && onPress ? theme.colors.fill : 'transparent',
        },
      ]}
    >
      {selectable ? (
        <View style={{ marginRight: theme.spacing.md }}>
          <BookSelectionMark selected={selected} />
        </View>
      ) : null}

      <View style={styles.info}>
        <View style={styles.nameRow}>
          <AppText variant="headline" numberOfLines={1} style={styles.name}>
            {source.name}
          </AppText>

          {healthLabel ? (
            <View
              style={[
                styles.healthTag,
                {
                  backgroundColor: withReaderColorAlpha(theme.colors[healthColor], 0.14),
                  borderRadius: theme.radius.pill,
                },
              ]}
            >
              <AppText variant="caption2" color={healthColor}>
                {healthLabel}
              </AppText>
            </View>
          ) : null}
        </View>

        <AppText variant="subheadline" color="secondaryLabel" numberOfLines={1} style={styles.meta}>
          {subtitle}
        </AppText>

        {comment ? (
          <AppText variant="footnote" color="tertiaryLabel" numberOfLines={1} style={styles.meta}>
            {comment}
          </AppText>
        ) : null}

        {isAutoDisabled ? (
          <AppText variant="footnote" color="danger" numberOfLines={1} style={styles.meta}>
            已自动停用，可手动重新启用
          </AppText>
        ) : null}
      </View>

      {selectable ? null : (
        <Switch
          value={source.enabled}
          onValueChange={onToggle}
          disabled={!onToggle}
          trackColor={{ false: theme.colors.fill, true: theme.colors.accent }}
          ios_backgroundColor={theme.colors.fill}
          accessibilityLabel={`${source.name} 启用开关`}
        />
      )}

      {showDivider ? (
        <View
          pointerEvents="none"
          style={[
            styles.divider,
            {
              left: dividerInset,
              height: theme.layout.hairline,
              backgroundColor: theme.colors.separator,
            },
          ]}
        />
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  info: {
    flex: 1,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  name: {
    flexShrink: 1,
  },
  meta: {
    marginTop: 2,
  },
  healthTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  divider: {
    position: 'absolute',
    right: 0,
    bottom: 0,
  },
});
