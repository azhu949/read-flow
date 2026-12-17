import { Minus, Plus, X } from 'lucide-react-native';
import { useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useColorScheme,
  View,
} from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { RateSlider } from '@/features/reader/components/RateSlider';
import { deleteReaderFontFile, pickReaderFontFile } from '@/services/readerFonts';
import {
  deleteReaderBackgroundFile,
  pickReaderBackgroundFromLibrary,
} from '@/services/readerBackgroundImage';
import {
  BRIGHTNESS_RANGE,
  EYE_CARE_RANGE,
  FIRST_LINE_INDENT_OPTIONS,
  LETTER_SPACING_RANGE,
  READER_MODE_LABELS,
  READER_MODE_ORDER,
  READER_THEME_LABELS,
  READER_THEME_ORDER,
  TITLE_SCALE_RANGE,
  TITLE_WEIGHT_LABELS,
  TITLE_WEIGHT_OPTIONS,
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
import {
  READER_BACKGROUND_SWATCHES,
  READER_CUSTOM_THEME_LIMIT,
  type ReaderCustomThemeRecord,
  type ReaderPalette,
} from '@/theme/readerTheme';
import {
  READER_CLICK_ACTION_IDS,
  READER_CLICK_ACTION_LABELS,
  READER_CLICK_ZONE_LABELS,
} from '@/theme/readerClickActions';
import {
  READER_LONG_PRESS_ACTION_OPTIONS,
  getReaderLongPressActionLabel,
} from '@/theme/readerGestureActions';
import { PAGE_ANIMATION_DURATION_RANGE } from '@/theme/readerPageAnimation';
import { SWIPE_DISTANCE_RATIO_RANGE, SWIPE_VELOCITY_RANGE } from '@/theme/readerGestureThresholds';
import {
  READER_SCREEN_ORIENTATION_LABELS,
  READER_SCREEN_ORIENTATION_ORDER,
} from '@/theme/readerScreenOrientation';
import {
  READER_BOTTOM_TOOLBAR_ACTIONS,
  READER_TOP_TOOLBAR_ACTIONS,
  READER_TOOLBAR_ACTION_LABELS,
  type ReaderToolbarAction,
  type ReaderToolbarGroup,
} from '@/theme/readerToolbar';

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
  const systemScheme = useColorScheme();
  const mode = useReaderSettingsStore((state) => state.mode);
  const fontSize = useReaderSettingsStore((state) => state.fontSize);
  const lineHeight = useReaderSettingsStore((state) => state.lineHeight);
  const paragraphSpacing = useReaderSettingsStore((state) => state.paragraphSpacing);
  const paddingHorizontal = useReaderSettingsStore((state) => state.paddingHorizontal);
  const firstLineIndent = useReaderSettingsStore((state) => state.firstLineIndent);
  const fullJustify = useReaderSettingsStore((state) => state.fullJustify);
  const letterSpacing = useReaderSettingsStore((state) => state.letterSpacing);
  const chineseTypography = useReaderSettingsStore((state) => state.chineseTypography);
  const titleScale = useReaderSettingsStore((state) => state.titleScale);
  const titleWeight = useReaderSettingsStore((state) => state.titleWeight);
  const fontFamily = useReaderSettingsStore((state) => state.fontFamily);
  const readerTheme = useReaderSettingsStore((state) => state.theme);
  const setMode = useReaderSettingsStore((state) => state.setMode);
  const setFontFamily = useReaderSettingsStore((state) => state.setFontFamily);
  const setTheme = useReaderSettingsStore((state) => state.setTheme);
  const increaseFontSize = useReaderSettingsStore((state) => state.increaseFontSize);
  const decreaseFontSize = useReaderSettingsStore((state) => state.decreaseFontSize);
  const increaseLineHeight = useReaderSettingsStore((state) => state.increaseLineHeight);
  const decreaseLineHeight = useReaderSettingsStore((state) => state.decreaseLineHeight);
  const increaseParagraphSpacing = useReaderSettingsStore(
    (state) => state.increaseParagraphSpacing,
  );
  const decreaseParagraphSpacing = useReaderSettingsStore(
    (state) => state.decreaseParagraphSpacing,
  );
  const increasePaddingHorizontal = useReaderSettingsStore(
    (state) => state.increasePaddingHorizontal,
  );
  const decreasePaddingHorizontal = useReaderSettingsStore(
    (state) => state.decreasePaddingHorizontal,
  );
  const setFirstLineIndent = useReaderSettingsStore((state) => state.setFirstLineIndent);
  const setFullJustify = useReaderSettingsStore((state) => state.setFullJustify);
  const setLetterSpacing = useReaderSettingsStore((state) => state.setLetterSpacing);
  const setChineseTypography = useReaderSettingsStore((state) => state.setChineseTypography);
  const setTitleScale = useReaderSettingsStore((state) => state.setTitleScale);
  const setTitleWeight = useReaderSettingsStore((state) => state.setTitleWeight);

  const customThemes = useReaderSettingsStore((state) => state.customThemes);
  const activeCustomThemeId = useReaderSettingsStore((state) => state.activeCustomThemeId);
  const toolbarBlur = useReaderSettingsStore((state) => state.toolbarBlur);
  const followSystemAppearance = useReaderSettingsStore((state) => state.followSystemAppearance);
  const backgroundImageUri = useReaderSettingsStore((state) => state.backgroundImageUri);
  const setBackgroundImageUri = useReaderSettingsStore((state) => state.setBackgroundImageUri);
  const customFonts = useReaderSettingsStore((state) => state.customFonts);
  const setCustomColors = useReaderSettingsStore((state) => state.setCustomColors);
  const setActiveCustomTheme = useReaderSettingsStore((state) => state.setActiveCustomTheme);
  const addCustomTheme = useReaderSettingsStore((state) => state.addCustomTheme);
  const removeCustomTheme = useReaderSettingsStore((state) => state.removeCustomTheme);
  const renameCustomTheme = useReaderSettingsStore((state) => state.renameCustomTheme);
  const setToolbarBlur = useReaderSettingsStore((state) => state.setToolbarBlur);
  const setFollowSystemAppearance = useReaderSettingsStore(
    (state) => state.setFollowSystemAppearance,
  );
  const addCustomFont = useReaderSettingsStore((state) => state.addCustomFont);
  const removeCustomFont = useReaderSettingsStore((state) => state.removeCustomFont);
  const clickActions = useReaderSettingsStore((state) => state.clickActions);
  const setClickAction = useReaderSettingsStore((state) => state.setClickAction);
  const resetClickActions = useReaderSettingsStore((state) => state.resetClickActions);
  const doubleTapAction = useReaderSettingsStore((state) => state.doubleTapAction);
  const setDoubleTapAction = useReaderSettingsStore((state) => state.setDoubleTapAction);
  const longPressAction = useReaderSettingsStore((state) => state.longPressAction);
  const setLongPressAction = useReaderSettingsStore((state) => state.setLongPressAction);
  const pageTurnVibration = useReaderSettingsStore((state) => state.pageTurnVibration);
  const setPageTurnVibration = useReaderSettingsStore((state) => state.setPageTurnVibration);
  const pageTurnSound = useReaderSettingsStore((state) => state.pageTurnSound);
  const setPageTurnSound = useReaderSettingsStore((state) => state.setPageTurnSound);
  const animationDuration = useReaderSettingsStore((state) => state.animationDuration);
  const setAnimationDuration = useReaderSettingsStore((state) => state.setAnimationDuration);
  const swipeDistanceRatio = useReaderSettingsStore((state) => state.swipeDistanceRatio);
  const setSwipeDistanceRatio = useReaderSettingsStore((state) => state.setSwipeDistanceRatio);
  const swipeVelocityThreshold = useReaderSettingsStore((state) => state.swipeVelocityThreshold);
  const setSwipeVelocityThreshold = useReaderSettingsStore(
    (state) => state.setSwipeVelocityThreshold,
  );
  const volumeKeyPage = useReaderSettingsStore((state) => state.volumeKeyPage);
  const setVolumeKeyPage = useReaderSettingsStore((state) => state.setVolumeKeyPage);
  const screenOrientation = useReaderSettingsStore((state) => state.screenOrientation);
  const setScreenOrientation = useReaderSettingsStore((state) => state.setScreenOrientation);
  const hideStatusBar = useReaderSettingsStore((state) => state.hideStatusBar);
  const setHideStatusBar = useReaderSettingsStore((state) => state.setHideStatusBar);
  const hideNavigationBar = useReaderSettingsStore((state) => state.hideNavigationBar);
  const setHideNavigationBar = useReaderSettingsStore((state) => state.setHideNavigationBar);
  const floatingToolbar = useReaderSettingsStore((state) => state.floatingToolbar);
  const setFloatingToolbar = useReaderSettingsStore((state) => state.setFloatingToolbar);
  const toolbarTopActions = useReaderSettingsStore((state) => state.toolbarTopActions);
  const toolbarBottomActions = useReaderSettingsStore((state) => state.toolbarBottomActions);
  const toggleToolbarAction = useReaderSettingsStore((state) => state.toggleToolbarAction);
  const moveToolbarAction = useReaderSettingsStore((state) => state.moveToolbarAction);
  const resetToolbarLayout = useReaderSettingsStore((state) => state.resetToolbarLayout);
  /** 当前展开动作选项的九宫格下标，null 表示未选中 */
  const [activeClickZone, setActiveClickZone] = useState<number | null>(null);
  /** 动画时长拖动中的预览值；松手提交后清空，回到 store 值 */
  const [animationDurationDraft, setAnimationDurationDraft] = useState<number | null>(null);
  const displayAnimationDuration = animationDurationDraft ?? animationDuration;
  /** 手势阈值拖动中的预览值；松手提交后清空，回到 store 值 */
  const [swipeDistanceDraft, setSwipeDistanceDraft] = useState<number | null>(null);
  const [swipeVelocityDraft, setSwipeVelocityDraft] = useState<number | null>(null);
  const displaySwipeDistance = swipeDistanceDraft ?? swipeDistanceRatio;
  const displaySwipeVelocity = swipeVelocityDraft ?? swipeVelocityThreshold;
  const [fontBusy, setFontBusy] = useState(false);
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const [renameTargetId, setRenameTargetId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  /** 拖动中的预览值；松手提交后清空，回到 store 值 */
  const [letterSpacingDraft, setLetterSpacingDraft] = useState<number | null>(null);
  const [titleScaleDraft, setTitleScaleDraft] = useState<number | null>(null);
  const displayLetterSpacing = letterSpacingDraft ?? letterSpacing;
  const displayTitleScale = titleScaleDraft ?? titleScale;

  const commitLetterSpacing = (next: number) => {
    setLetterSpacing(next);
    setLetterSpacingDraft(null);
  };

  const commitTitleScale = (next: number) => {
    setTitleScale(next);
    setTitleScaleDraft(null);
  };

  const commitAnimationDuration = (next: number) => {
    setAnimationDuration(next);
    setAnimationDurationDraft(null);
  };

  const commitSwipeDistance = (next: number) => {
    setSwipeDistanceRatio(next);
    setSwipeDistanceDraft(null);
  };

  const commitSwipeVelocity = (next: number) => {
    setSwipeVelocityThreshold(next);
    setSwipeVelocityDraft(null);
  };

  const handleClose = () => {
    if (letterSpacingDraft !== null) {
      setLetterSpacing(letterSpacingDraft);
    }

    if (titleScaleDraft !== null) {
      setTitleScale(titleScaleDraft);
    }

    if (animationDurationDraft !== null) {
      setAnimationDuration(animationDurationDraft);
    }

    if (swipeDistanceDraft !== null) {
      setSwipeDistanceRatio(swipeDistanceDraft);
    }

    if (swipeVelocityDraft !== null) {
      setSwipeVelocityThreshold(swipeVelocityDraft);
    }

    setLetterSpacingDraft(null);
    setTitleScaleDraft(null);
    setAnimationDurationDraft(null);
    setSwipeDistanceDraft(null);
    setSwipeVelocityDraft(null);
    onClose();
  };

  const activeFont = customFonts.find((font) => font.id === fontFamily) ?? null;
  const activeCustomTheme =
    customThemes.find((item) => item.id === activeCustomThemeId) ?? customThemes[0];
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

  const handlePickBackground = async () => {
    if (backgroundBusy) {
      return;
    }

    setBackgroundBusy(true);

    try {
      const result = await pickReaderBackgroundFromLibrary();

      if (result.status === 'denied') {
        Alert.alert('无法访问相册', '请在系统设置中允许 ReadFlow 访问照片后重试。');
        return;
      }

      if (result.status === 'too_large') {
        Alert.alert('背景图过大', '请选择 2MB 以内的图片后重试。');
        return;
      }

      if (result.status !== 'picked') {
        return;
      }

      const previousUri = backgroundImageUri;
      setBackgroundImageUri(result.uri);

      if (previousUri) {
        void deleteReaderBackgroundFile(previousUri);
      }
    } catch {
      Alert.alert('选择背景图失败', '请重试。');
    } finally {
      setBackgroundBusy(false);
    }
  };

  const handleClearBackground = () => {
    const previousUri = backgroundImageUri;
    setBackgroundImageUri('');

    if (previousUri) {
      void deleteReaderBackgroundFile(previousUri);
    }
  };

  const handleAddCustomTheme = () => {
    if (customThemes.length >= READER_CUSTOM_THEME_LIMIT) {
      return;
    }

    addCustomTheme();
  };

  const handleStartRenameTheme = (record: ReaderCustomThemeRecord) => {
    setRenameTargetId(record.id);
    setRenameText(record.name);
  };

  const handleConfirmRenameTheme = () => {
    if (!renameTargetId) {
      return;
    }

    const trimmed = renameText.trim();

    if (!trimmed) {
      Alert.alert('名称不能为空', '请输入自定义主题名称。');
      return;
    }

    renameCustomTheme(renameTargetId, trimmed);
    setRenameTargetId(null);
    setRenameText('');
  };

  const handleRemoveCustomTheme = (record: ReaderCustomThemeRecord) => {
    if (customThemes.length <= 1) {
      Alert.alert('至少保留一套主题', '自定义主题至少需要保留一套。');
      return;
    }

    Alert.alert('删除自定义主题', `确定删除「${record.name}」吗？删除后无法恢复。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          removeCustomTheme(record.id);

          if (renameTargetId === record.id) {
            setRenameTargetId(null);
            setRenameText('');
          }
        },
      },
    ]);
  };

  const renderToolbarActionList = (
    group: ReaderToolbarGroup,
    actions: readonly ReaderToolbarAction[],
    pool: readonly ReaderToolbarAction[],
  ) => {
    const hiddenActions = pool.filter((action) => !actions.includes(action));

    return (
      <>
        {actions.map((action, index) => (
          <View
            key={action}
            style={[styles.toolbarActionRow, { borderBottomColor: palette.separator }]}
          >
            <AppText style={{ color: palette.text, fontSize: 13, flex: 1 }}>
              {READER_TOOLBAR_ACTION_LABELS[action]}
            </AppText>

            <Pressable
              onPress={() => moveToolbarAction(group, action, -1)}
              disabled={index === 0}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`上移${READER_TOOLBAR_ACTION_LABELS[action]}`}
            >
              <AppText
                style={{
                  color: index === 0 ? palette.mutedText : palette.text,
                  fontSize: 12,
                }}
              >
                上移
              </AppText>
            </Pressable>

            <Pressable
              onPress={() => moveToolbarAction(group, action, 1)}
              disabled={index === actions.length - 1}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`下移${READER_TOOLBAR_ACTION_LABELS[action]}`}
            >
              <AppText
                style={{
                  color: index === actions.length - 1 ? palette.mutedText : palette.text,
                  fontSize: 12,
                }}
              >
                下移
              </AppText>
            </Pressable>

            <Pressable
              onPress={() => toggleToolbarAction(group, action)}
              disabled={
                group === 'bottom' && (actions.length <= 1 || action === 'typesetting')
              }
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`隐藏${READER_TOOLBAR_ACTION_LABELS[action]}`}
            >
              <AppText
                style={{
                  color:
                    group === 'bottom' && (actions.length <= 1 || action === 'typesetting')
                      ? palette.mutedText
                      : palette.text,
                  fontSize: 12,
                }}
              >
                隐藏
              </AppText>
            </Pressable>
          </View>
        ))}

        {hiddenActions.length > 0 ? (
          <View style={[styles.chipRow, styles.toolbarAddRow]}>
            {hiddenActions.map((action) => (
              <OptionChip
                key={action}
                label={`添加${READER_TOOLBAR_ACTION_LABELS[action]}`}
                selected={false}
                palette={palette}
                onPress={() => toggleToolbarAction(group, action)}
              />
            ))}
          </View>
        ) : null}
      </>
    );
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleClose}>
      <View style={[styles.overlay, { backgroundColor: palette.scrim }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={handleClose} />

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
              onPress={handleClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="关闭阅读设置"
            >
              <X size={20} color={palette.text} strokeWidth={2} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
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

            <AppText style={[styles.sectionLabel, labelStyle]}>点击区域</AppText>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginBottom: 8 }}>
              分页模式下点击九宫格的不同区域执行对应动作，滚动模式点击仍呼出菜单
            </AppText>

            {[0, 1, 2].map((row) => (
              <View key={row} style={styles.clickGridRow}>
                {[0, 1, 2].map((column) => {
                  const index = row * 3 + column;
                  const action = clickActions[index];
                  const actionLabel = READER_CLICK_ACTION_LABELS[action] ?? '菜单';
                  const selected = activeClickZone === index;

                  return (
                    <Pressable
                      key={READER_CLICK_ZONE_LABELS[index]}
                      onPress={() => setActiveClickZone(selected ? null : index)}
                      accessibilityRole="button"
                      accessibilityLabel={`${READER_CLICK_ZONE_LABELS[index]}：${actionLabel}`}
                      accessibilityState={{ selected }}
                      style={[
                        styles.clickCell,
                        {
                          borderColor: selected ? palette.text : palette.separator,
                          backgroundColor: selected ? palette.separator : 'transparent',
                        },
                      ]}
                    >
                      <AppText style={{ color: palette.mutedText, fontSize: 11 }}>
                        {READER_CLICK_ZONE_LABELS[index]}
                      </AppText>
                      <AppText
                        numberOfLines={2}
                        style={{
                          color: palette.text,
                          fontSize: 12,
                          fontWeight: selected ? '600' : '400',
                          textAlign: 'center',
                        }}
                      >
                        {actionLabel}
                      </AppText>
                    </Pressable>
                  );
                })}
              </View>
            ))}

            {activeClickZone !== null ? (
              <View style={styles.clickPicker}>
                <AppText style={{ color: palette.mutedText, fontSize: 12 }}>
                  {`选择「${READER_CLICK_ZONE_LABELS[activeClickZone]}」的动作`}
                </AppText>

                <View style={styles.chipRow}>
                  {READER_CLICK_ACTION_IDS.map((option) => (
                    <OptionChip
                      key={option}
                      label={READER_CLICK_ACTION_LABELS[option]}
                      selected={clickActions[activeClickZone] === option}
                      palette={palette}
                      onPress={() => setClickAction(activeClickZone, option)}
                    />
                  ))}
                </View>
              </View>
            ) : null}

            <View style={styles.clickFooter}>
              <AppText style={{ color: palette.mutedText, fontSize: 12, flex: 1 }}>
                点击区域随阅读设置一起保存
              </AppText>

              <Pressable
                onPress={resetClickActions}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="恢复默认点击区域"
              >
                <AppText style={{ color: palette.text, fontSize: 12 }}>恢复默认</AppText>
              </Pressable>
            </View>

            <AppText style={[styles.sectionLabel, labelStyle]}>双击动作</AppText>

            <View style={styles.chipRow}>
              {READER_CLICK_ACTION_IDS.map((option) => (
                <OptionChip
                  key={option}
                  label={READER_CLICK_ACTION_LABELS[option]}
                  selected={doubleTapAction === option}
                  palette={palette}
                  onPress={() => setDoubleTapAction(option)}
                />
              ))}
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              默认无动作；选择具体动作后单击会延迟约 0.3 秒等待判定双击，分页与滚动模式均生效
            </AppText>

            <AppText style={[styles.sectionLabel, labelStyle]}>长按动作</AppText>

            <View style={styles.chipRow}>
              {READER_LONG_PRESS_ACTION_OPTIONS.map((option) => (
                <OptionChip
                  key={String(option)}
                  label={getReaderLongPressActionLabel(option)}
                  selected={longPressAction === option}
                  palette={palette}
                  onPress={() => setLongPressAction(option)}
                />
              ))}
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              默认「选词」维持长按选词、复制与词典；改为其他动作后长按不再触发选词，分页与滚动模式均生效
            </AppText>

            <AppText style={[styles.sectionLabel, labelStyle]}>翻页反馈</AppText>

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>翻页震动</AppText>

              <View style={styles.chipRow}>
                <OptionChip
                  label="关闭"
                  selected={!pageTurnVibration}
                  palette={palette}
                  onPress={() => setPageTurnVibration(false)}
                />
                <OptionChip
                  label="开启"
                  selected={pageTurnVibration}
                  palette={palette}
                  onPress={() => setPageTurnVibration(true)}
                />
              </View>
            </View>

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>翻页音效</AppText>

              <View style={styles.chipRow}>
                <OptionChip
                  label="关闭"
                  selected={!pageTurnSound}
                  palette={palette}
                  onPress={() => setPageTurnSound(false)}
                />
                <OptionChip
                  label="开启"
                  selected={pageTurnSound}
                  palette={palette}
                  onPress={() => setPageTurnSound(true)}
                />
              </View>
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              仅用户主动翻页（点击、滑动、音量键与章节进度条切换）及滚动模式切章时触发，自动阅读与程序定位不触发；音效使用内置轻量翻页短音
            </AppText>

            <AppText style={[styles.sectionLabel, labelStyle]}>翻页动画</AppText>

            <View style={styles.sliderRow}>
              <RateSlider
                value={displayAnimationDuration}
                min={PAGE_ANIMATION_DURATION_RANGE.min}
                max={PAGE_ANIMATION_DURATION_RANGE.max}
                step={PAGE_ANIMATION_DURATION_RANGE.step}
                accent={theme.colors.accent}
                trackColor={palette.separator}
                accessibilityLabel="翻页动画时长"
                onPreview={setAnimationDurationDraft}
                onCommit={commitAnimationDuration}
              />
              <AppText
                style={{ color: palette.text, fontSize: 13, minWidth: 56, textAlign: 'right' }}
              >
                {displayAnimationDuration <= 0 ? '无动画' : `${displayAnimationDuration}ms`}
              </AppText>
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              拖动滑块调整翻页动画时长，设为 0 表示无动画；对普通、覆盖、仿真翻页与自动翻页均生效
            </AppText>

            <AppText style={[styles.sectionLabel, labelStyle]}>手势阈值</AppText>

            <View style={styles.sliderRow}>
              <AppText style={[labelStyle, styles.sliderLabel]}>位移阈值</AppText>
              <RateSlider
                value={displaySwipeDistance}
                min={SWIPE_DISTANCE_RATIO_RANGE.min}
                max={SWIPE_DISTANCE_RATIO_RANGE.max}
                step={SWIPE_DISTANCE_RATIO_RANGE.step}
                accent={theme.colors.accent}
                trackColor={palette.separator}
                accessibilityLabel="横向滑动位移阈值"
                onPreview={setSwipeDistanceDraft}
                onCommit={commitSwipeDistance}
              />
              <AppText
                style={{ color: palette.text, fontSize: 13, minWidth: 44, textAlign: 'right' }}
              >
                {`${Math.round(displaySwipeDistance * 100)}%`}
              </AppText>
            </View>

            <View style={styles.sliderRow}>
              <AppText style={[labelStyle, styles.sliderLabel]}>速度阈值</AppText>
              <RateSlider
                value={displaySwipeVelocity}
                min={SWIPE_VELOCITY_RANGE.min}
                max={SWIPE_VELOCITY_RANGE.max}
                step={SWIPE_VELOCITY_RANGE.step}
                accent={theme.colors.accent}
                trackColor={palette.separator}
                accessibilityLabel="横向滑动速度阈值"
                onPreview={setSwipeVelocityDraft}
                onCommit={commitSwipeVelocity}
              />
              <AppText
                style={{ color: palette.text, fontSize: 13, minWidth: 68, textAlign: 'right' }}
              >
                {`${displaySwipeVelocity.toFixed(1)} 页/秒`}
              </AppText>
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              横向滑动松手时，位移超过屏宽比例或速度超过阈值即翻页；仅作用于分页模式
            </AppText>

            <AppText style={[styles.sectionLabel, labelStyle]}>音量键翻页</AppText>

            <View style={styles.chipRow}>
              <OptionChip
                label="关闭"
                selected={!volumeKeyPage}
                palette={palette}
                onPress={() => setVolumeKeyPage(false)}
              />
              <OptionChip
                label="开启"
                selected={volumeKeyPage}
                palette={palette}
                onPress={() => setVolumeKeyPage(true)}
              />
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              音量加键上一页、音量减键下一页，滚动模式按一屏滚动；仅 iOS
              安装包（含原生模块）生效，Expo Go 与 Android
              不支持。监听期间系统音量会固定在中档，切后台或停止时恢复；控制中心、耳机线控等音量变化也可能触发翻页，需要正常调音时请先关闭
            </AppText>

            <AppText style={[styles.sectionLabel, labelStyle]}>屏幕方向</AppText>

            <View style={styles.chipRow}>
              {READER_SCREEN_ORIENTATION_ORDER.map((key) => (
                <OptionChip
                  key={key}
                  label={READER_SCREEN_ORIENTATION_LABELS[key]}
                  selected={screenOrientation === key}
                  palette={palette}
                  onPress={() => setScreenOrientation(key)}
                />
              ))}
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              仅在阅读页生效，离开阅读页恢复竖屏；反向竖屏在不支持倒置的设备上不会生效
            </AppText>

            <AppText style={[styles.sectionLabel, labelStyle]}>状态栏与导航栏</AppText>

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>隐藏状态栏</AppText>

              <View style={styles.chipRow}>
                <OptionChip
                  label="关闭"
                  selected={!hideStatusBar}
                  palette={palette}
                  onPress={() => setHideStatusBar(false)}
                />
                <OptionChip
                  label="开启"
                  selected={hideStatusBar}
                  palette={palette}
                  onPress={() => setHideStatusBar(true)}
                />
              </View>
            </View>

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>隐藏底部横条</AppText>

              <View style={styles.chipRow}>
                <OptionChip
                  label="关闭"
                  selected={!hideNavigationBar}
                  palette={palette}
                  onPress={() => setHideNavigationBar(false)}
                />
                <OptionChip
                  label="开启"
                  selected={hideNavigationBar}
                  palette={palette}
                  onPress={() => setHideNavigationBar(true)}
                />
              </View>
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              仅在阅读页沉浸阅读（工具栏隐藏）时隐藏，呼出工具栏或离开阅读页恢复显示；底部横条仅 iOS
              安装包（含原生模块）生效，Expo Go 与 Android 不支持
            </AppText>

            <AppText style={[styles.sectionLabel, labelStyle]}>悬浮工具栏</AppText>

            <View style={styles.chipRow}>
              <OptionChip
                label="关闭"
                selected={!floatingToolbar}
                palette={palette}
                onPress={() => setFloatingToolbar(false)}
              />
              <OptionChip
                label="开启"
                selected={floatingToolbar}
                palette={palette}
                onPress={() => setFloatingToolbar(true)}
              />
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              开启后阅读页底栏变为悬浮胶囊样式，不占满屏宽并带半透明圆角背景；顶栏保持通栏
            </AppText>

            <AppText style={[styles.sectionLabel, labelStyle]}>顶栏按钮</AppText>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginBottom: 8 }}>
              返回与书名标题固定显示；其余按钮可调整顺序，或隐藏后从下方重新添加
            </AppText>

            {renderToolbarActionList('top', toolbarTopActions, READER_TOP_TOOLBAR_ACTIONS)}

            <AppText style={[styles.sectionLabel, labelStyle]}>底栏按钮</AppText>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginBottom: 8 }}>
              调整顺序或隐藏按钮；「排版」是阅读设置入口，固定保留；底栏至少保留一个按钮
            </AppText>

            {renderToolbarActionList('bottom', toolbarBottomActions, READER_BOTTOM_TOOLBAR_ACTIONS)}

            <View style={styles.clickFooter}>
              <AppText style={{ color: palette.mutedText, fontSize: 12, flex: 1 }}>
                工具栏配置随阅读设置一起保存
              </AppText>

              <Pressable
                onPress={resetToolbarLayout}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="恢复默认工具栏配置"
              >
                <AppText style={{ color: palette.text, fontSize: 12 }}>恢复默认</AppText>
              </Pressable>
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

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>段落间距</AppText>

              <View style={styles.stepper}>
                <Pressable
                  onPress={decreaseParagraphSpacing}
                  hitSlop={8}
                  style={[styles.stepperButton, { backgroundColor: palette.separator }]}
                  accessibilityRole="button"
                  accessibilityLabel="减小段落间距"
                >
                  <Minus size={17} color={palette.text} strokeWidth={2} />
                </Pressable>

                <AppText
                  style={{ color: palette.text, fontSize: 15, minWidth: 36, textAlign: 'center' }}
                >
                  {paragraphSpacing.toFixed(1)}
                </AppText>

                <Pressable
                  onPress={increaseParagraphSpacing}
                  hitSlop={8}
                  style={[styles.stepperButton, { backgroundColor: palette.separator }]}
                  accessibilityRole="button"
                  accessibilityLabel="增大段落间距"
                >
                  <Plus size={17} color={palette.text} strokeWidth={2} />
                </Pressable>
              </View>
            </View>

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>页边距</AppText>

              <View style={styles.stepper}>
                <Pressable
                  onPress={decreasePaddingHorizontal}
                  hitSlop={8}
                  style={[styles.stepperButton, { backgroundColor: palette.separator }]}
                  accessibilityRole="button"
                  accessibilityLabel="减小页边距"
                >
                  <Minus size={17} color={palette.text} strokeWidth={2} />
                </Pressable>

                <AppText
                  style={{ color: palette.text, fontSize: 15, minWidth: 36, textAlign: 'center' }}
                >
                  {paddingHorizontal}
                </AppText>

                <Pressable
                  onPress={increasePaddingHorizontal}
                  hitSlop={8}
                  style={[styles.stepperButton, { backgroundColor: palette.separator }]}
                  accessibilityRole="button"
                  accessibilityLabel="增大页边距"
                >
                  <Plus size={17} color={palette.text} strokeWidth={2} />
                </Pressable>
              </View>
            </View>

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>首行缩进</AppText>

              <View style={styles.chipRow}>
                {FIRST_LINE_INDENT_OPTIONS.map((option) => (
                  <OptionChip
                    key={option}
                    label={option === 0 ? '无' : `${option} 字`}
                    selected={firstLineIndent === option}
                    palette={palette}
                    onPress={() => setFirstLineIndent(option)}
                  />
                ))}
              </View>
            </View>

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>对齐</AppText>

              <View style={styles.chipRow}>
                <OptionChip
                  label="左对齐"
                  selected={!fullJustify}
                  palette={palette}
                  onPress={() => setFullJustify(false)}
                />
                <OptionChip
                  label="两端对齐"
                  selected={fullJustify}
                  palette={palette}
                  onPress={() => setFullJustify(true)}
                />
              </View>
            </View>

            <AppText style={[styles.sectionLabel, labelStyle]}>字距</AppText>

            <View style={styles.sliderRow}>
              <RateSlider
                value={displayLetterSpacing}
                min={LETTER_SPACING_RANGE.min}
                max={LETTER_SPACING_RANGE.max}
                step={LETTER_SPACING_RANGE.step}
                accent={theme.colors.accent}
                trackColor={palette.separator}
                accessibilityLabel="字距"
                onPreview={setLetterSpacingDraft}
                onCommit={commitLetterSpacing}
              />
              <AppText
                style={{ color: palette.text, fontSize: 13, minWidth: 56, textAlign: 'right' }}
              >
                {`${displayLetterSpacing > 0 ? '+' : ''}${displayLetterSpacing.toFixed(2)}em`}
              </AppText>
            </View>

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>中文排版</AppText>

              <View style={styles.chipRow}>
                <OptionChip
                  label="关闭"
                  selected={!chineseTypography}
                  palette={palette}
                  onPress={() => setChineseTypography(false)}
                />
                <OptionChip
                  label="开启"
                  selected={chineseTypography}
                  palette={palette}
                  onPress={() => setChineseTypography(true)}
                />
              </View>
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              {
                '开启后规范化中文标点（省略号、破折号与半全角）、启用行首行尾禁则并尽量悬挂行尾标点，同时解析 [newpage] 分页与 <usehtml> HTML 片段'
              }
            </AppText>

            <AppText style={[styles.sectionLabel, labelStyle]}>标题</AppText>

            <View style={styles.sliderRow}>
              <AppText style={[labelStyle, styles.sliderLabel]}>字号</AppText>
              <RateSlider
                value={displayTitleScale}
                min={TITLE_SCALE_RANGE.min}
                max={TITLE_SCALE_RANGE.max}
                step={TITLE_SCALE_RANGE.step}
                accent={theme.colors.accent}
                trackColor={palette.separator}
                accessibilityLabel="标题字号"
                onPreview={setTitleScaleDraft}
                onCommit={commitTitleScale}
              />
              <AppText
                style={{ color: palette.text, fontSize: 13, minWidth: 48, textAlign: 'right' }}
              >
                {`${displayTitleScale.toFixed(2)}×`}
              </AppText>
            </View>

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>字重</AppText>

              <View style={styles.chipRow}>
                {TITLE_WEIGHT_OPTIONS.map((weight) => (
                  <OptionChip
                    key={weight}
                    label={TITLE_WEIGHT_LABELS[weight]}
                    selected={titleWeight === weight}
                    palette={palette}
                    onPress={() => setTitleWeight(weight)}
                  />
                ))}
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

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>跟随系统外观</AppText>

              <View style={styles.chipRow}>
                <OptionChip
                  label="关闭"
                  selected={!followSystemAppearance}
                  palette={palette}
                  onPress={() => setFollowSystemAppearance(false)}
                />
                <OptionChip
                  label="开启"
                  selected={followSystemAppearance}
                  palette={palette}
                  onPress={() => setFollowSystemAppearance(true)}
                />
              </View>
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              {followSystemAppearance
                ? systemScheme === 'dark'
                  ? '当前系统为深色，正在使用夜间主题；切回浅色恢复所选主题'
                  : '当前系统为浅色，使用所选主题；系统切为深色时自动使用夜间主题'
                : '开启后阅读配色跟随系统深浅色自动切换，系统为深色时使用夜间主题'}
            </AppText>

            {readerTheme === 'custom' ? (
              <View style={styles.swatchGroup}>
                <View style={styles.customThemeHeader}>
                  <AppText style={labelStyle}>
                    {`自定义主题 ${customThemes.length}/${READER_CUSTOM_THEME_LIMIT}`}
                  </AppText>

                  <Pressable
                    onPress={handleAddCustomTheme}
                    disabled={customThemes.length >= READER_CUSTOM_THEME_LIMIT}
                    accessibilityRole="button"
                    accessibilityLabel="新增自定义主题"
                    style={[styles.chip, { borderColor: palette.separator, borderStyle: 'dashed' }]}
                  >
                    <AppText
                      style={{
                        color:
                          customThemes.length >= READER_CUSTOM_THEME_LIMIT
                            ? palette.mutedText
                            : palette.text,
                        fontSize: 13,
                      }}
                    >
                      新增主题
                    </AppText>
                  </Pressable>
                </View>

                {renameTargetId ? (
                  <View style={styles.renameRow}>
                    <TextInput
                      value={renameText}
                      onChangeText={setRenameText}
                      maxLength={20}
                      autoFocus
                      returnKeyType="done"
                      onSubmitEditing={handleConfirmRenameTheme}
                      placeholder="主题名称"
                      placeholderTextColor={palette.mutedText}
                      accessibilityLabel="自定义主题名称"
                      style={[
                        styles.renameInput,
                        { color: palette.text, borderColor: palette.separator },
                      ]}
                    />

                    <Pressable
                      onPress={handleConfirmRenameTheme}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="保存主题名称"
                    >
                      <AppText style={{ color: palette.text, fontSize: 13 }}>保存</AppText>
                    </Pressable>

                    <Pressable
                      onPress={() => {
                        setRenameTargetId(null);
                        setRenameText('');
                      }}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="取消重命名"
                    >
                      <AppText style={{ color: palette.mutedText, fontSize: 13 }}>取消</AppText>
                    </Pressable>
                  </View>
                ) : null}

                {customThemes.map((item) => {
                  const selected = item.id === activeCustomTheme?.id;

                  return (
                    <View key={item.id} style={styles.customThemeRow}>
                      <Pressable
                        onPress={() => setActiveCustomTheme(item.id)}
                        accessibilityRole="button"
                        accessibilityLabel={`选择主题 ${item.name}`}
                        accessibilityState={{ selected }}
                        style={[
                          styles.customThemeItem,
                          {
                            borderColor: selected ? palette.text : palette.separator,
                            backgroundColor: selected ? palette.separator : 'transparent',
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.customThemeDot,
                            { backgroundColor: item.background, borderColor: palette.separator },
                          ]}
                        />
                        <AppText
                          numberOfLines={1}
                          style={{
                            color: palette.text,
                            fontSize: 13,
                            fontWeight: selected ? '600' : '400',
                            flex: 1,
                          }}
                        >
                          {item.name}
                        </AppText>
                      </Pressable>

                      <Pressable
                        onPress={() => handleStartRenameTheme(item)}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={`重命名主题 ${item.name}`}
                      >
                        <AppText style={{ color: palette.mutedText, fontSize: 12 }}>重命名</AppText>
                      </Pressable>

                      <Pressable
                        onPress={() => handleRemoveCustomTheme(item)}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={`删除主题 ${item.name}`}
                      >
                        <AppText style={{ color: palette.mutedText, fontSize: 12 }}>删除</AppText>
                      </Pressable>
                    </View>
                  );
                })}

                <SwatchRow
                  label="背景色"
                  colors={READER_BACKGROUND_SWATCHES}
                  value={activeCustomTheme?.background ?? ''}
                  palette={palette}
                  onSelect={(color) => setCustomColors({ background: color })}
                />
              </View>
            ) : null}

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>背景图</AppText>

              <View style={styles.chipRow}>
                <Pressable
                  onPress={() => {
                    void handlePickBackground();
                  }}
                  disabled={backgroundBusy}
                  accessibilityRole="button"
                  accessibilityLabel={backgroundImageUri ? '更换背景图' : '选择背景图'}
                  style={[styles.chip, { borderColor: palette.separator }]}
                >
                  <AppText style={{ color: palette.text, fontSize: 13 }}>
                    {backgroundBusy ? '选择中' : backgroundImageUri ? '更换' : '从相册选择'}
                  </AppText>
                </Pressable>

                {backgroundImageUri ? (
                  <Pressable
                    onPress={handleClearBackground}
                    accessibilityRole="button"
                    accessibilityLabel="清除背景图"
                    style={[styles.chip, { borderColor: palette.separator }]}
                  >
                    <AppText style={{ color: palette.text, fontSize: 13 }}>清除</AppText>
                  </Pressable>
                ) : null}
              </View>
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              背景图会叠加当前主题色遮罩，保证文字可读
            </AppText>

            <View style={styles.settingRow}>
              <AppText style={labelStyle}>工具栏毛玻璃</AppText>

              <View style={styles.chipRow}>
                <OptionChip
                  label="关闭"
                  selected={!toolbarBlur}
                  palette={palette}
                  onPress={() => setToolbarBlur(false)}
                />
                <OptionChip
                  label="开启"
                  selected={toolbarBlur}
                  palette={palette}
                  onPress={() => setToolbarBlur(true)}
                />
              </View>
            </View>

            <AppText style={{ color: palette.mutedText, fontSize: 12, marginTop: 6 }}>
              开启后顶部与底部工具栏透出正文；Android 旧版本可能降级为半透明
            </AppText>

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
  toolbarActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  toolbarAddRow: {
    marginTop: 8,
  },
  clickGridRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 6,
  },
  clickCell: {
    flex: 1,
    minHeight: 52,
    paddingHorizontal: 4,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  clickPicker: {
    marginTop: 6,
    gap: 8,
  },
  clickFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 4,
  },
  sliderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 4,
  },
  sliderLabel: {
    width: 56,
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
  customThemeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  customThemeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  customThemeItem: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 36,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  customThemeDot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
  },
  renameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  renameInput: {
    flex: 1,
    height: 36,
    paddingHorizontal: 10,
    paddingVertical: 0,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: 13,
  },
});
