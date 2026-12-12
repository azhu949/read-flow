/**
 * 自动阅读面板：启停、翻页方式、翻页间隔与睡眠定时。
 *
 * 面板本身不持有定时器，状态与倒计时都交给阅读页，
 * 关闭面板后自动阅读与睡眠定时继续生效。
 */

import { X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { RateSlider } from '@/features/reader/components/RateSlider';
import {
  AUTO_READ_MODE_LABELS,
  AUTO_READ_MODE_ORDER,
  AUTO_READ_SECONDS_RANGE,
  SLEEP_TIMER_OPTIONS,
  type AutoReadMode,
} from '@/stores/readerSettingsStore';
import type { ReaderPalette } from '@/theme/readerTheme';

interface AutoReadPanelProps {
  visible: boolean;
  palette: ReaderPalette;
  bottomInset: number;
  accent: string;
  active: boolean;
  mode: AutoReadMode;
  /** 翻页间隔秒数；滚动方式下表示滚完一屏的秒数 */
  seconds: number;
  /** 当前选择的睡眠定时分钟数，0 表示关闭 */
  sleepMinutes: number;
  /** 睡眠定时的截止时间戳，null 表示未开启 */
  sleepUntil: number | null;
  onToggle: () => void;
  onModeChange: (mode: AutoReadMode) => void;
  onSecondsChange: (seconds: number) => void;
  onSleepChange: (minutes: number) => void;
  onClose: () => void;
}

interface ChipProps {
  label: string;
  selected: boolean;
  palette: ReaderPalette;
  onPress: () => void;
}

function Chip({ label, selected, palette, onPress }: ChipProps) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      style={[
        styles.chip,
        {
          borderColor: selected ? palette.text : palette.separator,
          backgroundColor: selected ? palette.separator : 'transparent',
        },
      ]}
    >
      <AppText
        style={{
          color: selected ? palette.text : palette.mutedText,
          fontSize: 13,
          fontWeight: selected ? '600' : '400',
        }}
      >
        {label}
      </AppText>
    </Pressable>
  );
}

export function AutoReadPanel({
  visible,
  palette,
  bottomInset,
  accent,
  active,
  mode,
  seconds,
  sleepMinutes,
  sleepUntil,
  onToggle,
  onModeChange,
  onSecondsChange,
  onSleepChange,
  onClose,
}: AutoReadPanelProps) {
  const [now, setNow] = useState(() => Date.now());

  // 面板打开期间刷新倒计时；关闭后停掉，避免无意义的重渲染
  useEffect(() => {
    if (!visible || sleepUntil === null) {
      return;
    }

    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [sleepUntil, visible]);

  const remainingMinutes =
    sleepUntil === null ? 0 : Math.max(0, Math.ceil((sleepUntil - now) / 60_000));
  const labelStyle = { color: palette.mutedText, fontSize: 13 };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.overlay, { backgroundColor: palette.scrim }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

        <View
          style={[
            styles.panel,
            {
              backgroundColor: palette.background,
              borderTopColor: palette.separator,
              paddingBottom: bottomInset + 20,
            },
          ]}
        >
          <View style={styles.header}>
            <AppText style={{ color: palette.text, fontSize: 16, fontWeight: '600' }}>
              自动阅读
            </AppText>

            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="关闭自动阅读面板"
            >
              <X size={20} color={palette.text} strokeWidth={2} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false}>
            <Pressable
              onPress={onToggle}
              accessibilityRole="button"
              accessibilityLabel={active ? '停止自动阅读' : '开始自动阅读'}
              style={[
                styles.primaryButton,
                {
                  backgroundColor: active ? palette.separator : palette.text,
                  borderColor: palette.separator,
                },
              ]}
            >
              <AppText
                style={{
                  color: active ? palette.text : palette.background,
                  fontSize: 15,
                  fontWeight: '600',
                }}
              >
                {active ? '停止自动阅读' : '开始自动阅读'}
              </AppText>
            </Pressable>

            <AppText style={[styles.sectionLabel, labelStyle]}>翻页方式</AppText>

            <View style={styles.chipRow}>
              {AUTO_READ_MODE_ORDER.map((key) => (
                <Chip
                  key={key}
                  label={AUTO_READ_MODE_LABELS[key]}
                  selected={mode === key}
                  palette={palette}
                  onPress={() => onModeChange(key)}
                />
              ))}
            </View>

            <AppText style={[styles.sectionLabel, labelStyle]}>翻页间隔</AppText>

            <View style={styles.sliderRow}>
              <RateSlider
                value={seconds}
                min={AUTO_READ_SECONDS_RANGE.min}
                max={AUTO_READ_SECONDS_RANGE.max}
                step={AUTO_READ_SECONDS_RANGE.step}
                accent={accent}
                trackColor={palette.separator}
                onPreview={onSecondsChange}
                onCommit={onSecondsChange}
              />
              <AppText
                style={{ color: palette.text, fontSize: 13, minWidth: 44, textAlign: 'right' }}
              >
                {seconds} 秒
              </AppText>
            </View>

            <AppText style={[styles.hint, labelStyle]}>
              {mode === 'scroll'
                ? `约 ${seconds} 秒滚完一屏，读到章末自动进入下一章。`
                : `每 ${seconds} 秒翻一页，翻页前页脚上方显示倒计时进度；读到章末自动进入下一章。`}
            </AppText>

            <AppText style={[styles.sectionLabel, labelStyle]}>睡眠定时</AppText>

            <View style={styles.chipRow}>
              <Chip
                label="关闭"
                selected={sleepMinutes <= 0}
                palette={palette}
                onPress={() => onSleepChange(0)}
              />

              {SLEEP_TIMER_OPTIONS.map((minutes) => (
                <Chip
                  key={minutes}
                  label={`${minutes} 分钟`}
                  selected={sleepMinutes === minutes}
                  palette={palette}
                  onPress={() => onSleepChange(minutes)}
                />
              ))}
            </View>

            {sleepUntil === null ? (
              <AppText style={[styles.hint, labelStyle]}>到时间后会停止自动阅读与朗读。</AppText>
            ) : (
              <AppText style={[styles.hint, { color: palette.text, fontSize: 13 }]}>
                剩余约 {remainingMinutes} 分钟，到时间后停止自动阅读与朗读。
              </AppText>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  panel: {
    maxHeight: '82%',
    paddingHorizontal: 20,
    paddingTop: 16,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  primaryButton: {
    marginTop: 16,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  sectionLabel: {
    marginTop: 16,
    marginBottom: 8,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  sliderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 4,
  },
  hint: {
    marginTop: 12,
    lineHeight: 18,
  },
});
