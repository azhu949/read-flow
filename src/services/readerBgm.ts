import * as DocumentPicker from 'expo-document-picker';
import { Paths } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';

import { READER_BGM_MAX_BYTES, type ReaderBgmTrack } from '@/theme/readerBgm';

/**
 * 朗读背景音乐的文件处理。
 *
 * 从本机导入的音频文件复制到应用文档目录的 bgm/ 下长期保留，
 * 朗读时交给 expo-audio 循环播放；不内置任何曲目。
 */

const BGM_DIRECTORY_NAME = 'bgm';
const ALLOWED_EXTENSIONS = ['mp3', 'm4a', 'aac', 'wav', 'flac'] as const;

export type PickReaderBgmResult =
  | { status: 'cancelled' }
  | { status: 'ok'; track: ReaderBgmTrack }
  | { status: 'error'; message: string };

function bgmDirectory(): string {
  const base = FileSystem.documentDirectory ?? Paths.document.uri;
  return `${base}${BGM_DIRECTORY_NAME}/`;
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_');
}

function stripExtension(name: string): string {
  return name.replace(/\.[^./\\]+$/, '').trim() || '背景音乐';
}

/** 选择并保存背景音乐文件；失败时返回可直接展示的错误信息 */
export async function pickReaderBgmTrackFile(): Promise<PickReaderBgmResult> {
  try {
    const result = await DocumentPicker.getDocumentAsync({
      type: '*/*',
      copyToCacheDirectory: true,
      multiple: false,
    });

    if (result.canceled) {
      return { status: 'cancelled' };
    }

    const asset = result.assets?.[0];

    if (!asset) {
      return { status: 'cancelled' };
    }

    const lowerName = asset.name.toLowerCase();

    if (!ALLOWED_EXTENSIONS.some((extension) => lowerName.endsWith(`.${extension}`))) {
      return {
        status: 'error',
        message: '请选择 mp3、m4a、aac、wav 或 flac 格式的音频文件。',
      };
    }

    if (typeof asset.size === 'number' && asset.size > READER_BGM_MAX_BYTES) {
      return { status: 'error', message: '背景音乐文件不能超过 30MB。' };
    }

    const directory = bgmDirectory();
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true }).catch(() => undefined);

    const id = `bgm-${Date.now()}`;
    const destination = `${directory}${id}-${sanitizeFileName(asset.name)}`;
    await FileSystem.copyAsync({ from: asset.uri, to: destination });

    return { status: 'ok', track: { id, name: stripExtension(asset.name), uri: destination } };
  } catch {
    return { status: 'error', message: '背景音乐导入失败，请重试。' };
  }
}

/** 删除已导入的背景音乐文件；文件不存在时忽略 */
export async function deleteReaderBgmTrackFile(uri: string | null | undefined): Promise<void> {
  if (!uri) {
    return;
  }

  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
}
