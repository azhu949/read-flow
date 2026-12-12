import { Minus, Plus, X } from 'lucide-react-native';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { RateSlider } from '@/features/reader/components/RateSlider';
import {
  BRIGHTNESS_RANGE,
  EYE_CARE_RANGE,
  READER_FONT_LABELS,
  READER_FONT_ORDER,
  READER_MODE_LABELS,
  READER_MODE_ORDER,
  READER_THEME_LABELS,
  READER_THEME_ORDER,
  useReaderSettingsStore,
  type ReaderFontFamily,
  type ReaderMode,
  type ReaderThemeKey,
} from '@/stores/readerSettingsStore';
import { useAppTheme } from '@/theme';
import type { ReaderPalette } from '@/theme/readerTheme';

interface ReaderSettingsPanelProps {
  visible: boolean;
  palette: ReaderPalette;
  bottomInset: number;
  /** 当前实际亮度，0 表示跟随系统 */
  brightness: number;
  eyeCareStrength: number;
  onBrightnessChange: (value: number) => void;
  onEyeCareChange: (value: number) => void;
  onClose: () => void;
}

interface OptionChipProps {
  label: string;
  selected: boolean;
  palette: ReaderPalette;
  onPress: () => void;
}

function OptionChip({ label, selected, palette, onPress }: OptionChipProps) {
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

/**
 * 阅读设置面板：翻页模式、字号、行距、字体与背景。
 * 所有修改即时写入 readerSettingsStore，阅读页直接响应。
 */
export function ReaderSettingsPanel({
  visible,
  palette,
  bottomInset,
  brightness,
  eyeCareStrength,
  onBrightnessChange,
  onEyeCareChange,
  onClose,
}: ReaderSettingsPanelProps) {
  const theme = useAppTheme();
  const mode = useReaderSettingsStore((state) => state.mode);
  const fontSize = useReaderSettingsStore((state) => state.fontSize);
  const lineHeight = useReaderSettingsStore((state) => state.lineHeight);
  const fontFamily = useReaderSettingsStore((state) => state.fontFamily);
  const readerTheme = useReaderSettingsStore((state) => state.theme);
  const setMode = useReaderSettingsStore((state) => state.setMode);
  const setFontFamily = useReaderSettingsStore((state) => state.setFontFamily);
  const setTheme = useReaderSettingsStore((state) => state.setTheme);
  const increaseFontSize = useReaderSettingsStore((state) => state.increaseFontSize);
  const decreaseFontSize = useReaderSettingsStore((state) => state.decreaseFontSize);
  const increaseLineHeight = useReaderSettingsStore((state) => state.increaseLineHeight);
  const decreaseLineHeight = useReaderSettingsStore((state) => state.decreaseLineHeight);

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
              阅读设置
            </AppText>

            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="关闭阅读设置"
            >
              <X size={20} color={palette.text} strokeWidth={2} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false}>
            <AppText style={[styles.sectionLabel, labelStyle]}>翻页模式</AppText>

            <View style={styles.chipRow}>
              {READER_MODE_ORDER.map((key) => (
                <OptionChip
                  key={key}
                  label={READER_MODE_LABELS[key]}
                  selected={mode === key}
                  palette={palette}
                  onPress={() => setMode(key as ReaderMode)}
                />
              ))}
            </View>

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>字号</AppText>

              <View style={styles.stepper}>
                <Pressable
                  onPress={decreaseFontSize}
                  hitSlop={8}
                  style={[styles.stepperButton, { backgroundColor: palette.separator }]}
                  accessibilityRole="button"
                  accessibilityLabel="减小字号"
                >
                  <Minus size={17} color={palette.text} strokeWidth={2} />
                </Pressable>

                <AppText
                  style={{ color: palette.text, fontSize: 15, minWidth: 36, textAlign: 'center' }}
                >
                  {fontSize}
                </AppText>

                <Pressable
                  onPress={increaseFontSize}
                  hitSlop={8}
                  style={[styles.stepperButton, { backgroundColor: palette.separator }]}
                  accessibilityRole="button"
                  accessibilityLabel="增大字号"
                >
                  <Plus size={17} color={palette.text} strokeWidth={2} />
                </Pressable>
              </View>
            </View>

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>行距</AppText>

              <View style={styles.stepper}>
                <Pressable
                  onPress={decreaseLineHeight}
                  hitSlop={8}
                  style={[styles.stepperButton, { backgroundColor: palette.separator }]}
                  accessibilityRole="button"
                  accessibilityLabel="减小行距"
                >
                  <Minus size={17} color={palette.text} strokeWidth={2} />
                </Pressable>

                <AppText
                  style={{ color: palette.text, fontSize: 15, minWidth: 36, textAlign: 'center' }}
                >
                  {lineHeight.toFixed(1)}
                </AppText>

                <Pressable
                  onPress={increaseLineHeight}
                  hitSlop={8}
                  style={[styles.stepperButton, { backgroundColor: palette.separator }]}
                  accessibilityRole="button"
                  accessibilityLabel="增大行距"
                >
                  <Plus size={17} color={palette.text} strokeWidth={2} />
                </Pressable>
              </View>
            </View>

            <AppText style={[styles.sectionLabel, labelStyle]}>字体</AppText>

            <View style={styles.chipRow}>
              {READER_FONT_ORDER.map((key) => (
                <OptionChip
                  key={key}
                  label={READER_FONT_LABELS[key]}
                  selected={fontFamily === key}
                  palette={palette}
                  onPress={() => setFontFamily(key as ReaderFontFamily)}
                />
              ))}
            </View>

            <AppText style={[styles.sectionLabel, labelStyle]}>背景</AppText>

            <View style={styles.chipRow}>
              {READER_THEME_ORDER.map((key) => (
                <OptionChip
                  key={key}
                  label={READER_THEME_LABELS[key]}
                  selected={readerTheme === key}
                  palette={palette}
                  onPress={() => setTheme(key as ReaderThemeKey)}
                />
              ))}
            </View>

            <AppText style={[styles.sectionLabel, labelStyle]}>亮度</AppText>

            <View style={styles.sliderRow}>
              <RateSlider
                value={brightness}
                min={BRIGHTNESS_RANGE.min}
                max={BRIGHTNESS_RANGE.max}
                step={BRIGHTNESS_RANGE.step}
                accent={theme.colors.accent}
                trackColor={palette.separator}
                onPreview={onBrightnessChange}
                onCommit={onBrightnessChange}
              />
              <AppText
                style={{ color: palette.text, fontSize: 13, minWidth: 44, textAlign: 'right' }}
              >
                {Math.round(brightness * 100)}%
              </AppText>
            </View>

            <AppText style={[styles.sectionLabel, labelStyle]}>护眼</AppText>

            <View style={styles.sliderRow}>
              <RateSlider
                value={eyeCareStrength}
                min={EYE_CARE_RANGE.min}
                max={EYE_CARE_RANGE.max}
                step={EYE_CARE_RANGE.step}
                accent={theme.colors.accent}
                trackColor={palette.separator}
                onPreview={onEyeCareChange}
                onCommit={onEyeCareChange}
              />
              <AppText
                style={{ color: palette.text, fontSize: 13, minWidth: 44, textAlign: 'right' }}
              >
                {eyeCareStrength <= 0
                  ? '关'
                  : `${Math.round((eyeCareStrength / EYE_CARE_RANGE.max) * 100)}%`}
              </AppText>
            </View>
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
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 16,
  },
  sliderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 4,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stepperButton: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 17,
  },
});
