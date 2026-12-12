import { Minus, Plus, X } from 'lucide-react-native';
import { useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { RateSlider } from '@/features/reader/components/RateSlider';
import { deleteReaderFontFile, pickReaderFontFile } from '@/services/readerFonts';
import {
  BRIGHTNESS_RANGE,
  EYE_CARE_RANGE,
  READER_MODE_LABELS,
  READER_MODE_ORDER,
  READER_THEME_LABELS,
  READER_THEME_ORDER,
  useReaderSettingsStore,
  type ReaderMode,
  type ReaderThemeKey,
} from '@/stores/readerSettingsStore';
import { useAppTheme } from '@/theme';
import {
  READER_FONT_LIMIT,
  READER_SYSTEM_FONT_ID,
  type ReaderFontRecord,
} from '@/theme/readerFonts';
import { READER_BACKGROUND_SWATCHES, type ReaderPalette } from '@/theme/readerTheme';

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

interface SwatchRowProps {
  label: string;
  colors: readonly string[];
  value: string;
  palette: ReaderPalette;
  onSelect: (color: string) => void;
}

function SwatchRow({ label, colors, value, palette, onSelect }: SwatchRowProps) {
  return (
    <View style={styles.swatchRow}>
      <AppText style={{ color: palette.mutedText, fontSize: 12, width: 52 }}>{label}</AppText>

      <View style={styles.swatchList}>
        {colors.map((color) => {
          const selected = value.toLowerCase() === color.toLowerCase();

          return (
            <Pressable
              key={color}
              onPress={() => onSelect(color)}
              accessibilityRole="button"
              accessibilityLabel={`${label} ${color}`}
              accessibilityState={{ selected }}
              style={[
                styles.swatch,
                {
                  backgroundColor: color,
                  borderColor: selected ? palette.text : palette.separator,
                  borderWidth: selected ? 2 : StyleSheet.hairlineWidth,
                },
              ]}
            />
          );
        })}
      </View>
    </View>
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

  const customBackground = useReaderSettingsStore((state) => state.customBackground);
  const customFonts = useReaderSettingsStore((state) => state.customFonts);
  const setCustomColors = useReaderSettingsStore((state) => state.setCustomColors);
  const addCustomFont = useReaderSettingsStore((state) => state.addCustomFont);
  const removeCustomFont = useReaderSettingsStore((state) => state.removeCustomFont);
  const [fontBusy, setFontBusy] = useState(false);

  const activeFont = customFonts.find((font) => font.id === fontFamily) ?? null;
  const labelStyle = { color: palette.mutedText, fontSize: 13 };

  const handlePickFont = async () => {
    if (fontBusy || customFonts.length >= READER_FONT_LIMIT) {
      return;
    }

    setFontBusy(true);

    try {
      const result = await pickReaderFontFile();

      if (result.status === 'error') {
        Alert.alert('字体导入失败', result.message);
        return;
      }

      if (result.status === 'cancelled') {
        return;
      }

      addCustomFont(result.font);
    } finally {
      setFontBusy(false);
    }
  };

  const handleRemoveFont = (font: ReaderFontRecord) => {
    Alert.alert('删除字体', `删除「${font.name}」后需要重新导入字体文件。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void deleteReaderFontFile(font.uri);
          removeCustomFont(font.id);
        },
      },
    ]);
  };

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
              <OptionChip
                label="系统"
                selected={fontFamily === READER_SYSTEM_FONT_ID}
                palette={palette}
                onPress={() => setFontFamily(READER_SYSTEM_FONT_ID)}
              />

              {customFonts.map((font) => (
                <OptionChip
                  key={font.id}
                  label={font.name}
                  selected={fontFamily === font.id}
                  palette={palette}
                  onPress={() => setFontFamily(font.id)}
                />
              ))}

              <Pressable
                onPress={() => {
                  void handlePickFont();
                }}
                disabled={fontBusy || customFonts.length >= READER_FONT_LIMIT}
                accessibilityRole="button"
                accessibilityLabel="导入字体"
                style={[styles.chip, { borderColor: palette.separator, borderStyle: 'dashed' }]}
              >
                <AppText style={{ color: palette.mutedText, fontSize: 13 }}>
                  {fontBusy ? '导入中' : '导入字体'}
                </AppText>
              </Pressable>
            </View>

            {activeFont ? (
              <View style={styles.fontRow}>
                <AppText
                  numberOfLines={1}
                  style={{ color: palette.mutedText, fontSize: 12, flex: 1 }}
                >
                  {`当前：${activeFont.name}`}
                </AppText>

                <Pressable
                  onPress={() => handleRemoveFont(activeFont)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="删除当前字体"
                >
                  <AppText style={{ color: palette.mutedText, fontSize: 12 }}>删除</AppText>
                </Pressable>
              </View>
            ) : null}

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

            {readerTheme === 'custom' ? (
              <View style={styles.swatchGroup}>
                <SwatchRow
                  label="背景色"
                  colors={READER_BACKGROUND_SWATCHES}
                  value={customBackground}
                  palette={palette}
                  onSelect={(color) => setCustomColors({ background: color })}
                />
              </View>
            ) : null}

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
  fontRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 10,
  },
  swatchGroup: {
    marginTop: 12,
    gap: 10,
  },
  swatchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  swatchList: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  swatch: {
    width: 28,
    height: 28,
    borderRadius: 8,
  },
});
