import { AppError } from '@/utils/errors';

import { decodeGbk } from './gbk';

/**
 * TXT 文本解码。
 *
 * 解码顺序：
 * 1. BOM 判定 UTF-8 / UTF-16 LE / UTF-16 BE
 * 2. 无 BOM 时严格校验 UTF-8
 * 3. 失败后依次尝试系统 gb18030 解码与内置 GBK 映射表
 */

export interface DecodedText {
  text: string;
  encoding: string;
}

type TextDecoderLike = {
  decode: (input: Uint8Array) => string;
};

type TextDecoderConstructor = new (
  label?: string,
  options?: { fatal?: boolean },
) => TextDecoderLike;

function getTextDecoderConstructor(): TextDecoderConstructor | null {
  const ctor = (globalThis as unknown as { TextDecoder?: TextDecoderConstructor }).TextDecoder;
  return typeof ctor === 'function' ? ctor : null;
}

/**
 * 严格解码 UTF-8，遇到非法序列返回 null。
 */
export function tryDecodeUtf8(bytes: Uint8Array): string | null {
  const length = bytes.length;
  const parts: string[] = [];
  let units: number[] = [];
  let index = 0;

  const flush = () => {
    if (units.length > 0) {
      parts.push(String.fromCharCode.apply(null, units));
      units = [];
    }
  };

  while (index < length) {
    const first = bytes[index];

    if (first === undefined) {
      return null;
    }

    if (first < 0x80) {
      units.push(first);
      index += 1;
    } else if (first >= 0xc2 && first <= 0xdf) {
      if (index + 1 >= length) {
        return null;
      }

      const second = bytes[index + 1] as number;

      if ((second & 0xc0) !== 0x80) {
        return null;
      }

      units.push(((first & 0x1f) << 6) | (second & 0x3f));
      index += 2;
    } else if (first >= 0xe0 && first <= 0xef) {
      if (index + 2 >= length) {
        return null;
      }

      const second = bytes[index + 1] as number;
      const third = bytes[index + 2] as number;

      if ((second & 0xc0) !== 0x80 || (third & 0xc0) !== 0x80) {
        return null;
      }

      // 排除过长编码与代理区
      if (first === 0xe0 && second < 0xa0) {
        return null;
      }

      if (first === 0xed && second >= 0xa0) {
        return null;
      }

      units.push(((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f));
      index += 3;
    } else if (first >= 0xf0 && first <= 0xf4) {
      if (index + 3 >= length) {
        return null;
      }

      const second = bytes[index + 1] as number;
      const third = bytes[index + 2] as number;
      const fourth = bytes[index + 3] as number;

      if ((second & 0xc0) !== 0x80 || (third & 0xc0) !== 0x80 || (fourth & 0xc0) !== 0x80) {
        return null;
      }

      if (first === 0xf0 && second < 0x90) {
        return null;
      }

      if (first === 0xf4 && second > 0x8f) {
        return null;
      }

      const codePoint =
        ((first & 0x07) << 18) | ((second & 0x3f) << 12) | ((third & 0x3f) << 6) | (fourth & 0x3f);
      const adjusted = codePoint - 0x10000;

      units.push(0xd800 + (adjusted >> 10), 0xdc00 + (adjusted & 0x3ff));
      index += 4;
    } else {
      return null;
    }

    if (units.length >= 8192) {
      flush();
    }
  }

  flush();
  return parts.join('');
}

export function decodeUtf16(bytes: Uint8Array, littleEndian: boolean): string {
  const units: number[] = [];

  for (let index = 0; index + 1 < bytes.length; index += 2) {
    const first = bytes[index] as number;
    const second = bytes[index + 1] as number;
    units.push(littleEndian ? first | (second << 8) : (first << 8) | second);
  }

  let result = '';

  for (let index = 0; index < units.length; index += 4096) {
    result += String.fromCharCode.apply(null, units.slice(index, index + 4096));
  }

  return result;
}

function decodeWithTextDecoder(bytes: Uint8Array, label: string): string | null {
  const ctor = getTextDecoderConstructor();

  if (!ctor) {
    return null;
  }

  try {
    const text = new ctor(label).decode(bytes);
    return text.includes('\uFFFD') ? null : text;
  } catch {
    return null;
  }
}

/** 替换字符占比过高说明解码结果不可信 */
function isReadableText(text: string): boolean {
  if (text.length === 0) {
    return false;
  }

  let invalid = 0;

  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 0xfffd) {
      invalid += 1;
    }
  }

  return invalid / text.length < 0.02;
}

export function decodeTextFile(bytes: Uint8Array): DecodedText {
  if (bytes.length === 0) {
    throw new AppError('VALIDATION_FAILED', '文件内容为空，无法导入');
  }

  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    const text = tryDecodeUtf8(bytes.subarray(3));

    if (text !== null) {
      return { text, encoding: 'UTF-8' };
    }
  }

  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: decodeUtf16(bytes.subarray(2), true), encoding: 'UTF-16LE' };
  }

  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: decodeUtf16(bytes.subarray(2), false), encoding: 'UTF-16BE' };
  }

  const utf8 = tryDecodeUtf8(bytes);

  if (utf8 !== null) {
    return { text: utf8, encoding: 'UTF-8' };
  }

  const gb18030 = decodeWithTextDecoder(bytes, 'gb18030') ?? decodeGbk(bytes);

  if (isReadableText(gb18030)) {
    return { text: gb18030, encoding: 'GB18030' };
  }

  throw new AppError(
    'VALIDATION_FAILED',
    '无法识别文件编码，目前支持 UTF-8、UTF-16 与 GBK/GB18030',
  );
}

/**
 * 截掉字节末尾被截断的多字节 UTF-8 字符。
 * 探测编码时只读取文件前缀，最后一个字符可能不完整。
 */
function trimIncompleteUtf8Tail(bytes: Uint8Array): Uint8Array {
  const scanStart = Math.max(0, bytes.length - 4);

  for (let index = bytes.length - 1; index >= scanStart; index -= 1) {
    const byte = bytes[index];

    if (byte === undefined) {
      return bytes;
    }

    if ((byte & 0xc0) !== 0x80) {
      const expected = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
      return bytes.length - index < expected ? bytes.subarray(0, index) : bytes;
    }
  }

  return bytes;
}

/**
 * 判定文本字节的编码，只识别编码不解码正文。
 * 供详情页展示 TXT 编码时使用，判定顺序与 decodeTextFile 一致。
 */
export function detectTextEncoding(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return 'UTF-8';
  }

  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return 'UTF-8';
  }

  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return 'UTF-16LE';
  }

  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return 'UTF-16BE';
  }

  if (tryDecodeUtf8(trimIncompleteUtf8Tail(bytes)) !== null) {
    return 'UTF-8';
  }

  return 'GB18030';
}
