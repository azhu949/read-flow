/**
 * Legado 脚本的 Java 类桥接。
 *
 * Rhino 允许书源脚本直接访问 Packages.java.* / Packages.javax.crypto.*，
 * 以及 importClass / importPackage / JavaImporter。这里用纯 JS 提供书源里
 * 最常用的白名单类：加密、摘要、Base64、字符串、集合与时间格式化。
 * 网络、变量等需要宿主能力的对象仍由 interpreter.ts 注入。
 */

import { createBitmapBridge, type BitmapWebView } from './bitmap';
import {
  base64DecodeToBytes,
  base64EncodeBytes,
  bytesToHex,
  hexToBytes,
  utf8Decode,
  utf8Encode,
} from './encoding';
import { digestBytes, hmacBytes, md5Hex, md5Hex16, symmetricTransform } from './crypto';
import {
  decodeBytesWithCharset,
  encodeBytesWithCharset,
  javaUrlDecode,
  javaUrlEncode,
  normalizeCharset,
} from '../network/charset';
import type { SourceResponseHeaders } from '../network/client';
import { compileJavaRegex, tryCompileJavaRegex } from '../rule/javaRegex';
import {
  attributeOf,
  innerHtmlOf,
  outerHtmlOf,
  ownTextOf,
  parseHtml,
  selectNodes,
  textOf,
  type HtmlNode,
} from '../rule/html';

export type ByteList = number[];

/** 脚本可构造的单个字节缓冲上限，与文件桥接的缓存上限保持同量级 */
const BYTE_LIST_MAX_BYTES = 8 * 1024 * 1024;

function charsetLabelOf(value: unknown): string {
  if (value === undefined || value === null || value === '') {
    return 'UTF-8';
  }

  if (typeof value === 'object') {
    const record = value as { name?: unknown; __name?: unknown };

    if (typeof record.name === 'function') {
      const label = (record.name as () => unknown)();

      if (typeof label === 'string' && label) {
        return label;
      }
    }

    if (typeof record.__name === 'string' && record.__name) {
      return record.__name;
    }
  }

  return String(value);
}

export function stringBytesWithCharset(text: string, charset?: unknown): ByteList {
  const label = charsetLabelOf(charset);
  const normalized = normalizeCharset(label);

  if (!normalized) {
    throw new Error(`不支持的字符集：${label}`);
  }

  const bytes = encodeBytesWithCharset(text, normalized);

  if (!bytes) {
    throw new Error(`无法按字符集编码：${label}`);
  }

  return Array.from(bytes);
}

export function bytesToTextWithCharset(bytes: ByteList, charset?: unknown): string {
  const label = charsetLabelOf(charset);
  const normalized = normalizeCharset(label);

  if (!normalized) {
    throw new Error(`不支持的字符集：${label}`);
  }

  if (bytes.length === 0) {
    return '';
  }

  const text = decodeBytesWithCharset(Uint8Array.from(bytes), normalized);

  if (text === null) {
    throw new Error(`无法按字符集解码：${label}`);
  }

  return text;
}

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

    if (typeof record.toByteArray === 'function') {
      const bytes = (record.toByteArray as () => unknown)();

      if (Array.isArray(bytes)) {
        return bytes.map((item) => Number(item) & 0xff);
      }
    }

    if (typeof record.read === 'function') {
      const read = record.read as () => unknown;
      const list: ByteList = [];

      for (let count = 0; count < BYTE_LIST_MAX_BYTES; count += 1) {
        const next = read.call(record);

        if (typeof next !== 'number' || !Number.isFinite(next) || next < 0) {
          return list;
        }

        list.push(next & 0xff);
      }

      throw new Error(
        `字节流超过上限 ${Math.round(BYTE_LIST_MAX_BYTES / (1024 * 1024))}MB，已放弃读取`,
      );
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

export function bytesToText(value: unknown, charset?: unknown): string {
  return bytesToTextWithCharset(toByteList(value), charset);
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

/** 兼容 URLEncoder.encode：空格编码为 +，其余按字符集做百分号编码 */
export function formUrlEncode(value: string): string {
  return javaUrlEncode(value);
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

// ---------------------------------------------------------------- 时间解析（SimpleDateFormat.parse）

/** 把字面量转成正则片段 */
function escapeTimeLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** `+08:00` / `+0800` / `+08` / `Z` 转成毫秒偏移；非法返回 null */
function parseTimeZoneOffset(raw: string): number | null {
  const text = raw.trim();

  if (/^z$/i.test(text)) {
    return 0;
  }

  const match = /^([+-])(\d{2})(?::?(\d{2}))?$/.exec(text);

  if (!match) {
    return null;
  }

  const sign = match[1] === '-' ? -1 : 1;
  const hours = Number(match[2]);
  const minutes = match[3] === undefined ? 0 : Number(match[3]);

  if (hours > 23 || minutes > 59) {
    return null;
  }

  return sign * (hours * 3600000 + minutes * 60000);
}

/**
 * java.util.TimeZone 的 ID 转成固定偏移毫秒（东为正）。
 * 只识别 Java 自定义时区 ID：GMT / UTC / UT（偏移 0）与 GMT±hh[[:]mm]（如 GMT+8、GMT-05:30、GMT+0830）；
 * IANA 区域（Asia/Shanghai）、三字母缩写（PST）等无法按固定偏移表达的写法返回 null，由调用方给出可读错误。
 */
function parseJavaTimeZoneId(raw: string): number | null {
  const text = raw.trim().toUpperCase();

  if (text === 'GMT' || text === 'UTC' || text === 'UT') {
    return 0;
  }

  const match = /^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(text);

  if (!match) {
    return null;
  }

  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);

  if (hours > 23 || minutes > 59) {
    return null;
  }

  return (match[1] === '-' ? -1 : 1) * (hours * 3600000 + minutes * 60000);
}

/**
 * setTimeZone 的入参归一为偏移毫秒：字符串按 TimeZone ID 解析；
 * 带 getRawOffset() 的对象（java.util.TimeZone 的桥对象）直接取其原始偏移；其余返回 null。
 */
function resolveJavaTimeZoneOffset(zone: unknown): number | null {
  if (typeof zone === 'string') {
    return parseJavaTimeZoneId(zone);
  }

  if (typeof zone === 'object' && zone !== null) {
    const getRawOffset = (zone as { getRawOffset?: unknown }).getRawOffset;

    if (typeof getRawOffset === 'function') {
      const raw = Number((getRawOffset as () => number).call(zone));
      return Number.isFinite(raw) ? raw : null;
    }
  }

  return null;
}

/**
 * `SimpleDateFormat.parse` 的反向实现，模式字母子集与 formatJavaTime 一致：
 * y / M / d / H / h / m / s / S / a / E / Z / X，以及 `'...'` 字面量。
 *
 * 约定：
 *  - 只匹配字符串开头（Java 同样允许只消费前缀，尾部多余文本忽略）；
 *  - 缺省字段按 1970-01-01 00:00:00.000 补齐；
 *  - lenient：非法日期（如 2 月 30 日）按 Date 顺延，越界字段（月 > 12、时 > 23 等）返回 null；
 *  - 两位年份按 70 分界（< 70 → 20xx，否则 19xx），Java 的两个世纪窗口不同，这里取书源常见口径；
 *  - 模式里有 Z / X 时按文本里的时区计算，否则按 offsetMs（有传）或本地时区。
 */
export function parseJavaTime(text: string, pattern: string, offsetMs?: number): number | null {
  const input = String(text ?? '');
  const source = String(pattern ?? '');
  const fields: string[] = [];
  const capture = (field: string | null, body: string): string => {
    if (field !== null) {
      fields.push(field);
    } else {
      fields.push('');
    }

    return `(${body})`;
  };

  let regex = '^';
  let index = 0;

  while (index < source.length) {
    const char = source[index] ?? '';

    if (char === "'") {
      if (source[index + 1] === "'") {
        regex += "'";
        index += 2;
        continue;
      }

      index += 1;
      let literal = '';

      while (index < source.length) {
        if (source[index] === "'") {
          if (source[index + 1] === "'") {
            literal += "'";
            index += 2;
            continue;
          }

          index += 1;
          break;
        }

        literal += source[index] ?? '';
        index += 1;
      }

      regex += escapeTimeLiteral(literal);
      continue;
    }

    if (/[A-Za-z]/.test(char)) {
      let end = index + 1;

      while (end < source.length && source[end] === char) {
        end += 1;
      }

      const count = end - index;
      index = end;

      switch (char) {
        case 'y':
          regex +=
            count === 1
              ? capture('year1', '\\d{1,4}')
              : count === 2
                ? capture('year2', '\\d{2}')
                : capture('year', '\\d{4}');
          break;
        case 'M':
          regex += count >= 3 ? capture('month', '\\d{1,2}') + '月' : capture('month', '\\d{1,2}');
          break;
        case 'd':
          regex += capture('day', '\\d{1,2}');
          break;
        case 'H':
          regex += capture('hour', '\\d{1,2}');
          break;
        case 'h':
          regex += capture('hour12', '\\d{1,2}');
          break;
        case 'm':
          regex += capture('minute', '\\d{1,2}');
          break;
        case 's':
          regex += capture('second', '\\d{1,2}');
          break;
        case 'S':
          regex += capture('millisecond', '\\d{1,3}');
          break;
        case 'a':
          regex += capture('ampm', '上午|下午|AM|PM|am|pm');
          break;
        case 'E':
          regex += capture(null, '星期[日一二三四五六]|周[日一二三四五六]|[A-Za-z]+');
          break;
        case 'Z':
        case 'X':
          regex += capture('zone', '[+-]\\d{2}(?::?\\d{2})?|[Zz]');
          break;
        default:
          regex += escapeTimeLiteral(char.repeat(count));
          break;
      }

      continue;
    }

    regex += escapeTimeLiteral(char);
    index += 1;
  }

  let match: RegExpExecArray | null = null;

  try {
    match = new RegExp(regex).exec(input);
  } catch {
    return null;
  }

  if (!match) {
    return null;
  }

  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let millisecond = 0;
  let hour12: number | null = null;
  let ampm: string | null = null;
  let zoneOffset: number | null = null;
  let invalidZone = false;

  fields.forEach((field, position) => {
    const raw = match[position + 1] ?? '';

    switch (field) {
      case 'year':
        year = Number(raw);
        break;
      case 'year1': {
        // 单字母 y 与 yy 同为缩写年：只有两位数字按世纪窗口映射，其余按字面年份
        const one = Number(raw);
        year = raw.length === 2 ? (one < 70 ? 2000 + one : 1900 + one) : one;
        break;
      }
      case 'year2': {
        const two = Number(raw);
        year = two < 70 ? 2000 + two : 1900 + two;
        break;
      }
      case 'month':
        month = Number(raw);
        break;
      case 'day':
        day = Number(raw);
        break;
      case 'hour':
        hour = Number(raw);
        break;
      case 'hour12':
        hour12 = Number(raw);
        break;
      case 'minute':
        minute = Number(raw);
        break;
      case 'second':
        second = Number(raw);
        break;
      case 'millisecond':
        millisecond = Number(raw.padEnd(3, '0').slice(0, 3));
        break;
      case 'ampm':
        ampm = raw;
        break;
      case 'zone': {
        const parsed = parseTimeZoneOffset(raw);

        if (parsed === null) {
          invalidZone = true;
        } else {
          zoneOffset = parsed;
        }

        break;
      }
      default:
        break;
    }
  });

  if (invalidZone) {
    return null;
  }

  if (hour12 !== null) {
    const isAfternoon = ampm !== null && /下午|pm/i.test(ampm);
    hour = (hour12 % 12) + (isAfternoon ? 12 : 0);
  }

  if (
    !Number.isFinite(year) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }

  if (zoneOffset !== null || offsetMs !== undefined) {
    const shifted =
      Date.UTC(year, month - 1, day, hour, minute, second, millisecond) -
      (zoneOffset ?? offsetMs ?? 0);
    return Number.isFinite(shifted) ? shifted : null;
  }

  const date = new Date(2000, 0, 1, 0, 0, 0, 0);
  date.setFullYear(year, month - 1, day);
  date.setHours(hour, minute, second, millisecond);
  const time = date.getTime();

  return Number.isFinite(time) ? time : null;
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
  try {
    Object.defineProperty(value, '__javaSimpleName', { value: name, configurable: true });
  } catch {
    // 不可扩展的对象无法打标，保留原对象继续可用
  }

  return value;
}

/** Rhino 里 Java 类可以不带 new 直接调用，ES class 需要包一层可调用函数 */
function jclass<T>(Cls: T): T {
  const source = Cls as unknown as {
    new (...args: unknown[]): unknown;
    [key: string]: unknown;
  };
  const callable = function (this: unknown, ...args: unknown[]): unknown {
    return new source(...args);
  };
  const target = callable as unknown as Record<string, unknown>;
  target.prototype = source.prototype;
  Object.defineProperty(callable, 'name', {
    value: (Cls as unknown as { name?: string }).name ?? '',
    configurable: true,
  });
  Object.getOwnPropertyNames(source).forEach((key) => {
    if (key === 'length' || key === 'name' || key === 'prototype') {
      return;
    }

    try {
      target[key] = source[key];
    } catch {
      // 只读静态字段保持原样
    }
  });
  return callable as unknown as T;
}

function markJavaPackage<T extends Record<string, unknown>>(value: T, path: string): T {
  Object.defineProperty(value, '__javaPackage', { value: path, configurable: true });
  return value;
}

function markJavaClassName<T>(value: T, name: string): T {
  Object.defineProperty(value, '__javaSimpleName', { value: name, configurable: true });
  return value;
}

type CallableScalar = (() => unknown) & Record<string, unknown>;
type CallableString = (() => string) & Record<string, unknown>;

function createCallableScalar(value: unknown): CallableScalar {
  const callable = (() => value) as unknown as CallableScalar;
  callable.toString = () => String(value ?? '');
  (callable as unknown as { valueOf: () => unknown }).valueOf = () => value;
  (callable as unknown as Record<symbol, unknown>)[Symbol.toPrimitive] = () => value;
  return callable;
}

/**
 * 同时支持调用与字符串操作的函数：`res.body()` / `res.body.slice(0, 10)` / `res.body == 'x'`。
 * 对齐 JS 参考 makeStrResponse 的 callable 实现。
 */
function createCallableString(value: string): CallableString {
  const text = value ?? '';
  const callable = (() => text) as unknown as CallableString;

  try {
    Object.setPrototypeOf(callable, String.prototype);
  } catch {
    // 运行时不允许改原型时仍保留调用能力
  }

  try {
    Object.defineProperty(callable, 'length', {
      value: text.length,
      configurable: true,
      writable: true,
    });
  } catch {
    // 函数自身 length 不可覆盖时忽略
  }

  callable.toString = () => text;
  callable.valueOf = () => text;
  (callable as unknown as Record<symbol, unknown>)[Symbol.toPrimitive] = () => text;
  return callable;
}

/** okhttp3.Headers 的脚本可见形态：可调用返回头字段表，头字段与方法都挂在同一个对象上 */
export type LegadoHeaders = (() => Record<string, string>) & Record<string, unknown>;

/**
 * 复刻 okhttp3.Headers 的脚本可见形态（Legado StrResponse.headers() 的返回值）。
 *
 * 调用返回头字段表（保持可 JSON 序列化），头字段可按属性直接读取；
 * get / getOrDefault / values 按头名不区分大小写匹配，get 取最后一个同名值；
 * names 按首次出现去重，size 统计实际头行数，toMultimap 使用小写头名。
 */
export function createLegadoHeaders(
  headers?: Record<string, string> | null,
  headerEntries?: SourceResponseHeaders['headerEntries'],
): LegadoHeaders {
  const entries = headerEntries ?? Object.entries(headers ?? {});
  const groups = new Map<string, { name: string; values: string[] }>();

  for (const [name, value] of entries) {
    const key = name.toLowerCase();
    const group = groups.get(key);
    if (group) {
      group.values.push(value);
    } else {
      groups.set(key, { name, values: [value] });
    }
  }

  const valuesOf = (name: unknown) => groups.get(String(name ?? '').toLowerCase())?.values;
  const findValue = (name: unknown): string | null => {
    const values = valuesOf(name);
    return values ? values[values.length - 1] : null;
  };

  const methods: Record<string, (...args: unknown[]) => unknown> = {
    get: findValue,
    getOrDefault: (name: unknown, fallback: unknown) => findValue(name) ?? fallback,
    values: (name: unknown) => valuesOf(name)?.slice() ?? [],
    names: () => Array.from(groups.values(), (group) => group.name),
    toMultimap: () =>
      Object.fromEntries(Array.from(groups, ([key, group]) => [key, group.values.slice()])),
    size: () => entries.length,
  };

  // 方法挂在不可枚举属性上：头字段表与属性读法都不受影响
  const attachMethods = (target: Record<string, unknown>) => {
    Object.entries(methods).forEach(([name, method]) => {
      Object.defineProperty(target, name, {
        value: method,
        enumerable: false,
        writable: true,
        configurable: true,
      });
    });
  };

  // 函数自身的 name / length 是只读属性，严格模式下普通赋值会抛 TypeError；
  // 头字段统一用 defineProperty 写入并逐个兜底，无法覆盖的头名跳过，不中断响应构造
  const defineHeaders = (target: Record<string, unknown>) => {
    groups.forEach(({ name, values }) => {
      try {
        Object.defineProperty(target, name, {
          value: values[values.length - 1],
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } catch {
        // 目标对象无法覆盖该属性时保留原有值，其余头字段照常写入
      }
    });
  };

  const view: Record<string, string> = {};
  defineHeaders(view as Record<string, unknown>);
  attachMethods(view as Record<string, unknown>);

  const callable = (() => view) as unknown as LegadoHeaders;
  defineHeaders(callable as unknown as Record<string, unknown>);
  attachMethods(callable as Record<string, unknown>);
  return callable;
}

export interface LegadoStrResponseSeed extends SourceResponseHeaders {
  url?: string | null;
  body?: string | null;
  code?: number;
  message?: string | null;
  callTime?: number;
}

/** 复刻 Legado StrResponse 的 JS 可见形态：可调用、可当字符串、属性也可调用 */
export function createLegadoStrResponse(seed: LegadoStrResponseSeed = {}): CallableString {
  const url = seed.url === undefined || seed.url === null ? '' : String(seed.url);
  const body = seed.body === undefined || seed.body === null ? '' : String(seed.body);
  const code = typeof seed.code === 'number' ? seed.code : 200;
  const message = seed.message === undefined || seed.message === null ? 'OK' : String(seed.message);
  const headers = seed.headers ?? Object.fromEntries(seed.headerEntries ?? []);
  const headersHost = createLegadoHeaders(headers, seed.headerEntries);
  const callTime = typeof seed.callTime === 'number' ? seed.callTime : 0;
  const self = (() => body) as unknown as CallableString;

  self.toString = () => body;
  self.valueOf = () => body;
  (self as unknown as Record<symbol, unknown>)[Symbol.toPrimitive] = () => body;

  const define = (name: string, value: unknown, enumerable = true) => {
    Object.defineProperty(self, name, {
      value,
      enumerable,
      configurable: true,
      writable: true,
    });
  };

  define('url', createCallableString(url));
  define('body', createCallableString(body));
  define('code', createCallableScalar(code));
  define('statusCode', createCallableScalar(code));
  define('message', createCallableString(message));
  define('msg', createCallableString(message));
  // headers 保持「可调用 + 属性」两种用法，并带 get / getOrDefault / values / names / toMultimap / size
  define('header', headersHost.get);
  define('headers', headersHost);
  define('callTime', createCallableScalar(callTime));
  define('isSuccessful', createCallableScalar(code >= 200 && code < 300));
  define('errorBody', createCallableScalar(null));
  define('urlWithDefault', () => url, false);
  // raw() 对应 okhttp3.Response：code / message / headers / request.url() 都可读，headers 与 headers() 是同一个对象
  define(
    'raw',
    createCallableScalar({
      url,
      body,
      code,
      message,
      headers: headersHost,
      callTime,
      priorResponse: null,
      request: { url: () => url },
      isSuccessful: () => code >= 200 && code < 300,
    }),
    false,
  );
  define('toJSON', () => ({ url, body, code, message, headers, callTime }), false);
  define('__isStrResponse', true, false);
  return self;
}

/** 判断值是否为 createLegadoStrResponse / StrResponse 构造器产生的响应对象 */
export function isLegadoStrResponse(value: unknown): boolean {
  if (typeof value !== 'function' && (typeof value !== 'object' || value === null)) {
    return false;
  }

  return (value as Record<string, unknown>).__isStrResponse === true;
}

export class StrResponseClass {
  constructor(first?: unknown, second?: unknown) {
    const url = first === undefined || first === null ? '' : String(first);
    const body = second === undefined || second === null ? '' : String(second);
    return createLegadoStrResponse({ url, body, code: 200, message: 'OK' });
  }
}
markJavaClassName(StrResponseClass, 'StrResponse');

class JavaString {
  private readonly text: string;

  constructor(value: unknown, charset?: unknown) {
    if (Array.isArray(value) || value instanceof Uint8Array) {
      this.text = bytesToTextWithCharset(toByteList(value), charset);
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
    const regex = tryCompileJavaRegex(pattern, 'g');

    return regex ? this.text.replace(regex, replacement) : this.text;
  }

  concat(value: unknown): string {
    return this.text + String(value);
  }

  getBytes(charset?: unknown): ByteList {
    return stringBytesWithCharset(this.text, charset);
  }

  toCharArray(): string[] {
    return this.text.split('');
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
    const label =
      charset === undefined || charset === null || String(charset).trim() === ''
        ? undefined
        : String(charset);

    return javaUrlEncode(String(value ?? ''), label);
  }
}

class UrlDecoderClass {
  static decode(value: unknown, charset?: unknown): string {
    return javaUrlDecode(String(value ?? ''), charsetLabelOf(charset));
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
  /** setTimeZone 设定的固定偏移（毫秒，东为正）；未设置时为 undefined，format / parse 按设备本地时区 */
  private zoneOffsetMs: number | undefined;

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

    return formatJavaTime(
      Number.isFinite(time) ? time : Date.now(),
      this.pattern,
      this.zoneOffsetMs,
    );
  }

  /**
   * 按与 format 同一套模式语法反向解析。
   *
   * Java 语义是解析失败抛 ParseException；这里选择返回 null 而不抛异常：
   * 书源脚本普遍不写 try/catch，抛异常会中断整段脚本，返回 null 能沿用脚本里的 `if (date)` 判断。
   * 成功时与 format 的入参约定一致，返回 java.util.Date 桥对象（DateClass，getTime() 为毫秒）。
   * 只覆盖 formatJavaTime 支持的模式字母子集，细节见 parseJavaTime 注释。
   */
  parse(text: unknown): DateClass | null {
    const time = parseJavaTime(String(text ?? ''), this.pattern, this.zoneOffsetMs);

    return time === null ? null : new DateClass(time);
  }

  setTimeZone(zone: unknown): void {
    const offset = resolveJavaTimeZoneOffset(zone);

    if (offset === null) {
      // 无法识别时不静默忽略：否则 format / parse 仍按本地时区，书源拿它生成的签名或时间戳会悄悄算错
      throw new Error(
        `SimpleDateFormat.setTimeZone：无法识别的时区「${String(zone)}」，仅支持 GMT、UTC、GMT±hh[:mm] 或带 getRawOffset() 的时区对象`,
      );
    }

    this.zoneOffsetMs = offset;
  }

  setLenient(lenient: unknown): void {
    // 空实现：parse 始终按 lenient（非法日期顺延）近似处理
    void lenient;
  }

  applyPattern(pattern: unknown): void {
    (this as unknown as { pattern: string }).pattern = String(pattern ?? '');
  }
}

// ---------------------------------------------------------------- java.util.regex

/** java.util.regex.Pattern 的常用标志位 */
const JAVA_PATTERN_FLAG = {
  UNIX_LINES: 0x01,
  CASE_INSENSITIVE: 0x02,
  COMMENTS: 0x04,
  MULTILINE: 0x08,
  LITERAL: 0x10,
  DOTALL: 0x20,
  UNICODE_CASE: 0x40,
  CANON_EQ: 0x80,
  UNICODE_CHARACTER_CLASS: 0x100,
};

/** 运行环境是否支持 RegExp 的 d（hasIndices）标志，用于 start(i)/end(i) 定位捕获组 */
const SUPPORTS_REGEX_INDICES = (() => {
  try {
    return (new RegExp('', 'd') as RegExp & { hasIndices?: boolean }).hasIndices === true;
  } catch {
    return false;
  }
})();

/**
 * Pattern 实例：保存 Java 模式串与 JS flags，正则能力完全复用 rule/javaRegex.ts 的 compileJavaRegex
 * （Java 专有语法受该模块转换面限制，见其模块头注释）。
 */
class JavaPatternInstance {
  private readonly pattern: string;
  private readonly baseFlags: string;
  private readonly compiledTemplates = new Map<string, RegExp>();
  private captureCountCache: number | null = null;

  constructor(pattern: string, baseFlags: string) {
    this.pattern = pattern;
    this.baseFlags = baseFlags;

    // Pattern.compile 阶段立即编译校验并缓存结果，非法模式在调用点抛出，
    // 脚本里的 try/catch 才能捕获；后续 matcher()/find() 复用已校验的模板。
    try {
      this.compileTemplate('');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Pattern.compile 语法错误（${pattern}）：${message}`);
    }
  }

  /** 转换并编译一次模式模板并缓存；Matcher 各自持有 RegExp，避免共享 lastIndex */
  private compileTemplate(extraFlags: string, full = false): RegExp {
    const key = full ? 'full' : extraFlags;
    const cached = this.compiledTemplates.get(key);

    if (cached) {
      return cached;
    }

    const template = compileJavaRegex(
      this.pattern,
      this.baseFlags + extraFlags,
      full ? 'full' : 'normal',
    );
    this.compiledTemplates.set(key, template);
    return template;
  }

  /** 按需生成 RegExp：Matcher 各自持有实例，避免共享 lastIndex */
  compile(extraFlags: string, full = false): RegExp {
    const template = this.compileTemplate(extraFlags, full);
    const flags =
      SUPPORTS_REGEX_INDICES && !template.flags.includes('d')
        ? `${template.flags}d`
        : template.flags;
    // 从模板本身复制，保留原子组转换产生的隐藏捕获组映射。
    const Regex = template.constructor as RegExpConstructor;
    return new Regex(template, flags);
  }

  matcher(input: unknown): JavaMatcherInstance {
    return new JavaMatcherInstance(this, String(input ?? ''));
  }

  /** 捕获组数量：JS 没有直接 API，用空分支探测 `source|` 的 exec 结果长度 */
  captureCount(): number {
    if (this.captureCountCache === null) {
      try {
        const probe = compileJavaRegex(this.pattern, this.baseFlags, 'count').exec('');
        this.captureCountCache = probe ? probe.length - 1 : 0;
      } catch {
        this.captureCountCache = 0;
      }
    }

    return this.captureCountCache;
  }

  toString(): string {
    return this.pattern;
  }
}

/**
 * Matcher 实例，对齐 java.util.regex.Matcher 的常用方法。
 *
 * 约定：
 *  - find() 从生成 Matcher 后或上一次匹配结束处继续查找（与 Java 一致）；
 *  - find() 一旦返回 false 即视为耗尽，后续调用持续返回 false（与 Java 一致）；
 *  - group(n) 未匹配到返回 null（Java 对未参与匹配的可选组也返回 null）；
 *  - start() / end() 无匹配时返回 -1（Java 抛 IllegalStateException，这里取容错值）；
 *  - replaceAll / replaceFirst 的替换串沿用 JS `$1` / `$&` 语法，Java 的 `\$` 转义不额外翻译。
 */
class JavaMatcherInstance {
  private readonly patternInstance: JavaPatternInstance;
  private readonly input: string;
  private readonly searchRegex: RegExp;
  private match: RegExpExecArray | null = null;
  /** 搜索耗尽：Java 的 Matcher 一旦 find() 返回 false，后续调用持续返回 false */
  private exhausted = false;

  constructor(patternInstance: JavaPatternInstance, input: string) {
    this.patternInstance = patternInstance;
    this.input = input;
    this.searchRegex = patternInstance.compile('g');
  }

  find(): boolean {
    if (this.exhausted) {
      this.match = null;
      return false;
    }

    const result = this.searchRegex.exec(this.input);

    if (!result) {
      // JS 的 g 正则匹配失败会把 lastIndex 归零，再调用会从头重新命中；
      // 用标记固定 Java 的“耗尽后持续 false”，不依赖 JS 的 lastIndex 复位行为。
      this.exhausted = true;
      this.match = null;
      return false;
    }

    // 零宽匹配后 exec 不前进，手动推进避免死循环
    if (result[0].length === 0) {
      const next = result.index + 1;

      // 推进位置越过输入末尾，已没有可继续搜索的位置，直接视为耗尽
      if (next > this.input.length) {
        this.exhausted = true;
      }

      this.searchRegex.lastIndex = next;
    }

    this.match = result;
    return true;
  }

  matches(): boolean {
    const result = this.patternInstance.compile('', true).exec(this.input);

    if (!result || result.index !== 0 || result[0].length !== this.input.length) {
      this.match = null;
      return false;
    }

    this.match = result;
    return true;
  }

  /** 从输入开头尝试匹配（不要求匹配到末尾），对齐 Java Matcher.lookingAt */
  lookingAt(): boolean {
    const anchored = this.patternInstance.compile('y');
    anchored.lastIndex = 0;
    const result = anchored.exec(this.input);

    if (!result || result.index !== 0) {
      this.match = null;
      return false;
    }

    this.match = result;
    return true;
  }

  /** 重置 Matcher 匹配状态，对齐 Java Matcher.reset */
  reset(): void {
    this.match = null;
    this.exhausted = false;
    this.searchRegex.lastIndex = 0;
  }

  group(index?: unknown): string | null {
    if (!this.match) {
      return null;
    }

    if (typeof index === 'string') {
      const groups = (this.match as unknown as { groups?: Record<string, string | undefined> })
        .groups;
      const value = groups?.[index];
      return value === undefined ? null : value;
    }

    const position = index === undefined || index === null ? 0 : Number(index);

    if (!Number.isInteger(position) || position < 0) {
      return null;
    }

    const value = this.match[position];
    return value === undefined ? null : value;
  }

  groupCount(): number {
    return this.patternInstance.captureCount();
  }

  start(index?: unknown): number {
    return this.groupBoundary(index, 'start');
  }

  end(index?: unknown): number {
    return this.groupBoundary(index, 'end');
  }

  /** 捕获组边界：优先用 d 标志提供的 indices，缺失时按匹配文本回落近似定位 */
  private groupBoundary(index: unknown, edge: 'start' | 'end'): number {
    if (!this.match) {
      return -1;
    }

    const fullStart = this.match.index;
    const fullEnd = fullStart + this.match[0].length;

    if (index === undefined || index === null) {
      return edge === 'start' ? fullStart : fullEnd;
    }

    const indices = (
      this.match as unknown as {
        indices?: ([number, number] | undefined)[] & {
          groups?: Record<string, [number, number] | undefined>;
        };
      }
    ).indices;

    if (typeof index === 'string') {
      const range = indices?.groups?.[index];
      return range ? (edge === 'start' ? range[0] : range[1]) : -1;
    }

    const position = Number(index);

    if (!Number.isInteger(position) || position < 0) {
      return -1;
    }

    if (position === 0) {
      return edge === 'start' ? fullStart : fullEnd;
    }

    const range = indices?.[position];

    if (range) {
      return edge === 'start' ? range[0] : range[1];
    }

    const value = this.match[position];

    if (value === undefined) {
      return -1;
    }

    const offset = this.match[0].indexOf(value);

    if (offset < 0) {
      return -1;
    }

    return edge === 'start' ? fullStart + offset : fullStart + offset + value.length;
  }

  replaceAll(replacement: unknown): string {
    const text = String(replacement ?? '');
    const regex = this.patternInstance.compile('g');
    regex.lastIndex = 0;
    return this.input.replace(regex, text);
  }

  replaceFirst(replacement: unknown): string {
    const text = String(replacement ?? '');
    const regex = this.patternInstance.compile('');
    return this.input.replace(regex, text);
  }
}

/** Pattern.compile(pattern, flags?)：flags 为 java.util.regex.Pattern 的数字标志位 */
function createJavaPattern(pattern: string, flags?: unknown): JavaPatternInstance {
  const numeric = flags === undefined || flags === null ? 0 : Number(flags);
  const mask = Number.isFinite(numeric) ? numeric : 0;
  let source = pattern;
  let jsFlags = '';

  if (mask & JAVA_PATTERN_FLAG.LITERAL) {
    source = `\\Q${source}\\E`;
  }

  if (mask & JAVA_PATTERN_FLAG.COMMENTS) {
    source = `(?x)${source}`;
  }

  if (mask & JAVA_PATTERN_FLAG.CASE_INSENSITIVE) {
    jsFlags += 'i';
  }

  if (mask & JAVA_PATTERN_FLAG.MULTILINE) {
    jsFlags += 'm';
  }

  if (mask & JAVA_PATTERN_FLAG.DOTALL) {
    jsFlags += 's';
  }

  return new JavaPatternInstance(source, jsFlags);
}

class JavaPatternClass {
  static UNIX_LINES = JAVA_PATTERN_FLAG.UNIX_LINES;
  static CASE_INSENSITIVE = JAVA_PATTERN_FLAG.CASE_INSENSITIVE;
  static COMMENTS = JAVA_PATTERN_FLAG.COMMENTS;
  static MULTILINE = JAVA_PATTERN_FLAG.MULTILINE;
  static LITERAL = JAVA_PATTERN_FLAG.LITERAL;
  static DOTALL = JAVA_PATTERN_FLAG.DOTALL;
  static UNICODE_CASE = JAVA_PATTERN_FLAG.UNICODE_CASE;
  static CANON_EQ = JAVA_PATTERN_FLAG.CANON_EQ;
  static UNICODE_CHARACTER_CLASS = JAVA_PATTERN_FLAG.UNICODE_CHARACTER_CLASS;

  static compile(regex: unknown, flags?: unknown): JavaPatternInstance {
    return createJavaPattern(String(regex ?? ''), flags);
  }

  static matches(regex: unknown, input: unknown): boolean {
    return createJavaPattern(String(regex ?? ''), 0)
      .matcher(String(input ?? ''))
      .matches();
  }

  /** 对齐 Pattern.quote：返回 `\Q...\E` 包裹的字面量，交给 compileJavaRegex 展开 */
  static quote(literal: unknown): string {
    return `\\Q${String(literal ?? '')}\\E`;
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

class CollectionsClass {
  static reverse(list: unknown): void {
    if (!Array.isArray(list)) {
      throw new TypeError('Collections.reverse: list is null');
    }

    for (let left = 0, right = list.length - 1; left < right; left += 1, right -= 1) {
      const temp = list[left];
      list[left] = list[right];
      list[right] = temp;
    }
  }

  static sort(list: unknown, comparator?: unknown): void {
    if (!Array.isArray(list)) {
      throw new TypeError('Collections.sort: list is null');
    }

    if (typeof comparator === 'function') {
      list.sort(comparator as (left: unknown, right: unknown) => number);
      return;
    }

    list.sort((left: unknown, right: unknown) => {
      if (typeof left === 'number' && typeof right === 'number') {
        return left - right;
      }

      const a = String(left ?? '');
      const b = String(right ?? '');
      return a < b ? -1 : a > b ? 1 : 0;
    });
  }

  static shuffle(list: unknown): void {
    if (!Array.isArray(list)) {
      throw new TypeError('Collections.shuffle: list is null');
    }

    for (let index = list.length - 1; index > 0; index -= 1) {
      const target = Math.floor(Math.random() * (index + 1));
      const temp = list[index];
      list[index] = list[target];
      list[target] = temp;
    }
  }

  static emptyList(): unknown[] {
    return [];
  }

  static singletonList(value: unknown): unknown[] {
    return [value];
  }

  static unmodifiableList<T>(list: T): T {
    return list;
  }

  static unmodifiableMap<T>(map: T): T {
    return map;
  }
}

/** 把 Date 比较参数归一为毫秒数：原生 Date 与 DateClass 都提供 getTime */
function dateComparisonMillis(value: unknown): number {
  if (value instanceof Date) {
    return value.getTime();
  }

  if (typeof value === 'object' && value !== null) {
    const getTime = (value as { getTime?: unknown }).getTime;

    if (typeof getTime === 'function') {
      return Number((getTime as () => number).call(value));
    }
  }

  return Number(value);
}

class DateClass {
  private readonly time: number;

  constructor(millis?: unknown) {
    const value = millis === undefined || millis === null ? Date.now() : Number(millis);
    this.time = Number.isFinite(value) ? value : Date.now();
  }

  getTime(): number {
    return this.time;
  }

  toMillis(): number {
    return this.time;
  }

  before(other: unknown): boolean {
    return this.time < dateComparisonMillis(other);
  }

  after(other: unknown): boolean {
    return this.time > dateComparisonMillis(other);
  }

  equals(other: unknown): boolean {
    return this.time === dateComparisonMillis(other);
  }

  toString(): string {
    return new Date(this.time).toISOString();
  }
}

class RandomClass {
  nextInt(bound?: unknown): number {
    const limit = Number(bound);
    return Number.isFinite(limit) && limit > 0
      ? Math.floor(Math.random() * limit)
      : Math.floor(Math.random() * 4294967296);
  }

  nextDouble(): number {
    return Math.random();
  }

  nextBoolean(): boolean {
    return Math.random() >= 0.5;
  }
}

class HashMapClass {
  private readonly map = new Map<string, unknown>();

  put(key: unknown, value: unknown): unknown {
    const name = String(key ?? '');
    const previous = this.map.has(name) ? this.map.get(name) : null;
    this.map.set(name, value);
    return previous;
  }

  get(key: unknown): unknown {
    const name = String(key ?? '');
    return this.map.has(name) ? this.map.get(name) : null;
  }

  getOrDefault(key: unknown, fallback: unknown): unknown {
    const name = String(key ?? '');
    return this.map.has(name) ? this.map.get(name) : fallback;
  }

  containsKey(key: unknown): boolean {
    return this.map.has(String(key ?? ''));
  }

  remove(key: unknown): unknown {
    const name = String(key ?? '');
    const previous = this.map.has(name) ? this.map.get(name) : null;
    this.map.delete(name);
    return previous;
  }

  size(): number {
    return this.map.size;
  }

  isEmpty(): boolean {
    return this.map.size === 0;
  }

  keySet(): string[] {
    return Array.from(this.map.keys());
  }

  values(): unknown[] {
    return Array.from(this.map.values());
  }

  clear(): void {
    this.map.clear();
  }

  toJSON(): Record<string, unknown> {
    return Object.fromEntries(this.map);
  }

  toString(): string {
    return JSON.stringify(this.toJSON());
  }
}

class ArrayListClass {
  private readonly items: unknown[];

  constructor(value?: unknown) {
    this.items = Array.isArray(value) ? value.slice() : [];
  }

  add(value: unknown): boolean {
    this.items.push(value);
    return true;
  }

  addAll(value: unknown): boolean {
    if (Array.isArray(value)) {
      this.items.push(...value);
    }
    return true;
  }

  get(index: unknown): unknown {
    return this.items[Number(index)];
  }

  size(): number {
    return this.items.length;
  }

  isEmpty(): boolean {
    return this.items.length === 0;
  }

  toArray(): unknown[] {
    return this.items.slice();
  }

  toJSON(): unknown[] {
    return this.items.slice();
  }

  toString(): string {
    return JSON.stringify(this.items);
  }
}

function toBigIntValue(value: unknown, radix?: unknown): bigint {
  // 先排除原始值，避免静态常量初始化时访问尚未完成定义的类（TDZ）
  if (typeof value === 'object' && value !== null && value instanceof BigIntegerClass) {
    return value.value;
  }

  if (Array.isArray(value) || value instanceof Uint8Array) {
    const bytes = toByteList(value);
    let number = 0n;

    for (const byte of bytes) {
      number = (number << 8n) | BigInt(byte & 0xff);
    }

    return bytes.length > 0 && (bytes[0] ?? 0) >= 0x80
      ? number - (1n << BigInt(bytes.length * 8))
      : number;
  }

  if (typeof value === 'number') {
    return BigInt(Math.trunc(value));
  }

  const text = String(value ?? '0').trim();
  const base = radix === undefined || radix === null ? 10 : Number(radix);

  if (base === 10) {
    return BigInt(text || '0');
  }

  const sign = text.startsWith('-') ? -1n : 1n;
  const digits = text.replace(/^[+-]/, '').toLowerCase();
  let number = 0n;

  for (const char of digits) {
    const digit = '0123456789abcdefghijklmnopqrstuvwxyz'.indexOf(char);

    if (digit < 0 || digit >= base) {
      throw new Error(`Invalid BigInteger: ${text}`);
    }

    number = number * BigInt(base) + BigInt(digit);
  }

  return sign * number;
}

class BigIntegerClass {
  readonly value: bigint;

  static readonly ZERO = new BigIntegerClass(0);
  static readonly ONE = new BigIntegerClass(1);
  static readonly TEN = new BigIntegerClass(10);

  constructor(value?: unknown, radix?: unknown) {
    this.value = toBigIntValue(value ?? 0, radix);
  }

  static valueOf(value: unknown): BigIntegerClass {
    return new BigIntegerClass(value);
  }

  toString(radix?: unknown): string {
    return this.value.toString(radix === undefined ? 10 : Number(radix));
  }

  toJSON(): string {
    return this.toString();
  }

  intValue(): number {
    return Number(BigInt.asIntN(32, this.value));
  }

  longValue(): number {
    return Number(BigInt.asIntN(64, this.value));
  }

  signum(): number {
    return this.value < 0n ? -1 : this.value > 0n ? 1 : 0;
  }

  compareTo(other: unknown): number {
    const target = toBigIntValue(other);
    return this.value < target ? -1 : this.value > target ? 1 : 0;
  }

  equals(other: unknown): boolean {
    return other instanceof BigIntegerClass && this.value === other.value;
  }

  add(other: unknown): BigIntegerClass {
    return new BigIntegerClass(this.value + toBigIntValue(other));
  }

  subtract(other: unknown): BigIntegerClass {
    return new BigIntegerClass(this.value - toBigIntValue(other));
  }

  multiply(other: unknown): BigIntegerClass {
    return new BigIntegerClass(this.value * toBigIntValue(other));
  }

  divide(other: unknown): BigIntegerClass {
    return new BigIntegerClass(this.value / toBigIntValue(other));
  }

  remainder(other: unknown): BigIntegerClass {
    return new BigIntegerClass(this.value % toBigIntValue(other));
  }

  mod(other: unknown): BigIntegerClass {
    const modulus = toBigIntValue(other);
    return new BigIntegerClass(((this.value % modulus) + modulus) % modulus);
  }

  modPow(exponent: unknown, modulus: unknown): BigIntegerClass {
    const exp = toBigIntValue(exponent);
    const m = toBigIntValue(modulus);

    if (m <= 0n || exp < 0n) {
      throw new Error('modPow 参数不合法');
    }

    let result = 1n;
    let base = ((this.value % m) + m) % m;
    let power = exp;

    while (power > 0n) {
      if (power & 1n) {
        result = (result * base) % m;
      }

      base = (base * base) % m;
      power >>= 1n;
    }

    return new BigIntegerClass(result);
  }

  and(other: unknown): BigIntegerClass {
    return new BigIntegerClass(this.value & toBigIntValue(other));
  }

  or(other: unknown): BigIntegerClass {
    return new BigIntegerClass(this.value | toBigIntValue(other));
  }

  xor(other: unknown): BigIntegerClass {
    return new BigIntegerClass(this.value ^ toBigIntValue(other));
  }

  not(): BigIntegerClass {
    return new BigIntegerClass(~this.value);
  }

  shiftLeft(count: unknown): BigIntegerClass {
    return new BigIntegerClass(this.value << BigInt(Number(count) || 0));
  }

  shiftRight(count: unknown): BigIntegerClass {
    return new BigIntegerClass(this.value >> BigInt(Number(count) || 0));
  }

  negate(): BigIntegerClass {
    return new BigIntegerClass(-this.value);
  }

  abs(): BigIntegerClass {
    return new BigIntegerClass(this.value < 0n ? -this.value : this.value);
  }

  pow(exp: unknown): BigIntegerClass {
    return new BigIntegerClass(this.value ** BigInt(Number(exp) || 0));
  }

  bitLength(): number {
    const value = this.value < 0n ? ~this.value : this.value;
    return value === 0n ? 0 : value.toString(2).length;
  }

  testBit(bit: unknown): boolean {
    return (this.value & (1n << BigInt(Number(bit) || 0))) !== 0n;
  }

  toByteArray(): ByteList {
    if (this.value === 0n) {
      return [0];
    }

    const bytes: ByteList = [];
    let current = this.value < 0n ? -this.value : this.value;

    while (current > 0n) {
      bytes.unshift(Number(current & 0xffn));
      current >>= 8n;
    }

    if (this.value < 0n) {
      const out = bytes.map((byte) => (~byte + 256) & 0xff);
      let carry = 1;

      for (let index = out.length - 1; index >= 0; index -= 1) {
        const sum = (out[index] ?? 0) + carry;
        out[index] = sum & 0xff;
        carry = sum >> 8;
      }

      if (((out[0] ?? 0) & 0x80) === 0) {
        out.unshift(0xff);
      }

      return out;
    }

    if (((bytes[0] ?? 0) & 0x80) !== 0) {
      bytes.unshift(0);
    }

    return bytes;
  }
}

const DECIMAL_PATTERN = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;

interface DecimalParts {
  unscaled: bigint;
  scale: number;
}

const ROUNDING_MODE_NAMES = [
  'UP',
  'DOWN',
  'CEILING',
  'FLOOR',
  'HALF_UP',
  'HALF_DOWN',
  'HALF_EVEN',
  'UNNECESSARY',
] as const;

function pow10BigInt(exponent: number): bigint {
  if (!Number.isInteger(exponent) || exponent < 0) {
    throw new Error('BigDecimal 10 的幂参数无效');
  }

  return 10n ** BigInt(exponent);
}

function normalizeDecimalScale(value: unknown, label: string): number {
  const scale = Number(value);

  if (!Number.isInteger(scale)) {
    throw new Error(`BigDecimal ${label} 必须是整数`);
  }

  if (Math.abs(scale) > 100000) {
    throw new Error(`BigDecimal ${label} 超出支持范围：${scale}`);
  }

  return scale;
}

function parseDecimalText(text: string): DecimalParts {
  const trimmed = text.trim();
  const match = DECIMAL_PATTERN.exec(trimmed);

  if (!match) {
    throw new Error(`无法解析 BigDecimal：${text}`);
  }

  const sign = match[1] === '-' ? -1n : 1n;
  const integerPart = match[2] ?? '0';
  const fractionPart = match[3] ?? match[4] ?? '';
  const exponent = match[5] ? Number.parseInt(match[5], 10) : 0;
  const digits = `${integerPart}${fractionPart}`.replace(/^0+(?=\d)/, '');

  return {
    unscaled: BigInt(digits || '0') * sign,
    scale: normalizeDecimalScale(fractionPart.length - exponent, 'scale'),
  };
}

function parseDecimalInput(value: unknown): DecimalParts {
  if (value === null || value === undefined) {
    return { unscaled: 0n, scale: 0 };
  }

  if (typeof value === 'bigint') {
    return { unscaled: value, scale: 0 };
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`无法解析 BigDecimal：${String(value)}`);
    }

    return parseDecimalText(String(value));
  }

  if (typeof value === 'string') {
    return parseDecimalText(value);
  }

  if (typeof value === 'object') {
    return parseDecimalText(String(value));
  }

  throw new Error(`无法解析 BigDecimal：${String(value)}`);
}

function gcdBigInt(left: bigint, right: bigint): bigint {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;

  while (b !== 0n) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }

  return a;
}

function compareDecimalParts(left: DecimalParts, right: DecimalParts): number {
  const maxScale = Math.max(left.scale, right.scale);
  const leftValue =
    left.scale === maxScale ? left.unscaled : left.unscaled * pow10BigInt(maxScale - left.scale);
  const rightValue =
    right.scale === maxScale
      ? right.unscaled
      : right.unscaled * pow10BigInt(maxScale - right.scale);

  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
}

function roundQuotient(numerator: bigint, denominator: bigint, mode: number): bigint {
  if (denominator === 0n) {
    throw new Error('BigDecimal 除数不能为 0');
  }

  const negative = numerator < 0n !== denominator < 0n;
  const absNumerator = numerator < 0n ? -numerator : numerator;
  const absDenominator = denominator < 0n ? -denominator : denominator;
  const quotient = absNumerator / absDenominator;
  const remainder = absNumerator % absDenominator;
  let result = quotient;

  if (remainder !== 0n) {
    let increment = false;

    switch (mode) {
      case 0:
        increment = true;
        break;
      case 1:
        increment = false;
        break;
      case 2:
        increment = !negative;
        break;
      case 3:
        increment = negative;
        break;
      case 4:
        increment = remainder * 2n >= absDenominator;
        break;
      case 5:
        increment = remainder * 2n > absDenominator;
        break;
      case 6: {
        const twice = remainder * 2n;
        increment = twice > absDenominator || (twice === absDenominator && (quotient & 1n) === 1n);
        break;
      }
      case 7:
        throw new ArithmeticException('BigDecimal 舍入模式 UNNECESSARY 不允许丢弃非零尾数');
      default:
        throw new Error(`不支持的舍入模式：${mode}`);
    }

    if (increment) {
      result += 1n;
    }
  }

  return negative ? -result : result;
}

function exactDivideDecimalParts(dividend: DecimalParts, divisor: DecimalParts): DecimalParts {
  if (divisor.unscaled === 0n) {
    throw new Error('BigDecimal 除数不能为 0');
  }

  const shift = divisor.scale - dividend.scale;
  let numerator = dividend.unscaled;
  let denominator = divisor.unscaled;

  if (shift >= 0) {
    numerator *= pow10BigInt(shift);
  } else {
    denominator *= pow10BigInt(-shift);
  }

  if (denominator < 0n) {
    denominator = -denominator;
    numerator = -numerator;
  }

  const divisorGcd = gcdBigInt(numerator, denominator);
  numerator /= divisorGcd;
  denominator /= divisorGcd;

  let remaining = denominator;
  let twos = 0;
  let fives = 0;

  while (remaining % 2n === 0n) {
    remaining /= 2n;
    twos += 1;
  }

  while (remaining % 5n === 0n) {
    remaining /= 5n;
    fives += 1;
  }

  if (remaining !== 1n) {
    throw new Error('BigDecimal 除法结果不是有限小数，请指定 scale 与 roundingMode');
  }

  const scale = Math.max(twos, fives);
  const unscaled = numerator * 2n ** BigInt(scale - twos) * 5n ** BigInt(scale - fives);

  return { unscaled, scale };
}

class RoundingModeValue {
  constructor(
    private readonly modeName: string,
    private readonly modeOrdinal: number,
  ) {}

  name(): string {
    return this.modeName;
  }

  ordinal(): number {
    return this.modeOrdinal;
  }

  toString(): string {
    return this.modeName;
  }

  valueOf(): number {
    return this.modeOrdinal;
  }
}

class RoundingModeClass {
  static readonly UP = new RoundingModeValue('UP', 0);
  static readonly DOWN = new RoundingModeValue('DOWN', 1);
  static readonly CEILING = new RoundingModeValue('CEILING', 2);
  static readonly FLOOR = new RoundingModeValue('FLOOR', 3);
  static readonly HALF_UP = new RoundingModeValue('HALF_UP', 4);
  static readonly HALF_DOWN = new RoundingModeValue('HALF_DOWN', 5);
  static readonly HALF_EVEN = new RoundingModeValue('HALF_EVEN', 6);
  static readonly UNNECESSARY = new RoundingModeValue('UNNECESSARY', 7);
}

function roundingModeFromName(value: string): number {
  const normalized = value
    .trim()
    .toUpperCase()
    .replace(/^ROUND_/, '');
  const index = ROUNDING_MODE_NAMES.indexOf(normalized as (typeof ROUNDING_MODE_NAMES)[number]);

  if (index < 0) {
    throw new Error(`不支持的舍入模式：${value}`);
  }

  return index;
}

function resolveRoundingModeValue(value: unknown, fallback = 4): number {
  if (value === undefined || value === null) {
    return fallback;
  }

  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= 0 && value <= 7) {
      return value;
    }

    throw new Error(`不支持的舍入模式：${String(value)}`);
  }

  if (typeof value === 'string') {
    return roundingModeFromName(value);
  }

  if (typeof value === 'object') {
    const record = value as {
      ordinal?: () => unknown;
      name?: (() => unknown) | string;
      __name?: unknown;
      value?: unknown;
      toString?: () => string;
    };

    if (typeof record.ordinal === 'function') {
      const ordinal = Number(record.ordinal());

      if (Number.isInteger(ordinal) && ordinal >= 0 && ordinal <= 7) {
        return ordinal;
      }
    }

    if (typeof record.name === 'function') {
      const name = record.name();

      if (typeof name === 'string') {
        return roundingModeFromName(name);
      }
    }

    if (typeof record.name === 'string') {
      return roundingModeFromName(record.name);
    }

    if (typeof record.__name === 'string') {
      return roundingModeFromName(record.__name);
    }

    if (typeof record.value === 'number') {
      return resolveRoundingModeValue(record.value, fallback);
    }

    const text = String(value);

    if (text && text !== '[object Object]') {
      return roundingModeFromName(text);
    }
  }

  throw new Error(`不支持的舍入模式：${String(value)}`);
}

class ArithmeticException extends Error {
  name = 'ArithmeticException';
}

class MathContextClass {
  static readonly UNLIMITED = new MathContextClass(0);
  static readonly DECIMAL32 = new MathContextClass(7, RoundingModeClass.HALF_EVEN);
  static readonly DECIMAL64 = new MathContextClass(16, RoundingModeClass.HALF_EVEN);
  static readonly DECIMAL128 = new MathContextClass(34, RoundingModeClass.HALF_EVEN);

  private readonly digits: number;
  private readonly mode: RoundingModeValue;

  constructor(precision: unknown, roundingMode?: unknown) {
    const match =
      typeof precision === 'string'
        ? /^precision=(\d+) roundingMode=([A-Z_]+)$/.exec(precision)
        : null;
    this.digits = normalizeDecimalScale(match?.[1] ?? precision, 'precision');
    if (this.digits < 0) throw new RangeError('MathContext precision 不能为负数');
    this.mode =
      RoundingModeClass[ROUNDING_MODE_NAMES[resolveRoundingModeValue(match?.[2] ?? roundingMode)]];
  }

  getPrecision(): number {
    return this.digits;
  }

  getRoundingMode(): RoundingModeValue {
    return this.mode;
  }

  toString(): string {
    return `precision=${this.digits} roundingMode=${this.mode}`;
  }
}

function decimalContext(value: unknown): MathContextClass {
  if (!(value instanceof MathContextClass)) throw new TypeError('BigDecimal 需要 MathContext');
  return value;
}

/** 从上界开始迭代，返回不超过平方根的最大整数。 */
function integerSquareRoot(value: bigint): bigint {
  if (value < 2n) return value;
  let root = 1n << BigInt(Math.ceil(value.toString(2).length / 2));
  for (;;) {
    const next = (root + value / root) / 2n;
    if (next >= root) return root;
    root = next;
  }
}

class BigDecimalClass {
  private readonly unscaled: bigint;
  private readonly scaleValue: number;

  static readonly ZERO = new BigDecimalClass(0);
  static readonly ONE = new BigDecimalClass(1);
  static readonly TEN = new BigDecimalClass(10);
  static readonly ROUND_UP = 0;
  static readonly ROUND_DOWN = 1;
  static readonly ROUND_CEILING = 2;
  static readonly ROUND_FLOOR = 3;
  static readonly ROUND_HALF_UP = 4;
  static readonly ROUND_HALF_DOWN = 5;
  static readonly ROUND_HALF_EVEN = 6;
  static readonly ROUND_UNNECESSARY = 7;

  constructor(value?: unknown, parts?: DecimalParts) {
    if (parts) {
      this.unscaled = parts.unscaled;
      this.scaleValue = normalizeDecimalScale(parts.scale, 'scale');
      return;
    }

    if (typeof value === 'object' && value !== null && value instanceof BigDecimalClass) {
      this.unscaled = value.unscaled;
      this.scaleValue = value.scaleValue;
      return;
    }

    const parsed = parseDecimalInput(value);
    this.unscaled = parsed.unscaled;
    this.scaleValue = parsed.scale;
  }

  private static fromParts(parts: DecimalParts): BigDecimalClass {
    return new BigDecimalClass(undefined, parts);
  }

  private static partsOf(value: unknown): DecimalParts {
    if (value instanceof BigDecimalClass) {
      return { unscaled: value.unscaled, scale: value.scaleValue };
    }

    return parseDecimalInput(value);
  }

  static valueOf(value: unknown): BigDecimalClass {
    return new BigDecimalClass(value);
  }

  add(other: unknown): BigDecimalClass {
    const left = BigDecimalClass.partsOf(this);
    const right = BigDecimalClass.partsOf(other);
    const maxScale = Math.max(left.scale, right.scale);
    const leftValue =
      left.scale === maxScale ? left.unscaled : left.unscaled * pow10BigInt(maxScale - left.scale);
    const rightValue =
      right.scale === maxScale
        ? right.unscaled
        : right.unscaled * pow10BigInt(maxScale - right.scale);

    return BigDecimalClass.fromParts({
      unscaled: leftValue + rightValue,
      scale: maxScale,
    });
  }

  subtract(other: unknown): BigDecimalClass {
    const left = BigDecimalClass.partsOf(this);
    const right = BigDecimalClass.partsOf(other);
    const maxScale = Math.max(left.scale, right.scale);
    const leftValue =
      left.scale === maxScale ? left.unscaled : left.unscaled * pow10BigInt(maxScale - left.scale);
    const rightValue =
      right.scale === maxScale
        ? right.unscaled
        : right.unscaled * pow10BigInt(maxScale - right.scale);

    return BigDecimalClass.fromParts({
      unscaled: leftValue - rightValue,
      scale: maxScale,
    });
  }

  multiply(other: unknown): BigDecimalClass {
    const left = BigDecimalClass.partsOf(this);
    const right = BigDecimalClass.partsOf(other);

    return BigDecimalClass.fromParts({
      unscaled: left.unscaled * right.unscaled,
      scale: left.scale + right.scale,
    });
  }

  divide(other: unknown, scaleOrRounding?: unknown, roundingMode?: unknown): BigDecimalClass {
    const dividend = BigDecimalClass.partsOf(this);
    const divisor = BigDecimalClass.partsOf(other);

    if (divisor.unscaled === 0n) {
      throw new Error('BigDecimal 除数不能为 0');
    }

    if (arguments.length <= 1 || (scaleOrRounding === undefined && roundingMode === undefined)) {
      return BigDecimalClass.fromParts(exactDivideDecimalParts(dividend, divisor));
    }

    let targetScale: number;
    let modeInput: unknown;

    if (arguments.length === 2) {
      targetScale = dividend.scale;
      modeInput = scaleOrRounding;
    } else {
      targetScale = normalizeDecimalScale(scaleOrRounding, 'scale');
      modeInput = roundingMode;
    }

    const mode = resolveRoundingModeValue(modeInput);
    const shift = divisor.scale - dividend.scale + targetScale;
    let numerator = dividend.unscaled;
    let denominator = divisor.unscaled;

    if (shift >= 0) {
      numerator *= pow10BigInt(shift);
    } else {
      denominator *= pow10BigInt(-shift);
    }

    return BigDecimalClass.fromParts({
      unscaled: roundQuotient(numerator, denominator, mode),
      scale: targetScale,
    });
  }

  compareTo(other: unknown): number {
    return compareDecimalParts(BigDecimalClass.partsOf(this), BigDecimalClass.partsOf(other));
  }

  setScale(scale: unknown, roundingMode?: unknown): BigDecimalClass {
    const targetScale = normalizeDecimalScale(scale, 'scale');
    const mode = resolveRoundingModeValue(roundingMode);

    if (targetScale === this.scaleValue) {
      return new BigDecimalClass(this);
    }

    if (targetScale > this.scaleValue) {
      return BigDecimalClass.fromParts({
        unscaled: this.unscaled * pow10BigInt(targetScale - this.scaleValue),
        scale: targetScale,
      });
    }

    return BigDecimalClass.fromParts({
      unscaled: roundQuotient(this.unscaled, pow10BigInt(this.scaleValue - targetScale), mode),
      scale: targetScale,
    });
  }

  scale(): number {
    return this.scaleValue;
  }

  precision(): number {
    if (this.unscaled === 0n) {
      return 1;
    }

    const digits = (this.unscaled < 0n ? -this.unscaled : this.unscaled).toString();
    return digits.length;
  }

  signum(): number {
    return this.unscaled === 0n ? 0 : this.unscaled > 0n ? 1 : -1;
  }

  negate(): BigDecimalClass {
    return BigDecimalClass.fromParts({ unscaled: -this.unscaled, scale: this.scaleValue });
  }

  abs(): BigDecimalClass {
    return BigDecimalClass.fromParts({
      unscaled: this.unscaled < 0n ? -this.unscaled : this.unscaled,
      scale: this.scaleValue,
    });
  }

  max(other: unknown): BigDecimalClass {
    return this.compareTo(other) >= 0 ? new BigDecimalClass(this) : new BigDecimalClass(other);
  }

  min(other: unknown): BigDecimalClass {
    return this.compareTo(other) <= 0 ? new BigDecimalClass(this) : new BigDecimalClass(other);
  }

  pow(exponent: unknown): BigDecimalClass {
    const count = Number(exponent);

    if (!Number.isInteger(count) || count < 0 || count > 10000) {
      throw new Error(`BigDecimal pow 参数无效：${String(exponent)}`);
    }

    return BigDecimalClass.fromParts({
      unscaled: this.unscaled ** BigInt(count),
      scale: this.scaleValue * count,
    });
  }

  doubleValue(): number {
    return Number(this.toPlainString());
  }

  floatValue(): number {
    return Number(this.toPlainString());
  }

  private truncatedInteger(): bigint {
    if (this.scaleValue > 0) {
      return this.unscaled / pow10BigInt(this.scaleValue);
    }

    if (this.scaleValue < 0) {
      return this.unscaled * pow10BigInt(-this.scaleValue);
    }

    return this.unscaled;
  }

  intValue(): number {
    return Number(this.truncatedInteger());
  }

  longValue(): number {
    return Number(this.truncatedInteger());
  }

  stripTrailingZeros(): BigDecimalClass {
    if (this.unscaled === 0n) {
      return new BigDecimalClass(0);
    }

    let unscaled = this.unscaled;
    let scale = this.scaleValue;

    while (unscaled % 10n === 0n) {
      unscaled /= 10n;
      scale -= 1;
    }

    return BigDecimalClass.fromParts({ unscaled, scale });
  }

  toPlainString(): string {
    const negative = this.unscaled < 0n;
    const digits = (negative ? -this.unscaled : this.unscaled).toString();
    const sign = negative ? '-' : '';

    if (this.scaleValue <= 0) {
      if (digits === '0') {
        return '0';
      }

      return `${sign}${digits}${'0'.repeat(-this.scaleValue)}`;
    }

    if (digits.length <= this.scaleValue) {
      return `${sign}0.${'0'.repeat(this.scaleValue - digits.length)}${digits}`;
    }

    const split = digits.length - this.scaleValue;
    return `${sign}${digits.slice(0, split)}.${digits.slice(split)}`;
  }

  toString(): string {
    return this.toPlainString();
  }

  divideToIntegralValue(other: unknown, context = MathContextClass.UNLIMITED): BigDecimalClass {
    const divisor = new BigDecimalClass(other);
    if (!divisor.signum()) throw new ArithmeticException('BigDecimal 除数不能为 0');
    const precision = decimalContext(context).getPrecision();
    const preferred = this.scaleValue - divisor.scaleValue;
    const integer = this.divide(divisor, 0, RoundingModeClass.DOWN);
    if (!integer.signum()) return integer.setScale(preferred);
    const minimum = integer.stripTrailingZeros().scale();
    const maximum = precision ? precision - integer.precision() : Infinity;
    if (maximum < minimum) throw new ArithmeticException('BigDecimal 整数商超出精度');
    return integer.setScale(
      Math.max(minimum, Math.min(preferred, maximum)),
      RoundingModeClass.UNNECESSARY,
    );
  }

  remainder(other: unknown, context = MathContextClass.UNLIMITED): BigDecimalClass {
    const divisor = new BigDecimalClass(other);
    return this.subtract(this.divideToIntegralValue(divisor, context).multiply(divisor));
  }

  sqrt(context: unknown): BigDecimalClass {
    const mc = decimalContext(context);
    if (this.unscaled < 0n) throw new ArithmeticException('BigDecimal 负数没有实数平方根');
    const preferred = Math.trunc(this.scaleValue / 2);
    if (!this.unscaled) return BigDecimalClass.ZERO.setScale(preferred);
    const precision = mc.getPrecision();
    const exponent = Math.floor((this.precision() - this.scaleValue - 1) / 2);
    const scale = precision ? precision - 1 - exponent : Math.ceil(this.scaleValue / 2);
    const shift = 2 * scale - this.scaleValue;
    const numerator = this.unscaled * pow10BigInt(Math.max(0, shift));
    const denominator = pow10BigInt(Math.max(0, -shift));
    let root = integerSquareRoot(numerator / denominator);
    if (root * root * denominator !== numerator) {
      const mode = mc.getRoundingMode().ordinal();
      if (!precision || mode === 7) throw new ArithmeticException('BigDecimal 平方根需要舍入');
      // 比较原数与 (root + 0.5)²，避免先转换为浮点数或二次舍入。
      const delta = 4n * numerator - (2n * root + 1n) ** 2n * denominator;
      const fraction = delta < 0n ? 1n : delta > 0n ? 3n : 2n;
      root = roundQuotient(4n * root + fraction, 4n, mode);
    }
    const result = BigDecimalClass.fromParts({ unscaled: root, scale }).round(mc);
    if (result.scale() <= preferred) return result;
    return result.setScale(
      Math.max(preferred, result.stripTrailingZeros().scale()),
      RoundingModeClass.UNNECESSARY,
    );
  }

  round(context: unknown): BigDecimalClass {
    const mc = decimalContext(context);
    const precision = mc.getPrecision();
    const excess = this.precision() - precision;
    if (!precision || excess <= 0) return this;
    const result = this.setScale(this.scaleValue - excess, mc.getRoundingMode());
    // 9.99 按两位有效数字舍入时进位成 10，须再移除一个零。
    return result.precision() > precision
      ? result.setScale(result.scale() - 1, RoundingModeClass.UNNECESSARY)
      : result;
  }

  toBigInteger(): BigIntegerClass {
    return new BigIntegerClass(this.truncatedInteger());
  }

  private exactInteger(bits?: number): bigint {
    const integer = this.truncatedInteger();
    if (this.scaleValue > 0 && this.unscaled % pow10BigInt(this.scaleValue) !== 0n) {
      throw new ArithmeticException('BigDecimal 精确转换需要舍入');
    }
    if (bits && BigInt.asIntN(bits, integer) !== integer) {
      throw new ArithmeticException(`BigDecimal 超出 ${bits} 位整数范围`);
    }
    return integer;
  }

  toBigIntegerExact(): BigIntegerClass {
    return new BigIntegerClass(this.exactInteger());
  }

  byteValueExact(): number {
    return Number(this.exactInteger(8));
  }

  shortValueExact(): number {
    return Number(this.exactInteger(16));
  }

  intValueExact(): number {
    return Number(this.exactInteger(32));
  }

  longValueExact(): number | bigint {
    const integer = this.exactInteger(64);
    return Number.isSafeInteger(Number(integer)) ? Number(integer) : integer;
  }

  ulp(): BigDecimalClass {
    return BigDecimalClass.fromParts({ unscaled: 1n, scale: this.scaleValue });
  }
}

class SecureRandomClass {
  nextBytes(target: unknown): void {
    if (Array.isArray(target)) {
      for (let index = 0; index < target.length; index += 1) {
        target[index] = Math.floor(Math.random() * 256);
      }
    }
  }

  nextInt(bound?: unknown): number {
    const limit = Number(bound);
    return Number.isFinite(limit) && limit > 0
      ? Math.floor(Math.random() * limit)
      : Math.floor(Math.random() * 4294967296);
  }

  generateSeed(length: unknown): ByteList {
    const count = Math.max(0, Math.floor(Number(length) || 0));
    const bytes: ByteList = [];

    for (let index = 0; index < count; index += 1) {
      bytes.push(Math.floor(Math.random() * 256));
    }

    return bytes;
  }
}

class ByteArrayInputStreamClass {
  private readonly bytes: ByteList;
  private position = 0;

  constructor(data?: unknown) {
    this.bytes = toByteList(data);
  }

  read(target?: unknown, offset?: unknown, length?: unknown): number {
    if (this.position >= this.bytes.length) {
      return -1;
    }

    if (!Array.isArray(target)) {
      return this.bytes[this.position++] ?? -1;
    }

    const start = Math.max(0, Math.floor(Number(offset) || 0));
    const max =
      length === undefined ? target.length - start : Math.max(0, Math.floor(Number(length) || 0));
    const count = Math.min(max, this.bytes.length - this.position);

    for (let index = 0; index < count; index += 1) {
      target[start + index] = this.bytes[this.position + index] ?? 0;
    }

    this.position += count;
    return count;
  }

  available(): number {
    return this.bytes.length - this.position;
  }

  close(): void {
    // 内存流无需关闭
  }
}

class ByteArrayOutputStreamClass {
  bytes: ByteList = [];

  write(data: unknown, offset?: unknown, length?: unknown): void {
    if (typeof data === 'number') {
      this.bytes.push(data & 0xff);
      return;
    }

    const source = toByteList(data);
    const start = Math.max(0, Math.floor(Number(offset) || 0));
    const end =
      length === undefined ? source.length : start + Math.max(0, Math.floor(Number(length) || 0));

    for (let index = start; index < end && index < source.length; index += 1) {
      this.bytes.push(source[index] ?? 0);
    }
  }

  toByteArray(): ByteList {
    return this.bytes.slice();
  }

  size(): number {
    return this.bytes.length;
  }

  toString(charset?: unknown): string {
    return bytesToTextWithCharset(this.bytes, charset);
  }

  close(): void {
    // 内存流无需关闭
  }
}

class InputStreamReaderClass {
  private readonly stream: unknown;
  private readonly charset: unknown;
  private text: string | null = null;
  private lines: string[] | null = null;
  private lineIndex = 0;
  private charIndex = 0;

  constructor(stream: unknown, charset?: unknown) {
    this.stream = stream;
    this.charset = charset;
  }

  private readText(): string {
    if (this.text !== null) {
      return this.text;
    }

    if (this.stream && typeof this.stream === 'object') {
      const record = this.stream as {
        bytes?: unknown;
        read?: unknown;
        available?: unknown;
      };
      const bytes: ByteList = [];

      if (Array.isArray(record.bytes)) {
        bytes.push(...toByteList(record.bytes));
      } else if (typeof record.read === 'function') {
        const read = record.read as (
          this: unknown,
          target?: number[],
          offset?: number,
          length?: number,
        ) => number;
        const one: number[] = [0];
        let ended = false;

        for (let count = 0; count < BYTE_LIST_MAX_BYTES; count += 1) {
          const next = read.call(record, one, 0, 1);

          if (typeof next !== 'number' || !Number.isFinite(next) || next <= 0) {
            ended = true;
            break;
          }

          bytes.push(one[0] ?? 0);
        }

        if (!ended) {
          throw new Error(
            `字节流超过上限 ${Math.round(BYTE_LIST_MAX_BYTES / (1024 * 1024))}MB，已放弃读取`,
          );
        }
      } else {
        bytes.push(...toByteList(this.stream));
      }

      this.text = bytesToTextWithCharset(bytes, this.charset);
    } else {
      this.text = String(this.stream ?? '');
    }

    return this.text;
  }

  readLine(): string | null {
    if (this.lines === null) {
      this.lines = this.readText().split(/\r\n|\r|\n/);
    }

    if (this.lineIndex >= this.lines.length) {
      return null;
    }

    const line = this.lines[this.lineIndex] ?? '';
    this.lineIndex += 1;
    return line;
  }

  read(): number {
    const text = this.readText();

    if (this.charIndex >= text.length) {
      return -1;
    }

    const code = text.charCodeAt(this.charIndex);
    this.charIndex += 1;
    return code;
  }

  close(): void {
    const stream = this.stream as { close?: () => void } | null;

    if (stream && typeof stream.close === 'function') {
      stream.close();
    }
  }
}

class BufferedReaderClass {
  private readonly reader: InputStreamReaderClass;

  constructor(reader: unknown) {
    this.reader =
      reader instanceof InputStreamReaderClass
        ? reader
        : new InputStreamReaderClass(reader, 'UTF-8');
  }

  readLine(): string | null {
    return this.reader.readLine();
  }

  read(): number {
    return this.reader.read();
  }

  close(): void {
    this.reader.close();
  }
}

class ByteBufferClass {
  private readonly buffer: number[];
  private position = 0;
  private limit: number;

  constructor(capacity: number) {
    this.buffer = new Array(capacity).fill(0);
    this.limit = capacity;
  }

  static allocate(capacity: unknown): ByteBufferClass {
    return new ByteBufferClass(Math.max(0, Math.floor(Number(capacity) || 0)));
  }

  private ensure(need: number): void {
    while (this.buffer.length < this.position + need) {
      this.buffer.push(0);
    }
  }

  put(value: unknown): ByteBufferClass {
    if (typeof value === 'number') {
      this.ensure(1);
      this.buffer[this.position] = value & 0xff;
      this.position += 1;
      return this;
    }

    const bytes = toByteList(value);
    this.ensure(bytes.length);

    for (const byte of bytes) {
      this.buffer[this.position] = byte & 0xff;
      this.position += 1;
    }

    return this;
  }

  putInt(value: unknown): ByteBufferClass {
    const number = Number(value) >>> 0;
    this.ensure(4);
    this.buffer[this.position] = (number >>> 24) & 0xff;
    this.buffer[this.position + 1] = (number >>> 16) & 0xff;
    this.buffer[this.position + 2] = (number >>> 8) & 0xff;
    this.buffer[this.position + 3] = number & 0xff;
    this.position += 4;
    return this;
  }

  putShort(value: unknown): ByteBufferClass {
    const number = Number(value) & 0xffff;
    this.ensure(2);
    this.buffer[this.position] = (number >>> 8) & 0xff;
    this.buffer[this.position + 1] = number & 0xff;
    this.position += 2;
    return this;
  }

  flip(): ByteBufferClass {
    this.limit = this.position;
    this.position = 0;
    return this;
  }

  rewind(): ByteBufferClass {
    this.position = 0;
    return this;
  }

  remaining(): number {
    return this.limit - this.position;
  }

  array(): number[] {
    return this.buffer.slice(0, this.limit);
  }

  get(index?: unknown): number {
    if (index === undefined) {
      const value = this.buffer[this.position] ?? 0;
      this.position += 1;
      return value & 0xff;
    }

    return (this.buffer[Number(index)] ?? 0) & 0xff;
  }
}

const charsetInstances = new Map<string, CharsetClass>();

class CharsetClass {
  private readonly label: string;

  constructor(name?: unknown) {
    this.label = name === undefined || name === null || name === '' ? 'UTF-8' : String(name);
  }

  static forName(name: unknown): CharsetClass {
    const key = String(name ?? 'UTF-8').toUpperCase();
    const cached = charsetInstances.get(key);

    if (cached) {
      return cached;
    }

    const created = new CharsetClass(key);
    charsetInstances.set(key, created);
    return created;
  }

  static isSupported(): boolean {
    return true;
  }

  static defaultCharset(): CharsetClass {
    return CharsetClass.forName('UTF-8');
  }

  name(): string {
    return this.label;
  }

  toString(): string {
    return this.label;
  }
}

const StandardCharsetsClass = {
  ISO_8859_1: CharsetClass.forName('ISO-8859-1'),
  US_ASCII: CharsetClass.forName('US-ASCII'),
  UTF_8: CharsetClass.forName('UTF-8'),
  UTF_16: CharsetClass.forName('UTF-16'),
  UTF_16BE: CharsetClass.forName('UTF-16BE'),
  UTF_16LE: CharsetClass.forName('UTF-16LE'),
};

class UrlClass {
  private readonly raw: string;

  constructor(value?: unknown) {
    this.raw = String(value ?? '');
  }

  getProtocol(): string {
    const match = /^([a-z][a-z0-9+.-]*):/i.exec(this.raw);
    return match ? (match[1] ?? '').toLowerCase() : '';
  }

  getHost(): string {
    const match = /^[a-z][a-z0-9+.-]*:\/\/([^/:?#]+)/i.exec(this.raw);
    return match ? (match[1] ?? '') : '';
  }

  getPath(): string {
    const match = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/[^?#]*)?/i.exec(this.raw);
    return match && match[1] ? match[1] : '';
  }

  toString(): string {
    return this.raw;
  }
}

const GsonBridge = {
  toJson: (value: unknown): string => {
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  },
  fromJson: (value: unknown): unknown => {
    try {
      return JSON.parse(String(value ?? ''));
    } catch {
      return null;
    }
  },
  fromJsonObject: (value: unknown): unknown => {
    try {
      return JSON.parse(String(value ?? ''));
    } catch {
      return null;
    }
  },
};

const HutoolBase64 = {
  encode: (value: unknown): string => base64EncodeList(value),
  decodeStr: (value: unknown, charset?: unknown): string =>
    bytesToTextWithCharset(base64DecodeList(value), charset),
  decode: (value: unknown): ByteList => base64DecodeList(value),
};

const HutoolHexUtil = {
  encodeHexStr: (value: unknown): string => hexEncodeList(value),
  decodeHexStr: (value: unknown): string => bytesToText(hexDecodeList(value)),
};

const HutoolDigestUtil = {
  md5Hex: (value: unknown): string => md5Hex(String(value ?? '')),
  md5: (value: unknown): string => md5Hex(String(value ?? '')),
  sha1Hex: (value: unknown): string => {
    const output = digestBytes('SHA-1', utf8Encode(String(value ?? '')));
    return output ? hexEncodeList(Array.from(output)) : '';
  },
  sha256Hex: (value: unknown): string => {
    const output = digestBytes('SHA-256', utf8Encode(String(value ?? '')));
    return output ? hexEncodeList(Array.from(output)) : '';
  },
};

const HutoolSecureUtil = {
  md5Hex: (value: unknown): string => md5Hex(String(value ?? '')),
  sha1Hex: (value: unknown): string => HutoolDigestUtil.sha1Hex(value),
  sha256Hex: (value: unknown): string => HutoolDigestUtil.sha256Hex(value),
};

// ---------------------------------------------------------------- Packages 与导入

function createJsoupBridge(): Record<string, unknown> {
  const wrapNode = (node: HtmlNode): Record<string, unknown> => ({
    __legadoNode: node,
    text: () => textOf(node),
    ownText: () => ownTextOf(node),
    attr: (name: unknown) => attributeOf(node, String(name ?? '')) ?? '',
    hasAttr: (name: unknown) => attributeOf(node, String(name ?? '')) !== undefined,
    select: (selector: unknown) => wrapNodes(selectNodes(node, String(selector ?? ''))),
    outerHtml: () => outerHtmlOf(node),
    html: () => innerHtmlOf(node),
    tagName: () => (node.rawTagName ?? '').toLowerCase(),
    children: () => wrapNodes((node.children ?? []) as unknown as HtmlNode[]),
    toString: () => textOf(node),
  });

  const wrapNodes = (nodes: HtmlNode[]): Record<string, unknown>[] => {
    const list = nodes.map((node) => wrapNode(node));
    const define = (name: string, value: unknown) => {
      Object.defineProperty(list, name, { value, enumerable: false, configurable: true });
    };

    define('size', () => list.length);
    define('isEmpty', () => list.length === 0);
    define('first', () => list[0] ?? null);
    define('last', () => list[list.length - 1] ?? null);
    define('get', (index: unknown) => list[Number(index)] ?? null);
    define('text', () =>
      nodes
        .map((node) => textOf(node))
        .filter((item) => item.length > 0)
        .join(' ')
        .trim(),
    );
    define('eachText', () => nodes.map((node) => textOf(node)));
    define('attr', (name: unknown) =>
      nodes[0] ? (attributeOf(nodes[0], String(name ?? '')) ?? '') : '',
    );
    define('html', () => (nodes[0] ? innerHtmlOf(nodes[0]) : ''));
    define('outerHtml', () => (nodes[0] ? outerHtmlOf(nodes[0]) : ''));
    define('select', (selector: unknown) =>
      wrapNodes(nodes.flatMap((node) => selectNodes(node, String(selector ?? '')))),
    );
    define('toArray', () => list.slice());
    define('toString', () => nodes.map((node) => outerHtmlOf(node)).join(''));
    return list;
  };

  class JsoupElementClass {
    private readonly tagNameValue: string;
    private readonly baseUriValue: string;
    private attrs: Record<string, string> = {};
    private textValue = '';
    private htmlValue = '';

    constructor(tag?: unknown, baseUri?: unknown) {
      this.tagNameValue = String(tag ?? 'div') || 'div';
      this.baseUriValue = baseUri === undefined || baseUri === null ? '' : String(baseUri);
    }

    attr(name: unknown, value?: unknown): unknown {
      const key = String(name ?? '');

      if (value !== undefined) {
        this.attrs[key] = String(value);
        return this;
      }

      return this.attrs[key] ?? '';
    }

    hasAttr(name: unknown): boolean {
      return Object.prototype.hasOwnProperty.call(this.attrs, String(name ?? ''));
    }

    text(value?: unknown): unknown {
      if (value !== undefined) {
        this.textValue = String(value);
        return this;
      }

      return this.textValue;
    }

    ownText(): string {
      return this.textValue;
    }

    html(value?: unknown): unknown {
      if (value !== undefined) {
        this.htmlValue = String(value);
        return this;
      }

      return this.htmlValue;
    }

    outerHtml(): string {
      const attrs = Object.keys(this.attrs)
        .map((key) => ` ${key}="${this.attrs[key] ?? ''}"`)
        .join('');
      return `<${this.tagNameValue}${attrs}>${this.htmlValue}</${this.tagNameValue}>`;
    }

    appendChild(child: unknown): this {
      const childHtml =
        child &&
        typeof child === 'object' &&
        typeof (child as { outerHtml?: unknown }).outerHtml === 'function'
          ? String((child as { outerHtml: () => string }).outerHtml())
          : String(child ?? '');
      this.htmlValue += childHtml;
      return this;
    }

    appendElement(tag: unknown): JsoupElementClass {
      const child = new JsoupElementClass(tag);
      this.appendChild(child);
      return child;
    }

    prependElement(tag: unknown): JsoupElementClass {
      const child = new JsoupElementClass(tag);
      this.htmlValue = child.outerHtml() + this.htmlValue;
      return child;
    }

    prependChild(child: unknown): this {
      const childHtml =
        child &&
        typeof child === 'object' &&
        typeof (child as { outerHtml?: unknown }).outerHtml === 'function'
          ? String((child as { outerHtml: () => string }).outerHtml())
          : String(child ?? '');
      this.htmlValue = childHtml + this.htmlValue;
      return this;
    }

    select(selector: unknown): Record<string, unknown>[] {
      return wrapNodes(selectNodes(parseHtml(this.outerHtml()), String(selector ?? '')));
    }

    baseUri(): string {
      return this.baseUriValue;
    }

    tagName(): string {
      return this.tagNameValue;
    }

    toString(): string {
      return this.outerHtml();
    }
  }

  function JsoupElementsClass(...items: unknown[]): Record<string, unknown>[] {
    const list = wrapNodes([]);
    const define = (name: string, value: unknown) => {
      Object.defineProperty(list, name, { value, enumerable: false, configurable: true });
    };

    define('add', (item: unknown) => {
      if (item !== undefined && item !== null) {
        list.push(item as Record<string, unknown>);
      }

      return true;
    });
    define('addAll', (values: unknown) => {
      if (Array.isArray(values)) {
        values.forEach((item) => list.push(item as Record<string, unknown>));
      }

      return list;
    });

    items.forEach((item) => {
      if (Array.isArray(item)) {
        item.forEach((entry) => list.push(entry as Record<string, unknown>));
      } else if (item !== undefined && item !== null) {
        list.push(item as Record<string, unknown>);
      }
    });
    return list;
  }

  const parseDocument = (html: unknown): Record<string, unknown> => {
    const source = String(html ?? '');
    const root = parseHtml(source);
    const doc = wrapNode(root);

    doc.select = (selector: unknown) => wrapNodes(selectNodes(root, String(selector ?? '')));
    doc.text = () => textOf(root);
    doc.html = () => innerHtmlOf(root) || source;
    doc.outerHtml = () => outerHtmlOf(root);
    doc.title = () => {
      const title = selectNodes(root, 'title')[0];
      return title ? textOf(title) : '';
    };
    doc.body = () => {
      const body = selectNodes(root, 'body')[0];
      return body ? wrapNode(body) : null;
    };
    doc.head = () => {
      const head = selectNodes(root, 'head')[0];
      return head ? wrapNode(head) : null;
    };
    doc.location = () => '';
    doc.baseUri = () => '';
    doc.charset = (charset?: unknown) => (charset === undefined ? 'UTF-8' : doc);
    doc.toString = () => outerHtmlOf(root);
    return doc;
  };

  const JsoupBridge = markJavaClassName(
    {
      parse: parseDocument,
      parseBodyFragment: parseDocument,
      clean: (html: unknown) => String(html ?? ''),
    },
    'Jsoup',
  );
  const JsoupConnection = markJavaClassName(
    {
      Method: {
        GET: 'GET',
        POST: 'POST',
        HEAD: 'HEAD',
        PUT: 'PUT',
        PATCH: 'PATCH',
        DELETE: 'DELETE',
        OPTIONS: 'OPTIONS',
        TRACE: 'TRACE',
      },
    },
    'Connection',
  );
  const DocumentClass = markJavaClassName(function Document(html?: unknown) {
    return parseDocument(html);
  }, 'Document');
  const TextNodeClass = markJavaClassName(function TextNode(text?: unknown) {
    let value = String(text ?? '');
    return {
      text: (next?: unknown) => {
        if (next !== undefined) {
          value = String(next);
        }

        return value;
      },
      toString: () => value,
      outerHtml: () => value,
    };
  }, 'TextNode');
  const ElementClass = markJavaClass(jclass(JsoupElementClass), 'Element');
  const ElementsClass = markJavaClassName(JsoupElementsClass, 'Elements');
  const JsoupNodes = markJavaPackage(
    { Element: ElementClass, Document: DocumentClass, TextNode: TextNodeClass },
    'org.jsoup.nodes',
  );
  const JsoupSelect = markJavaPackage({ Elements: ElementsClass }, 'org.jsoup.select');
  const JsoupPackage = markJavaPackage(
    {
      Jsoup: JsoupBridge,
      Connection: JsoupConnection,
      Element: ElementClass,
      Elements: ElementsClass,
      Document: DocumentClass,
      nodes: JsoupNodes,
      select: JsoupSelect,
    },
    'org.jsoup',
  );
  return markJavaPackage({ jsoup: JsoupPackage }, 'org');
}

const JavaLang = markJavaPackage(
  {
    String: markJavaClass(jclass(JavaString), 'String'),
    StringBuilder: markJavaClass(jclass(StringBuilder), 'StringBuilder'),
    StringBuffer: markJavaClass(jclass(StringBuilder), 'StringBuffer'),
    Integer: markJavaClass(IntegerClass, 'Integer'),
    Long: markJavaClass(LongClass, 'Long'),
    Double: markJavaClass(DoubleClass, 'Double'),
    Boolean: markJavaClass(BooleanClass, 'Boolean'),
    System: markJavaClass(SystemClass, 'System'),
    Thread: markJavaClass(ThreadClass, 'Thread'),
    Byte: markJavaClass({ TYPE: 'byte' }, 'Byte'),
    Math,
  },
  'java.lang',
);

const JavaUtilRegex = markJavaPackage(
  {
    Pattern: markJavaClass(JavaPatternClass, 'Pattern'),
    // Matcher 在 Java 里是接口，由 Pattern.matcher 产出；这里只暴露类型名占位
    Matcher: markJavaClass({}, 'Matcher'),
  },
  'java.util.regex',
);

const JavaUtil = markJavaPackage(
  {
    Base64: markJavaClass(jclass(Base64Class), 'Base64'),
    Arrays: markJavaClass(ArraysClass, 'Arrays'),
    Collections: markJavaClass(jclass(CollectionsClass), 'Collections'),
    UUID: markJavaClass(UuidClass, 'UUID'),
    Date: markJavaClass(jclass(DateClass), 'Date'),
    Random: markJavaClass(jclass(RandomClass), 'Random'),
    HashMap: markJavaClass(jclass(HashMapClass), 'HashMap'),
    LinkedHashMap: markJavaClass(jclass(HashMapClass), 'LinkedHashMap'),
    ArrayList: markJavaClass(jclass(ArrayListClass), 'ArrayList'),
    List: markJavaClass({}, 'List'),
    Map: markJavaClass({}, 'Map'),
    regex: JavaUtilRegex,
  },
  'java.util',
);

const JavaIo = markJavaPackage(
  {
    ByteArrayInputStream: markJavaClass(jclass(ByteArrayInputStreamClass), 'ByteArrayInputStream'),
    ByteArrayOutputStream: markJavaClass(
      jclass(ByteArrayOutputStreamClass),
      'ByteArrayOutputStream',
    ),
    InputStreamReader: markJavaClass(jclass(InputStreamReaderClass), 'InputStreamReader'),
    BufferedReader: markJavaClass(jclass(BufferedReaderClass), 'BufferedReader'),
  },
  'java.io',
);

const JavaNioCharset = markJavaPackage(
  {
    Charset: markJavaClass(jclass(CharsetClass), 'Charset'),
    StandardCharsets: markJavaClass(StandardCharsetsClass, 'StandardCharsets'),
  },
  'java.nio.charset',
);

const JavaNio = markJavaPackage(
  {
    charset: JavaNioCharset,
    ByteBuffer: markJavaClass(jclass(ByteBufferClass), 'ByteBuffer'),
  },
  'java.nio',
);

const JavaMath = markJavaPackage(
  {
    BigInteger: markJavaClass(jclass(BigIntegerClass), 'BigInteger'),
    BigDecimal: markJavaClass(jclass(BigDecimalClass), 'BigDecimal'),
    MathContext: markJavaClass(jclass(MathContextClass), 'MathContext'),
    RoundingMode: markJavaClass(RoundingModeClass, 'RoundingMode'),
  },
  'java.math',
);

const JavaNet = markJavaPackage(
  {
    URLEncoder: markJavaClass(UrlEncoderClass, 'URLEncoder'),
    URLDecoder: markJavaClass(UrlDecoderClass, 'URLDecoder'),
    URL: markJavaClass(jclass(UrlClass), 'URL'),
  },
  'java.net',
);

const JavaSecurity = markJavaPackage(
  {
    MessageDigest: markJavaClass(MessageDigestClass, 'MessageDigest'),
    SecureRandom: markJavaClass(jclass(SecureRandomClass), 'SecureRandom'),
  },
  'java.security',
);

const JavaText = markJavaPackage(
  {
    SimpleDateFormat: markJavaClass(jclass(SimpleDateFormat), 'SimpleDateFormat'),
  },
  'java.text',
);

const CryptoSpec = markJavaPackage(
  {
    SecretKeySpec: markJavaClass(jclass(SecretKeySpec), 'SecretKeySpec'),
    IvParameterSpec: markJavaClass(jclass(IvParameterSpec), 'IvParameterSpec'),
  },
  'javax.crypto.spec',
);

const JavaxCrypto = markJavaPackage(
  {
    Cipher: markJavaClass(jclass(CipherClass), 'Cipher'),
    Mac: markJavaClass(jclass(MacClass), 'Mac'),
    spec: CryptoSpec,
  },
  'javax.crypto',
);

const JavaxXmlBind = markJavaPackage(
  {
    DatatypeConverter: markJavaClass(DatatypeConverterClass, 'DatatypeConverter'),
  },
  'javax.xml.bind',
);

const JavaxXml = markJavaPackage(
  {
    bind: JavaxXmlBind,
  },
  'javax.xml',
);

const Javax = markJavaPackage(
  {
    crypto: JavaxCrypto,
    xml: JavaxXml,
  },
  'javax',
);

const AndroidUtil = markJavaPackage(
  {
    Base64: markJavaClass(Base64Class, 'Base64'),
  },
  'android.util',
);

const AndroidText = markJavaPackage(
  {
    TextUtils: markJavaClass(TextUtilsClass, 'TextUtils'),
  },
  'android.text',
);

const Android = markJavaPackage(
  {
    util: AndroidUtil,
    text: AndroidText,
  },
  'android',
);

const JavaPackage = markJavaPackage(
  {
    lang: JavaLang,
    util: JavaUtil,
    io: JavaIo,
    net: JavaNet,
    nio: JavaNio,
    security: JavaSecurity,
    text: JavaText,
    math: JavaMath,
  },
  'java',
);

const HutoolCodecPackage = markJavaPackage(
  { Base64: markJavaClass(HutoolBase64, 'Base64') },
  'cn.hutool.core.codec',
);
const HutoolUtilPackage = markJavaPackage(
  { HexUtil: markJavaClass(HutoolHexUtil, 'HexUtil') },
  'cn.hutool.core.util',
);
const HutoolCorePackage = markJavaPackage(
  { codec: HutoolCodecPackage, util: HutoolUtilPackage },
  'cn.hutool.core',
);
const HutoolDigestPackage = markJavaPackage(
  { DigestUtil: markJavaClass(HutoolDigestUtil, 'DigestUtil') },
  'cn.hutool.crypto.digest',
);
const HutoolCryptoPackage = markJavaPackage(
  {
    SecureUtil: markJavaClass(HutoolSecureUtil, 'SecureUtil'),
    digest: HutoolDigestPackage,
  },
  'cn.hutool.crypto',
);
const HutoolPackage = markJavaPackage(
  { core: HutoolCorePackage, crypto: HutoolCryptoPackage },
  'cn.hutool',
);
const CnPackage = markJavaPackage({ hutool: HutoolPackage }, 'cn');

const GsonClass = markJavaClass(GsonBridge, 'GSON');
const StrResponseCallable = markJavaClass(jclass(StrResponseClass), 'StrResponse');
const IoLegadoHttpPackage = markJavaPackage(
  { StrResponse: StrResponseCallable },
  'io.legado.app.help.http',
);
const IoLegadoHelpPackage = markJavaPackage({ http: IoLegadoHttpPackage }, 'io.legado.app.help');
const IoLegadoUtilsPackage = markJavaPackage({ GSON: GsonClass }, 'io.legado.app.utils');
const IoLegadoAppPackage = markJavaPackage(
  { help: IoLegadoHelpPackage, utils: IoLegadoUtilsPackage },
  'io.legado.app',
);
const IoLegadoPackage = markJavaPackage({ app: IoLegadoAppPackage }, 'io.legado');
const IoPackage = markJavaPackage({ legado: IoLegadoPackage }, 'io');

const OrgPackage = createJsoupBridge();

export const Packages = Object.freeze({
  java: JavaPackage,
  javax: Javax,
  android: Android,
  cn: CnPackage,
  io: IoPackage,
  org: OrgPackage,
});

function classSimpleName(value: unknown): string | null {
  if (typeof value !== 'function' && (typeof value !== 'object' || value === null)) {
    return null;
  }

  const name = (value as { __javaSimpleName?: unknown }).__javaSimpleName;
  return typeof name === 'string' && name ? name : null;
}

function isJavaPackage(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { __javaPackage?: unknown }).__javaPackage === 'string'
  );
}

function resolveJavaPackagePath(path: string): unknown {
  let current: unknown = Packages;

  for (const part of path.split('.')) {
    if (!current || typeof current !== 'object') {
      return null;
    }

    current = (current as Record<string, unknown>)[part];
  }

  return current;
}

function collectPackageClasses(pkg: Record<string, unknown>): unknown[] {
  const classes: unknown[] = [];

  Object.keys(pkg).forEach((key) => {
    if (key.startsWith('__')) {
      return;
    }

    const value = pkg[key];

    if (!isJavaPackage(value) && classSimpleName(value)) {
      classes.push(value);
    }
  });

  return classes;
}

function importClassInto(target: Record<string, unknown>, value: unknown): void {
  const resolved = typeof value === 'string' ? resolveJavaPackagePath(value) : value;
  const name = classSimpleName(resolved);

  if (!name) {
    throw new TypeError('Unsupported Java class import');
  }

  if (!(name in target)) {
    try {
      target[name] = resolved;
    } catch {
      // 忽略只读目标
    }
  }
}

function importClassArgument(target: Record<string, unknown>, value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach((item) => importClassArgument(target, item));
    return;
  }

  importClassInto(target, value);
}

function importPackageArgument(target: Record<string, unknown>, value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach((item) => importPackageArgument(target, item));
    return;
  }

  importPackageInto(target, value);
}

function importPackageInto(target: Record<string, unknown>, value: unknown): void {
  const pkg = typeof value === 'string' ? resolveJavaPackagePath(value) : value;

  if (!isJavaPackage(pkg)) {
    throw new TypeError('Unsupported Java package import');
  }

  collectPackageClasses(pkg).forEach((item) => importClassInto(target, item));
}

function importArgument(
  target: Record<string, unknown>,
  value: unknown,
  packageOnly = false,
): void {
  if (Array.isArray(value)) {
    value.forEach((item) => importArgument(target, item, packageOnly));
    return;
  }

  if (typeof value === 'string') {
    const resolved = resolveJavaPackagePath(value);

    if (isJavaPackage(resolved)) {
      importPackageInto(target, resolved);
      return;
    }

    if (!packageOnly && classSimpleName(resolved)) {
      importClassInto(target, resolved);
      return;
    }

    throw new TypeError('Unsupported Java import');
  }

  if (isJavaPackage(value)) {
    importPackageInto(target, value);
    return;
  }

  if (!packageOnly) {
    importClassInto(target, value);
  }
}

function createJavaImporter(...args: unknown[]): Record<string, unknown> {
  const scope: Record<string, unknown> = {};

  args.forEach((arg) => importArgument(scope, arg));

  Object.defineProperty(scope, 'importClass', {
    value: (...values: unknown[]) => {
      values.forEach((value) => importClassArgument(scope, value));
      return scope;
    },
    enumerable: false,
  });
  Object.defineProperty(scope, 'importPackage', {
    value: (...values: unknown[]) => {
      values.forEach((value) => importPackageArgument(scope, value));
      return scope;
    },
    enumerable: false,
  });

  return scope;
}

function globalImportClass(...values: unknown[]): void {
  const target = globalThis as unknown as Record<string, unknown>;
  values.forEach((value) => importClassArgument(target, value));
}

function globalImportPackage(...values: unknown[]): void {
  const target = globalThis as unknown as Record<string, unknown>;
  values.forEach((value) => importPackageArgument(target, value));
}

export interface JavaBridgeGlobals {
  Packages: typeof Packages;
  JavaImporter: typeof createJavaImporter;
  importClass: typeof globalImportClass;
  importPackage: typeof globalImportPackage;
  GSON: typeof GsonClass;
  org: typeof OrgPackage;
}

export function createJavaBridgeGlobals(runWebView?: BitmapWebView): JavaBridgeGlobals {
  // 每次执行独立绑定绘图上下文，不能把当前请求的重放缓存挂到全局 Packages。
  let graphics: ReturnType<typeof createBitmapBridge> | undefined;
  const android = runWebView
    ? markJavaPackage(
        {
          ...Android,
          get graphics() {
            if (!graphics) {
              graphics = markJavaPackage(createBitmapBridge(runWebView), 'android.graphics');
              markJavaClass(graphics.BitmapFactory, 'BitmapFactory');
              markJavaClass(graphics.Bitmap, 'Bitmap');
            }
            return graphics;
          },
        },
        'android',
      )
    : Android;
  return {
    Packages: Object.freeze({ ...Packages, android }),
    JavaImporter: createJavaImporter,
    importClass: globalImportClass,
    importPackage: globalImportPackage,
    GSON: GsonClass,
    org: OrgPackage,
  };
}

interface JavaStringMethodSnapshot {
  key: string;
  before: PropertyDescriptor | undefined;
}

/**
 * 在书源脚本执行窗口内给字符串补上 Java 风格方法。
 *
 * 不在这里永久改写 String.prototype：返回的恢复函数按执行前的属性描述符
 * 还原，脚本结束后宿主字符串不再带这两个方法，也不会把污染带到下一次请求。
 */
export function installJavaStringMethods(): () => void {
  const proto = String.prototype as unknown as Record<string, unknown>;
  const snapshots: JavaStringMethodSnapshot[] = [];

  const install = (key: string, value: (...args: unknown[]) => unknown): void => {
    if (typeof proto[key] === 'function') {
      return;
    }

    try {
      snapshots.push({ key, before: Object.getOwnPropertyDescriptor(proto, key) });
      Object.defineProperty(proto, key, {
        value,
        enumerable: false,
        writable: true,
        configurable: true,
      });
    } catch {
      // 宿主禁止扩展内置原型时保持原生 String 行为
      snapshots.pop();
    }
  };

  install('getBytes', function getBytes(this: unknown, charset?: unknown): ByteList {
    return stringBytesWithCharset(String(this), charset);
  });
  install('toCharArray', function toCharArray(this: unknown): string[] {
    return String(this).split('');
  });

  return () => {
    snapshots.forEach(({ key, before }) => {
      try {
        const current = Object.getOwnPropertyDescriptor(proto, key);

        if (!current || !current.configurable) {
          return;
        }

        if (before) {
          Object.defineProperty(proto, key, before);
        } else {
          Reflect.deleteProperty(proto, key);
        }
      } catch {
        // 恢复失败不影响脚本结果
      }
    });
  };
}

export { md5Hex, md5Hex16 };
