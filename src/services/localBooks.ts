import { File } from 'expo-file-system';

import { createRepositories, getDatabase } from '@/database';
import type { Book, BookWithProgress, Chapter } from '@/domain';
import { originalFileNameFromPath } from '@/features/local-books/sourceFile';
import { detectTextEncoding } from '@/features/local-books/txt/decoding';
import { loadBookshelf } from '@/services/bookshelf';
import { toAppError } from '@/utils/errors';

/**
 * 本地书籍（TXT / EPUB）附加信息。
 *
 * 原文件名由保存副本的路径还原，文件大小与编码在读取时探测，
 * 不改表结构；编码只读取文件前缀并缓存，避免每次进入详情都读整个文件。
 */

export const LOCAL_BOOK_FORMATS: readonly Book['format'][] = ['txt', 'epub'];

/** TXT 编码探测读取的字节数 */
const ENCODING_PROBE_BYTES = 64 * 1024;
const MAX_ENCODING_CACHE_ENTRIES = 100;

const encodingCache = new Map<string, string | null>();

export function isLocalBookFormat(format: Book['format']): boolean {
  return format === 'txt' || format === 'epub';
}

export interface LocalBookFileMeta {
  /** 导入时的原始文件名；路径缺失时为 null */
  fileName: string | null;
  /** 原始文件大小（字节）；文件不存在或无法读取时为 null */
  fileSize: number | null;
  /** 应用内保存的副本文件是否仍然存在 */
  fileAvailable: boolean;
  /** TXT 文件编码；EPUB 或无法识别时为 null */
  encoding: string | null;
}

export interface LocalBookDetails {
  chapters: Chapter[];
  file: LocalBookFileMeta;
}

export interface LocalBookListItem {
  book: BookWithProgress;
  fileName: string | null;
  fileSize: number | null;
}

interface LocalFileStat {
  available: boolean;
  size: number | null;
}

function readLocalFileStat(localPath: string | null): LocalFileStat {
  if (!localPath) {
    return { available: false, size: null };
  }

  try {
    const file = new File(localPath);

    if (!file.exists) {
      return { available: false, size: null };
    }

    const size = file.size;
    return {
      available: true,
      size: typeof size === 'number' && Number.isFinite(size) ? size : null,
    };
  } catch {
    return { available: false, size: null };
  }
}

async function readFilePrefix(file: File, maxBytes: number): Promise<Uint8Array> {
  const reader = file.readableStream().getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();

      if (done || !value) {
        break;
      }

      const remaining = maxBytes - total;
      const chunk = value.length > remaining ? value.subarray(0, remaining) : value;
      chunks.push(chunk);
      total += chunk.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  const result = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }

  return result;
}

async function readTxtEncoding(
  localPath: string | null,
  fileSize: number | null,
): Promise<string | null> {
  if (!localPath) {
    return null;
  }

  const cacheKey = `${localPath}:${fileSize ?? 0}`;

  if (encodingCache.has(cacheKey)) {
    return encodingCache.get(cacheKey) ?? null;
  }

  let encoding: string | null = null;

  try {
    const file = new File(localPath);

    if (file.exists) {
      const bytes = await readFilePrefix(file, ENCODING_PROBE_BYTES);
      encoding = bytes.length > 0 ? detectTextEncoding(bytes) : null;
    }
  } catch {
    encoding = null;
  }

  if (encodingCache.size >= MAX_ENCODING_CACHE_ENTRIES) {
    encodingCache.clear();
  }

  encodingCache.set(cacheKey, encoding);
  return encoding;
}

/** 读取本地书的目录与文件信息；非本地格式返回空目录 */
export async function loadLocalBookDetails(book: Book): Promise<LocalBookDetails> {
  const stat = readLocalFileStat(book.localPath);
  const fileName = originalFileNameFromPath(book.localPath);

  if (!isLocalBookFormat(book.format)) {
    return {
      chapters: [],
      file: {
        fileName,
        fileSize: stat.size,
        fileAvailable: stat.available,
        encoding: null,
      },
    };
  }

  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const [chapters, encoding] = await Promise.all([
      repositories.chapters.listByBook(book.id),
      book.format === 'txt' ? readTxtEncoding(book.localPath, stat.size) : Promise.resolve(null),
    ]);

    return {
      chapters,
      file: {
        fileName,
        fileSize: stat.size,
        fileAvailable: stat.available,
        encoding,
      },
    };
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取本地书籍信息失败');
  }
}

/** 本地书籍列表：在书架数据上附加原文件名与文件大小 */
export async function loadLocalBookList(): Promise<LocalBookListItem[]> {
  try {
    const { books } = await loadBookshelf();

    return books
      .filter((book) => isLocalBookFormat(book.format))
      .map((book) => {
        const stat = readLocalFileStat(book.localPath);
        return {
          book,
          fileName: originalFileNameFromPath(book.localPath),
          fileSize: stat.size,
        };
      });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取本地书籍失败');
  }
}
