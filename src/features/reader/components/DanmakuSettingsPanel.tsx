/**
 * 弹幕设置面板（缺口 83）：开关、字号、透明度、速度与关键词屏蔽。
 *
 * 颜色由调用方传入，供阅读页弹层面板（浅色/跟随主题）与视频播放器内嵌面板（深色）共用。
 */

import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Switch, TextInput, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import {
  DANMAKU_FONT_SIZE_RANGE,
  DANMAKU_OPACITY_RANGE,
  DANMAKU_SPEED_RANGE,
  formatDanmakuKeywords,
  parseDanmakuKeywords,
  type DanmakuSettings,
} from '@/features/reader/danmakuSettings';

export interface DanmakuSettingsPanelColors {
  text: string;
  mutedText: string;
  surface: string;
  border: string;
  accent: string;
}

export interface DanmakuSettingsPanelProps {
  settings: DanmakuSettings;
  /** 传入完整的新设置对象（调用方负责持久化） */
  onChange: (next: DanmakuSettings) => void;
  colors: DanmakuSettingsPanelColors;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

interface StepperRowProps {
  label: string;
  value: string;
  canDecrease: boolean;
  canIncrease: boolean;
  colors: DanmakuSettingsPanelColors;
  onDecrease: () => void;
  onIncrease: () => void;
}

function StepperRow({
  label,
  value,
  canDecrease,
  canIncrease,
  colors,
  onDecrease,
  onIncrease,
}: StepperRowProps) {
  return (
    <View style={styles.row}>
      <AppText variant="callout" style={{ color: colors.text }}>
        {label}
      </AppText>

      <View style={styles.stepper}>
        <Pressable
          onPress={onDecrease}
          disabled={!canDecrease}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={`减小${label}`}
          style={[
            styles.stepperButton,
            { borderColor: colors.border, opacity: canDecrease ? 1 : 0.35 },
          ]}
        >
          <AppText variant="callout" style={{ color: colors.text }}>
            -
          </AppText>
        </Pressable>

        <AppText variant="callout" style={[styles.stepperValue, { color: colors.mutedText }]}>
          {value}
        </AppText>

        <Pressable
          onPress={onIncrease}
          disabled={!canIncrease}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={`增大${label}`}
          style={[
            styles.stepperButton,
            { borderColor: colors.border, opacity: canIncrease ? 1 : 0.35 },
          ]}
        >
          <AppText variant="callout" style={{ color: colors.text }}>
            +
          </AppText>
        </Pressable>
      </View>
    </View>
  );
}

export function DanmakuSettingsPanel({ settings, onChange, colors }: DanmakuSettingsPanelProps) {
  const [keywordText, setKeywordText] = useState(() =>
    formatDanmakuKeywords(settings.blockedKeywords),
  );
  /** 输入框是否聚焦与是否有未提交改动：仅在用户未编辑时跟随外部设置同步 */
  const focusedRef = useRef(false);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (focusedRef.current && dirtyRef.current) {
      return;
    }

    dirtyRef.current = false;
    setKeywordText(formatDanmakuKeywords(settings.blockedKeywords));
  }, [settings.blockedKeywords]);

  const applyKeywords = () => {
    dirtyRef.current = false;
    onChange({ ...settings, blockedKeywords: parseDanmakuKeywords(keywordText) });
  };

  const changeFontSize = (delta: number) => {
    onChange({
      ...settings,
      fontSize: clamp(
        settings.fontSize + delta,
        DANMAKU_FONT_SIZE_RANGE.min,
        DANMAKU_FONT_SIZE_RANGE.max,
      ),
    });
  };

  const changeOpacity = (delta: number) => {
    const next = clamp(
      settings.opacity + delta,
      DANMAKU_OPACITY_RANGE.min,
      DANMAKU_OPACITY_RANGE.max,
    );

    onChange({ ...settings, opacity: Math.round(next * 100) / 100 });
  };

  const changeSpeed = (delta: number) => {
    onChange({
      ...settings,
      speed: clamp(settings.speed + delta, DANMAKU_SPEED_RANGE.min, DANMAKU_SPEED_RANGE.max),
    });
  };

  return (
    <View style={[styles.root, { borderColor: colors.border, backgroundColor: colors.surface }]}>
      <View style={styles.row}>
        <AppText variant="callout" style={{ color: colors.text }}>
          显示弹幕
        </AppText>

        <Switch
          value={settings.enabled}
          onValueChange={(value) => onChange({ ...settings, enabled: value })}
          trackColor={{ false: colors.border, true: colors.accent }}
          ios_backgroundColor={colors.border}
          accessibilityLabel="显示弹幕"
        />
      </View>

      <StepperRow
        label="字号"
        value={`${settings.fontSize}`}
        canDecrease={settings.fontSize > DANMAKU_FONT_SIZE_RANGE.min}
        canIncrease={settings.fontSize < DANMAKU_FONT_SIZE_RANGE.max}
        colors={colors}
        onDecrease={() => changeFontSize(-DANMAKU_FONT_SIZE_RANGE.step)}
        onIncrease={() => changeFontSize(DANMAKU_FONT_SIZE_RANGE.step)}
      />

      <StepperRow
        label="透明度"
        value={`${Math.round(settings.opacity * 100)}%`}
        canDecrease={settings.opacity > DANMAKU_OPACITY_RANGE.min + 0.001}
        canIncrease={settings.opacity < DANMAKU_OPACITY_RANGE.max - 0.001}
        colors={colors}
        onDecrease={() => changeOpacity(-DANMAKU_OPACITY_RANGE.step)}
        onIncrease={() => changeOpacity(DANMAKU_OPACITY_RANGE.step)}
      />

      <StepperRow
        label="速度"
        value={`${settings.speed} px/s`}
        canDecrease={settings.speed > DANMAKU_SPEED_RANGE.min}
        canIncrease={settings.speed < DANMAKU_SPEED_RANGE.max}
        colors={colors}
        onDecrease={() => changeSpeed(-DANMAKU_SPEED_RANGE.step)}
        onIncrease={() => changeSpeed(DANMAKU_SPEED_RANGE.step)}
      />

      <View style={styles.keywordBlock}>
        <AppText variant="caption1" style={{ color: colors.mutedText }}>
          关键词屏蔽（逗号或空格分隔）
        </AppText>

        <View style={styles.keywordRow}>
          <TextInput
            value={keywordText}
            onChangeText={(value) => {
              dirtyRef.current = true;
              setKeywordText(value);
            }}
            onFocus={() => {
              focusedRef.current = true;
            }}
            onSubmitEditing={applyKeywords}
            onBlur={() => {
              focusedRef.current = false;
              applyKeywords();
            }}
            placeholder="例如：广告 剧透"
            placeholderTextColor={colors.mutedText}
            returnKeyType="done"
            accessibilityLabel="弹幕关键词屏蔽"
            style={[styles.keywordInput, { color: colors.text, borderColor: colors.border }]}
          />

          <Pressable
            onPress={applyKeywords}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="应用关键词屏蔽"
            style={styles.keywordApply}
          >
            <AppText variant="callout" style={{ color: colors.accent }}>
              应用
            </AppText>
          </Pressable>
        </View>

        {settings.blockedKeywords.length > 0 ? (
          <AppText variant="caption1" numberOfLines={2} style={{ color: colors.mutedText }}>
            已屏蔽：{settings.blockedKeywords.join('、')}
          </AppText>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stepperButton: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperValue: {
    minWidth: 54,
    textAlign: 'center',
  },
  keywordBlock: {
    gap: 6,
  },
  keywordRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  keywordInput: {
    flex: 1,
    minHeight: 36,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  keywordApply: {
    paddingHorizontal: 4,
    paddingVertical: 6,
  },
});
