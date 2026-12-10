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
