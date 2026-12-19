/**
 * Legado 脚本的 Java 类桥接。
 *
 * Rhino 允许书源脚本直接访问 Packages.java.* / Packages.javax.crypto.*，
 * 以及 importClass / importPackage / JavaImporter。这里用纯 JS 提供书源里
 * 最常用的白名单类：加密、摘要、Base64、字符串、集合与时间格式化。
 * 网络、变量等需要宿主能力的对象仍由 interpreter.ts 注入。
 */

import {
  base64DecodeToBytes,
  base64EncodeBytes,
  bytesToHex,
  hexToBytes,
  utf8Decode,
  utf8Encode,
} from './encoding';
import { digestBytes, hmacBytes, md5Hex, md5Hex16, symmetricTransform } from './crypto';

export type ByteList = number[];

export function toByteList(value: unknown): ByteList {
  if (typeof value === 'string') {
    return Array.from(utf8Encode(value));
  }

  if (Array.isArray(value)) {
    return value.map((item) => Number(item) & 0xff);
  }

  if (value instanceof Uint8Array) {
    return Array.from(value);
  }

  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;

    if (typeof record.getBytes === 'function') {
      const bytes = (record.getBytes as (charset?: string) => unknown)();

      return Array.isArray(bytes) ? bytes.map((item) => Number(item) & 0xff) : [];
    }

    if (Array.isArray(record.bytes)) {
      return (record.bytes as unknown[]).map((item) => Number(item) & 0xff);
    }

    if (typeof record.length === 'number') {
      const list: ByteList = [];

      for (let index = 0; index < Number(record.length); index += 1) {
        list.push(Number(record[index]) & 0xff);
      }

      return list;
    }
  }

  return [];
}

export function bytesToText(value: unknown): string {
  return utf8Decode(Uint8Array.from(toByteList(value)));
}

export function base64EncodeList(value: unknown): string {
  return base64EncodeBytes(Uint8Array.from(toByteList(value)));
}

export function base64DecodeList(value: unknown): ByteList {
  return Array.from(base64DecodeToBytes(String(value ?? '')));
}

export function hexEncodeList(value: unknown): string {
  return bytesToHex(Uint8Array.from(toByteList(value)));
}

export function hexDecodeList(value: unknown): ByteList {
  return Array.from(hexToBytes(String(value ?? '')));
}

/** 兼容 URLEncoder.encode：空格编码为 +，其余按 UTF-8 字节做百分号编码 */
export function formUrlEncode(value: string): string {
  const bytes = utf8Encode(value);
  let output = '';

  for (const byte of bytes) {
    const char = String.fromCharCode(byte);

    if (/[A-Za-z0-9_\-.*]/.test(char)) {
      output += char;
    } else if (char === ' ') {
      output += '+';
    } else {
      output += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }

  return output;
}

export function formUrlDecode(value: string): string {
  const replaced = value.replace(/\+/g, ' ');

  try {
    return decodeURIComponent(replaced);
  } catch {
    return replaced;
  }
}

/** 解析解密输入：纯偶数长度十六进制按 hex 处理，其余按 Base64 处理 */
export function decodeEncryptedText(value: string): ByteList {
  const trimmed = value.replace(/\s+/g, '');

  if (/^[0-9a-fA-F]+$/.test(trimmed) && trimmed.length % 2 === 0) {
    return Array.from(hexToBytes(trimmed));
  }

  return Array.from(base64DecodeToBytes(trimmed));
}

export function encryptInputOf(value: unknown): ByteList {
  if (typeof value === 'string') {
    return Array.from(utf8Encode(value));
  }

  return toByteList(value);
}

export function decryptInputOf(value: unknown): ByteList {
  if (typeof value === 'string') {
    return decodeEncryptedText(value);
  }

  return toByteList(value);
}

// ---------------------------------------------------------------- 对称加密（Hutool 风格 API）

export interface SymmetricCryptoApi {
  encrypt: (data: unknown) => ByteList;
  decrypt: (data: unknown) => ByteList;
  encryptBase64: (data: unknown) => string;
  encryptHex: (data: unknown) => string;
  decryptStr: (data: unknown) => string;
}

function keyBytesOf(value: unknown): ByteList {
  if (typeof value === 'string') {
    return Array.from(utf8Encode(value));
  }

  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;

    if (typeof record.getEncoded === 'function') {
      return toByteList((record.getEncoded as () => unknown)());
    }

    if (typeof record.getIV === 'function') {
      return toByteList((record.getIV as () => unknown)());
    }
  }

  return toByteList(value);
}

export function createSymmetricCryptoApi(
  transformation: unknown,
  key: unknown,
  iv?: unknown,
): SymmetricCryptoApi {
  const name = String(transformation ?? '');
  const secret = keyBytesOf(key);
  const vector =
    iv === undefined || iv === null || iv === '' ? null : Uint8Array.from(keyBytesOf(iv));

  const transform = (encrypt: boolean, input: ByteList): ByteList =>
    Array.from(
      symmetricTransform(name, encrypt, Uint8Array.from(secret), vector, Uint8Array.from(input)),
    );

  return {
    encrypt: (data) => transform(true, encryptInputOf(data)),
    decrypt: (data) => transform(false, decryptInputOf(data)),
    encryptBase64: (data) => base64EncodeList(transform(true, encryptInputOf(data))),
    encryptHex: (data) => hexEncodeList(transform(true, encryptInputOf(data))),
    decryptStr: (data) => utf8Decode(Uint8Array.from(transform(false, decryptInputOf(data)))),
  };
}

// ---------------------------------------------------------------- 时间格式化

const WEEKDAY_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

export function formatJavaTime(timeMs: number, pattern: string, offsetMs?: number): string {
  if (!Number.isFinite(timeMs)) {
    return '';
  }

  const useShift = offsetMs !== undefined;
  const date = useShift ? new Date(timeMs + offsetMs) : new Date(timeMs);
  const get = (utc: () => number, local: () => number) => (useShift ? utc() : local());
  const year = get(
    () => date.getUTCFullYear(),
    () => date.getFullYear(),
  );
  const month = get(
    () => date.getUTCMonth() + 1,
    () => date.getMonth() + 1,
  );
  const day = get(
    () => date.getUTCDate(),
    () => date.getDate(),
  );
  const weekday = get(
    () => date.getUTCDay(),
    () => date.getDay(),
  );
  const hours = get(
    () => date.getUTCHours(),
    () => date.getHours(),
  );
  const minutes = get(
    () => date.getUTCMinutes(),
    () => date.getMinutes(),
  );
  const seconds = get(
    () => date.getUTCSeconds(),
    () => date.getSeconds(),
  );
  const millis = get(
    () => date.getUTCMilliseconds(),
    () => date.getMilliseconds(),
  );
  const timezoneOffset = useShift ? offsetMs : -date.getTimezoneOffset() * 60000;
  const offsetSign = timezoneOffset >= 0 ? '+' : '-';
  const offsetAbs = Math.abs(timezoneOffset);
  const offsetHours = Math.floor(offsetAbs / 3600000);
  const offsetMinutes = Math.floor((offsetAbs % 3600000) / 60000);
  const offsetCompact = `${offsetSign}${String(offsetHours).padStart(2, '0')}${String(
    offsetMinutes,
  ).padStart(2, '0')}`;
  const offsetColon = `${offsetSign}${String(offsetHours).padStart(2, '0')}:${String(
    offsetMinutes,
  ).padStart(2, '0')}`;

  let output = '';
  let index = 0;

  while (index < pattern.length) {
    const char = pattern[index] ?? '';

    if (char === "'") {
      if (pattern[index + 1] === "'") {
        output += "'";
        index += 2;
        continue;
      }

      index += 1;

      while (index < pattern.length) {
        if (pattern[index] === "'") {
          if (pattern[index + 1] === "'") {
            output += "'";
            index += 2;
            continue;
          }

          index += 1;
          break;
        }

        output += pattern[index] ?? '';
        index += 1;
      }

      continue;
    }

    if (/[A-Za-z]/.test(char)) {
      let end = index + 1;

      while (end < pattern.length && pattern[end] === char) {
        end += 1;
      }

      const count = end - index;

      switch (char) {
        case 'y':
          output += String(year).padStart(count <= 2 ? 2 : 4, '0');
          break;
        case 'M':
          if (count >= 3) {
            output += `${month}月`;
          } else {
            output += String(month).padStart(count === 2 ? 2 : 1, '0');
          }
          break;
        case 'd':
          output += String(day).padStart(count === 2 ? 2 : 1, '0');
          break;
        case 'H':
          output += String(hours).padStart(count === 2 ? 2 : 1, '0');
          break;
        case 'h': {
          const hour12 = hours % 12 === 0 ? 12 : hours % 12;
          output += String(hour12).padStart(count === 2 ? 2 : 1, '0');
          break;
        }
        case 'm':
          output += String(minutes).padStart(count === 2 ? 2 : 1, '0');
          break;
        case 's':
          output += String(seconds).padStart(count === 2 ? 2 : 1, '0');
          break;
        case 'S':
          output += String(millis).padStart(3, '0').slice(0, count);
          break;
        case 'a':
          output += hours < 12 ? '上午' : '下午';
          break;
        case 'E':
          output += WEEKDAY_NAMES[weekday] ?? '';
          break;
        case 'Z':
          output += offsetCompact;
          break;
        case 'X':
          output += count >= 3 ? offsetColon : offsetCompact;
          break;
        default:
          output += char.repeat(count);
          break;
      }

      index = end;
      continue;
    }

    output += char;
    index += 1;
  }

  return output;
}

// ---------------------------------------------------------------- 中文章节序号

const CHINESE_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  壹: 1,
  贰: 2,
  叁: 3,
  肆: 4,
  伍: 5,
  陆: 6,
  柒: 7,
  捌: 8,
  玖: 9,
  十: 10,
  拾: 10,
  百: 100,
  佰: 100,
  千: 1000,
  仟: 1000,
  万: 10000,
  亿: 100000000,
};

function fullToHalf(input: string): string {
  let output = '';

  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);

    if (code === 12288) {
      output += ' ';
    } else if (code >= 65281 && code <= 65374) {
      output += String.fromCharCode(code - 65248);
    } else {
      output += input[index];
    }
  }

  return output;
}

function chineseNumberToInt(text: string): number {
  const chars = Array.from(text);
  let result = 0;
  let temp = 0;
  let billion = 0;

  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index] ?? '';
    const value = CHINESE_DIGITS[char];

    if (value === undefined) {
      return -1;
    }

    if (value === 100000000) {
      result += temp;
      result *= value;
      billion = billion * 100000000 + result;
      result = 0;
      temp = 0;
    } else if (value === 10000) {
      result += temp;
      result *= value;
      temp = 0;
    } else if (value >= 10) {
      if (temp === 0) {
        temp = 1;
      }

      result += value * temp;
      temp = 0;
    } else {
      const previous = index > 0 ? CHINESE_DIGITS[chars[index - 1] ?? ''] : undefined;
      temp =
        index >= 2 && index === chars.length - 1 && previous !== undefined && previous > 10
          ? (value * previous) / 10
          : temp * 10 + value;
    }
  }

  return result + temp + billion;
}

export function stringToInt(value: unknown): number {
  if (value === null || value === undefined) {
    return -1;
  }

  const normalized = fullToHalf(String(value)).replace(/\s+/g, '');

  if (/^[+-]?\d+$/.test(normalized)) {
    return Number.parseInt(normalized, 10);
  }

  return chineseNumberToInt(normalized);
}

export function convertChapterNumber(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  const text = String(value);

  return text.replace(
    /第\s*([0-9０-９零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟]+)\s*([章节回卷部篇集])/,
    (whole: string, number: string, unit: string) => {
      const converted = stringToInt(number);

      return converted < 0 ? whole : `第${converted}${unit}`;
    },
  );
}

// ---------------------------------------------------------------- Java 类定义

function markJavaClass<T>(value: T, name: string): T {
  Object.defineProperty(value, '__javaSimpleName', { value: name });
  return value;
}

class JavaString {
  private readonly text: string;

  constructor(value: unknown) {
    if (Array.isArray(value) || value instanceof Uint8Array) {
      this.text = bytesToText(value);
    } else {
      this.text = value === null || value === undefined ? '' : String(value);
    }
  }

  toString(): string {
    return this.text;
  }

  valueOf(): string {
    return this.text;
  }

  length(): number {
    return this.text.length;
  }

  isEmpty(): boolean {
    return this.text.length === 0;
  }

  charAt(index: number): string {
    return this.text.charAt(index);
  }

  substring(start: number, end?: number): string {
    return end === undefined ? this.text.substring(start) : this.text.substring(start, end);
  }

  indexOf(value: string, fromIndex?: number): number {
    return fromIndex === undefined ? this.text.indexOf(value) : this.text.indexOf(value, fromIndex);
  }

  lastIndexOf(value: string): number {
    return this.text.lastIndexOf(value);
  }

  contains(value: string): boolean {
    return this.text.includes(value);
  }

  startsWith(value: string): boolean {
    return this.text.startsWith(value);
  }

  endsWith(value: string): boolean {
    return this.text.endsWith(value);
  }

  equals(value: unknown): boolean {
    return this.text === String(value);
  }

  equalsIgnoreCase(value: unknown): boolean {
    return this.text.toLowerCase() === String(value).toLowerCase();
  }

  toLowerCase(): string {
    return this.text.toLowerCase();
  }

  toUpperCase(): string {
    return this.text.toUpperCase();
  }

  trim(): string {
    return this.text.trim();
  }

  split(separator: string): string[] {
    return this.text.split(separator);
  }

  replace(search: string, replacement: string): string {
    return this.text.split(search).join(replacement);
  }

  replaceAll(pattern: string, replacement: string): string {
    try {
      return this.text.replace(new RegExp(pattern, 'g'), replacement);
    } catch {
      return this.text;
    }
  }

  concat(value: unknown): string {
    return this.text + String(value);
  }

  getBytes(): ByteList {
    return Array.from(utf8Encode(this.text));
  }

  static valueOf(value: unknown): string {
    return value === null || value === undefined ? 'null' : String(value);
  }
}

class StringBuilder {
  private buffer = '';

  constructor(value?: unknown) {
    if (value !== undefined && value !== null) {
      this.buffer = String(value);
    }
  }

  append(value: unknown): this {
    this.buffer += value === null || value === undefined ? 'null' : String(value);
    return this;
  }

  insert(index: number, value: unknown): this {
    const text = String(value);
    this.buffer = this.buffer.slice(0, index) + text + this.buffer.slice(index);
    return this;
  }

  delete(start: number, end: number): this {
    this.buffer = this.buffer.slice(0, start) + this.buffer.slice(end);
    return this;
  }

  deleteCharAt(index: number): this {
    return this.delete(index, index + 1);
  }

  replace(start: number, end: number, value: string): this {
    this.buffer = this.buffer.slice(0, start) + value + this.buffer.slice(end);
    return this;
  }

  reverse(): this {
    this.buffer = Array.from(this.buffer).reverse().join('');
    return this;
  }

  substring(start: number, end?: number): string {
    return end === undefined ? this.buffer.substring(start) : this.buffer.substring(start, end);
  }

  length(): number {
    return this.buffer.length;
  }

  charAt(index: number): string {
    return this.buffer.charAt(index);
  }

  indexOf(value: string): number {
    return this.buffer.indexOf(value);
  }

  setLength(length: number): void {
    this.buffer = this.buffer.slice(0, length);
  }

  toString(): string {
    return this.buffer;
  }

  valueOf(): string {
    return this.buffer;
  }
}

class IntegerClass {
  static readonly MAX_VALUE = 2147483647;
  static readonly MIN_VALUE = -2147483648;

  static parseInt(value: unknown, radix?: number): number {
    const parsed = Number.parseInt(String(value), radix ?? 10);
    return Number.isNaN(parsed) ? 0 : parsed;
  }

  static valueOf(value: unknown): number {
    return typeof value === 'number' ? Math.trunc(value) : IntegerClass.parseInt(value);
  }

  static toString(value: unknown, radix?: number): string {
    return Number(value).toString(radix ?? 10);
  }

  static toHexString(value: unknown): string {
    return (Number(value) >>> 0).toString(16);
  }
}

class LongClass {
  static readonly MAX_VALUE = Number.MAX_SAFE_INTEGER;
  static readonly MIN_VALUE = Number.MIN_SAFE_INTEGER;

  static parseLong(value: unknown, radix?: number): number {
    return IntegerClass.parseInt(value, radix);
  }

  static valueOf(value: unknown): number {
    return Number(value);
  }

  static toString(value: unknown, radix?: number): string {
    return Number(value).toString(radix ?? 10);
  }
}

class DoubleClass {
  static parseDouble(value: unknown): number {
    const parsed = Number.parseFloat(String(value));
    return Number.isNaN(parsed) ? 0 : parsed;
  }

  static valueOf(value: unknown): number {
    return Number(value);
  }

  static toString(value: unknown): string {
    return String(value);
  }

  static isNaN(value: unknown): boolean {
    return Number.isNaN(Number(value));
  }
}

class BooleanClass {
  static parseBoolean(value: unknown): boolean {
    return String(value).toLowerCase() === 'true';
  }

  static valueOf(value: unknown): boolean {
    return Boolean(value);
  }

  static toString(value: unknown): string {
    return String(Boolean(value));
  }
}

class SystemClass {
  static currentTimeMillis(): number {
    return Date.now();
  }

  static nanoTime(): number {
    return Date.now() * 1000000;
  }

  static arraycopy(
    source: unknown,
    sourcePosition: number,
    target: unknown,
    targetPosition: number,
    length: number,
  ): void {
    const sourceList = toByteList(source);
    const targetList = toByteList(target);

    for (let index = 0; index < length; index += 1) {
      if (targetList && typeof target === 'object' && target !== null) {
        (target as Record<number, number>)[targetPosition + index] =
          sourceList[sourcePosition + index] ?? 0;
      }
    }
  }

  static getProperty(name: unknown): string {
    const key = String(name);

    if (key === 'line.separator') {
      return '\n';
    }

    if (key === 'file.separator') {
      return '/';
    }

    return '';
  }

  static readonly out = {
    println: (...values: unknown[]) => {
      console.log(...values);
    },
    print: (...values: unknown[]) => {
      console.log(...values);
    },
  };
}

class ThreadClass {
  static sleep(): void {
    // 单线程 JS 无法真正阻塞等待，书源里的 sleep 多为节流调用，这里直接跳过
  }
}

class ArraysClass {
  static copyOfRange(source: unknown, from: number, to: number): ByteList {
    const list = toByteList(source);
    const result: ByteList = [];

    for (let index = from; index < to; index += 1) {
      result.push(list[index] ?? 0);
    }

    return result;
  }

  static copyOf(source: unknown, length: number): ByteList {
    const list = toByteList(source);
    const result: ByteList = [];

    for (let index = 0; index < length; index += 1) {
      result.push(list[index] ?? 0);
    }

    return result;
  }

  static toString(source: unknown): string {
    return `[${toByteList(source).join(', ')}]`;
  }

  static equals(left: unknown, right: unknown): boolean {
    const a = toByteList(left);
    const b = toByteList(right);
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }
}

class Base64Class {
  static readonly DEFAULT = 0;
  static readonly NO_PADDING = 1;
  static readonly NO_WRAP = 2;
  static readonly CRLF = 4;
  static readonly URL_SAFE = 8;

  static encodeToString(value: unknown, flags = 0): string {
    let output = base64EncodeList(value);

    if (flags & Base64Class.NO_PADDING) {
      output = output.replace(/=+$/, '');
    }

    if (flags & Base64Class.URL_SAFE) {
      output = output.replace(/\+/g, '-').replace(/\//g, '_');
    }

    return output;
  }

  static decode(value: unknown, flags = 0): ByteList {
    let text = String(value ?? '');

    if (flags & Base64Class.URL_SAFE) {
      text = text.replace(/-/g, '+').replace(/_/g, '/');
    }

    return base64DecodeList(text);
  }

  static encode(value: unknown, flags = 0): ByteList {
    return Array.from(utf8Encode(Base64Class.encodeToString(value, flags)));
  }

  static getEncoder() {
    return {
      encodeToString: (value: unknown) => Base64Class.encodeToString(value, Base64Class.NO_WRAP),
    };
  }

  static getDecoder() {
    return {
      decode: (value: unknown) => Base64Class.decode(value),
    };
  }

  static getUrlEncoder() {
    return {
      encodeToString: (value: unknown) =>
        Base64Class.encodeToString(value, Base64Class.NO_WRAP | Base64Class.URL_SAFE),
    };
  }

  static getUrlDecoder() {
    return {
      decode: (value: unknown) => Base64Class.decode(value, Base64Class.URL_SAFE),
    };
  }
}

class UuidClass {
  static randomUUID(): { toString: () => string; __uuid: string } {
    const hex = '0123456789abcdef';
    let value = '';

    for (let index = 0; index < 36; index += 1) {
      if (index === 8 || index === 13 || index === 18 || index === 23) {
        value += '-';
      } else if (index === 14) {
        value += '4';
      } else if (index === 19) {
        value += hex[(Math.random() * 4) | 0 | 8];
      } else {
        value += hex[(Math.random() * 16) | 0];
      }
    }

    const result = { __uuid: value, toString: () => value };
    return result;
  }

  static fromString(value: unknown): { toString: () => string; __uuid: string } {
    const text = String(value ?? '');
    return { __uuid: text, toString: () => text };
  }
}

class UrlEncoderClass {
  static encode(value: unknown, charset?: unknown): string {
    if (charset && !/^utf-?8$/i.test(String(charset))) {
      // 仅支持 UTF-8；非 UTF-8 字符集按 UTF-8 处理
    }

    return formUrlEncode(String(value ?? ''));
  }
}

class UrlDecoderClass {
  static decode(value: unknown, charset?: unknown): string {
    if (charset && !/^utf-?8$/i.test(String(charset))) {
      // 仅支持 UTF-8
    }

    return formUrlDecode(String(value ?? ''));
  }
}

class SecretKeySpec {
  private readonly bytes: ByteList;
  private readonly algorithm: string;

  constructor(bytes: unknown, algorithm: unknown) {
    this.bytes = keyBytesOf(bytes);
    this.algorithm = String(algorithm ?? '');
  }

  getEncoded(): ByteList {
    return this.bytes.slice();
  }

  getAlgorithm(): string {
    return this.algorithm;
  }

  getFormat(): string {
    return 'RAW';
  }
}

class IvParameterSpec {
  private readonly bytes: ByteList;

  constructor(bytes: unknown) {
    this.bytes = toByteList(bytes);
  }

  getIV(): ByteList {
    return this.bytes.slice();
  }
}

class CipherInstance {
  private readonly transformation: string;
  private operation: 'encrypt' | 'decrypt' | null = null;
  private key: ByteList | null = null;
  private vector: ByteList | null = null;
  private buffered: ByteList = [];

  constructor(transformation: string) {
    this.transformation = transformation;
  }

  init(mode: number, key: unknown, param?: unknown): void {
    if (mode === CipherClass.ENCRYPT_MODE) {
      this.operation = 'encrypt';
    } else if (mode === CipherClass.DECRYPT_MODE) {
      this.operation = 'decrypt';
    } else {
      throw new TypeError('Cipher 模式必须是 ENCRYPT_MODE 或 DECRYPT_MODE');
    }

    this.key = keyBytesOf(key);
    this.vector = param === undefined || param === null || param === '' ? null : keyBytesOf(param);
    this.buffered = [];
  }

  update(data: unknown): ByteList {
    this.buffered = this.buffered.concat(toByteList(data));
    return [];
  }

  doFinal(data?: unknown): ByteList {
    if (!this.operation || !this.key) {
      throw new Error('Cipher 尚未调用 init 初始化');
    }

    const input = data === undefined ? this.buffered : this.buffered.concat(toByteList(data));
    this.buffered = [];

    return Array.from(
      symmetricTransform(
        this.transformation,
        this.operation === 'encrypt',
        Uint8Array.from(this.key),
        this.vector ? Uint8Array.from(this.vector) : null,
        Uint8Array.from(input),
      ),
    );
  }

  getIV(): ByteList | null {
    return this.vector ? this.vector.slice() : null;
  }

  getAlgorithm(): string {
    return this.transformation.split('/')[0] ?? this.transformation;
  }
}

class CipherClass {
  static readonly ENCRYPT_MODE = 1;
  static readonly DECRYPT_MODE = 2;
  static readonly WRAP_MODE = 3;
  static readonly UNWRAP_MODE = 4;

  static getInstance(transformation: unknown): CipherInstance {
    return new CipherInstance(String(transformation ?? ''));
  }
}

class MacInstance {
  private readonly algorithm: string;
  private key: ByteList | null = null;
  private buffered: ByteList = [];

  constructor(algorithm: string) {
    this.algorithm = algorithm;
  }

  init(key: unknown): void {
    this.key = keyBytesOf(key);
    this.buffered = [];
  }

  update(data: unknown): void {
    this.buffered = this.buffered.concat(toByteList(data));
  }

  doFinal(data?: unknown): ByteList {
    if (!this.key) {
      throw new Error('Mac 尚未调用 init 初始化');
    }

    const input = data === undefined ? this.buffered : this.buffered.concat(toByteList(data));
    this.buffered = [];

    const output = hmacBytes(this.algorithm, Uint8Array.from(this.key), Uint8Array.from(input));

    if (!output) {
      throw new Error(`不支持的 HMac 算法：${this.algorithm}`);
    }

    return Array.from(output);
  }

  getAlgorithm(): string {
    return this.algorithm;
  }
}

class MacClass {
  static getInstance(algorithm: unknown): MacInstance {
    return new MacInstance(String(algorithm ?? 'HmacSHA1'));
  }
}

class MessageDigestInstance {
  private readonly algorithm: string;
  private buffered: ByteList = [];

  constructor(algorithm: string) {
    this.algorithm = algorithm;
  }

  update(data: unknown): void {
    this.buffered = this.buffered.concat(toByteList(data));
  }

  digest(data?: unknown): ByteList {
    const input = data === undefined ? this.buffered : this.buffered.concat(toByteList(data));
    this.buffered = [];

    const output = digestBytes(this.algorithm, Uint8Array.from(input));

    if (!output) {
      throw new Error(`不支持的消息摘要算法：${this.algorithm}`);
    }

    return Array.from(output);
  }

  reset(): void {
    this.buffered = [];
  }

  getAlgorithm(): string {
    return this.algorithm;
  }

  getDigestLength(): number {
    return digestBytes(this.algorithm, new Uint8Array(0))?.length ?? 0;
  }
}

class MessageDigestClass {
  static getInstance(algorithm: unknown): MessageDigestInstance {
    return new MessageDigestInstance(String(algorithm ?? 'MD5'));
  }
}

class DatatypeConverterClass {
  static printBase64Binary(value: unknown): string {
    return base64EncodeList(value);
  }

  static parseBase64Binary(value: unknown): ByteList {
    return base64DecodeList(value);
  }

  static printHexBinary(value: unknown): string {
    return hexEncodeList(value);
  }

  static parseHexBinary(value: unknown): ByteList {
    return hexDecodeList(value);
  }
}

class SimpleDateFormat {
  private readonly pattern: string;

  constructor(pattern: unknown) {
    this.pattern = String(pattern ?? '');
  }

  format(value: unknown): string {
    const time =
      value instanceof Date
        ? value.getTime()
        : typeof value === 'object' &&
            value !== null &&
            typeof (value as { getTime?: unknown }).getTime === 'function'
          ? Number((value as { getTime: () => number }).getTime())
          : Number(value);

    return formatJavaTime(Number.isFinite(time) ? time : Date.now(), this.pattern);
  }

  applyPattern(pattern: unknown): void {
    (this as unknown as { pattern: string }).pattern = String(pattern ?? '');
  }
}

class TextUtilsClass {
  static isEmpty(value: unknown): boolean {
    return value === null || value === undefined || String(value).length === 0;
  }

  static equals(left: unknown, right: unknown): boolean {
    return String(left ?? '') === String(right ?? '');
  }

  static join(delimiter: unknown, ...parts: unknown[]): string {
    const values = parts.length === 1 && Array.isArray(parts[0]) ? (parts[0] as unknown[]) : parts;
    return values.map((item) => String(item)).join(String(delimiter));
  }
}

// ---------------------------------------------------------------- Packages 与导入

const JavaLang = markJavaClass(
  {
    String: markJavaClass(JavaString, 'String'),
    StringBuilder: markJavaClass(StringBuilder, 'StringBuilder'),
    Integer: markJavaClass(IntegerClass, 'Integer'),
    Long: markJavaClass(LongClass, 'Long'),
    Double: markJavaClass(DoubleClass, 'Double'),
    Boolean: markJavaClass(BooleanClass, 'Boolean'),
    System: markJavaClass(SystemClass, 'System'),
    Thread: markJavaClass(ThreadClass, 'Thread'),
    Math,
  },
  'java.lang',
);

const JavaUtil = markJavaClass(
  {
    Base64: markJavaClass(Base64Class, 'Base64'),
    Arrays: markJavaClass(ArraysClass, 'Arrays'),
    UUID: markJavaClass(UuidClass, 'UUID'),
  },
  'java.util',
);

const JavaNet = markJavaClass(
  {
    URLEncoder: markJavaClass(UrlEncoderClass, 'URLEncoder'),
    URLDecoder: markJavaClass(UrlDecoderClass, 'URLDecoder'),
  },
  'java.net',
);

const JavaSecurity = markJavaClass(
  {
    MessageDigest: markJavaClass(MessageDigestClass, 'MessageDigest'),
  },
  'java.security',
);

const JavaText = markJavaClass(
  {
    SimpleDateFormat: markJavaClass(SimpleDateFormat, 'SimpleDateFormat'),
  },
  'java.text',
);

const CryptoSpec = markJavaClass(
  {
    SecretKeySpec: markJavaClass(SecretKeySpec, 'SecretKeySpec'),
    IvParameterSpec: markJavaClass(IvParameterSpec, 'IvParameterSpec'),
  },
  'javax.crypto.spec',
);

const JavaxCrypto = markJavaClass(
  {
    Cipher: markJavaClass(CipherClass, 'Cipher'),
    Mac: markJavaClass(MacClass, 'Mac'),
    spec: CryptoSpec,
  },
  'javax.crypto',
);

const JavaxXmlBind = markJavaClass(
  {
    DatatypeConverter: markJavaClass(DatatypeConverterClass, 'DatatypeConverter'),
  },
  'javax.xml.bind',
);

const JavaxXml = markJavaClass(
  {
    bind: JavaxXmlBind,
  },
  'javax.xml',
);

const Javax = markJavaClass(
  {
    crypto: JavaxCrypto,
    xml: JavaxXml,
  },
  'javax',
);

const AndroidUtil = markJavaClass(
  {
    Base64: markJavaClass(Base64Class, 'Base64'),
  },
  'android.util',
);

const AndroidText = markJavaClass(
  {
    TextUtils: markJavaClass(TextUtilsClass, 'TextUtils'),
  },
  'android.text',
);

const Android = markJavaClass(
  {
    util: AndroidUtil,
    text: AndroidText,
  },
  'android',
);

const JavaPackage = markJavaClass(
  {
    lang: JavaLang,
    util: JavaUtil,
    net: JavaNet,
    security: JavaSecurity,
    text: JavaText,
  },
  'java',
);

const Packages = Object.freeze({
  java: JavaPackage,
  javax: Javax,
  android: Android,
});

const ALLOWED_PACKAGES: readonly unknown[] = [
  JavaLang,
  JavaUtil,
  JavaNet,
  JavaSecurity,
  JavaText,
  JavaxCrypto,
  CryptoSpec,
  JavaxXmlBind,
  AndroidUtil,
  AndroidText,
];

function simpleNameOf(value: unknown): string | null {
  if (typeof value === 'function') {
    const name = (value as unknown as { __javaSimpleName?: unknown }).__javaSimpleName;

    if (typeof name === 'string') {
      return name;
    }
  }

  return null;
}

function collectPackageClasses(pkg: unknown): unknown[] {
  if (!pkg || typeof pkg !== 'object') {
    return [];
  }

  const classes: unknown[] = [];

  Object.keys(pkg as Record<string, unknown>).forEach((key) => {
    const value = (pkg as Record<string, unknown>)[key];

    if (value && (typeof value === 'function' || typeof value === 'object')) {
      const name = (value as { __javaSimpleName?: unknown }).__javaSimpleName;

      if (typeof name === 'string' && typeof value === 'function') {
        classes.push(value);
      }
    }
  });

  return classes;
}

function importClassInto(target: Record<string, unknown>, value: unknown): void {
  const name = simpleNameOf(value);

  if (!name) {
    throw new TypeError('Unsupported Java class import');
  }

  if (!(name in target)) {
    try {
      target[name] = value;
    } catch {
      // 忽略只读目标
    }
  }
}

function importPackageInto(target: Record<string, unknown>, value: unknown): void {
  if (ALLOWED_PACKAGES.indexOf(value) < 0) {
    throw new TypeError('Unsupported Java package import');
  }

  collectPackageClasses(value).forEach((item) => importClassInto(target, item));
}

function createJavaImporter(...args: unknown[]): Record<string, unknown> {
  const scope: Record<string, unknown> = {};

  const addClass = (value: unknown) => importClassInto(scope, value);
  const addPackage = (value: unknown) => importPackageInto(scope, value);

  args.forEach((arg) => {
    if (ALLOWED_PACKAGES.indexOf(arg) >= 0) {
      addPackage(arg);
    } else {
      addClass(arg);
    }
  });

  Object.defineProperty(scope, 'importClass', {
    value: (...values: unknown[]) => values.forEach(addClass),
    enumerable: false,
  });
  Object.defineProperty(scope, 'importPackage', {
    value: (...values: unknown[]) => values.forEach(addPackage),
    enumerable: false,
  });

  return scope;
}

function globalImportClass(...values: unknown[]): void {
  const target = globalThis as unknown as Record<string, unknown>;
  values.forEach((value) => importClassInto(target, value));
}

function globalImportPackage(...values: unknown[]): void {
  const target = globalThis as unknown as Record<string, unknown>;
  values.forEach((value) => importPackageInto(target, value));
}

export interface JavaBridgeGlobals {
  Packages: typeof Packages;
  JavaImporter: typeof createJavaImporter;
  importClass: typeof globalImportClass;
  importPackage: typeof globalImportPackage;
}

export function createJavaBridgeGlobals(): JavaBridgeGlobals {
  return {
    Packages,
    JavaImporter: createJavaImporter,
    importClass: globalImportClass,
    importPackage: globalImportPackage,
  };
}

export { md5Hex, md5Hex16 };
