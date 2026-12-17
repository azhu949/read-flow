/**
 * 朗读面板里的「背景音乐」一栏。
 *
 * 只支持从本机导入音频文件；曲目列表、开关与音量都存在阅读设置里，
 * 朗读页根据这些设置播放，面板本身不持有播放器。
 */

import { useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { RateSlider } from '@/features/reader/components/RateSlider';
import { deleteReaderBgmTrackFile, pickReaderBgmTrackFile } from '@/services/readerBgm';
import {
  READER_BGM_TRACK_LIMIT,
  READER_BGM_VOLUME_RANGE,
  type ReaderBgmTrack,
} from '@/theme/readerBgm';
import { useReaderSettingsStore } from '@/stores/readerSettingsStore';
import type { ReaderPalette } from '@/theme/readerTheme';

interface TtsBgmSectionProps {
  palette: ReaderPalette;
  accent: string;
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

export function TtsBgmSection({ palette, accent }: TtsBgmSectionProps) {
  const bgmEnabled = useReaderSettingsStore((state) => state.bgmEnabled);
  const bgmVolume = useReaderSettingsStore((state) => state.bgmVolume);
  const bgmTracks = useReaderSettingsStore((state) => state.bgmTracks);
  const bgmTrackId = useReaderSettingsStore((state) => state.bgmTrackId);
  const setBgmEnabled = useReaderSettingsStore((state) => state.setBgmEnabled);
  const setBgmVolume = useReaderSettingsStore((state) => state.setBgmVolume);
  const setBgmTrackId = useReaderSettingsStore((state) => state.setBgmTrackId);
  const addBgmTrack = useReaderSettingsStore((state) => state.addBgmTrack);
  const removeBgmTrack = useReaderSettingsStore((state) => state.removeBgmTrack);
  const [importing, setImporting] = useState(false);
  /** 拖动音量滑块时的预览值；松手后清空，回到 store 里的音量 */
  const [previewVolume, setPreviewVolume] = useState<number | null>(null);

  const labelStyle = { color: palette.mutedText, fontSize: 13 };
  const activeTrackId = bgmTracks.some((track) => track.id === bgmTrackId)
    ? bgmTrackId
    : (bgmTracks[0]?.id ?? '');
  const displayVolume = previewVolume ?? bgmVolume;
  const limitReached = bgmTracks.length >= READER_BGM_TRACK_LIMIT;

  const handleImport = async () => {
    if (importing || limitReached) {
      return;
    }

    setImporting(true);

    try {
      const result = await pickReaderBgmTrackFile();

      if (result.status === 'error') {
        Alert.alert('背景音乐导入失败', result.message);
        return;
      }

      if (result.status === 'cancelled') {
        return;
      }

      addBgmTrack(result.track);
    } finally {
      setImporting(false);
    }
  };

  const handleRemove = (track: ReaderBgmTrack) => {
    Alert.alert('删除背景音乐', `删除「${track.name}」后需要重新导入音频文件。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void deleteReaderBgmTrackFile(track.uri);
          removeBgmTrack(track.id);
        },
      },
    ]);
  };

  return (
    <>
      <AppText style={[styles.sectionLabel, labelStyle]}>背景音乐</AppText>

      <View style={styles.chipRow}>
        <Chip
          label="关闭"
          selected={!bgmEnabled}
          palette={palette}
          onPress={() => setBgmEnabled(false)}
        />
        <Chip
          label="开启"
          selected={bgmEnabled}
          palette={palette}
          onPress={() => setBgmEnabled(true)}
        />
      </View>

      {bgmTracks.length === 0 ? (
        <AppText style={[styles.hint, labelStyle]}>
          还没有导入背景音乐。从本机导入 mp3 / m4a / aac / wav / flac
          音频后，朗读时会循环播放所选曲目。
        </AppText>
      ) : (
        <View style={styles.trackList}>
          {bgmTracks.map((track) => {
            const active = track.id === activeTrackId;

            return (
              <View key={track.id} style={[styles.trackRow, { borderColor: palette.separator }]}>
                <Pressable
                  onPress={() => setBgmTrackId(track.id)}
                  style={styles.trackSelect}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`选择背景音乐 ${track.name}`}
                >
                  <AppText
                    numberOfLines={1}
                    style={{
                      color: active ? palette.text : palette.mutedText,
                      fontSize: 13,
                      fontWeight: active ? '600' : '400',
                      flex: 1,
                    }}
                  >
                    {track.name}
                  </AppText>

                  {active ? (
                    <AppText style={{ color: palette.mutedText, fontSize: 11 }}>当前</AppText>
                  ) : null}
                </Pressable>

                <Pressable
                  onPress={() => handleRemove(track)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={`删除背景音乐 ${track.name}`}
                >
                  <AppText style={{ color: palette.mutedText, fontSize: 12 }}>删除</AppText>
                </Pressable>
              </View>
            );
          })}
        </View>
      )}

      <Pressable
        onPress={() => {
          void handleImport();
        }}
        disabled={importing || limitReached}
        accessibilityRole="button"
        accessibilityLabel="导入背景音乐"
        style={[
          styles.manageButton,
          { borderColor: palette.separator, opacity: importing || limitReached ? 0.5 : 1 },
        ]}
      >
        <AppText style={{ color: palette.text, fontSize: 13 }}>
          {importing
            ? '导入中'
            : limitReached
              ? `最多 ${READER_BGM_TRACK_LIMIT} 首`
              : '导入背景音乐'}
        </AppText>
      </Pressable>

      <View style={styles.sliderRow}>
        <RateSlider
          value={displayVolume}
          min={READER_BGM_VOLUME_RANGE.min}
          max={READER_BGM_VOLUME_RANGE.max}
          step={READER_BGM_VOLUME_RANGE.step}
          accent={accent}
          trackColor={palette.separator}
          accessibilityLabel="背景音乐音量"
          onPreview={setPreviewVolume}
          onCommit={(next) => {
            setPreviewVolume(null);
            setBgmVolume(next);
          }}
        />
        <AppText style={{ color: palette.text, fontSize: 13, minWidth: 44, textAlign: 'right' }}>
          {Math.round(displayVolume * 100)}%
        </AppText>
      </View>

      <AppText style={[styles.hint, labelStyle]}>
        朗读时循环播放所选配乐，随朗读暂停与停止；音量只调节背景音乐，不影响人声。
      </AppText>
    </>
  );
}

const styles = StyleSheet.create({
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
  trackList: {
    marginTop: 10,
    gap: 6,
  },
  trackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  trackSelect: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  manageButton: {
    marginTop: 10,
    alignSelf: 'flex-start',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  sliderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 10,
  },
  hint: {
    marginTop: 10,
    lineHeight: 18,
  },
});
