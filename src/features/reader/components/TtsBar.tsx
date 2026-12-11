import { Pause, Play, SkipBack, SkipForward, X } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { ReaderPalette } from '@/theme/readerTheme';

interface TtsBarProps {
  palette: ReaderPalette;
  visible: boolean;
  paused: boolean;
  index: number;
  total: number;
  rate: number;
  onToggle: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onCycleRate: () => void;
  onClose: () => void;
}

/**
 * 朗读控制条。只在朗读激活时出现，位于底部工具栏上方。
 */
export function TtsBar({
  palette,
  visible,
  paused,
  index,
  total,
  rate,
  onToggle,
  onPrevious,
  onNext,
  onCycleRate,
  onClose,
}: TtsBarProps) {
  if (!visible) {
    return null;
  }

  return (
    <View style={[styles.container, { borderBottomColor: palette.separator }]}>
      <View style={styles.progress}>
        <AppText numberOfLines={1} style={{ color: palette.text, fontSize: 13 }}>
          朗读中 · 第 {Math.min(index + 1, Math.max(total, 1))} / {Math.max(total, 1)} 段
        </AppText>
        <AppText style={{ color: palette.mutedText, fontSize: 11 }}>系统语音</AppText>
      </View>

      <View style={styles.controls}>
        <Pressable
          onPress={onPrevious}
          hitSlop={8}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="朗读上一段"
        >
          <SkipBack size={19} color={palette.text} strokeWidth={2} />
        </Pressable>

        <Pressable
          onPress={onToggle}
          hitSlop={8}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel={paused ? '继续朗读' : '暂停朗读'}
        >
          {paused ? (
            <Play size={20} color={palette.text} strokeWidth={2} />
          ) : (
            <Pause size={20} color={palette.text} strokeWidth={2} />
          )}
        </Pressable>

        <Pressable
          onPress={onNext}
          hitSlop={8}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="朗读下一段"
        >
          <SkipForward size={19} color={palette.text} strokeWidth={2} />
        </Pressable>

        <Pressable
          onPress={onCycleRate}
          hitSlop={8}
          style={styles.rateButton}
          accessibilityRole="button"
          accessibilityLabel="切换朗读语速"
        >
          <AppText style={{ color: palette.text, fontSize: 12, fontWeight: '600' }}>
            {rate.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}x
          </AppText>
        </Pressable>

        <Pressable
          onPress={onClose}
          hitSlop={8}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="停止朗读"
        >
          <X size={18} color={palette.mutedText} strokeWidth={2} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  progress: {
    flex: 1,
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  iconButton: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rateButton: {
    height: 30,
    minWidth: 42,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
