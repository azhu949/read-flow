import { File, Paths } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

import { AppError, toAppError } from '@/utils/errors';

/**
 * 书籍封面图片服务。
 *
 * 从系统相册选择图片并经系统裁剪后，把结果复制到应用文档目录的 covers/ 下，
 * 返回可直接写入 books.cover_url 的本地地址。与 EPUB 导入共用同一个封面目录。
 */

export type PickBookCoverResult =
  { status: 'picked'; uri: string } | { status: 'canceled' } | { status: 'denied' };

const COVER_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif'] as const;

function getCoversDirectory(): string {
  const base = FileSystem.documentDirectory ?? Paths.document.uri;
  return `${base}covers/`;
}

/** 判断地址是否为应用内 covers/ 目录下的本地封面文件 */
export function isManagedCoverUri(uri: string | null | undefined): uri is string {
  return Boolean(uri && uri.startsWith(getCoversDirectory()));
}

function extensionFromMimeType(mimeType: string | undefined): string | null {
  switch (mimeType?.toLowerCase()) {
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'image/heic':
      return 'heic';
    case 'image/heif':
      return 'heif';
    default:
      return null;
  }
}

function extensionFromUri(uri: string): string | null {
  const clean = uri.split(/[?#]/)[0];
  const match = /\.([a-zA-Z0-9]+)$/.exec(clean);
  const extension = match?.[1]?.toLowerCase();

  if (!extension) {
    return null;
  }

  if (!(COVER_EXTENSIONS as readonly string[]).includes(extension)) {
    return null;
  }

  return extension === 'jpeg' ? 'jpg' : extension;
}

function buildCoverUri(bookId: string, extension: string): string {
  const safeBookId = bookId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${getCoversDirectory()}${safeBookId}-${Date.now()}-${suffix}.${extension}`;
}

async function persistPickedCover(
  bookId: string,
  asset: ImagePicker.ImagePickerAsset,
): Promise<string> {
  const directory = getCoversDirectory();
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true }).catch(() => undefined);

  const extension = extensionFromMimeType(asset.mimeType) ?? extensionFromUri(asset.uri) ?? 'jpg';
  const targetUri = buildCoverUri(bookId, extension);

  await FileSystem.copyAsync({ from: asset.uri, to: targetUri });
  return targetUri;
}

/**
 * 打开系统相册选择封面图片并裁剪为 1:1，成功后复制到应用文档目录。
 *
 * 返回 picked 时地址已经是持久化后的本地文件；页面在保存书籍信息前取消编辑时，
 * 应调用 deleteBookCoverFile 清理这个未保存的临时封面。
 */
export async function pickBookCoverFromLibrary(bookId: string): Promise<PickBookCoverResult> {
  try {
    // Android 的系统选图器不需要相册权限；iOS 开启裁剪时走系统图片选择器，需要相册授权
    if (Platform.OS === 'ios') {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();

      if (!permission.granted) {
        return { status: 'denied' };
      }
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.9,
    });

    if (result.canceled) {
      return { status: 'canceled' };
    }

    const asset = result.assets[0];

    if (!asset?.uri) {
      return { status: 'canceled' };
    }

    const uri = await persistPickedCover(bookId, asset);
    return { status: 'picked', uri };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', '选择封面失败，请重试');
  }
}

/** 删除应用内的本地封面文件；外部地址与不存在的文件会被忽略 */
export async function deleteBookCoverFile(uri: string | null | undefined): Promise<void> {
  if (!isManagedCoverUri(uri)) {
    return;
  }

  try {
    const file = new File(uri);

    if (file.exists) {
      file.delete();
    }
  } catch {
    // 文件可能已被系统清理或占用，忽略即可
  }
}

/**
 * 把 data URL 形式的封面（例如 coverDecodeJs 解密结果）落地到 covers/ 目录。
 *
 * 非 data URL 的封面地址原样返回，空值返回 null；data URL 但不是可落地的图片
 * （例如 MIME 探测失败得到的 application/octet-stream）返回 null，
 * 避免把 base64 内容直接写进数据库。
 */
export async function materializeBookCover(
  bookId: string,
  coverUrl: string | null | undefined,
): Promise<string | null> {
  if (!coverUrl) {
    return null;
  }

  // 远程地址与已落地的 covers/ 路径原样返回，只有 data URL 需要落盘
  if (!/^data:/i.test(coverUrl)) {
    return coverUrl;
  }

  // data:<mime>(;参数)*,<数据>：兼容 charset 等参数，避免带参数的图片 data URL 漏判
  const match = /^data:([^;,]*)((?:;[^,]*)*),([\s\S]*)$/i.exec(coverUrl);

  if (!match) {
    return null;
  }

  const mime = (match[1] ?? '').trim().toLowerCase();
  const params = match[2] ?? '';
  const base64 = (match[3] ?? '').trim();

  // 非图片类型一律丢弃：application/octet-stream 这类结果无法显示，写库只会让数据库膨胀
  if (!mime.startsWith('image/')) {
    return null;
  }

  // 非 base64 的 data URL 无法按文件写入；内联 SVG 可直接交给图片组件渲染，保持原样返回
  if (!/;\s*base64\b/i.test(params)) {
    return mime === 'image/svg+xml' ? coverUrl : null;
  }

  if (!base64) {
    return null;
  }

  const extension = extensionFromMimeType(mime) ?? (mime === 'image/svg+xml' ? 'svg' : 'jpg');

  try {
    const directory = getCoversDirectory();
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true }).catch(() => undefined);
    const targetUri = buildCoverUri(bookId, extension);

    await FileSystem.writeAsStringAsync(targetUri, base64, {
      encoding: FileSystem.EncodingType.Base64,
    });

    return targetUri;
  } catch {
    return null;
  }
}
