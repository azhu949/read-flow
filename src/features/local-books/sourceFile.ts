import { Paths } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';

/**
 * 本地书籍导入的公共文件处理。
 *
 * 导入前先把用户选择的文件复制进应用文档目录，
 * 之后解析与阅读都只依赖这份副本，避免临时缓存被系统清理。
 */

export interface LocalBookAsset {
  uri: string;
  name: string;
  size?: number;
}

export function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_');
}

export function stripExtension(name: string): string {
  return name.replace(/\.[^./\\]+$/, '').trim() || '未命名书籍';
}

/**
 * 从保存的副本路径还原导入时的原始文件名。
 *
 * persistSourceFile 以「时间戳-安全文件名」命名副本，
 * 这里取路径末段并去掉时间戳前缀；路径为空时返回 null。
 */
export function originalFileNameFromPath(localPath: string | null): string | null {
  const trimmed = localPath?.trim() ?? '';

  if (!trimmed) {
    return null;
  }

  const withoutQuery = trimmed.split(/[?#]/)[0] ?? trimmed;
  const segment = withoutQuery.split(/[\\/]/).pop() ?? '';
  let decoded = segment;

  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }

  const name = decoded.replace(/^\d{10,}-/, '').trim();
  return name.length > 0 ? name : null;
}

export async function persistSourceFile(
  asset: LocalBookAsset,
): Promise<{ uri: string; title: string }> {
  const baseDirectory = FileSystem.documentDirectory ?? Paths.document.uri;
  const booksDirectory = `${baseDirectory}books/`;

  await FileSystem.makeDirectoryAsync(booksDirectory, { intermediates: true }).catch(
    () => undefined,
  );

  const destination = `${booksDirectory}${Date.now()}-${sanitizeFileName(asset.name)}`;
  await FileSystem.copyAsync({ from: asset.uri, to: destination });

  return { uri: destination, title: stripExtension(asset.name) };
}
