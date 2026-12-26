/**
 * 书源脚本常用的编码能力。
 *
 * Legado 提供 java.base64Encode / hexDecodeToString 等工具，
 * 这里用纯 JavaScript 实现，避免依赖 Hermes 的 atob 或 TextDecoder 行为差异。
 */

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function utf8Encode(text: string): Uint8Array {
  const bytes: number[] = [];

  for (let index = 0; index < text.length; index += 1) {
    let code = text.charCodeAt(index);

    // 处理 UTF-16 代理对
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);

      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        index += 1;
      }
    }

    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }

  return Uint8Array.from(bytes);
}

export function utf8Decode(bytes: Uint8Array): string {
  let result = '';
  let index = 0;

  while (index < bytes.length) {
    const first = bytes[index] ?? 0;
    index += 1;

    if (first < 0x80) {
      result += String.fromCharCode(first);
      continue;
    }

    if (first < 0xe0) {
      const second = bytes[index] ?? 0;
      index += 1;
      result += String.fromCharCode(((first & 0x1f) << 6) | (second & 0x3f));
      continue;
    }

    if (first < 0xf0) {
      const second = bytes[index] ?? 0;
      const third = bytes[index + 1] ?? 0;
      index += 2;
      result += String.fromCharCode(
        ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f),
      );
      continue;
    }

    const second = bytes[index] ?? 0;
    const third = bytes[index + 1] ?? 0;
    const fourth = bytes[index + 2] ?? 0;
    index += 3;

    const codePoint =
      ((first & 0x07) << 18) | ((second & 0x3f) << 12) | ((third & 0x3f) << 6) | (fourth & 0x3f);
    const offset = codePoint - 0x10000;
    result += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
  }

  return result;
}

export function base64EncodeBytes(bytes: Uint8Array): string {
  let output = '';

  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    const chunk = (first << 16) | (second << 8) | third;

    output += BASE64_ALPHABET[(chunk >> 18) & 0x3f];
    output += BASE64_ALPHABET[(chunk >> 12) & 0x3f];
    output += index + 1 < bytes.length ? BASE64_ALPHABET[(chunk >> 6) & 0x3f] : '=';
    output += index + 2 < bytes.length ? BASE64_ALPHABET[chunk & 0x3f] : '=';
  }

  return output;
}

export function base64Encode(text: string): string {
  return base64EncodeBytes(utf8Encode(text));
}

const BASE64_DECODE = new Int8Array(128).fill(-1);
for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
  BASE64_DECODE[BASE64_ALPHABET.charCodeAt(index)] = index;
}

export function base64DecodeToBytes(value: string): Uint8Array {
  let end = value.length;
  let length = 0;

  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code === 61) {
      end = index;
      break;
    }

    if (code < 128 && BASE64_DECODE[code] >= 0) {
      length += 1;
    }
  }

  // 按结果长度一次性分配，避免把大响应逐字节写入 number[] 后再复制成 Uint8Array。
  const bytes = new Uint8Array(Math.floor((length * 6) / 8));
  let buffer = 0;
  let bits = 0;
  let offset = 0;

  for (let index = 0; index < end; index += 1) {
    const code = value.charCodeAt(index);
    const digit = code < 128 ? (BASE64_DECODE[code] ?? -1) : -1;

    if (digit < 0) {
      continue;
    }

    buffer = (buffer << 6) | digit;
    bits += 6;

    if (bits >= 8) {
      bits -= 8;
      bytes[offset] = (buffer >> bits) & 0xff;
      offset += 1;
    }
  }

  return offset === bytes.length ? bytes : bytes.subarray(0, offset);
}

export function base64Decode(value: string): string {
  return utf8Decode(base64DecodeToBytes(value));
}

/** 字节转十六进制字符串，Legado 的 data: 伪地址会以这种形式传给规则 */
export function bytesToHex(bytes: Uint8Array): string {
  let output = '';

  for (const byte of bytes) {
    output += byte.toString(16).padStart(2, '0');
  }

  return output;
}

export function hexToBytes(value: string): Uint8Array {
  const normalized = value.replace(/[^0-9a-fA-F]/g, '');
  const bytes: number[] = [];

  for (let index = 0; index + 1 < normalized.length; index += 2) {
    bytes.push(Number.parseInt(normalized.slice(index, index + 2), 16));
  }

  return Uint8Array.from(bytes);
}

export function hexDecodeToString(value: string): string {
  return utf8Decode(hexToBytes(value));
}

export function hexEncodeToString(value: string): string {
  return bytesToHex(utf8Encode(value));
}
