/**
 * 书源脚本使用的纯 JS 摘要与对称加解密实现。
 *
 * React Native 的 Hermes 没有 Node 的 crypto 模块，书源脚本里的
 * java.md5Encode、Packages.javax.crypto.Cipher、java.createSymmetricCrypto
 * 等能力都需要在 JS 层同步完成，这里实现了：
 *   - MD5 / SHA-1 / SHA-256 摘要与 HMAC
 *   - AES（ECB / CBC，PKCS5 / PKCS7 / NoPadding）
 *   - DES / DESede（3DES，ECB / CBC）
 *   - RC4（ARCFOUR）
 */

import { bytesToHex, utf8Encode } from './encoding';

type Bytes = Uint8Array;

function concatBytes(...parts: Bytes[]): Bytes {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;

  parts.forEach((part) => {
    output.set(part, offset);
    offset += part.length;
  });

  return output;
}

function rotateLeft32(value: number, bits: number): number {
  return (value << bits) | (value >>> (32 - bits)) | 0;
}

function padMessage(data: Bytes, blockSize: number, littleEndianLength: boolean): Bytes {
  const bitLength = data.length * 8;
  const low = bitLength >>> 0;
  const high = Math.floor(bitLength / 0x100000000) >>> 0;
  const paddedLength = Math.ceil((data.length + 9) / blockSize) * blockSize;
  const output = new Uint8Array(paddedLength);

  output.set(data);
  output[data.length] = 0x80;

  const lengthOffset = paddedLength - 8;

  if (littleEndianLength) {
    output[lengthOffset] = low & 0xff;
    output[lengthOffset + 1] = (low >>> 8) & 0xff;
    output[lengthOffset + 2] = (low >>> 16) & 0xff;
    output[lengthOffset + 3] = (low >>> 24) & 0xff;
    output[lengthOffset + 4] = high & 0xff;
    output[lengthOffset + 5] = (high >>> 8) & 0xff;
    output[lengthOffset + 6] = (high >>> 16) & 0xff;
    output[lengthOffset + 7] = (high >>> 24) & 0xff;
  } else {
    output[lengthOffset] = (high >>> 24) & 0xff;
    output[lengthOffset + 1] = (high >>> 16) & 0xff;
    output[lengthOffset + 2] = (high >>> 8) & 0xff;
    output[lengthOffset + 3] = high & 0xff;
    output[lengthOffset + 4] = (low >>> 24) & 0xff;
    output[lengthOffset + 5] = (low >>> 16) & 0xff;
    output[lengthOffset + 6] = (low >>> 8) & 0xff;
    output[lengthOffset + 7] = low & 0xff;
  }

  return output;
}

// ---------------------------------------------------------------- MD5

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14,
  20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6,
  10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = Array.from(
  { length: 64 },
  (_, index) => Math.floor(Math.abs(Math.sin(index + 1)) * 0x100000000) >>> 0,
);

export function md5Bytes(data: Bytes): Bytes {
  const padded = padMessage(data, 64, true);
  let a0 = 0x67452301;
  let b0 = 0xefcdab89 | 0;
  let c0 = 0x98badcfe | 0;
  let d0 = 0x10325476;
  const words = new Uint32Array(16);

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      const base = offset + index * 4;
      words[index] =
        ((padded[base] ?? 0) |
          ((padded[base + 1] ?? 0) << 8) |
          ((padded[base + 2] ?? 0) << 16) |
          ((padded[base + 3] ?? 0) << 24)) >>>
        0;
    }

    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let round = 0; round < 64; round += 1) {
      let f = 0;
      let g = 0;

      if (round < 16) {
        f = (b & c) | (~b & d);
        g = round;
      } else if (round < 32) {
        f = (d & b) | (~d & c);
        g = (5 * round + 1) % 16;
      } else if (round < 48) {
        f = b ^ c ^ d;
        g = (3 * round + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * round) % 16;
      }

      const value = (f + a + MD5_K[round]! + words[g]!) | 0;
      const rotated = rotateLeft32(value, MD5_SHIFTS[round]!);
      const nextB = (b + rotated) | 0;

      a = d;
      d = c;
      c = b;
      b = nextB;
    }

    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }

  const output = new Uint8Array(16);
  [a0, b0, c0, d0].forEach((word, index) => {
    const value = word >>> 0;
    output[index * 4] = value & 0xff;
    output[index * 4 + 1] = (value >>> 8) & 0xff;
    output[index * 4 + 2] = (value >>> 16) & 0xff;
    output[index * 4 + 3] = (value >>> 24) & 0xff;
  });

  return output;
}

export function md5Hex(text: string): string {
  return bytesToHex(md5Bytes(utf8Encode(text)));
}

export function md5Hex16(text: string): string {
  return md5Hex(text).slice(8, 24);
}

// ---------------------------------------------------------------- SHA-1

export function sha1Bytes(data: Bytes): Bytes {
  const padded = padMessage(data, 64, false);
  let h0 = 0x67452301;
  let h1 = 0xefcdab89 | 0;
  let h2 = 0x98badcfe | 0;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0 | 0;

  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = new Uint32Array(80);

    for (let index = 0; index < 16; index += 1) {
      const base = offset + index * 4;
      words[index] =
        (((padded[base] ?? 0) << 24) |
          ((padded[base + 1] ?? 0) << 16) |
          ((padded[base + 2] ?? 0) << 8) |
          (padded[base + 3] ?? 0)) >>>
        0;
    }

    for (let index = 16; index < 80; index += 1) {
      const value = words[index - 3]! ^ words[index - 8]! ^ words[index - 14]! ^ words[index - 16]!;
      words[index] = rotateLeft32(value, 1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let round = 0; round < 80; round += 1) {
      let f = 0;
      let k = 0;

      if (round < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (round < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (round < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }

      const temp = (rotateLeft32(a, 5) + f + e + k + words[round]!) | 0;
      e = d;
      d = c;
      c = rotateLeft32(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }

  const output = new Uint8Array(20);
  [h0, h1, h2, h3, h4].forEach((word, index) => {
    const value = word >>> 0;
    output[index * 4] = (value >>> 24) & 0xff;
    output[index * 4 + 1] = (value >>> 16) & 0xff;
    output[index * 4 + 2] = (value >>> 8) & 0xff;
    output[index * 4 + 3] = value & 0xff;
  });

  return output;
}

// ---------------------------------------------------------------- SHA-256

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotateRight32(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits)) | 0;
}

export function sha256Bytes(data: Bytes): Bytes {
  const padded = padMessage(data, 64, false);
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85 | 0;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a | 0;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c | 0;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = new Uint32Array(64);

    for (let index = 0; index < 16; index += 1) {
      const base = offset + index * 4;
      words[index] =
        (((padded[base] ?? 0) << 24) |
          ((padded[base + 1] ?? 0) << 16) |
          ((padded[base + 2] ?? 0) << 8) |
          (padded[base + 3] ?? 0)) >>>
        0;
    }

    for (let index = 16; index < 64; index += 1) {
      const x = words[index - 15]!;
      const y = words[index - 2]!;
      const s0 = rotateRight32(x, 7) ^ rotateRight32(x, 18) ^ (x >>> 3);
      const s1 = rotateRight32(y, 17) ^ rotateRight32(y, 19) ^ (y >>> 10);
      words[index] = (words[index - 16]! + s0 + words[index - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let round = 0; round < 64; round += 1) {
      const sigma1 = rotateRight32(e, 6) ^ rotateRight32(e, 11) ^ rotateRight32(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + sigma1 + choice + SHA256_K[round]! + words[round]!) | 0;
      const sigma0 = rotateRight32(a, 2) ^ rotateRight32(a, 13) ^ rotateRight32(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sigma0 + majority) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  const output = new Uint8Array(32);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((word, index) => {
    const value = word >>> 0;
    output[index * 4] = (value >>> 24) & 0xff;
    output[index * 4 + 1] = (value >>> 16) & 0xff;
    output[index * 4 + 2] = (value >>> 8) & 0xff;
    output[index * 4 + 3] = value & 0xff;
  });

  return output;
}

// ---------------------------------------------------------------- 摘要与 HMAC 分发

type HashAlgorithm = 'MD5' | 'SHA1' | 'SHA256';

function normalizeHashAlgorithm(algorithm: string): HashAlgorithm | null {
  let name = algorithm.trim().toUpperCase().replace(/[-_]/g, '');

  if (name.startsWith('HMAC')) {
    name = name.slice(4);
  }

  if (name === 'MD5') {
    return 'MD5';
  }

  if (name === 'SHA' || name === 'SHA1') {
    return 'SHA1';
  }

  if (name === 'SHA256') {
    return 'SHA256';
  }

  return null;
}

function hashWith(algorithm: HashAlgorithm, data: Bytes): Bytes {
  if (algorithm === 'MD5') {
    return md5Bytes(data);
  }

  if (algorithm === 'SHA1') {
    return sha1Bytes(data);
  }

  return sha256Bytes(data);
}

export function digestBytes(algorithm: string, data: Bytes): Bytes | null {
  const normalized = normalizeHashAlgorithm(algorithm);
  return normalized ? hashWith(normalized, data) : null;
}

export function digestHex(algorithm: string, data: Bytes): string | null {
  const output = digestBytes(algorithm, data);
  return output ? bytesToHex(output) : null;
}

export function hmacBytes(algorithm: string, key: Bytes, data: Bytes): Bytes | null {
  const normalized = normalizeHashAlgorithm(algorithm);

  if (!normalized) {
    return null;
  }

  const blockSize = 64;
  let normalizedKey = key;

  if (normalizedKey.length > blockSize) {
    normalizedKey = hashWith(normalized, normalizedKey);
  }

  const keyBlock = new Uint8Array(blockSize);
  keyBlock.set(normalizedKey);

  const innerPad = new Uint8Array(blockSize);
  const outerPad = new Uint8Array(blockSize);

  for (let index = 0; index < blockSize; index += 1) {
    innerPad[index] = (keyBlock[index] ?? 0) ^ 0x36;
    outerPad[index] = (keyBlock[index] ?? 0) ^ 0x5c;
  }

  const inner = hashWith(normalized, concatBytes(innerPad, data));
  return hashWith(normalized, concatBytes(outerPad, inner));
}

// ---------------------------------------------------------------- AES

function gfMul8(a: number, b: number): number {
  let result = 0;
  let left = a & 0xff;
  let right = b & 0xff;

  for (let bit = 0; bit < 8; bit += 1) {
    if (right & 1) {
      result ^= left;
    }

    const high = left & 0x80;
    left = (left << 1) & 0xff;

    if (high) {
      left ^= 0x1b;
    }

    right >>= 1;
  }

  return result;
}

function gfInverse8(value: number): number {
  if (value === 0) {
    return 0;
  }

  let result = 1;
  let base = value;
  let exponent = 254;

  while (exponent > 0) {
    if (exponent & 1) {
      result = gfMul8(result, base);
    }

    base = gfMul8(base, base);
    exponent >>= 1;
  }

  return result;
}

function rotateByteLeft(value: number, bits: number): number {
  return ((value << bits) | (value >>> (8 - bits))) & 0xff;
}

const AES_SBOX = new Uint8Array(256);
const AES_INV_SBOX = new Uint8Array(256);

for (let index = 0; index < 256; index += 1) {
  const inverse = gfInverse8(index);
  const substituted =
    inverse ^
    rotateByteLeft(inverse, 1) ^
    rotateByteLeft(inverse, 2) ^
    rotateByteLeft(inverse, 3) ^
    rotateByteLeft(inverse, 4) ^
    0x63;
  AES_SBOX[index] = substituted;
  AES_INV_SBOX[substituted] = index;
}

const AES_RCON = [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

function expandAesKey(key: Bytes): { roundKeys: Bytes[]; rounds: number } {
  const keyLength = key.length;
  let nk = 0;

  if (keyLength === 16) {
    nk = 4;
  } else if (keyLength === 24) {
    nk = 6;
  } else if (keyLength === 32) {
    nk = 8;
  } else {
    throw new Error(`AES 密钥长度不支持：${keyLength}`);
  }

  const rounds = nk + 6;
  const wordCount = 4 * (rounds + 1);
  const words: number[][] = [];

  for (let index = 0; index < nk; index += 1) {
    words.push([
      key[index * 4] ?? 0,
      key[index * 4 + 1] ?? 0,
      key[index * 4 + 2] ?? 0,
      key[index * 4 + 3] ?? 0,
    ]);
  }

  for (let index = nk; index < wordCount; index += 1) {
    const previous = words[index - 1]!.slice();

    if (index % nk === 0) {
      const rotated = [previous[1]!, previous[2]!, previous[3]!, previous[0]!];
      for (let position = 0; position < 4; position += 1) {
        previous[position] = AES_SBOX[rotated[position]!]!;
      }

      previous[0] = previous[0]! ^ AES_RCON[index / nk]!;
    } else if (nk > 6 && index % nk === 4) {
      for (let position = 0; position < 4; position += 1) {
        previous[position] = AES_SBOX[previous[position]!]!;
      }
    }

    const earlier = words[index - nk]!;
    words.push([
      earlier[0]! ^ previous[0]!,
      earlier[1]! ^ previous[1]!,
      earlier[2]! ^ previous[2]!,
      earlier[3]! ^ previous[3]!,
    ]);
  }

  const roundKeys: Bytes[] = [];

  for (let round = 0; round <= rounds; round += 1) {
    const block = new Uint8Array(16);

    for (let column = 0; column < 4; column += 1) {
      const word = words[round * 4 + column]!;
      block[column * 4] = word[0]!;
      block[column * 4 + 1] = word[1]!;
      block[column * 4 + 2] = word[2]!;
      block[column * 4 + 3] = word[3]!;
    }

    roundKeys.push(block);
  }

  return { roundKeys, rounds };
}

function xorBlock(block: Bytes, key: Bytes): Bytes {
  const output = new Uint8Array(block.length);

  for (let index = 0; index < block.length; index += 1) {
    output[index] = (block[index] ?? 0) ^ (key[index] ?? 0);
  }

  return output;
}

function aesSubBytes(state: Bytes, table: Bytes): Bytes {
  const output = new Uint8Array(16);

  for (let index = 0; index < 16; index += 1) {
    output[index] = table[state[index] ?? 0]!;
  }

  return output;
}

function aesShiftRows(state: Bytes): Bytes {
  const output = new Uint8Array(16);

  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      output[row + 4 * column] = state[row + 4 * ((column + row) % 4)] ?? 0;
    }
  }

  return output;
}

function aesInvShiftRows(state: Bytes): Bytes {
  const output = new Uint8Array(16);

  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      output[row + 4 * column] = state[row + 4 * ((column - row + 4) % 4)] ?? 0;
    }
  }

  return output;
}

function aesMixColumns(state: Bytes): Bytes {
  const output = new Uint8Array(16);

  for (let column = 0; column < 4; column += 1) {
    const offset = column * 4;
    const a0 = state[offset] ?? 0;
    const a1 = state[offset + 1] ?? 0;
    const a2 = state[offset + 2] ?? 0;
    const a3 = state[offset + 3] ?? 0;
    const sum = a0 ^ a1 ^ a2 ^ a3;

    output[offset] = a0 ^ sum ^ gfMul8(a0 ^ a1, 2);
    output[offset + 1] = a1 ^ sum ^ gfMul8(a1 ^ a2, 2);
    output[offset + 2] = a2 ^ sum ^ gfMul8(a2 ^ a3, 2);
    output[offset + 3] = a3 ^ sum ^ gfMul8(a3 ^ a0, 2);
  }

  return output;
}

function aesInvMixColumns(state: Bytes): Bytes {
  const output = new Uint8Array(16);

  for (let column = 0; column < 4; column += 1) {
    const offset = column * 4;
    const a0 = state[offset] ?? 0;
    const a1 = state[offset + 1] ?? 0;
    const a2 = state[offset + 2] ?? 0;
    const a3 = state[offset + 3] ?? 0;

    output[offset] = gfMul8(a0, 14) ^ gfMul8(a1, 11) ^ gfMul8(a2, 13) ^ gfMul8(a3, 9);
    output[offset + 1] = gfMul8(a0, 9) ^ gfMul8(a1, 14) ^ gfMul8(a2, 11) ^ gfMul8(a3, 13);
    output[offset + 2] = gfMul8(a0, 13) ^ gfMul8(a1, 9) ^ gfMul8(a2, 14) ^ gfMul8(a3, 11);
    output[offset + 3] = gfMul8(a0, 11) ^ gfMul8(a1, 13) ^ gfMul8(a2, 9) ^ gfMul8(a3, 14);
  }

  return output;
}

function aesEncryptBlock(block: Bytes, key: Bytes): Bytes {
  const { roundKeys, rounds } = expandAesKey(key);
  let state = xorBlock(block, roundKeys[0]!);

  for (let round = 1; round < rounds; round += 1) {
    state = aesSubBytes(state, AES_SBOX);
    state = aesShiftRows(state);
    state = aesMixColumns(state);
    state = xorBlock(state, roundKeys[round]!);
  }

  state = aesSubBytes(state, AES_SBOX);
  state = aesShiftRows(state);
  state = xorBlock(state, roundKeys[rounds]!);

  return state;
}

function aesDecryptBlock(block: Bytes, key: Bytes): Bytes {
  const { roundKeys, rounds } = expandAesKey(key);
  let state = xorBlock(block, roundKeys[rounds]!);

  for (let round = rounds - 1; round >= 1; round -= 1) {
    state = aesInvShiftRows(state);
    state = aesSubBytes(state, AES_INV_SBOX);
    state = xorBlock(state, roundKeys[round]!);
    state = aesInvMixColumns(state);
  }

  state = aesInvShiftRows(state);
  state = aesSubBytes(state, AES_INV_SBOX);
  state = xorBlock(state, roundKeys[0]!);

  return state;
}

// ---------------------------------------------------------------- DES

const DES_IP = [
  58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4, 62, 54, 46, 38, 30, 22, 14, 6, 64,
  56, 48, 40, 32, 24, 16, 8, 57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3, 61, 53,
  45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];

const DES_FP = [
  40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31, 38, 6, 46, 14, 54, 22, 62, 30, 37,
  5, 45, 13, 53, 21, 61, 29, 36, 4, 44, 12, 52, 20, 60, 28, 35, 3, 43, 11, 51, 19, 59, 27, 34, 2,
  42, 10, 50, 18, 58, 26, 33, 1, 41, 9, 49, 17, 57, 25,
];

const DES_E = [
  32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9, 8, 9, 10, 11, 12, 13, 12, 13, 14, 15, 16, 17, 16, 17, 18, 19,
  20, 21, 20, 21, 22, 23, 24, 25, 24, 25, 26, 27, 28, 29, 28, 29, 30, 31, 32, 1,
];

const DES_P = [
  16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10, 2, 8, 24, 14, 32, 27, 3, 9, 19, 13,
  30, 6, 22, 11, 4, 25,
];

const DES_PC1 = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60,
  52, 44, 36, 63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21,
  13, 5, 28, 20, 12, 4,
];

const DES_PC2 = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2, 41, 52,
  31, 37, 47, 55, 30, 40, 51, 45, 33, 48, 44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];

const DES_SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

const DES_SBOX: number[][] = [
  [
    14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7, 0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11,
    9, 5, 3, 8, 4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0, 15, 12, 8, 2, 4, 9, 1, 7, 5,
    11, 3, 14, 10, 0, 6, 13,
  ],
  [
    15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10, 3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10,
    6, 9, 11, 5, 0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15, 13, 8, 10, 1, 3, 15, 4, 2,
    11, 6, 7, 12, 0, 5, 14, 9,
  ],
  [
    10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8, 13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12,
    11, 15, 1, 13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7, 1, 10, 13, 0, 6, 9, 8, 7, 4,
    15, 14, 3, 11, 5, 2, 12,
  ],
  [
    7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15, 13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1,
    10, 14, 9, 10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4, 3, 15, 0, 6, 10, 1, 13, 8, 9,
    4, 5, 11, 12, 7, 2, 14,
  ],
  [
    2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9, 14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10,
    3, 9, 8, 6, 4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14, 11, 8, 12, 7, 1, 14, 2, 13, 6,
    15, 0, 9, 10, 4, 5, 3,
  ],
  [
    12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11, 10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14,
    0, 11, 3, 8, 9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6, 4, 3, 2, 12, 9, 5, 15, 10,
    11, 14, 1, 7, 6, 0, 8, 13,
  ],
  [
    4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1, 13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12,
    2, 15, 8, 6, 1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2, 6, 11, 13, 8, 1, 4, 10, 7, 9,
    5, 0, 15, 14, 2, 3, 12,
  ],
  [
    13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7, 1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11,
    0, 14, 9, 2, 7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8, 2, 1, 14, 7, 4, 10, 8, 13,
    15, 12, 9, 0, 3, 5, 6, 11,
  ],
];

function bytesToBits(bytes: Bytes): number[] {
  const bits: number[] = [];

  for (let index = 0; index < bytes.length; index += 1) {
    const value = bytes[index] ?? 0;

    for (let bit = 7; bit >= 0; bit -= 1) {
      bits.push((value >> bit) & 1);
    }
  }

  return bits;
}

function bitsToBytes(bits: number[]): Bytes {
  const output = new Uint8Array(Math.ceil(bits.length / 8));

  for (let index = 0; index < output.length; index += 1) {
    let value = 0;

    for (let bit = 0; bit < 8; bit += 1) {
      value = (value << 1) | (bits[index * 8 + bit] ?? 0);
    }

    output[index] = value;
  }

  return output;
}

function permuteBits(bits: number[], table: number[]): number[] {
  return table.map((position) => bits[position - 1] ?? 0);
}

function createDesSubkeys(keyBytes: Bytes): number[][] {
  const keyBits = bytesToBits(keyBytes.slice(0, 8));
  const selected = permuteBits(keyBits, DES_PC1);
  let left = selected.slice(0, 28);
  let right = selected.slice(28);
  const subkeys: number[][] = [];

  for (let round = 0; round < 16; round += 1) {
    const shift = DES_SHIFTS[round] ?? 1;
    left = [...left.slice(shift), ...left.slice(0, shift)];
    right = [...right.slice(shift), ...right.slice(0, shift)];
    subkeys.push(permuteBits([...left, ...right], DES_PC2));
  }

  return subkeys;
}

function desFeistel(right: number[], subkey: number[]): number[] {
  const expanded = permuteBits(right, DES_E);
  const mixed = expanded.map((bit, index) => bit ^ (subkey[index] ?? 0));
  const substituted: number[] = [];

  for (let box = 0; box < 8; box += 1) {
    const offset = box * 6;
    const row = ((mixed[offset] ?? 0) << 1) | (mixed[offset + 5] ?? 0);
    const column =
      ((mixed[offset + 1] ?? 0) << 3) |
      ((mixed[offset + 2] ?? 0) << 2) |
      ((mixed[offset + 3] ?? 0) << 1) |
      (mixed[offset + 4] ?? 0);
    const value = DES_SBOX[box]![row * 16 + column] ?? 0;

    for (let bit = 3; bit >= 0; bit -= 1) {
      substituted.push((value >> bit) & 1);
    }
  }

  return permuteBits(substituted, DES_P);
}

function desCryptBlock(block: Bytes, subkeys: number[][]): Bytes {
  const bits = bytesToBits(block);
  const permuted = permuteBits(bits, DES_IP);
  let left = permuted.slice(0, 32);
  let right = permuted.slice(32);

  for (let round = 0; round < 16; round += 1) {
    const f = desFeistel(right, subkeys[round]!);
    const nextRight = left.map((bit, index) => bit ^ (f[index] ?? 0));
    left = right;
    right = nextRight;
  }

  return bitsToBytes(permuteBits([...right, ...left], DES_FP));
}

function reverseSubkeys(subkeys: number[][]): number[][] {
  return subkeys.slice().reverse();
}

// ---------------------------------------------------------------- RC4

function rc4Transform(key: Bytes, data: Bytes): Bytes {
  const state = new Uint8Array(256);

  for (let index = 0; index < 256; index += 1) {
    state[index] = index;
  }

  let j = 0;

  for (let index = 0; index < 256; index += 1) {
    j = (j + (state[index] ?? 0) + (key[index % key.length] ?? 0)) & 0xff;
    const temp = state[index] ?? 0;
    state[index] = state[j] ?? 0;
    state[j] = temp;
  }

  const output = new Uint8Array(data.length);
  let i = 0;
  j = 0;

  for (let index = 0; index < data.length; index += 1) {
    i = (i + 1) & 0xff;
    j = (j + (state[i] ?? 0)) & 0xff;
    const temp = state[i] ?? 0;
    state[i] = state[j] ?? 0;
    state[j] = temp;
    const keyByte = state[((state[i] ?? 0) + (state[j] ?? 0)) & 0xff] ?? 0;
    output[index] = (data[index] ?? 0) ^ keyByte;
  }

  return output;
}

// ---------------------------------------------------------------- 分组模式与填充

interface ParsedTransformation {
  algorithm: 'AES' | 'DES' | 'DESEDE' | 'RC4';
  mode: 'ECB' | 'CBC';
  padding: 'PKCS5' | 'NONE';
}

function parseTransformation(transformation: string): ParsedTransformation {
  const parts = transformation
    .trim()
    .split('/')
    .map((part) => part.trim().toUpperCase());
  const rawAlgorithm = (parts[0] ?? '').replace(/[-_]/g, '');
  let algorithm: ParsedTransformation['algorithm'];

  if (rawAlgorithm === 'AES') {
    algorithm = 'AES';
  } else if (rawAlgorithm === 'DES') {
    algorithm = 'DES';
  } else if (rawAlgorithm === 'DESEDE' || rawAlgorithm === 'TRIPLEDES' || rawAlgorithm === '3DES') {
    algorithm = 'DESEDE';
  } else if (rawAlgorithm === 'RC4' || rawAlgorithm === 'ARCFOUR') {
    algorithm = 'RC4';
  } else {
    throw new Error(`不支持的加密算法：${transformation}`);
  }

  if (algorithm === 'RC4') {
    return { algorithm, mode: 'ECB', padding: 'NONE' };
  }

  const rawMode = parts[1] ?? 'ECB';

  if (rawMode !== 'ECB' && rawMode !== 'CBC') {
    throw new Error(`不支持的加密模式：${transformation}`);
  }

  const mode: ParsedTransformation['mode'] = rawMode === 'CBC' ? 'CBC' : 'ECB';
  const rawPadding = parts[2] ?? 'PKCS5PADDING';
  let padding: ParsedTransformation['padding'] = 'PKCS5';

  if (rawPadding === 'NOPADDING') {
    padding = 'NONE';
  } else if (
    rawPadding !== 'PKCS5PADDING' &&
    rawPadding !== 'PKCS7PADDING' &&
    rawPadding !== 'PKCS5' &&
    rawPadding !== 'PKCS7'
  ) {
    throw new Error(`不支持的填充方式：${transformation}`);
  }

  return { algorithm, mode, padding };
}

function normalizeCipherKey(algorithm: ParsedTransformation['algorithm'], key: Bytes): Bytes {
  if (algorithm === 'AES') {
    if (key.length !== 16 && key.length !== 24 && key.length !== 32) {
      throw new Error(`AES 密钥长度必须为 16 / 24 / 32 字节，当前为 ${key.length}`);
    }

    return key;
  }

  if (algorithm === 'DES') {
    if (key.length !== 8) {
      throw new Error(`DES 密钥长度必须为 8 字节，当前为 ${key.length}`);
    }

    return key;
  }

  if (key.length === 24) {
    return key;
  }

  if (key.length === 16) {
    return concatBytes(key, key.slice(0, 8));
  }

  if (key.length === 8) {
    return concatBytes(key, key, key);
  }

  throw new Error(`3DES 密钥长度必须为 8 / 16 / 24 字节，当前为 ${key.length}`);
}

function blockSizeOf(algorithm: ParsedTransformation['algorithm']): number {
  return algorithm === 'AES' ? 16 : 8;
}

function transformBlock(
  parsed: ParsedTransformation,
  key: Bytes,
  block: Bytes,
  encrypt: boolean,
): Bytes {
  if (parsed.algorithm === 'AES') {
    return encrypt ? aesEncryptBlock(block, key) : aesDecryptBlock(block, key);
  }

  if (parsed.algorithm === 'DES') {
    const subkeys = createDesSubkeys(key);
    return desCryptBlock(block, encrypt ? subkeys : reverseSubkeys(subkeys));
  }

  // DESede：key 已规整为 24 字节
  const key1 = key.slice(0, 8);
  const key2 = key.slice(8, 16);
  const key3 = key.slice(16, 24);
  const subkeys1 = createDesSubkeys(key1);
  const subkeys2 = createDesSubkeys(key2);
  const subkeys3 = createDesSubkeys(key3);

  if (encrypt) {
    return desCryptBlock(
      desCryptBlock(desCryptBlock(block, subkeys1), reverseSubkeys(subkeys2)),
      subkeys3,
    );
  }

  return desCryptBlock(
    desCryptBlock(desCryptBlock(block, reverseSubkeys(subkeys3)), subkeys2),
    reverseSubkeys(subkeys1),
  );
}

function pkcsPad(data: Bytes, blockSize: number): Bytes {
  const paddingLength = blockSize - (data.length % blockSize);
  const output = new Uint8Array(data.length + paddingLength);

  output.set(data);

  for (let index = data.length; index < output.length; index += 1) {
    output[index] = paddingLength;
  }

  return output;
}

function pkcsUnpad(data: Bytes, blockSize: number): Bytes {
  if (data.length === 0 || data.length % blockSize !== 0) {
    throw new Error('解密数据长度不是分组大小的整数倍');
  }

  const paddingLength = data[data.length - 1] ?? 0;

  if (paddingLength < 1 || paddingLength > blockSize) {
    throw new Error('解密失败：填充内容不合法');
  }

  for (let index = data.length - paddingLength; index < data.length; index += 1) {
    if ((data[index] ?? 0) !== paddingLength) {
      throw new Error('解密失败：填充内容不合法');
    }
  }

  return data.slice(0, data.length - paddingLength);
}

function processBlocks(
  parsed: ParsedTransformation,
  key: Bytes,
  iv: Bytes | null,
  data: Bytes,
  encrypt: boolean,
): Bytes {
  const blockSize = blockSizeOf(parsed.algorithm);
  const input = encrypt && parsed.padding === 'PKCS5' ? pkcsPad(data, blockSize) : data;

  if (input.length === 0) {
    return new Uint8Array(0);
  }

  if (input.length % blockSize !== 0) {
    throw new Error('数据长度不是分组大小的整数倍');
  }

  const useCbc = parsed.mode === 'CBC';

  if (useCbc && (!iv || iv.length !== blockSize)) {
    throw new Error(`CBC 模式需要 ${blockSize} 字节的 IV`);
  }

  const output = new Uint8Array(input.length);
  let previous = useCbc ? iv! : new Uint8Array(blockSize);

  for (let offset = 0; offset < input.length; offset += blockSize) {
    const block = input.slice(offset, offset + blockSize);

    if (encrypt) {
      const prepared = useCbc ? xorBlock(block, previous) : block;
      const encrypted = transformBlock(parsed, key, prepared, true);
      output.set(encrypted, offset);
      previous = encrypted;
    } else {
      const decrypted = transformBlock(parsed, key, block, false);
      const plain = useCbc ? xorBlock(decrypted, previous) : decrypted;
      output.set(plain, offset);

      if (useCbc) {
        previous = block;
      }
    }
  }

  if (!encrypt && parsed.padding === 'PKCS5') {
    return pkcsUnpad(output, blockSize);
  }

  return output;
}

/**
 * 对称加解密，transformation 与 Java Cipher 的写法一致，
 * 例如 AES/CBC/PKCS5Padding、DES/ECB/PKCS5Padding、DESede/CBC/PKCS5Padding、RC4。
 */
export function symmetricTransform(
  transformation: string,
  encrypt: boolean,
  key: Bytes,
  iv: Bytes | null,
  data: Bytes,
): Bytes {
  const parsed = parseTransformation(transformation);

  if (parsed.algorithm === 'RC4') {
    if (key.length === 0) {
      throw new Error('RC4 密钥不能为空');
    }

    return rc4Transform(key, data);
  }

  const normalizedKey = normalizeCipherKey(parsed.algorithm, key);
  const normalizedIv = iv && iv.length > 0 ? iv : null;

  return processBlocks(parsed, normalizedKey, normalizedIv, data, encrypt);
}
