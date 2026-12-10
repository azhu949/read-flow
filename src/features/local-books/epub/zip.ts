import { unzipSync } from 'fflate';

import { decodeTextFile } from '../txt/decoding';

/**
 * EPUB 是标准 ZIP 容器，这里只解压文本类条目。
 *
 * 图片、字体等二进制资源不参与解析，直接跳过以控制内存占用。
 */

export interface EpubArchive {
  /** 按 ZIP 内路径读取文本，路径大小写不敏感 */
  readText(path: string): string | null;
  /** 判断条目是否存在 */
  has(path: string): boolean;
}

const TEXT_ENTRY_PATTERN = /\.(?:x?html?|xml|opf|ncx)$/i;

export function openEpubArchive(bytes: Uint8Array): EpubArchive {
  const files = unzipSync(bytes, {
    filter: (file) => TEXT_ENTRY_PATTERN.test(file.name),
  });

  const entries = new Map<string, Uint8Array>(Object.entries(files));
  const lowerCaseIndex = new Map<string, string>();

  entries.forEach((_, path) => lowerCaseIndex.set(path.toLowerCase(), path));

  const resolveKey = (path: string): string | undefined =>
    entries.has(path) ? path : lowerCaseIndex.get(path.toLowerCase());

  return {
    readText(path: string): string | null {
      const key = resolveKey(path);
      const data = key ? entries.get(key) : undefined;

      if (!data) {
        return null;
      }

      try {
        return decodeTextFile(data).text;
      } catch {
        return null;
      }
    },

    has(path: string): boolean {
      return resolveKey(path) !== undefined;
    },
  };
}
