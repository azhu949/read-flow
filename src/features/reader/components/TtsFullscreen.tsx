/**
 * 全屏听书界面。
 *
 * 与阅读页共享同一份朗读会话：打开时朗读不中断，关闭后回到阅读页继续朗读。
 * 界面显示当前章节、当前朗读段落、进度与播放控制，并提供语速、定时与音色入口。
 */

import { ChevronDown, Pause, Play, SkipBack, SkipForward, Square } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';
import { RateSlider } from '@/features/reader/components/RateSlider';
import { SLEEP_TIMER_OPTIONS, SPEECH_RATE_RANGE } from '@/stores/readerSettingsStore';
import type { ReaderPalette } from '@/theme/readerTheme';

interface TtsFullscreenProps {
  visible: boolean;
  palette: ReaderPalette;
  accent: string;
  bookTitle: string;
  chapterTitle: string;
  /** 章节进度文案，例如「第 3 / 120 章」 */
  chapterLabel: string;
  /** 当前正在朗读的段落文本 */
  paragraphText: string;
  paused: boolean;
  index: number;
  total: number;
  rate: number;
  engineLabel: string;
  sleepMinutes: number;
  sleepUntil: number | null;
  onToggle: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onStop: () => void;
  onRateChange: (rate: number) => void;
  onSleepChange: (minutes: number) => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

interface ChipProps {
  label: string;
  selected: boolean;
  palette: ReaderPalette;
  onPress: () => void;
}

function formatRate(rate: number): string {
  return `${rate.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}x`;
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
          fontSize: 12,
          fontWeight: selected ? '600' : '400',
        }}
      >
        {label}
      </AppText>
    </Pressable>
  );
}

export function TtsFullscreen({
  visible,
  palette,
  accent,
  bookTitle,
  chapterTitle,
  chapterLabel,
  paragraphText,
  paused,
  index,
  total,
  rate,
  engineLabel,
  sleepMinutes,
  sleepUntil,
  onToggle,
  onPrevious,
  onNext,
  onStop,
  onRateChange,
  onSleepChange,
  onOpenSettings,
  onClose,
}: TtsFullscreenProps) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [now, setNow] = useState(() => Date.now());
  /** 拖动语速滑块时的预览值；松手后清空，回到页面传入的语速 */
  const [previewRate, setPreviewRate] = useState<number | null>(null);

  // 打开期间每秒刷新定时剩余时间；关闭后停掉定时器
  useEffect(() => {
    if (!visible || sleepUntil === null) {
      return;
    }

    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [sleepUntil, visible]);

  const displayRate = previewRate ?? rate;
  const remainingMinutes =
    sleepUntil === null ? 0 : Math.max(0, Math.ceil((sleepUntil - now) / 60_000));
  const safeTotal = Math.max(total, 1);
  const safeIndex = Math.min(Math.max(index, 0), safeTotal - 1);
  const progress = ((safeIndex + 1) / safeTotal) * 100;
  const bodyFontSize = height < 700 ? 19 : 22;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={onClose}
      onShow={() => setNow(Date.now())}
    >
      <View
        style={[
          styles.root,
          {
            backgroundColor: palette.background,
            paddingTop: insets.top + 8,
            paddingBottom: insets.bottom + 16,
            paddingLeft: Math.max(insets.left, 24),
            paddingRight: Math.max(insets.right, 24),
          },
        ]}
      >
        <View style={styles.header}>
          <View style={styles.headerText}>
            <AppText
              numberOfLines={1}
              style={{ color: palette.text, fontSize: 16, fontWeight: '600' }}
            >
              {bookTitle}
            </AppText>
            <AppText
              numberOfLines={1}
              style={{ color: palette.mutedText, fontSize: 12, marginTop: 2 }}
            >
              {chapterTitle}
            </AppText>
          </View>

          <Pressable
            onPress={onClose}
            hitSlop={10}
            style={styles.headerButton}
            accessibilityRole="button"
            accessibilityLabel="收起全屏听书"
          >
            <ChevronDown size={24} color={palette.text} strokeWidth={2} />
          </Pressable>
        </View>

        {chapterLabel.length > 0 ? (
          <AppText style={{ color: palette.mutedText, fontSize: 11, marginTop: 6 }}>
            {chapterLabel}
          </AppText>
        ) : null}

        <ScrollView
          style={styles.body}
          contentContainerStyle={styles.bodyContent}
          showsVerticalScrollIndicator={false}
        >
          <AppText
            style={{
              color: palette.text,
              fontSize: bodyFontSize,
              lineHeight: Math.round(bodyFontSize * 1.65),
            }}
          >
            {paragraphText.length > 0 ? paragraphText : '准备朗读…'}
          </AppText>
        </ScrollView>

        <View style={styles.progressBlock}>
          <View style={[styles.progressTrack, { backgroundColor: palette.separator }]}>
            <View
              style={[styles.progressFill, { backgroundColor: palette.text, flex: progress }]}
            />
            <View style={{ flex: Math.max(0, 100 - progress) }} />
          </View>

          <View style={styles.progressMeta}>
            <AppText style={{ color: palette.mutedText, fontSize: 12 }}>
              第 {safeIndex + 1} / {safeTotal} 段
            </AppText>

            <Pressable
              onPress={onOpenSettings}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="打开音色与朗读设置"
            >
              <AppText style={{ color: palette.mutedText, fontSize: 12 }}>
                {engineLabel} · 音色与设置
              </AppText>
            </Pressable>
          </View>
        </View>

        <View style={styles.controls}>
          <Pressable
            onPress={onPrevious}
            hitSlop={10}
            style={styles.controlButton}
            accessibilityRole="button"
            accessibilityLabel="朗读上一段"
          >
            <SkipBack size={25} color={palette.text} strokeWidth={2} />
          </Pressable>

          <Pressable
            onPress={onToggle}
            style={[styles.playButton, { backgroundColor: palette.text }]}
            accessibilityRole="button"
            accessibilityLabel={paused ? '继续朗读' : '暂停朗读'}
          >
            {paused ? (
              <Play
                size={28}
                color={palette.background}
                strokeWidth={2}
                fill={palette.background}
              />
            ) : (
              <Pause
                size={28}
                color={palette.background}
                strokeWidth={2}
                fill={palette.background}
              />
            )}
          </Pressable>

          <Pressable
            onPress={onStop}
            hitSlop={10}
            style={styles.controlButton}
            accessibilityRole="button"
            accessibilityLabel="停止朗读"
          >
            <Square size={20} color={palette.text} strokeWidth={2} />
          </Pressable>

          <Pressable
            onPress={onNext}
            hitSlop={10}
            style={styles.controlButton}
            accessibilityRole="button"
            accessibilityLabel="朗读下一段"
          >
            <SkipForward size={25} color={palette.text} strokeWidth={2} />
          </Pressable>
        </View>

        <View style={styles.rateBlock}>
          <View style={styles.sectionHeader}>
            <AppText style={{ color: palette.mutedText, fontSize: 12 }}>语速</AppText>
            <AppText style={{ color: palette.text, fontSize: 12, fontWeight: '600' }}>
              {formatRate(displayRate)}
            </AppText>
          </View>

          <RateSlider
            value={displayRate}
            min={SPEECH_RATE_RANGE.min}
            max={SPEECH_RATE_RANGE.max}
            step={SPEECH_RATE_RANGE.step}
            accent={accent}
            trackColor={palette.separator}
            onPreview={setPreviewRate}
            onCommit={(next) => {
              setPreviewRate(null);
              onRateChange(next);
            }}
          />
        </View>

        <View style={styles.timerBlock}>
          <View style={styles.sectionHeader}>
            <AppText style={{ color: palette.mutedText, fontSize: 12 }}>朗读定时</AppText>
            <AppText style={{ color: palette.mutedText, fontSize: 12 }}>
              {sleepUntil === null ? '未开启' : `剩余约 ${remainingMinutes} 分钟`}
            </AppText>
          </View>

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
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  headerText: {
    flex: 1,
  },
  headerButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flex: 1,
    marginTop: 20,
  },
  bodyContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingVertical: 12,
  },
  progressBlock: {
    marginTop: 12,
  },
  progressTrack: {
    height: 3,
    borderRadius: 2,
    flexDirection: 'row',
    overflow: 'hidden',
  },
  progressFill: {
    borderRadius: 2,
  },
  progressMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 16,
    paddingHorizontal: 12,
  },
  controlButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playButton: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rateBlock: {
    marginTop: 16,
  },
  timerBlock: {
    marginTop: 14,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
