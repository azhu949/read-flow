import * as DocumentPicker from 'expo-document-picker';
import { Paths } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';

import type { ReaderFontRecord } from '@/theme/readerFonts';

/**
 * 阅读器自定义字体的文件处理。
 *
 * 字体文件复制到应用文档目录后长期保留，阅读时再读成 base64，
 * 交给 WebView 以 @font-face 注册，避免依赖系统是否内置该字体。
 */

/** 单个字体文件上限：中文全字库通常 5~20MB，超过这个体积加载会明显卡顿 */
export const READER_FONT_MAX_BYTES = 12 * 1024 * 1024;

const FONT_DIRECTORY_NAME = 'fonts';

export type PickReaderFontResult =
  | { status: 'cancelled' }
  | { status: 'ok'; font: ReaderFontRecord }
  | { status: 'error'; message: string };

function fontDirectory(): string {
  const base = FileSystem.documentDirectory ?? Paths.document.uri;
  return `${base}${FONT_DIRECTORY_NAME}/`;
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_');
}

function stripExtension(name: string): string {
  return name.replace(/\.[^./\\]+$/, '').trim() || '自定义字体';
}

/** 选择并保存字体文件；失败时返回可直接展示的错误信息 */
export async function pickReaderFontFile(): Promise<PickReaderFontResult> {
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

    if (!lowerName.endsWith('.ttf') && !lowerName.endsWith('.otf')) {
      return { status: 'error', message: '请选择 TTF 或 OTF 格式的字体文件。' };
    }

    if (typeof asset.size === 'number' && asset.size > READER_FONT_MAX_BYTES) {
      return { status: 'error', message: '字体文件不能超过 12MB。' };
    }

    const directory = fontDirectory();
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true }).catch(() => undefined);

    const id = `font-${Date.now()}`;
    const destination = `${directory}${id}-${sanitizeFileName(asset.name)}`;
    await FileSystem.copyAsync({ from: asset.uri, to: destination });

    return { status: 'ok', font: { id, name: stripExtension(asset.name), uri: destination } };
  } catch {
    return { status: 'error', message: '字体导入失败，请重试。' };
  }
}

/** 读取字体文件为 data URL，供 WebView 的 FontFace 直接使用 */
export async function readReaderFontDataUrl(uri: string): Promise<string> {
  const base64 = await FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  const mime = uri.toLowerCase().endsWith('.otf') ? 'font/otf' : 'font/ttf';

  return `data:${mime};base64,${base64}`;
}

/** 删除已导入的字体文件；文件不存在时忽略 */
export async function deleteReaderFontFile(uri: string | null): Promise<void> {
  if (!uri) {
    return;
  }

  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
}
