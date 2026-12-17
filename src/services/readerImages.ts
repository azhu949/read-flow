import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { base64DecodeToBytes, utf8Encode } from '@/engine/legado-js/encoding';
import { requestBytes } from '@/engine/network/client';
import { AppError, toAppError } from '@/utils/errors';

/**
 * 正文图片保存与分享服务。
 *
 * Web 阅读器里的图片可能是远程地址、在线书源自带的 data URL，或 EPUB 内联的 data URL。
 * 统一转换成缓存目录里的真实文件，再交给系统分享面板（iOS 可直接保存到相册）。
 */

export interface ReaderImageInput {
  src: string;
  referer?: string | null;
}

export interface ReaderImageFile {
  uri: string;
  mimeType: string;
  fileName: string;
}

const MAX_READER_IMAGE_BYTES = 20 * 1024 * 1024;

const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

function normalizeMimeType(value: string | null | undefined): string | null {
  const mime = (value ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return mime.startsWith('image/') ? mime : null;
}

function extensionFromMimeType(mimeType: string | null): string | null {
  return mimeType ? (MIME_EXTENSIONS[mimeType] ?? null) : null;
}

function mimeTypeFromExtension(extension: string): string | null {
  const entry = Object.entries(MIME_EXTENSIONS).find(([, value]) => value === extension);

  return entry?.[0] ?? null;
}

function extensionFromUrl(url: string): string | null {
  const clean = url.split(/[?#]/)[0] ?? '';
  const match = /\.([a-zA-Z0-9]+)$/.exec(clean);
  const raw = match?.[1]?.toLowerCase();

  if (!raw) {
    return null;
  }

  const extension = raw === 'jpeg' ? 'jpg' : raw;

  return Object.values(MIME_EXTENSIONS).includes(extension) ? extension : null;
}

function decodeDataUrl(src: string): { bytes: Uint8Array; mimeType: string } {
  const match = /^data:([^,]*),(.*)$/s.exec(src);

  if (!match) {
    throw new AppError('VALIDATION_FAILED', '图片地址格式不正确');
  }

  const header = match[1] ?? '';
  const payload = match[2] ?? '';
  const mimeType = normalizeMimeType(header.split(';')[0]) ?? 'image/jpeg';
  let bytes: Uint8Array;

  if (/;base64/i.test(header)) {
    bytes = base64DecodeToBytes(payload);
  } else {
    let decoded = payload;

    try {
      decoded = decodeURIComponent(payload);
    } catch {
      // 非标准编码时直接按原始文本处理
    }

    bytes = utf8Encode(decoded);
  }

  if (bytes.byteLength === 0) {
    throw new AppError('VALIDATION_FAILED', '图片内容为空');
  }

  return { bytes, mimeType };
}

async function loadReaderImageBytes(
  input: ReaderImageInput,
): Promise<{ bytes: Uint8Array; mimeType: string; extension: string }> {
  const src = input.src.trim();

  if (!src) {
    throw new AppError('VALIDATION_FAILED', '图片地址为空');
  }

  if (/^data:/i.test(src)) {
    const data = decodeDataUrl(src);

    return {
      ...data,
      extension: extensionFromMimeType(data.mimeType) ?? 'jpg',
    };
  }

  if (!/^https?:\/\//i.test(src)) {
    throw new AppError('VALIDATION_FAILED', '仅支持保存网络图片或内嵌图片');
  }

  const headers: Record<string, string> = {};

  if (input.referer && /^https?:\/\//i.test(input.referer)) {
    headers.Referer = input.referer;
  }

  const response = await requestBytes(src, {
    headers,
    maxBytes: MAX_READER_IMAGE_BYTES,
  });

  if (response.bytes.byteLength === 0) {
    throw new AppError('VALIDATION_FAILED', '图片内容为空');
  }

  const mimeType = normalizeMimeType(response.contentType);
  const extension = extensionFromMimeType(mimeType) ?? extensionFromUrl(src) ?? 'jpg';
  const resolvedMimeType = mimeType ?? mimeTypeFromExtension(extension) ?? 'image/jpeg';

  return { bytes: response.bytes, mimeType: resolvedMimeType, extension };
}

/** 把正文图片写入缓存目录，返回可分享的本地文件信息 */
export async function createReaderImageFile(input: ReaderImageInput): Promise<ReaderImageFile> {
  try {
    const { bytes, mimeType, extension } = await loadReaderImageBytes(input);
    const suffix = Math.random().toString(36).slice(2, 6);
    const fileName = `readflow-image-${Date.now()}-${suffix}.${extension}`;
    const file = new File(Paths.cache, fileName);

    file.create({ overwrite: true });
    await file.write(bytes);

    return { uri: file.uri, mimeType, fileName };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', '读取图片失败');
  }
}

/** 下载并调起系统分享面板，由用户保存到相册 / 文件或分享给其它应用 */
export async function shareReaderImage(input: ReaderImageInput): Promise<void> {
  try {
    const available = await Sharing.isAvailableAsync();

    if (!available) {
      throw new AppError('VALIDATION_FAILED', '当前设备不支持系统分享');
    }

    const file = await createReaderImageFile(input);

    await Sharing.shareAsync(file.uri, {
      mimeType: file.mimeType,
      dialogTitle: '保存或分享图片',
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', '保存图片失败');
  }
}
