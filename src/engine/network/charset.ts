import { decodeUtf16, tryDecodeUtf8 } from '@/features/local-books/txt/decoding';
import { decodeGbk } from '@/features/local-books/txt/gbk';
import { GBK_TABLE } from '@/features/local-books/txt/gbkTable';

import { decodeBig5 } from './big5';
import { BIG5_TABLE } from './big5Table';

/**
 * 网络响应字符集识别与解码。
 *
 * 解码顺序参照 Legado iOS：显式 charset（规则 URL 选项或书源配置）→
 * Content-Type → BOM → HTML meta / XML 声明 → 无 BOM 的 UTF-16 字节分布 →
 * 严格 UTF-8 → GB18030 / Big5 → 日韩编码（TextDecoder）→ windows-1252。
 * 任何一步都要求解码结果中的替换字符占比足够低，避免把 GBK 页面误判成 Big5。
 */

export interface CharsetDetectOptions {
  /** 书源规则选项或书源配置里声明的字符集，优先级最高 */
  charset?: string | null;
  /** 响应的 Content-Type，例如 text/html; charset=gbk */
  contentType?: string | null;
  /** 响应头，在未单独提供 contentType 时从中查找 Content-Type */
  headers?: Record<string, string> | null;
}

export interface DecodedResponseText {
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

const HEAD_SCAN_BYTES = 16_384;
const REPLACEMENT_CODE = 0xfffd;
const GBK_TABLE_WIDTH = 190;
const BIG5_TABLE_WIDTH = 157;

const META_TAG_PATTERN = /<meta\b[^>]*>/gi;
const CHARSET_ATTRIBUTE_PATTERN = /charset\s*=\s*["']?\s*([a-zA-Z0-9_.:-]+)/i;
const XML_DECLARATION_PATTERN = /<\?xml\b[^?]*\?>/i;
const XML_ENCODING_PATTERN = /\bencoding\s*=\s*["']\s*([a-zA-Z0-9_.:-]+)\s*["']/i;
const CONTENT_TYPE_CHARSET_PATTERN = /charset\s*=\s*["']?([^;"'\s]+)/i;

/** 判断字符集名称并归一成内部使用的编码名，不认识时返回 null */
export function normalizeCharset(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const key = value
    .trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase()
    .replace(/_/g, '-');

  if (!key) {
    return null;
  }

  switch (key) {
    case 'utf-8':
    case 'utf8':
      return 'UTF-8';
    case 'utf-16':
    case 'utf16':
    case 'unicode':
      return 'UTF-16';
    case 'utf-16le':
    case 'utf16le':
    case 'utf-16-le':
      return 'UTF-16LE';
    case 'utf-16be':
    case 'utf16be':
    case 'utf-16-be':
      return 'UTF-16BE';
    case 'utf-32':
    case 'utf32':
      return 'UTF-32';
    case 'utf-32le':
    case 'utf32le':
    case 'utf-32-le':
      return 'UTF-32LE';
    case 'utf-32be':
    case 'utf32be':
    case 'utf-32-be':
      return 'UTF-32BE';
    case 'gbk':
    case 'gb2312':
    case 'gb-2312':
    case 'gb18030':
    case 'gb-18030':
    case 'gb18030-2000':
    case 'x-gbk':
    case 'cp936':
    case 'ms936':
      return 'GB18030';
    case 'big5':
    case 'big-5':
    case 'big5-hkscs':
    case 'cp950':
      return 'Big5';
    case 'shift-jis':
    case 'shiftjis':
    case 'sjis':
    case 'x-sjis':
    case 'ms932':
    case 'windows-31j':
    case 'cp932':
      return 'Shift_JIS';
    case 'euc-kr':
    case 'euckr':
    case 'ks-c-5601-1987':
    case 'cp949':
    case 'uhc':
      return 'EUC-KR';
    case 'iso-8859-1':
    case 'iso8859-1':
    case 'iso88591':
    case 'latin1':
    case 'latin-1':
    case 'ascii':
    case 'us-ascii':
      return 'ISO-8859-1';
    case 'windows-1252':
    case 'cp1252':
      return 'windows-1252';
    default:
      return null;
  }
}

/** 从 Content-Type 中取出 charset 参数 */
export function parseContentTypeCharset(contentType: string | null | undefined): string | null {
  if (typeof contentType !== 'string' || !contentType.trim()) {
    return null;
  }

  const match = CONTENT_TYPE_CHARSET_PATTERN.exec(contentType);

  return match?.[1] ? normalizeCharset(match[1]) : null;
}

interface BomInfo {
  encoding: string;
  length: number;
}

function detectBom(bytes: Uint8Array): BomInfo | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: 'UTF-8', length: 3 };
  }

  if (bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00) {
    return { encoding: 'UTF-32LE', length: 4 };
  }

  if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff) {
    return { encoding: 'UTF-32BE', length: 4 };
  }

  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { encoding: 'UTF-16LE', length: 2 };
  }

  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { encoding: 'UTF-16BE', length: 2 };
  }

  return null;
}

/**
 * 没有 BOM 时按零字节分布猜测 UTF-16。
 *
 * 只能覆盖含 ASCII 内容的文本：偶数位大量零字节是 UTF-16BE，
 * 奇数位大量零字节是 UTF-16LE。纯中文 UTF-16 没有零字节，仍依赖响应头或书源 charset。
 */
function detectUtf16WithoutBom(bytes: Uint8Array): string | null {
  const sampleLength = Math.min(bytes.length, 1024) & ~1;

  if (sampleLength < 8) {
    return null;
  }

  const pairs = sampleLength / 2;
  let evenZeros = 0;
  let oddZeros = 0;

  for (let index = 0; index < sampleLength; index += 2) {
    if (bytes[index] === 0) {
      evenZeros += 1;
    }

    if (bytes[index + 1] === 0) {
      oddZeros += 1;
    }
  }

  if (oddZeros >= pairs * 0.3 && evenZeros <= pairs * 0.05) {
    return 'UTF-16LE';
  }

  if (evenZeros >= pairs * 0.3 && oddZeros <= pairs * 0.05) {
    return 'UTF-16BE';
  }

  return null;
}

/** 从 HTML 的 meta 标签或 XML 声明里读取字符集 */
export function detectHtmlMetaCharset(bytes: Uint8Array): string | null {
  const limit = Math.min(bytes.length, HEAD_SCAN_BYTES);
  let head = '';

  for (let index = 0; index < limit; index += 1) {
    head += String.fromCharCode(bytes[index] ?? 0);
  }

  const metaTags = head.match(META_TAG_PATTERN);

  if (metaTags) {
    for (const tag of metaTags) {
      const match = CHARSET_ATTRIBUTE_PATTERN.exec(tag);

      if (match?.[1]) {
        const charset = normalizeCharset(match[1]);

        if (charset) {
          return charset;
        }
      }
    }
  }

  const declaration = XML_DECLARATION_PATTERN.exec(head);

  if (declaration) {
    const match = XML_ENCODING_PATTERN.exec(declaration[0]);

    if (match?.[1]) {
      return normalizeCharset(match[1]);
    }
  }

  return null;
}

function decodeWithTextDecoder(bytes: Uint8Array, label: string): string | null {
  const ctor = (globalThis as unknown as { TextDecoder?: TextDecoderConstructor }).TextDecoder;

  if (typeof ctor !== 'function') {
    return null;
  }

  try {
    return new ctor(label).decode(bytes);
  } catch {
    return null;
  }
}

/** 替换字符占比过高说明解码结果不可信 */
function isReadable(text: string): boolean {
  if (text.length === 0) {
    return false;
  }

  let invalid = 0;

  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === REPLACEMENT_CODE) {
      invalid += 1;
    }
  }

  return invalid / text.length < 0.02;
}

function decodeUtf32(bytes: Uint8Array, littleEndian: boolean): string {
  const parts: string[] = [];
  let units: number[] = [];

  const flush = () => {
    if (units.length > 0) {
      parts.push(String.fromCharCode.apply(null, units));
      units = [];
    }
  };

  for (let index = 0; index + 3 < bytes.length; index += 4) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    const fourth = bytes[index + 3] ?? 0;
    const codePoint = littleEndian
      ? (first | (second << 8) | (third << 16) | (fourth << 24)) >>> 0
      : ((first << 24) | (second << 16) | (third << 8) | fourth) >>> 0;

    if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      units.push(REPLACEMENT_CODE);
    } else if (codePoint <= 0xffff) {
      units.push(codePoint);
    } else {
      const offset = codePoint - 0x10000;
      units.push(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
    }

    if (units.length >= 8192) {
      flush();
    }
  }

  flush();
  return parts.join('');
}

const WINDOWS_1252_EXTRA: Record<number, number> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
};

function decodeSingleByte(bytes: Uint8Array, extra?: Record<number, number>): string {
  const parts: string[] = [];
  let units: number[] = [];

  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index] ?? 0;
    units.push(extra?.[byte] ?? byte);

    if (units.length >= 8192) {
      parts.push(String.fromCharCode.apply(null, units));
      units = [];
    }
  }

  if (units.length > 0) {
    parts.push(String.fromCharCode.apply(null, units));
  }

  return parts.join('');
}

function decodeUtf8Lossy(bytes: Uint8Array): string {
  const viaTextDecoder = decodeWithTextDecoder(bytes, 'utf-8');

  if (viaTextDecoder !== null) {
    return viaTextDecoder;
  }

  let result = '';
  let index = 0;

  while (index < bytes.length) {
    const first = bytes[index] ?? 0;

    if (first < 0x80) {
      result += String.fromCharCode(first);
      index += 1;
      continue;
    }

    if (
      first >= 0xc2 &&
      first <= 0xdf &&
      index + 1 < bytes.length &&
      ((bytes[index + 1] ?? 0) & 0xc0) === 0x80
    ) {
      result += String.fromCharCode(((first & 0x1f) << 6) | ((bytes[index + 1] ?? 0) & 0x3f));
      index += 2;
      continue;
    }

    if (
      first >= 0xe0 &&
      first <= 0xef &&
      index + 2 < bytes.length &&
      ((bytes[index + 1] ?? 0) & 0xc0) === 0x80 &&
      ((bytes[index + 2] ?? 0) & 0xc0) === 0x80
    ) {
      const second = bytes[index + 1] ?? 0;
      const third = bytes[index + 2] ?? 0;
      const codePoint = ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f);

      if (codePoint >= 0x800 && (codePoint < 0xd800 || codePoint > 0xdfff)) {
        result += String.fromCharCode(codePoint);
        index += 3;
        continue;
      }
    }

    if (first >= 0xf0 && first <= 0xf4 && index + 3 < bytes.length) {
      const second = bytes[index + 1] ?? 0;
      const third = bytes[index + 2] ?? 0;
      const fourth = bytes[index + 3] ?? 0;

      if ((second & 0xc0) === 0x80 && (third & 0xc0) === 0x80 && (fourth & 0xc0) === 0x80) {
        const codePoint =
          ((first & 0x07) << 18) |
          ((second & 0x3f) << 12) |
          ((third & 0x3f) << 6) |
          (fourth & 0x3f);

        if (codePoint >= 0x10000 && codePoint <= 0x10ffff) {
          const offset = codePoint - 0x10000;
          result += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
          index += 4;
          continue;
        }
      }
    }

    result += '\uFFFD';
    index += 1;
  }

  return result;
}

function decodeByCharset(bytes: Uint8Array, charset: string): string | null {
  switch (charset) {
    case 'UTF-8':
      return tryDecodeUtf8(bytes);
    case 'UTF-16': {
      const bom = detectBom(bytes);
      return decodeUtf16(bytes, bom?.encoding === 'UTF-16LE');
    }
    case 'UTF-16LE':
      return decodeUtf16(bytes, true);
    case 'UTF-16BE':
      return decodeUtf16(bytes, false);
    case 'UTF-32': {
      const bom = detectBom(bytes);
      return decodeUtf32(bytes, bom?.encoding === 'UTF-32LE');
    }
    case 'UTF-32LE':
      return decodeUtf32(bytes, true);
    case 'UTF-32BE':
      return decodeUtf32(bytes, false);
    case 'GB18030': {
      // 优先用运行环境的 gb18030 解码（支持四字节扩展区），缺失时退回内置 GBK 表
      const viaTextDecoder = decodeWithTextDecoder(bytes, 'gb18030');

      if (viaTextDecoder !== null && isReadable(viaTextDecoder)) {
        return viaTextDecoder;
      }

      const viaTable = decodeGbk(bytes);
      return isReadable(viaTable) ? viaTable : null;
    }
    case 'Big5': {
      const viaTextDecoder = decodeWithTextDecoder(bytes, 'big5');

      if (viaTextDecoder !== null && isReadable(viaTextDecoder)) {
        return viaTextDecoder;
      }

      const viaTable = decodeBig5(bytes);
      return isReadable(viaTable) ? viaTable : null;
    }
    case 'Shift_JIS': {
      const decoded = decodeWithTextDecoder(bytes, 'shift_jis');
      return decoded !== null && isReadable(decoded) ? decoded : null;
    }
    case 'EUC-KR': {
      const decoded = decodeWithTextDecoder(bytes, 'euc-kr');
      return decoded !== null && isReadable(decoded) ? decoded : null;
    }
    case 'ISO-8859-1':
      return decodeSingleByte(bytes);
    case 'windows-1252':
      return decodeSingleByte(bytes, WINDOWS_1252_EXTRA);
    default:
      return null;
  }
}

const COMMON_CHINESE = new Set(
  '的一是不了在人有我他這这為为之大来來說说個个中上們们到要就會会著着沒没看好你出也時时年得生家可下過过天去能对小對多然於于心自子後后那社起都同現现當当事只被代表面最理開开问問題题作手方文前公什樣样進进種种國国長长見见知實实本報报部後后裡里麼么點点話话將将當当學学開开間间發发體体關关書书內内還还動动種种於于與与為为經经頭头從从點点門门問问們们無无後后給给長长雞鸡與与風风飛飞龍龙灣湾臺台萬万與与'.split(
    '',
  ),
);

/** 常见汉字占比：用于在没有任何字符集线索时区分 GB18030 与 Big5 */
function scoreCommonChinese(text: string): number {
  let cjk = 0;
  let common = 0;

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);

    if (code >= 0x4e00 && code <= 0x9fff) {
      cjk += 1;

      if (COMMON_CHINESE.has(text[index] ?? '')) {
        common += 1;
      }
    }
  }

  if (cjk === 0) {
    return 0;
  }

  return common / cjk;
}

function findContentType(options: CharsetDetectOptions): string | null {
  if (typeof options.contentType === 'string' && options.contentType.trim()) {
    return options.contentType;
  }

  const headers = options.headers;

  if (!headers) {
    return null;
  }

  const key = Object.keys(headers).find((name) => name.toLowerCase() === 'content-type');

  return key ? (headers[key] ?? null) : null;
}

function stripLeadingBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * 解码网络响应字节。
 *
 * 与本地 TXT 导入不同，这里不会因为编码未知而抛错：
 * 最后依次尝试日韩编码、宽松 UTF-8 与 windows-1252，保证界面总能看到可读文本。
 */
export function decodeResponseText(
  bytes: Uint8Array,
  options: CharsetDetectOptions = {},
): DecodedResponseText {
  if (bytes.length === 0) {
    return { text: '', encoding: 'UTF-8' };
  }

  const explicit = normalizeCharset(options.charset);
  const contentTypeCharset = parseContentTypeCharset(findContentType(options));
  const bom = detectBom(bytes);
  const metaCharset = detectHtmlMetaCharset(bytes);
  const utf16Guess = bom ? null : detectUtf16WithoutBom(bytes);
  const candidates: string[] = [];

  const pushCandidate = (charset: string | null) => {
    if (charset && !candidates.includes(charset)) {
      candidates.push(charset);
    }
  };

  pushCandidate(explicit);
  pushCandidate(contentTypeCharset);
  pushCandidate(bom?.encoding ?? null);
  pushCandidate(metaCharset);
  pushCandidate(utf16Guess);

  for (const charset of candidates) {
    const text = decodeByCharset(bytes, charset);

    if (text !== null) {
      return { text: stripLeadingBom(text), encoding: charset };
    }
  }

  const utf8 = tryDecodeUtf8(bytes);

  if (utf8 !== null) {
    return { text: stripLeadingBom(utf8), encoding: 'UTF-8' };
  }

  const gbText = decodeByCharset(bytes, 'GB18030');
  const big5Text = decodeByCharset(bytes, 'Big5');

  if (gbText !== null && big5Text !== null) {
    if (scoreCommonChinese(big5Text) > scoreCommonChinese(gbText) + 0.05) {
      return { text: stripLeadingBom(big5Text), encoding: 'Big5' };
    }

    return { text: stripLeadingBom(gbText), encoding: 'GB18030' };
  }

  if (gbText !== null) {
    return { text: stripLeadingBom(gbText), encoding: 'GB18030' };
  }

  if (big5Text !== null) {
    return { text: stripLeadingBom(big5Text), encoding: 'Big5' };
  }

  for (const charset of ['Shift_JIS', 'EUC-KR']) {
    const text = decodeByCharset(bytes, charset);

    if (text !== null) {
      return { text: stripLeadingBom(text), encoding: charset };
    }
  }

  const lossyUtf8 = decodeUtf8Lossy(bytes);

  if (isReadable(lossyUtf8)) {
    return { text: stripLeadingBom(lossyUtf8), encoding: 'UTF-8' };
  }

  return {
    text: stripLeadingBom(decodeSingleByte(bytes, WINDOWS_1252_EXTRA)),
    encoding: 'windows-1252',
  };
}

let gbkEncodeMap: Map<number, [number, number]> | null = null;
let big5EncodeMap: Map<number, [number, number]> | null = null;

function getGbkEncodeMap(): Map<number, [number, number]> {
  if (gbkEncodeMap) {
    return gbkEncodeMap;
  }

  const map = new Map<number, [number, number]>();

  for (let lead = 0x81; lead <= 0xfe; lead += 1) {
    for (let trail = 0x40; trail <= 0xfe; trail += 1) {
      if (trail === 0x7f) {
        continue;
      }

      const offset = (lead - 0x81) * GBK_TABLE_WIDTH + (trail - 0x40 - (trail > 0x7f ? 1 : 0));
      const code = GBK_TABLE.charCodeAt(offset);

      if (Number.isNaN(code) || code === REPLACEMENT_CODE || map.has(code)) {
        continue;
      }

      map.set(code, [lead, trail]);
    }
  }

  gbkEncodeMap = map;
  return map;
}

function getBig5EncodeMap(): Map<number, [number, number]> {
  if (big5EncodeMap) {
    return big5EncodeMap;
  }

  const map = new Map<number, [number, number]>();

  for (let lead = 0x81; lead <= 0xfe; lead += 1) {
    for (let trail = 0x40; trail <= 0xfe; trail += 1) {
      const validTrail = (trail >= 0x40 && trail <= 0x7e) || (trail >= 0xa1 && trail <= 0xfe);

      if (!validTrail) {
        continue;
      }

      const offset =
        (lead - 0x81) * BIG5_TABLE_WIDTH + (trail <= 0x7e ? trail - 0x40 : trail - 0xa1 + 63);
      const code = BIG5_TABLE.charCodeAt(offset);

      if (Number.isNaN(code) || code === REPLACEMENT_CODE || map.has(code)) {
        continue;
      }

      map.set(code, [lead, trail]);
    }
  }

  big5EncodeMap = map;
  return map;
}

function encodeTextBytesForCharset(text: string, charset: string): Uint8Array | null {
  const map =
    charset === 'GB18030' ? getGbkEncodeMap() : charset === 'Big5' ? getBig5EncodeMap() : null;

  if (!map) {
    return null;
  }

  const bytes: number[] = [];

  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;

    if (code < 0x80) {
      bytes.push(code);
      continue;
    }

    const pair = map.get(code);

    if (!pair) {
      return null;
    }

    bytes.push(pair[0], pair[1]);
  }

  return Uint8Array.from(bytes);
}

function isUnreservedByte(byte: number): boolean {
  return (
    (byte >= 0x30 && byte <= 0x39) ||
    (byte >= 0x41 && byte <= 0x5a) ||
    (byte >= 0x61 && byte <= 0x7a) ||
    byte === 0x2e ||
    byte === 0x2a ||
    byte === 0x5f ||
    byte === 0x2d
  );
}

/**
 * 对齐 Legado EncoderUtils.escape：仅字母数字直通，其余按 UTF-16 码元输出
 * `%XX` 或 `%uXXXX`（小写十六进制），用于 URL 选项 charset=escape。
 */
export function escapeEncode(text: string): string {
  let output = '';
  const existingEscape = /^%(?:[0-9A-Fa-f]{2}|[uU][0-9A-Fa-f]{4})/;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? '';

    // 已编码的 %XX / %uXXXX 原样保留，避免二次转义成 %25XX
    if (char === '%') {
      const match = existingEscape.exec(text.slice(index));

      if (match) {
        output += match[0];
        index += match[0].length - 1;
        continue;
      }
    }

    const code = text.charCodeAt(index);

    if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      output += char;
      continue;
    }

    const prefix = code < 16 ? '%0' : code < 256 ? '%' : '%u';
    const hex = code < 256 ? code.toString(16) : code.toString(16).padStart(4, '0');

    output += prefix + hex;
  }

  return output;
}

/**
 * 把文本按指定字符集编码成字节；不支持该字符集或存在无法映射的字符时返回 null。
 *
 * 目前仅内置 GB18030 与 Big5 的编码表（解码则用大表 + TextDecoder），
 * 供 java.utf8ToGbk 这类需要「把字符串换成站点字符集字节」的脚本桥接使用。
 */
export function encodeTextWithCharset(text: string, charset: string): Uint8Array | null {
  const normalized = normalizeCharset(charset);

  return normalized ? encodeTextBytesForCharset(text, normalized) : null;
}

/**
 * 按字符集对查询参数值做 URL 编码。
 *
 * 对齐 Legado 使用的 Java URLEncoder：空格编码为 +，字母数字与 . * _ - 保持不变，
 * 其余字符按字符集字节编码为 %XX。charset=escape 时改用 EncoderUtils.escape
 * 的 %XX / %uXXXX 语义。字符集为空、不受支持或含无法映射的字符时退回
 * encodeURIComponent，保证未声明 charset 的书源行为不变。
 */
export function encodeQueryValue(text: string, charset?: string | null): string {
  if (typeof charset === 'string' && charset.trim().toLowerCase() === 'escape') {
    return escapeEncode(text);
  }

  const normalized = normalizeCharset(charset);

  if (!normalized) {
    return encodeURIComponent(text);
  }

  const bytes = encodeTextBytesForCharset(text, normalized);

  if (!bytes) {
    return encodeURIComponent(text);
  }

  let output = '';

  for (const byte of bytes) {
    if (isUnreservedByte(byte)) {
      output += String.fromCharCode(byte);
    } else if (byte === 0x20) {
      output += '+';
    } else {
      output += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }

  return output;
}
