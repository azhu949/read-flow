import { unzipSync } from 'fflate';

import { decodeTextFile } from '../txt/decoding';

/**
 * EPUB 是标准 ZIP 容器。
 *
 * 正文、OPF、目录等文本条目在打开时一次性解压；
 * 图片等二进制资源只登记路径，读取时再单条解压，
 * 避免整本图册在导入阶段全部驻留内存。
 */

export interface EpubArchive {
  /** 按 ZIP 内路径读取文本，路径大小写不敏感 */
  readText(path: string): string | null;
  /** 按 ZIP 内路径读取原始字节，用于图片等二进制资源 */
  readBytes(path: string): Uint8Array | null;
  /** 判断条目是否存在 */
  has(path: string): boolean;
}

const TEXT_ENTRY_PATTERN = /\.(?:x?html?|xml|opf|ncx|css)$/i;
const IMAGE_ENTRY_PATTERN = /\.(?:jpe?g|png|gif|webp|svg)$/i;

export function openEpubArchive(bytes: Uint8Array): EpubArchive {
  /** 图片条目（小写路径 → ZIP 内原始路径），读取时按需解压 */
  const imageNames = new Map<string, string>();
  const files = unzipSync(bytes, {
    filter: (file) => {
      if (TEXT_ENTRY_PATTERN.test(file.name)) {
        return true;
      }

      if (IMAGE_ENTRY_PATTERN.test(file.name)) {
        imageNames.set(file.name.toLowerCase(), file.name);
      }

      return false;
    },
  });

  const entries = new Map<string, Uint8Array>(Object.entries(files));
  const lowerCaseIndex = new Map<string, string>();

  entries.forEach((_, path) => lowerCaseIndex.set(path.toLowerCase(), path));

  const resolveKey = (path: string): string | undefined =>
    entries.has(path)
      ? path
      : (lowerCaseIndex.get(path.toLowerCase()) ?? imageNames.get(path.toLowerCase()));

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

    readBytes(path: string): Uint8Array | null {
      const key = resolveKey(path);

      if (!key) {
        return null;
      }

      const cached = entries.get(key);

      if (cached) {
        return cached.length > 0 ? cached : null;
      }

      if (!imageNames.has(key.toLowerCase())) {
        return null;
      }

      try {
        const single = unzipSync(bytes, { filter: (file) => file.name === key });
        const data = single[key];

        return data && data.length > 0 ? data : null;
      } catch {
        return null;
      }
    },

    has(path: string): boolean {
      return resolveKey(path) !== undefined;
    },
  };
}
