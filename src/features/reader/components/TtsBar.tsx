import { SymbolView } from 'expo-symbols';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { RateSlider } from '@/features/reader/components/RateSlider';
import { SPEECH_RATE_RANGE } from '@/stores/readerSettingsStore';
import type { ReaderPalette } from '@/theme/readerTheme';

interface TtsBarProps {
  palette: ReaderPalette;
  accent: string;
  visible: boolean;
  paused: boolean;
  index: number;
  total: number;
  rate: number;
  /** 当前朗读引擎名称，显示在进度行右侧 */
  engineLabel: string;
  onToggle: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onRateChange: (rate: number) => void;
  onOpenFullscreen: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

function formatRate(rate: number): string {
  return `${rate.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}x`;
}

/**
 * 朗读控制条。只在朗读激活且工具栏显示时出现。
 * 语速用滑块调整：拖动中只预览数值，松手才提交，避免朗读被打断。
 */
export function TtsBar({
  palette,
  accent,
  visible,
  paused,
  index,
  total,
  rate,
  engineLabel,
  onToggle,
  onPrevious,
  onNext,
  onRateChange,
  onOpenFullscreen,
  onOpenSettings,
  onClose,
}: TtsBarProps) {
  const [draftRate, setDraftRate] = useState(rate);

  if (!visible) {
    return null;
  }

  return (
    <View style={[styles.container, { borderBottomColor: palette.separator }]}>
      <View style={styles.progressRow}>
        <AppText numberOfLines={1} style={{ color: palette.text, fontSize: 13 }}>
          朗读中 · 第 {Math.min(index + 1, Math.max(total, 1))} / {Math.max(total, 1)} 段
        </AppText>
        <View style={styles.progressActions}>
          <Pressable
            onPress={onOpenFullscreen}
            hitSlop={8}
            style={styles.fullscreenButton}
            accessibilityRole="button"
            accessibilityLabel="打开全屏听书"
          >
            <SymbolView
              name="arrow.up.left.and.arrow.down.right"
              size={11}
              weight="semibold"
              tintColor={palette.mutedText}
            />
            <AppText style={{ color: palette.mutedText, fontSize: 11 }}>全屏</AppText>
          </Pressable>

          <Pressable
            onPress={onOpenSettings}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="打开朗读设置"
          >
            <AppText style={{ color: palette.mutedText, fontSize: 11 }}>
              {engineLabel} · 设置
            </AppText>
          </Pressable>
        </View>
      </View>

      <View style={styles.controls}>
        <Pressable
          onPress={onPrevious}
          hitSlop={8}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="朗读上一段"
        >
          <SymbolView name="backward.end.fill" size={17} tintColor={palette.text} />
        </Pressable>

        <Pressable
          onPress={onToggle}
          hitSlop={8}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel={paused ? '继续朗读' : '暂停朗读'}
        >
          <SymbolView
            name={paused ? 'play.fill' : 'pause.fill'}
            size={20}
            tintColor={palette.text}
          />
        </Pressable>

        <Pressable
          onPress={onNext}
          hitSlop={8}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="朗读下一段"
        >
          <SymbolView name="forward.end.fill" size={17} tintColor={palette.text} />
        </Pressable>

        <View style={styles.slider}>
          <RateSlider
            value={draftRate}
            min={SPEECH_RATE_RANGE.min}
            max={SPEECH_RATE_RANGE.max}
            step={SPEECH_RATE_RANGE.step}
            accent={accent}
            trackColor={palette.separator}
            onPreview={setDraftRate}
            onCommit={(next) => {
              setDraftRate(next);
              onRateChange(next);
            }}
          />
        </View>

        <AppText style={[styles.rateValue, { color: palette.text }]}>
          {formatRate(draftRate)}
        </AppText>

        <Pressable
          onPress={onClose}
          hitSlop={8}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="停止朗读"
        >
          <SymbolView name="xmark" size={14} weight="semibold" tintColor={palette.mutedText} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingVertical: 6,
    paddingHorizontal: 16,
    gap: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  progressActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  fullscreenButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  slider: {
    flex: 1,
    marginHorizontal: 4,
  },
  rateValue: {
    minWidth: 40,
    textAlign: 'right',
    fontSize: 12,
    fontWeight: '600',
  },
  iconButton: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
