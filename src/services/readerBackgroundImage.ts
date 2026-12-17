import { File, Paths } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

/**
 * 阅读背景图文件服务。
 *
 * 从系统相册选择图片并裁剪为竖版后，复制到应用文档目录的 backgrounds/ 下，
 * 返回可直接写入阅读设置的本地地址；阅读时读成 data URL 交给 WebView 铺底。
 */

export type PickReaderBackgroundResult =
  | { status: 'picked'; uri: string }
  | { status: 'canceled' }
  | { status: 'denied' }
  | { status: 'too_large' };

const BACKGROUND_DIRECTORY_NAME = 'backgrounds';

/** 背景图文件大小上限，避免整图读成 base64 后造成 WebView 注入与内存峰值 */
const MAX_BACKGROUND_FILE_BYTES = 2 * 1024 * 1024;

const BACKGROUND_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif'] as const;

function getBackgroundsDirectory(): string {
  const base = FileSystem.documentDirectory ?? Paths.document.uri;
  return `${base}${BACKGROUND_DIRECTORY_NAME}/`;
}

/** 判断地址是否为应用内 backgrounds/ 目录下的本地背景图文件 */
export function isManagedBackgroundUri(uri: string | null | undefined): uri is string {
  if (!uri) {
    return false;
  }

  const directory = getBackgroundsDirectory();

  if (!uri.startsWith(directory)) {
    return false;
  }

  const fileName = uri.slice(directory.length);

  if (
    fileName.length === 0 ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('?') ||
    fileName.includes('#') ||
    fileName.includes('..')
  ) {
    return false;
  }

  return extensionFromUri(fileName) !== null;
}

/** 判断地址是否指向应用内真实存在的背景图文件 */
export function isExistingManagedBackgroundFile(uri: string | null | undefined): uri is string {
  if (!isManagedBackgroundUri(uri)) {
    return false;
  }

  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
}

/** 从 backgrounds/ 地址或旧版绝对路径中提取背景图文件名；非法返回 null */
export function getBackgroundFileNameFromUri(uri: string | null | undefined): string | null {
  if (!uri) {
    return null;
  }

  const clean = uri.split(/[?#]/)[0].replace(/\\/g, '/');
  const fileName = clean.slice(clean.lastIndexOf('/') + 1);

  if (
    fileName.length === 0 ||
    fileName.length > 200 ||
    fileName.includes('\\') ||
    fileName.includes('..') ||
    extensionFromUri(fileName) === null
  ) {
    return null;
  }

  return fileName;
}

/** 用当前 backgrounds/ 目录拼装完整地址，仅当文件真实存在时返回，否则返回空串 */
export function resolveManagedBackgroundUri(fileName: string): string {
  if (!fileName) {
    return '';
  }

  const uri = `${getBackgroundsDirectory()}${fileName}`;

  return isExistingManagedBackgroundFile(uri) ? uri : '';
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

  if (!(BACKGROUND_EXTENSIONS as readonly string[]).includes(extension)) {
    return null;
  }

  return extension === 'jpeg' ? 'jpg' : extension;
}

function mimeTypeFromUri(uri: string): string {
  const extension = uri.split(/[?#]/)[0].toLowerCase().split('.').pop();

  switch (extension) {
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'heic':
    case 'heif':
      return 'image/heic';
    default:
      return 'image/jpeg';
  }
}

/**
 * 打开系统相册选择阅读背景图，经裁剪后复制到应用文档目录。
 * 返回 picked 时地址已经是持久化后的本地文件。
 */
export async function pickReaderBackgroundFromLibrary(): Promise<PickReaderBackgroundResult> {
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
      aspect: [9, 16],
      quality: 0.8,
    });

    if (result.canceled) {
      return { status: 'canceled' };
    }

    const asset = result.assets[0];

    if (!asset?.uri) {
      return { status: 'canceled' };
    }

    if (asset.fileSize !== undefined && asset.fileSize > MAX_BACKGROUND_FILE_BYTES) {
      return { status: 'too_large' };
    }

    const directory = getBackgroundsDirectory();
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true }).catch(() => undefined);

    const extension =
      extensionFromMimeType(asset.mimeType) ?? extensionFromUri(asset.uri) ?? 'jpg';
    const targetUri = `${directory}reader-background-${Date.now()}.${extension}`;

    await FileSystem.copyAsync({ from: asset.uri, to: targetUri });

    const copied = new File(targetUri);

    if ((copied.size ?? 0) > MAX_BACKGROUND_FILE_BYTES) {
      if (copied.exists) {
        copied.delete();
      }

      return { status: 'too_large' };
    }

    return { status: 'picked', uri: targetUri };
  } catch {
    throw new Error('选择背景图失败，请重试。');
  }
}

/** 模块内缓存最近一次读取结果，避免重复进入阅读页时再次整图转 base64 */
let cachedBackground: { uri: string; data: string } | null = null;
let pendingBackgroundRead: { uri: string; promise: Promise<string> } | null = null;

/** 读取背景图文件为 data URL，供 WebView 以 CSS 背景铺底 */
export async function readReaderBackgroundDataUrl(uri: string): Promise<string> {
  if (!isManagedBackgroundUri(uri)) {
    throw new Error('背景图地址无效');
  }

  if (cachedBackground?.uri === uri) {
    return cachedBackground.data;
  }

  if (pendingBackgroundRead?.uri === uri) {
    return pendingBackgroundRead.promise;
  }

  const promise = (async () => {
    const file = new File(uri);

    if (!file.exists) {
      if (cachedBackground?.uri === uri) {
        cachedBackground = null;
      }

      throw new Error('背景图文件不存在');
    }

    if ((file.size ?? 0) > MAX_BACKGROUND_FILE_BYTES) {
      throw new Error('背景图文件过大');
    }

    const base64 = await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    const data = `data:${mimeTypeFromUri(uri)};base64,${base64}`;

    cachedBackground = { uri, data };
    return data;
  })();

  pendingBackgroundRead = { uri, promise };

  try {
    return await promise;
  } finally {
    if (pendingBackgroundRead?.uri === uri) {
      pendingBackgroundRead = null;
    }
  }
}

/** 删除应用内的本地背景图文件；非 backgrounds/ 目录或不存在的文件会被忽略 */
export async function deleteReaderBackgroundFile(uri: string | null | undefined): Promise<void> {
  if (!isManagedBackgroundUri(uri)) {
    return;
  }

  if (cachedBackground?.uri === uri) {
    cachedBackground = null;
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
