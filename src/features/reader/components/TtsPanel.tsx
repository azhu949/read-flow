/**
 * 朗读面板：引擎、系统音色、HTTP 接口配置、语速、按页朗读与朗读定时。
 *
 * 面板本身不持有定时器，朗读与定时状态都交给阅读页，
 * 关闭面板后朗读继续按当前设置运行。
 */

import { X } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { EDGE_VOICES } from '@/features/reader/tts/edgeVoices';
import { HTTP_TTS_PLACEHOLDER_HINT } from '@/features/reader/tts/httpTts';
import { RateSlider } from '@/features/reader/components/RateSlider';
import { TtsBgmSection } from '@/features/reader/components/TtsBgmSection';
import { listReaderTtsVoices, type ReaderTtsVoice } from '@/features/reader/tts/useReaderTts';
import {
  SLEEP_TIMER_OPTIONS,
  SPEECH_ENGINE_LABELS,
  SPEECH_ENGINE_ORDER,
  SPEECH_RATE_RANGE,
  type HttpTtsEngineRecord,
  type SpeechEngine,
} from '@/stores/readerSettingsStore';
import type { ReaderPalette } from '@/theme/readerTheme';

interface TtsPanelProps {
  visible: boolean;
  palette: ReaderPalette;
  bottomInset: number;
  accent: string;
  active: boolean;
  engine: SpeechEngine;
  voiceId: string;
  edgeVoiceId: string;
  httpTtsEngines: HttpTtsEngineRecord[];
  httpTtsEngineId: string;
  rate: number;
  readAloudByPage: boolean;
  sleepMinutes: number;
  sleepUntil: number | null;
  onToggle: () => void;
  onEngineChange: (engine: SpeechEngine) => void;
  onVoiceChange: (voiceId: string) => void;
  onEdgeVoiceChange: (voiceId: string) => void;
  onHttpTtsEngineChange: (engineId: string) => void;
  onManageHttpEngines: () => void;
  onRateChange: (rate: number) => void;
  onReadAloudByPageChange: (enabled: boolean) => void;
  onSleepChange: (minutes: number) => void;
  onClose: () => void;
}

interface ChipProps {
  label: string;
  selected: boolean;
  palette: ReaderPalette;
  onPress: () => void;
}

/** 中文朗读只保留系统默认与 Li-mu，其它系统音色读中文效果不理想 */
const KEPT_VOICE_PATTERN = /li[-_\s]?mu/i;

function isKeptVoice(voice: ReaderTtsVoice): boolean {
  return KEPT_VOICE_PATTERN.test(voice.name) || KEPT_VOICE_PATTERN.test(voice.id);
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

function formatRate(rate: number): string {
  return `${rate.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}x`;
}

export function TtsPanel({
  visible,
  palette,
  bottomInset,
  accent,
  active,
  engine,
  voiceId,
  edgeVoiceId,
  httpTtsEngines,
  httpTtsEngineId,
  rate,
  readAloudByPage,
  sleepMinutes,
  sleepUntil,
  onToggle,
  onEngineChange,
  onVoiceChange,
  onEdgeVoiceChange,
  onHttpTtsEngineChange,
  onManageHttpEngines,
  onRateChange,
  onReadAloudByPageChange,
  onSleepChange,
  onClose,
}: TtsPanelProps) {
  const [voices, setVoices] = useState<ReaderTtsVoice[]>([]);
  const [voicesLoading, setVoicesLoading] = useState(false);
  const voicesLoadedRef = useRef(false);
  const [now, setNow] = useState(() => Date.now());
  /** 拖动中的预览值；松手后清空，回到 store 里的语速 */
  const [previewRate, setPreviewRate] = useState<number | null>(null);

  // 系统音色只加载一次，装好语音引擎后重启应用即可刷新
  useEffect(() => {
    if (!visible || Platform.OS === 'web' || voicesLoadedRef.current) {
      return;
    }

    let cancelled = false;
    voicesLoadedRef.current = true;
    setVoicesLoading(true);

    void listReaderTtsVoices()
      .then((items) => {
        if (!cancelled) {
          setVoices(items);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setVoicesLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [visible]);

  // 之前保存的其它系统音色不再展示，加载完成后回到系统默认
  useEffect(() => {
    if (!visible || engine !== 'system' || voices.length === 0 || !voiceId) {
      return;
    }

    const current = voices.find((voice) => voice.id === voiceId);

    if (!current || !isKeptVoice(current)) {
      onVoiceChange('');
    }
  }, [engine, onVoiceChange, visible, voiceId, voices]);

  // 面板打开期间刷新定时倒计时；关闭后停掉，避免无意义的重渲染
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
  const preferredVoices = useMemo(() => {
    const matched = voices.filter(isKeptVoice);
    const groups = new Map<string, ReaderTtsVoice>();

    for (const voice of matched) {
      // 系统会同时返回同一音色的标准版与增强版，名称只差 (Enhanced) 之类后缀，
      // 按「语言 + 去掉质量后缀的名称」合并，只展示一项
      const normalizedName = voice.name
        .replace(/\s*\((?:Enhanced|Premium|增强|高质量)\)\s*$/i, '')
        .trim()
        .toLowerCase();
      const key = `${voice.language.toLowerCase()}|${normalizedName || voice.id}`;
      const existing = groups.get(key);

      if (!existing) {
        groups.set(key, voice);
        continue;
      }

      // 同名时优先保留用户当前选中的音色，其次保留增强音质
      if (existing.id === voiceId) {
        continue;
      }

      if (voice.id === voiceId) {
        groups.set(key, voice);
        continue;
      }

      if (existing.quality !== 'Enhanced' && voice.quality === 'Enhanced') {
        groups.set(key, voice);
      }
    }

    return [...groups.values()].slice(0, 4);
  }, [voiceId, voices]);
  const displayRate = previewRate ?? rate;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.overlay, { backgroundColor: palette.scrim }]}
      >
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
            <AppText style={{ color: palette.text, fontSize: 16, fontWeight: '600' }}>朗读</AppText>

            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="关闭朗读面板"
            >
              <X size={20} color={palette.text} strokeWidth={2} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <Pressable
              onPress={onToggle}
              accessibilityRole="button"
              accessibilityLabel={active ? '停止朗读' : '开始朗读本章'}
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
                {active ? '停止朗读' : '开始朗读本章'}
              </AppText>
            </Pressable>

            <AppText style={[styles.sectionLabel, labelStyle]}>朗读引擎</AppText>

            <View style={styles.chipRow}>
              {SPEECH_ENGINE_ORDER.map((key) => (
                <Chip
                  key={key}
                  label={SPEECH_ENGINE_LABELS[key]}
                  selected={engine === key}
                  palette={palette}
                  onPress={() => onEngineChange(key)}
                />
              ))}
            </View>

            {engine === 'system' ? (
              <>
                <AppText style={[styles.sectionLabel, labelStyle]}>音色</AppText>

                {voicesLoading ? (
                  <AppText style={[styles.hint, labelStyle]}>正在读取系统音色…</AppText>
                ) : (
                  <>
                    <View style={styles.chipRow}>
                      <Chip
                        label="系统"
                        selected={voiceId.length === 0}
                        palette={palette}
                        onPress={() => onVoiceChange('')}
                      />

                      {preferredVoices.map((voice) => (
                        <Chip
                          key={voice.id}
                          label={voice.name || voice.id}
                          selected={voiceId === voice.id}
                          palette={palette}
                          onPress={() => onVoiceChange(voice.id)}
                        />
                      ))}
                    </View>

                    <AppText style={[styles.hint, labelStyle]}>
                      {preferredVoices.length > 0
                        ? '只保留系统默认与 Li-mu 音色，朗读中切换会重读当前段。'
                        : '当前系统未安装 Li-mu 音色，将使用系统默认中文语音。'}
                    </AppText>
                  </>
                )}
              </>
            ) : engine === 'edge' ? (
              <>
                <AppText style={[styles.sectionLabel, labelStyle]}>音色</AppText>

                <View style={styles.chipRow}>
                  {EDGE_VOICES.map((voice) => (
                    <Chip
                      key={voice.id}
                      label={voice.name}
                      selected={edgeVoiceId === voice.id}
                      palette={palette}
                      onPress={() => onEdgeVoiceChange(voice.id)}
                    />
                  ))}
                </View>

                <AppText style={[styles.hint, labelStyle]}>
                  需要联网，正文会发送给微软进行语音合成；语速由合成服务调整，朗读中切换音色或语速会重读当前段。
                </AppText>
              </>
            ) : (
              <>
                <AppText style={[styles.sectionLabel, labelStyle]}>HTTP 引擎</AppText>

                {httpTtsEngines.length === 0 ? (
                  <AppText style={[styles.hint, labelStyle]}>
                    还没有配置 HTTP TTS 引擎，点下方按钮添加接口地址、请求头与请求体。
                  </AppText>
                ) : (
                  <View style={styles.chipRow}>
                    {httpTtsEngines.map((item) => (
                      <Chip
                        key={item.id}
                        label={item.name || '未命名接口'}
                        selected={(httpTtsEngineId || httpTtsEngines[0]?.id) === item.id}
                        palette={palette}
                        onPress={() => onHttpTtsEngineChange(item.id)}
                      />
                    ))}
                  </View>
                )}

                <Pressable
                  onPress={onManageHttpEngines}
                  accessibilityRole="button"
                  accessibilityLabel="管理 HTTP TTS 引擎"
                  style={[styles.manageButton, { borderColor: palette.separator }]}
                >
                  <AppText style={{ color: palette.text, fontSize: 13 }}>管理 HTTP 引擎</AppText>
                </Pressable>

                <AppText style={[styles.hint, labelStyle]}>{HTTP_TTS_PLACEHOLDER_HINT}</AppText>
                <AppText style={[styles.hint, labelStyle]}>
                  接口需直接返回音频字节（mp3 / wav / m4a / ogg），单段不超过 8MB。
                </AppText>
              </>
            )}

            <AppText style={[styles.sectionLabel, labelStyle]}>语速</AppText>

            <View style={styles.sliderRow}>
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
              <AppText
                style={{ color: palette.text, fontSize: 13, minWidth: 44, textAlign: 'right' }}
              >
                {formatRate(displayRate)}
              </AppText>
            </View>

            <AppText style={[styles.sectionLabel, labelStyle]}>按页朗读</AppText>

            <View style={styles.chipRow}>
              <Chip
                label="关闭"
                selected={!readAloudByPage}
                palette={palette}
                onPress={() => onReadAloudByPageChange(false)}
              />
              <Chip
                label="按页"
                selected={readAloudByPage}
                palette={palette}
                onPress={() => onReadAloudByPageChange(true)}
              />
            </View>

            <AppText style={[styles.hint, labelStyle]}>
              分页模式下每页单独朗读，读完自动翻到下一页并停顿一下；滚动模式与选择文字朗读时不生效。
            </AppText>

            <TtsBgmSection palette={palette} accent={accent} />

            <AppText style={[styles.sectionLabel, labelStyle]}>朗读定时</AppText>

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
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  panel: {
    maxHeight: '88%',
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
  manageButton: {
    marginTop: 10,
    alignSelf: 'flex-start',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: {
    minHeight: 42,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  multilineInput: {
    minHeight: 72,
    textAlignVertical: 'top',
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
