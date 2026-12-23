/**
 * 规则脚本书籍级大变量存储。
 *
 * Legado 把超过 10000 字符的变量写入 RuleBigDataHelp 的文件缓存，
 * 这里按书籍分桶落盘到应用文档目录，保证超长值在后续脚本执行中仍可通过
 * book.getVariable / book.getBigVariable 读回。
 */
import { Directory, File, Paths } from 'expo-file-system';

import { md5Hex } from './crypto';

function safeBucketName(bucket: string): string {
  return /^[a-zA-Z0-9_-]+$/.test(bucket) ? bucket : md5Hex(bucket);
}

function bigDataFile(bucket: string, key: string): File {
  const safeBucket = safeBucketName(bucket);
  const safeKey = md5Hex(key);

  return new File(Paths.document, 'ruleData', 'book', safeBucket, `${safeKey}.txt`);
}
/** 单个 book 大变量的 UTF-8 字节上限 */
export const BOOK_BIG_VARIABLE_MAX_BYTES = 1024 * 1024;

function utf8ByteLength(text: string): number {
  let bytes = 0;

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);

    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index += 1;
    } else {
      bytes += 3;
    }
  }

  return bytes;
}

function deleteFileQuietly(file: File): boolean {
  try {
    if (file.exists) {
      file.delete();
    }

    return true;
  } catch {
    return false;
  }
}

export function readBookBigVariable(bucket: string, key: string): string | null {
  try {
    const file = bigDataFile(bucket, key);

    if (!file.exists) {
      return null;
    }

    return file.textSync();
  } catch {
    return null;
  }
}

export function writeBookBigVariable(bucket: string, key: string, value: string | null): boolean {
  const file = bigDataFile(bucket, key);

  try {
    if (value === null) {
      return deleteFileQuietly(file);
    }

    if (utf8ByteLength(value) > BOOK_BIG_VARIABLE_MAX_BYTES) {
      return false;
    }

    // writeSync 本身截断覆盖；仅首次写入需要建文件与父目录，避免重复 delete + create
    if (!file.exists) {
      file.create({ intermediates: true });
    }

    file.writeSync(value);
    return true;
  } catch {
    return false;
  }
}

/** 清空某本书分桶下的全部大变量文件（clear + putAll 写入新变量表前调用） */
export function clearBookBigVariables(bucket: string): void {
  try {
    const directory = new Directory(Paths.document, 'ruleData', 'book', safeBucketName(bucket));

    if (!directory.exists) {
      return;
    }

    for (const entry of directory.list()) {
      try {
        entry.delete();
      } catch {
        // 单个文件删不掉时继续清理其余文件
      }
    }
  } catch {
    // 目录不可用时忽略，后续读取仍会按空表处理
  }
}
