/**
 * 重放式书源脚本内核。
 *
 * 书源脚本按 Legado 的语义同步调用网络（java.ajax 直接返回响应体），
 * 但 React Native 只有异步 fetch。这里的做法是：
 *
 * 1. 执行脚本，遇到未缓存的请求时抛出 PendingHttpError 中断；
 * 2. 宿主用 fetch 取回响应，写入按调用序号区分的缓存；
 * 3. 从头重放脚本，已缓存的请求直接返回，直到脚本正常结束。
 *
 * 脚本本身用 new Function + eval 执行，以便拿到与 Rhino 一致的
 * 「最后一个表达式作为结果」语义；jsLib 中的函数会挂到执行上下文上，
 * 从而支持脚本里的 this.getToken() 这类写法。
 */

import * as Application from 'expo-application';

import { getNetworkSettings, resolveUserAgent } from '@/services/networkSettings';
import { AppError, getErrorMessage } from '@/utils/errors';

import {
  extractAll,
  extractAllFromItem,
  extractField,
  selectItems,
  type HtmlNode,
  type RuleItem,
} from '@/engine/rule';
import {
  attributeOf,
  htmlOf,
  outerHtmlOf,
  ownTextOf,
  selectNodes,
  textOf,
} from '@/engine/rule/html';
import { resolveUrl } from '@/engine/network/url';
import {
  isWebViewEnabled,
  parseWebViewDelay,
  runSourceWebView,
  type SourceWebViewRequest,
  type SourceWebViewResult,
} from '@/engine/network/webView';

import { digestBytes, hmacBytes, md5Hex, md5Hex16 } from './crypto';
import {
  base64DecodeList,
  base64EncodeList,
  bytesToText,
  convertChapterNumber,
  createJavaBridgeGlobals,
  createSymmetricCryptoApi,
  formUrlEncode,
  formatJavaTime,
  hexDecodeList,
  hexEncodeList,
  toByteList,
} from './javaBridge';
import {
  base64Decode,
  base64Encode,
  hexDecodeToString,
  hexEncodeToString,
  utf8Decode,
  utf8Encode,
} from './encoding';
import type {
  LegadoBrowserRequest,
  LegadoBrowserResult,
  LegadoHttpRequest,
  LegadoHttpResponse,
  LegadoHttpSender,
  LegadoRssArticleState,
  LegadoScriptEngine,
  LegadoScriptInput,
  LegadoScriptOptions,
  LegadoScriptResult,
  LegadoScriptValues,
  LegadoSessionState,
} from './types';
import {
  MAX_OPTION_RETRY,
  encodeEscapeForm,
  encodeEscapeQuery,
  isEscapeCharset,
  isJsonLike,
  isXmlLike,
  looksLikeUrl,
  readOptionBody,
  readOptionBodyJs,
  readOptionCharset,
  readOptionHeaders,
  readOptionJs,
  readOptionMethod,
  readOptionRetry,
  readOptionType,
  splitUrlOptions,
} from './urlOptions';

const DEFAULT_MAX_ROUNDS = 24;

/** 执行期间临时挂到全局的宿主对象，脚本里的 this.java 依赖它们 */
const HOST_GLOBAL_KEYS = [
  'java',
  'cookie',
  'source',
  'cache',
  'book',
  'chapter',
  'title',
  'src',
  'nextChapterUrl',
  'result',
  'baseUrl',
  'key',
  'page',
  'infoMap',
  'rssArticle',
  'Packages',
  'JavaImporter',
  'importClass',
  'importPackage',
] as const;

class PendingHttpError extends Error {
  readonly key: string;
  readonly request: LegadoHttpRequest;
  /** 是否来自 ajaxAll 的批量请求：批量请求必须一次发完 */
  readonly batch: boolean;

  constructor(key: string, request: LegadoHttpRequest, batch = false) {
    super('LEGADO_HTTP_PENDING');
    this.key = key;
    this.request = request;
    this.batch = batch;
  }
}

/** 脚本要求打开网页：用户操作完并把页面 HTML 带回来之后才能继续 */
class PendingBrowserError extends Error {
  readonly key: string;
  readonly request: LegadoBrowserRequest;

  constructor(key: string, request: LegadoBrowserRequest) {
    super('LEGADO_BROWSER_PENDING');
    this.key = key;
    this.request = request;
  }
}

/** 脚本要求后台 WebView 加载页面并执行 JS，或嗅探资源与跳转地址 */
class PendingWebViewError extends Error {
  readonly key: string;
  readonly request: SourceWebViewRequest;

  constructor(key: string, request: SourceWebViewRequest) {
    super('LEGADO_WEBVIEW_PENDING');
    this.key = key;
    this.request = request;
  }
}

/** 脚本要求弹出图片验证码输入框 */
class PendingVerificationError extends Error {
  readonly key: string;
  readonly imageUrl: string;

  constructor(key: string, imageUrl: string) {
    super('LEGADO_VERIFICATION_PENDING');
    this.key = key;
    this.imageUrl = imageUrl;
  }
}

type CachedWebView = SourceWebViewResult & { error?: string };
type CachedVerification = { value: string; error?: string };

/** 轻量 FNV-1a 字符串哈希，给 WebView 请求生成稳定的缓存键 */
function hashString(source: string): string {
  let hash = 0x811c9dc5;

  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }

  return (hash >>> 0).toString(36);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toTextMap(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};

  if (!isRecord(value)) {
    return result;
  }

  Object.entries(value).forEach(([key, item]) => {
    if (typeof item === 'string') {
      result[key] = item;
    } else if (typeof item === 'number' || typeof item === 'boolean') {
      result[key] = String(item);
    }
  });

  return result;
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const target = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === target);
}

interface RequestOverrides {
  method?: LegadoHttpRequest['method'];
  headers?: Record<string, string>;
  body?: string | null;
  timeoutMs?: number;
}

function headersArgument(value: unknown): Record<string, string> {
  if (typeof value === 'string') {
    const trimmed = value.trim();

    if (!trimmed) {
      return {};
    }

    try {
      return toTextMap(JSON.parse(trimmed));
    } catch {
      return {};
    }
  }

  return toTextMap(value);
}

function timeoutArgument(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }

  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);

    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  return undefined;
}

function firstUrlString(value: unknown): string {
  if (Array.isArray(value)) {
    return value.length > 0 ? String(value[0] ?? '') : '';
  }

  return value === null || value === undefined ? '' : String(value);
}

type CallableValue<T> = (() => T) & { toString: () => string; valueOf: () => T };

function callableValue<T extends string | number>(value: T): CallableValue<T> {
  const callable = (() => value) as unknown as CallableValue<T>;
  callable.toString = () => String(value);
  callable.valueOf = () => value;
  return callable;
}

function statusMessageOf(status: number): string {
  const messages: Record<number, string> = {
    200: 'OK',
    201: 'Created',
    204: 'No Content',
    301: 'Moved Permanently',
    302: 'Found',
    304: 'Not Modified',
    400: 'Bad Request',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    405: 'Method Not Allowed',
    500: 'Internal Server Error',
    502: 'Bad Gateway',
    503: 'Service Unavailable',
  };

  return messages[status] ?? '';
}

function headerValueOf(headers: Record<string, string>, name: string): string | null {
  const target = name.toLowerCase();
  const key = Object.keys(headers).find((item) => item.toLowerCase() === target);

  return key === undefined ? null : (headers[key] ?? null);
}

const RESPONSE_BODY_FORWARDERS = [
  'trim',
  'includes',
  'indexOf',
  'lastIndexOf',
  'substring',
  'substr',
  'slice',
  'split',
  'replace',
  'match',
  'search',
  'startsWith',
  'endsWith',
  'toLowerCase',
  'toUpperCase',
  'charAt',
  'charCodeAt',
  'concat',
  'repeat',
];

/**
 * 模拟 Legado 的 StrResponse / Jsoup Connection.Response。
 *
 * 书源里同时存在 `res.body()` 和 `res.body` 两种写法：这里把 body / code / url
 * 做成可调用对象，并覆盖 toString 与 valueOf，字符串拼接或比较时也能拿到原值。
 */
function createResponseObject(response: LegadoHttpResponse): Record<string, unknown> {
  const text = response.text ?? '';
  const status = response.status;
  const urlText = response.url ?? '';
  const headers = response.headers ?? {};
  const body = callableValue(text);

  RESPONSE_BODY_FORWARDERS.forEach((name) => {
    (body as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
      const method = (text as unknown as Record<string, (...inputs: unknown[]) => unknown>)[name];
      return typeof method === 'function' ? method.apply(text, args) : undefined;
    };
  });

  const headersObject: Record<string, unknown> = { ...headers };
  Object.defineProperty(headersObject, 'get', {
    value: (name: unknown) => headerValueOf(headers, String(name ?? '')),
    enumerable: false,
  });
  Object.defineProperty(headersObject, 'getOrDefault', {
    value: (name: unknown, fallback: unknown) =>
      headerValueOf(headers, String(name ?? '')) ?? fallback,
    enumerable: false,
  });

  const result: Record<string, unknown> = {
    body,
    code: callableValue(status),
    statusCode: callableValue(status),
    url: callableValue(urlText),
    message: () => statusMessageOf(status),
    header: (name: unknown) => headerValueOf(headers, String(name ?? '')),
    headers: () => headersObject,
    bodyBytes: () => Array.from(utf8Encode(text)),
    callTime: 0,
    isSuccessful: () => status >= 200 && status < 300,
    raw: () => result,
    toString: () => text,
    valueOf: () => text,
  };

  // 旧实现里 ajaxAll 返回字符串数组，这里让响应对象也能直接当响应体字符串用
  RESPONSE_BODY_FORWARDERS.forEach((name) => {
    if (name in result) {
      return;
    }

    result[name] = (...args: unknown[]) => {
      const method = (text as unknown as Record<string, (...inputs: unknown[]) => unknown>)[name];
      return typeof method === 'function' ? method.apply(text, args) : undefined;
    };
  });

  Object.defineProperty(result, 'length', {
    get: () => text.length,
    enumerable: false,
    configurable: true,
  });

  return result;
}

function decorateList<T>(items: T[]): T[] {
  Object.defineProperties(items, {
    get: { value: (index: number) => items[index], enumerable: false },
    size: { value: () => items.length, enumerable: false },
    isEmpty: { value: () => items.length === 0, enumerable: false },
  });

  return items;
}

function isJsonContent(text: string): boolean {
  const trimmed = text.trim();

  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
    return false;
  }

  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function decodeQueryComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value.replace(/\+/g, ' ');
  }
}

function createJsUrl(urlValue: unknown, baseValue?: unknown): Record<string, unknown> {
  const raw = String(urlValue ?? '').trim();
  const base = baseValue === undefined || baseValue === null ? '' : String(baseValue);
  let href = raw;

  if (raw && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    href = base ? resolveUrl(base, raw) : raw;
  }

  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(
    href,
  );
  let protocol = '';
  let host = '';
  let port = 0;
  let pathname = '';
  let query = '';

  if (match) {
    protocol = (match[1] ?? '').toLowerCase();
    let authority = match[2] ?? '';
    const at = authority.lastIndexOf('@');

    if (at >= 0) {
      authority = authority.slice(at + 1);
    }

    if (authority.startsWith('[')) {
      const close = authority.indexOf(']');
      host = close >= 0 ? authority.slice(0, close + 1) : authority;
      const rest = close >= 0 ? authority.slice(close + 1) : '';

      if (rest.startsWith(':')) {
        port = Number(rest.slice(1)) || 0;
      }
    } else {
      const colon = authority.lastIndexOf(':');

      if (colon >= 0 && /^\d+$/.test(authority.slice(colon + 1))) {
        host = authority.slice(0, colon);
        port = Number(authority.slice(colon + 1));
      } else {
        host = authority;
      }
    }

    pathname = match[3] || '/';
    query = match[4] ?? '';
  }

  const origin = protocol ? `${protocol}://${host}${port > 0 ? `:${port}` : ''}` : '';
  const params: Record<string, unknown> = {};

  query
    .split('&')
    .filter((part) => part.length > 0)
    .forEach((part) => {
      const equal = part.indexOf('=');
      const key = decodeQueryComponent(equal < 0 ? part : part.slice(0, equal));
      const value = equal < 0 ? '' : decodeQueryComponent(part.slice(equal + 1));
      params[key] = value;
    });

  Object.defineProperty(params, 'get', {
    value: (key: unknown) => {
      const name = String(key ?? '');
      return Object.prototype.hasOwnProperty.call(params, name) ? params[name] : null;
    },
    enumerable: false,
  });
  Object.defineProperty(params, 'containsKey', {
    value: (key: unknown) => Object.prototype.hasOwnProperty.call(params, String(key ?? '')),
    enumerable: false,
  });

  return {
    host,
    hostname: host,
    origin,
    pathname,
    searchParams: params,
    href,
    protocol,
    port,
    toString: () => href,
    valueOf: () => href,
  };
}

function createUuidString(): string {
  const hex = '0123456789abcdef';
  let value = '';

  for (let index = 0; index < 36; index += 1) {
    if (index === 8 || index === 13 || index === 18 || index === 23) {
      value += '-';
    } else if (index === 14) {
      value += '4';
    } else if (index === 19) {
      value += hex[((Math.random() * 4) | 0) + 8];
    } else {
      value += hex[(Math.random() * 16) | 0];
    }
  }

  return value;
}

export function createEmptySessionState(): LegadoSessionState {
  return {
    variables: {},
    loginInfo: {},
    cookies: {},
    locals: {},
    deviceId: createDeviceId(),
  };
}

/**
 * 设备号。
 *
 * 对齐 Legado：java.androidId() 返回 Settings.Secure.ANDROID_ID，
 * 取不到时 Legado 用的就是字符串 "null"。书源会把它拼进 Cookie 的
 * deviceId，服务端按设备校验，编造的随机值会被判成另一台设备。
 */
function readAndroidId(): string {
  try {
    return Application.getAndroidId() ?? 'null';
  } catch {
    return 'null';
  }
}

function createDeviceId(): string {
  return readAndroidId();
}

function cloneSessionEntry(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => cloneSessionEntry(item));
  }

  const record = value as Record<string, unknown>;
  const copy: Record<string, unknown> = {};

  Object.keys(record).forEach((key) => {
    copy[key] = cloneSessionEntry(record[key]);
  });

  return copy;
}

export function cloneSessionState(state: LegadoSessionState): LegadoSessionState {
  const cloneMap = (map: Record<string, unknown>): Record<string, unknown> => {
    const copy: Record<string, unknown> = {};

    Object.keys(map).forEach((key) => {
      copy[key] = cloneSessionEntry(map[key]);
    });

    return copy;
  };

  return {
    variables: cloneMap(state.variables),
    loginInfo: { ...state.loginInfo },
    cookies: { ...state.cookies },
    locals: cloneMap(state.locals),
    deviceId: state.deviceId,
  };
}

function isIdentifierChar(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

/**
 * 把顶层的 let / const 改写成 var。
 *
 * 脚本在全局作用域执行，而全局 lexical 声明重复执行会抛
 * 「Identifier has already been declared」，改写后重放才安全。
 * 只处理大括号深度为 0 的位置，函数与块内的声明保持原样。
 */
export function hoistTopLevelDeclarations(source: string): string {
  let output = '';
  let index = 0;
  let depth = 0;
  let state: 'code' | 'single' | 'double' | 'template' | 'lineComment' | 'blockComment' = 'code';

  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (state === 'code') {
      if (char === "'") {
        state = 'single';
      } else if (char === '"') {
        state = 'double';
      } else if (char === '`') {
        state = 'template';
      } else if (char === '/' && next === '/') {
        state = 'lineComment';
        output += '//';
        index += 2;
        continue;
      } else if (char === '/' && next === '*') {
        state = 'blockComment';
        output += '/*';
        index += 2;
        continue;
      } else if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth = Math.max(0, depth - 1);
      } else if (depth === 0 && isIdentifierChar(char)) {
        const previous = index === 0 ? '' : (source[index - 1] ?? '');
        const keyword = source.startsWith('let', index)
          ? 'let'
          : source.startsWith('const', index)
            ? 'const'
            : '';

        if (keyword && !isIdentifierChar(previous)) {
          const after = source[index + keyword.length] ?? '';

          if (!isIdentifierChar(after)) {
            output += 'var';
            index += keyword.length;
            continue;
          }
        }
      }

      output += char;
      index += 1;
      continue;
    }

    output += char;
    index += 1;

    if (state === 'lineComment') {
      if (char === '\n') {
        state = 'code';
      }

      continue;
    }

    if (state === 'blockComment') {
      if (char === '*' && next === '/') {
        output += '/';
        index += 1;
        state = 'code';
      }

      continue;
    }

    if (char === '\\') {
      output += source[index] ?? '';
      index += 1;
      continue;
    }

    if (state === 'single' && char === "'") {
      state = 'code';
    } else if (state === 'double' && char === '"') {
      state = 'code';
    } else if (state === 'template' && char === '`') {
      state = 'code';
    }
  }

  return output;
}

/** 改写结果很小但源码可达上百 KB，缓存后重放时不必反复扫描 */
const hoistCache = new Map<string, string>();
const HOIST_CACHE_LIMIT = 4;

function hoisted(source: string): string {
  const cached = hoistCache.get(source);

  if (cached !== undefined) {
    return cached;
  }

  const output = hoistTopLevelDeclarations(source);

  if (hoistCache.size >= HOIST_CACHE_LIMIT) {
    const oldest = hoistCache.keys().next();

    if (!oldest.done) {
      hoistCache.delete(oldest.value);
    }
  }

  hoistCache.set(source, output);

  return output;
}

/** 脚本执行会临时改写全局变量，必须串行，避免并发书源互相覆盖 */
let scriptQueue: Promise<void> = Promise.resolve();
async function runExclusive<T>(task: () => T): Promise<T> {
  const previous = scriptQueue.catch(() => undefined);
  let release: () => void = () => undefined;

  scriptQueue = new Promise<void>((resolve) => {
    release = resolve;
  });

  await previous;

  try {
    return task();
  } finally {
    release();
  }
}

/**
 * data: 伪地址的解码。
 *
 * 书源用 base64 编码的数据当响应体，同时把内容转成十六进制字符串交给规则，
 * 规则里再用 java.hexDecodeToString(result) 还原。
 */
export function decodeDataUrlPayload(raw: string): string | null {
  if (!raw.trim().startsWith('data:')) {
    return null;
  }

  const { url } = splitUrlOptions(raw);
  const comma = url.indexOf(',');

  if (comma < 0) {
    return '';
  }

  const meta = url.slice(5, comma);
  const payload = url.slice(comma + 1);

  if (meta.includes('base64')) {
    return hexEncodeToString(base64Decode(payload));
  }

  let decoded = payload;

  try {
    decoded = decodeURIComponent(payload);
  } catch {
    // 保留原始文本
  }

  return hexEncodeToString(decoded);
}

export function hostOfUrl(url: string): string {
  const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(url);
  return (match?.[1] ?? url).toLowerCase();
}

function normalizeCookieTarget(tag: string): string {
  const trimmed = tag.trim();

  if (!trimmed) {
    return '';
  }

  if (trimmed.includes('://')) {
    return hostOfUrl(trimmed);
  }

  return trimmed.replace(/^\/+/, '').toLowerCase();
}

function readCookie(state: LegadoSessionState, tag: string, key?: string): string {
  const cookie = state.cookies[normalizeCookieTarget(tag)] ?? '';

  if (!key) {
    return cookie;
  }

  const found = cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${key}=`));

  return found ? found.slice(key.length + 1) : '';
}

function writeCookie(state: LegadoSessionState, tag: string, value: string): void {
  const host = normalizeCookieTarget(tag);

  if (!host) {
    return;
  }

  if (!value) {
    delete state.cookies[host];
    return;
  }

  const existing = state.cookies[host] ?? '';
  const merged = new Map<string, string>();

  const ingest = (text: string) => {
    text
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.includes('='))
      .forEach((part) => {
        const name = part.slice(0, part.indexOf('='));
        merged.set(name.trim(), part.trim());
      });
  };

  ingest(existing);
  ingest(value);
  state.cookies[host] = [...merged.values()].join('; ');
}

function removeCookie(state: LegadoSessionState, tag: string, key?: string): void {
  const host = normalizeCookieTarget(tag);

  if (!key) {
    delete state.cookies[host];
    return;
  }

  const remaining = (state.cookies[host] ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith(`${key}=`));

  if (remaining.length === 0) {
    delete state.cookies[host];
  } else {
    state.cookies[host] = remaining.join('; ');
  }
}

/** 按域名从宽到窄合并 Cookie，子域里的同名字段优先 */
export function jarCookieFor(state: LegadoSessionState, host: string): string {
  const target = host.trim().toLowerCase();

  if (!target) {
    return '';
  }

  const labels = target.split('.');
  const merged = new Map<string, string>();

  for (let index = labels.length - 1; index >= 0; index -= 1) {
    const cookie = state.cookies[labels.slice(index).join('.')];

    if (!cookie) {
      continue;
    }

    cookie
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.includes('='))
      .forEach((part) => {
        const name = part.slice(0, part.indexOf('=')).trim();
        merged.set(name, part);
      });
  }

  return [...merged.values()].join('; ');
}

/** 合并两段 Cookie 串，override 中的同名字段覆盖 base */
export function mergeCookieStrings(base: string, override: string): string {
  const merged = new Map<string, string>();

  const ingest = (text: string) => {
    text
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.includes('='))
      .forEach((part) => {
        const name = part.slice(0, part.indexOf('=')).trim();
        merged.set(name, part);
      });
  };

  ingest(base);
  ingest(override);

  return [...merged.values()].join('; ');
}

/** 去掉值为空的 Cookie 字段，避免把 `deviceId=` 这类空字段发给服务端 */
export function compactCookieHeader(value: string): string {
  return value
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      const index = part.indexOf('=');

      return index > 0 && part.slice(index + 1).trim().length > 0;
    })
    .join('; ');
}

/**
 * 保存响应下发的 Set-Cookie。
 *
 * 对齐 Legado 的 CookieJar：登录、换线等响应里的 Cookie 会被保存，后续请求
 * 自动带上。书源脚本只写了 qttoken，服务端下发的其它字段（尤其是设备标识）
 * 必须靠这里保存，否则下一次请求会被当成另一台设备。
 */
function applyResponseCookies(jar: LegadoSessionState, url: string, setCookie: string[]): void {
  const match = /^https?:\/\/([^/?#]+)/i.exec(url);
  const host = match?.[1]?.toLowerCase() ?? '';

  if (!host) {
    return;
  }

  setCookie.forEach((raw) => {
    const parts = raw.split(';').map((part) => part.trim());
    const pair = parts[0] ?? '';
    const index = pair.indexOf('=');

    if (index <= 0) {
      return;
    }

    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1);
    let domain = host;
    let expired = false;

    parts.slice(1).forEach((attribute) => {
      const attrIndex = attribute.indexOf('=');
      const key = (attrIndex < 0 ? attribute : attribute.slice(0, attrIndex)).trim().toLowerCase();
      const attrValue = attrIndex < 0 ? '' : attribute.slice(attrIndex + 1).trim();

      if (key === 'domain' && attrValue) {
        domain = attrValue.replace(/^\./, '').toLowerCase();
      } else if (key === 'max-age' && Number(attrValue) <= 0) {
        expired = true;
      } else if (key === 'expires' && attrValue) {
        const time = Date.parse(attrValue);

        if (!Number.isNaN(time) && time <= Date.now()) {
          expired = true;
        }
      }
    });

    if (expired) {
      removeCookie(jar, domain, name);
      return;
    }

    writeCookie(jar, domain, `${name}=${value}`);
  });
}

/** 读取书源登录脚本保存的登录 header，解析失败或非 JSON 时返回空对象 */
function readLoginHeaderMap(state: LegadoSessionState, sourceUrl: string): Record<string, string> {
  const stored = state.locals[`loginHeader.${sourceUrl}`];

  if (typeof stored !== 'string' || !stored.trim()) {
    return {};
  }

  try {
    return toTextMap(JSON.parse(stored));
  } catch {
    return {};
  }
}

function buildRequest(
  raw: string,
  state: LegadoSessionState,
  enabledCookieJar: boolean,
  overrides: RequestOverrides = {},
  resolveUrlScript?: (code: string, currentUrl: string) => string | null,
  input?: Pick<LegadoScriptInput, 'sourceHeaders' | 'sourceUrl'>,
): LegadoHttpRequest {
  const { url: optionUrl, options } = splitUrlOptions(raw);
  const optionMethod = readOptionMethod(options);
  const method: LegadoHttpRequest['method'] = overrides.method ?? optionMethod ?? 'GET';
  const optionCharset = readOptionCharset(options);
  const charset = optionCharset ?? undefined;
  const optionHeaders = readOptionHeaders(options);
  // 对齐 Legado AnalyzeUrl：先合并书源 header 与登录 header，
  // 再由脚本传入的 headers、URL 选项 headers 依次覆盖
  const headers: Record<string, string> = {
    ...(input?.sourceHeaders ?? {}),
    ...readLoginHeaderMap(state, input?.sourceUrl ?? ''),
    ...(overrides.headers ?? {}),
    ...optionHeaders,
  };

  let body: string | null = null;

  if (overrides.body !== undefined) {
    body = overrides.body;
  } else {
    body = readOptionBody(options);
  }

  let url = optionUrl;
  const jsOption = readOptionJs(options);

  if (jsOption && resolveUrlScript) {
    try {
      const next = resolveUrlScript(jsOption, url);

      if (next && looksLikeUrl(next)) {
        url = resolveUrl(url, next.trim());
      }
    } catch {
      // js 选项执行失败时保留原地址，与 Legado 一致
    }
  }

  const escapeCharset = isEscapeCharset(charset);
  const escapeFormBody =
    method === 'POST' && escapeCharset && body !== null && !isJsonLike(body) && !isXmlLike(body);

  if (escapeCharset && method !== 'POST') {
    url = encodeEscapeQuery(url);
  }

  // escape 表单编码只依据 method 与 body 形态，不因书源已声明 Content-Type 而跳过
  if (escapeFormBody && body !== null) {
    body = encodeEscapeForm(body);
  }

  const cookieKey = Object.keys(headers).find((key) => key.toLowerCase() === 'cookie');

  if (enabledCookieJar) {
    // 对齐 Legado 的 setCookie()：数据库里的 Cookie 与请求自带的临时 Cookie
    // 合并，临时 Cookie 优先，不能被 CookieJar 里的旧值盖掉。
    const jarCookie = jarCookieFor(state, hostOfUrl(url));

    if (jarCookie) {
      if (cookieKey && headers[cookieKey]) {
        headers[cookieKey] = mergeCookieStrings(jarCookie, headers[cookieKey]);
      } else {
        headers.Cookie = jarCookie;
      }
    }
  } else if (!cookieKey) {
    const cookie = state.cookies[hostOfUrl(url)];

    if (cookie) {
      headers.Cookie = cookie;
    }
  }

  if (method === 'POST' && !hasHeader(headers, 'content-type')) {
    if (escapeFormBody) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else {
      headers['Content-Type'] = 'application/json';
    }
  }

  // 书源常把 `deviceId=${java.androidId()}` 拼进 Cookie，宿主返回空值后
  // 这里把空字段去掉，避免服务端收到 `deviceId=` 反而判成设备不匹配。
  const finalCookieKey = Object.keys(headers).find((key) => key.toLowerCase() === 'cookie');

  if (finalCookieKey) {
    const compact = compactCookieHeader(headers[finalCookieKey]);

    if (compact) {
      headers[finalCookieKey] = compact;
    } else {
      delete headers[finalCookieKey];
    }
  }

  const webViewEnabled = method === 'GET' && isWebViewEnabled(options.webView);
  const rawWebJs = typeof options.webJs === 'string' ? options.webJs.trim() : '';

  return {
    url,
    method,
    headers,
    body,
    timeoutMs: overrides.timeoutMs,
    charset,
    responseType: readOptionType(options) ?? undefined,
    retry: readOptionRetry(options),
    bodyJs: readOptionBodyJs(options) ?? undefined,
    webView: webViewEnabled || undefined,
    webViewDelayMs: webViewEnabled ? parseWebViewDelay(options.webViewDelayTime) : undefined,
    webViewJs: webViewEnabled && rawWebJs ? rawWebJs : undefined,
  };
}

function signatureOf(request: LegadoHttpRequest): string {
  const headers = Object.keys(request.headers)
    .sort()
    .map((key) => [key.toLowerCase(), request.headers[key]]);

  return JSON.stringify([
    request.method,
    request.url,
    request.body,
    headers,
    request.charset ?? '',
    request.responseType ?? '',
    request.bodyJs ?? '',
    request.retry ?? 0,
    request.webView ?? false,
    request.webViewDelayMs ?? 0,
    request.webViewJs ?? '',
  ]);
}

/** 取缓存响应；失败过的地址在调用点抛错，等价于 java.ajax 抛异常 */
function resolveHit(response: LegadoHttpResponse): LegadoHttpResponse {
  if (response.error) {
    throw new Error(response.error);
  }

  return response;
}

function formatTime(value: unknown): string {
  let milliseconds = NaN;

  if (typeof value === 'number') {
    milliseconds = value > 1e12 ? value : value * 1000;
  } else if (typeof value === 'string') {
    const numeric = Number(value);

    if (Number.isFinite(numeric)) {
      milliseconds = numeric > 1e12 ? numeric : numeric * 1000;
    } else {
      milliseconds = Date.parse(value);
    }
  }

  if (!Number.isFinite(milliseconds)) {
    return '';
  }

  const date = new Date(milliseconds);
  const pad = (input: number) => String(input).padStart(2, '0');

  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

interface ExecutionContext {
  input: LegadoScriptInput;
  state: LegadoSessionState;
  cache: Map<string, LegadoHttpResponse>;
  counters: Map<string, number>;
  options: LegadoScriptOptions;
  /**
   * 本轮遇到的待发请求。
   *
   * 脚本常用 try/catch 包裹请求，异常会被吞掉并改走失败分支，
   * 所以不仅要靠异常中断，还要记录请求本身，执行结束后补发并重放。
   */
  pending: PendingHttpError[];
  /** 已打开的网页及其最终 HTML，按调用序号区分，跨重放轮次复用 */
  browserCache: Map<string, string>;
  browserCounters: Map<string, number>;
  /** 本轮要求打开的网页 */
  pendingBrowsers: PendingBrowserError[];
  /** 后台 WebView 执行结果，按请求签名与调用序号区分，跨重放轮次复用 */
  webViewCache: Map<string, CachedWebView>;
  webViewCounters: Map<string, number>;
  /** 本轮要求执行的 WebView 任务 */
  pendingWebViews: PendingWebViewError[];
  /** 图片验证码输入结果 */
  verificationCache: Map<string, CachedVerification>;
  verificationCounters: Map<string, number>;
  /** 本轮要求输入的图片验证码 */
  pendingVerifications: PendingVerificationError[];
}

/** RSS 文章字段，与 Legado 的 RssArticle / BaseRssArticle 对应 */
const RSS_ARTICLE_FIELDS = [
  'origin',
  'sort',
  'title',
  'order',
  'link',
  'pubDate',
  'description',
  'content',
  'image',
  'group',
  'read',
  'type',
  'durPos',
] as const;

function cloneRssArticleState(article: LegadoRssArticleState): LegadoRssArticleState {
  return {
    ...article,
    variables: cloneSessionEntry(article.variables) as Record<string, unknown>,
  };
}

/**
 * 脚本里的 rssArticle 宿主对象。
 *
 * 对齐 Legado 的 BaseRssArticle 与 iOS 桥接脚本：字段可直接读写，同时提供
 * getXxx / setXxx；变量读写走 getVariable / putVariable / variableMap；
 * variable 属性是变量表的 JSON 字符串。
 *
 * 注意：Hermes 不保证 Proxy 可用，variableMap 只提供方法，不支持下标直接读写。
 */
function createRssArticleHost(article: LegadoRssArticleState): Record<string, unknown> {
  const parseVariables = (value: unknown): Record<string, unknown> => {
    try {
      const source = typeof value === 'string' ? value : JSON.stringify(value ?? {});
      const parsed: unknown = JSON.parse(source || '{}');
      return isRecord(parsed) ? { ...parsed } : {};
    } catch {
      return {};
    }
  };

  const getVariable = (key?: unknown): unknown => {
    if (key === undefined || key === null || key === '') {
      return JSON.stringify(article.variables);
    }

    const value = article.variables[String(key)];

    return value === undefined ? '' : value;
  };

  const setVariable = (value: unknown): void => {
    article.variables = parseVariables(value);
  };

  const putVariable = (key: unknown, value: unknown): unknown => {
    article.variables[String(key)] = value;

    return value;
  };

  const variableMap = {
    get: (key: unknown) => {
      const value = article.variables[String(key)];

      return value === undefined ? null : value;
    },
    put: (key: unknown, value: unknown) => putVariable(key, value),
    remove: (key: unknown) => {
      const name = String(key);
      const previous = article.variables[name];

      delete article.variables[name];

      return previous === undefined ? null : previous;
    },
    containsKey: (key: unknown) =>
      Object.prototype.hasOwnProperty.call(article.variables, String(key)),
    size: () => Object.keys(article.variables).length,
    isEmpty: () => Object.keys(article.variables).length === 0,
    clear: () => {
      article.variables = {};
    },
    putAll: (value: unknown) => {
      article.variables = { ...article.variables, ...parseVariables(value) };
    },
    keySet: () => Object.keys(article.variables),
    values: () => Object.values(article.variables),
  };

  const host: Record<string, unknown> = {
    getVariable,
    setVariable,
    // 单机不落文件，大数据变量与普通变量一样保存在内存变量表里
    getBigVariable: (key: unknown) => getVariable(key),
    putVariable,
    putBigVariable: putVariable,
    variableMap,
    getVariableMap: () => ({ ...article.variables }),
  };

  const writeField = (field: (typeof RSS_ARTICLE_FIELDS)[number], value: unknown): void => {
    if (field === 'read') {
      article.read = value === true || value === 'true';
      return;
    }

    article[field] = value === null || value === undefined ? '' : String(value);
  };

  RSS_ARTICLE_FIELDS.forEach((field) => {
    const capitalized = field.charAt(0).toUpperCase() + field.slice(1);

    Object.defineProperty(host, field, {
      enumerable: true,
      get: () => article[field],
      set: (value: unknown) => {
        writeField(field, value);
      },
    });
    host[`get${capitalized}`] = () => article[field];
    host[`set${capitalized}`] = (value: unknown) => {
      writeField(field, value);
    };
  });

  Object.defineProperty(host, 'variable', {
    enumerable: true,
    get: () => JSON.stringify(article.variables),
    set: (value: unknown) => {
      article.variables = parseVariables(value);
    },
  });

  return host;
}

function createHostObjects(context: ExecutionContext): Record<string, unknown> {
  const { input, state, cache, counters, options, pending } = context;
  const {
    browserCache,
    browserCounters,
    pendingBrowsers,
    webViewCache,
    webViewCounters,
    pendingWebViews,
    verificationCache,
    verificationCounters,
    pendingVerifications,
  } = context;

  interface LocatedRequest {
    key: string;
    request: LegadoHttpRequest;
    hit: LegadoHttpResponse | undefined;
  }

  const locateRequest = (request: LegadoHttpRequest): LocatedRequest => {
    const signature = signatureOf(request);
    const ordinal = (counters.get(signature) ?? 0) + 1;
    counters.set(signature, ordinal);

    const key = `${signature}#${ordinal}`;

    return { key, request, hit: cache.get(key) };
  };

  /**
   * data: 伪地址不需要网络，直接在宿主侧解码。
   *
   * 不额外占用重放轮次，也让脚本里的 java.ajax 能拿到十六进制响应体，
   * 与 transport 中规则请求的处理保持一致。
   */
  const synthesize = (located: LocatedRequest): LegadoHttpResponse | null => {
    const payload = decodeDataUrlPayload(located.request.url);

    if (payload === null) {
      return null;
    }

    const response: LegadoHttpResponse = {
      url: located.request.url,
      status: 200,
      text: payload,
    };

    cache.set(located.key, response);

    return response;
  };

  const evaluateOptionScript = (code: string, resultValue: unknown): unknown => {
    const globals = globalThis as unknown as Record<string, unknown>;
    const hadResult = 'result' in globals;
    const previousResult = globals.result;
    globals.result = resultValue;

    try {
      const source = hoisted(code);

      try {
        return (0, eval)(source);
      } catch (error) {
        if (isTopLevelReturnError(error)) {
          return (0, eval)(`(function(){\n${source}\n})()`);
        }

        throw error;
      }
    } finally {
      if (hadResult) {
        globals.result = previousResult;
      } else {
        delete globals.result;
      }
    }
  };

  const resolveUrlScript = (code: string, currentUrl: string): string | null => {
    const value = evaluateOptionScript(code, currentUrl);

    if (value === null || value === undefined) {
      return null;
    }

    const text = String(value).trim();

    return looksLikeUrl(text) ? text : null;
  };

  const finalizeResponse = (
    request: LegadoHttpRequest,
    response: LegadoHttpResponse,
  ): LegadoHttpResponse => {
    if (response.error || request.responseType) {
      return response;
    }

    let text = response.text ?? '';
    const contentType = headerValueOf(response.headers ?? {}, 'content-type') ?? '';
    const isXmlResponse = /^(?:application|text)\/\w*\+?xml/i.test(contentType);

    // 与 Legado AnalyzeUrl 一致：XML 补声明与 bodyJs 二选一
    if (isXmlResponse && !/^\s*<\?xml/i.test(text)) {
      text = `<?xml version="1.0"?>${text}`;
    } else if (request.bodyJs) {
      const result = evaluateOptionScript(request.bodyJs, text);
      text = result === null || result === undefined ? '' : String(result);
    }

    return text === (response.text ?? '') ? response : { ...response, text };
  };

  const runRequest = (request: LegadoHttpRequest): LegadoHttpResponse => {
    const located = locateRequest(request);

    if (located.hit) {
      return finalizeResponse(located.request, resolveHit(located.hit));
    }

    const synthetic = synthesize(located);

    if (synthetic) {
      return synthetic;
    }

    const error = new PendingHttpError(located.key, located.request);
    pending.push(error);
    throw error;
  };

  const requestOnce = (raw: string, overrides?: RequestOverrides): LegadoHttpResponse => {
    const request = buildRequest(
      raw,
      state,
      options.enabledCookieJar !== false,
      overrides,
      resolveUrlScript,
      input,
    );
    return runRequest(request);
  };

  /**
   * 批量请求。
   *
   * Legado 的 ajaxAll 会把整批地址交给宿主并行请求。这里同样先把整批
   * 未命中的请求全部登记下来再中断，宿主一次发完，重放轮数不会随批量增大。
   */
  const requestAll = (urls: unknown): LegadoHttpResponse[] => {
    const list = Array.isArray(urls) ? urls : [];
    const responses: LegadoHttpResponse[] = [];
    let firstMiss: PendingHttpError | null = null;

    for (const item of list) {
      const request = buildRequest(
        String(item),
        state,
        options.enabledCookieJar !== false,
        {},
        resolveUrlScript,
        input,
      );
      const located = locateRequest(request);

      if (located.hit) {
        responses.push(finalizeResponse(located.request, resolveHit(located.hit)));
        continue;
      }

      const synthetic = synthesize(located);

      if (synthetic) {
        responses.push(synthetic);
        continue;
      }

      const error = new PendingHttpError(located.key, located.request, true);
      pending.push(error);

      if (!firstMiss) {
        firstMiss = error;
      }
    }

    if (firstMiss) {
      throw firstMiss;
    }

    return responses;
  };

  const webViewSignature = (request: SourceWebViewRequest): string =>
    hashString(
      JSON.stringify([
        request.html ?? '',
        request.url ?? '',
        request.js ?? '',
        request.sourceRegex ?? '',
        request.overrideUrlRegex ?? '',
        request.delayMs ?? 0,
        request.headers ?? {},
      ]),
    );

  /**
   * 同步语义的后台 WebView 调用：未命中缓存时抛出挂起异常，由内核在轮次之间
   * 交给宿主执行并缓存结果，重放时直接返回。
   */
  const runWebView = (request: SourceWebViewRequest): SourceWebViewResult => {
    const signature = webViewSignature(request);
    const ordinal = (webViewCounters.get(signature) ?? 0) + 1;
    webViewCounters.set(signature, ordinal);

    const key = `webview:${signature}#${ordinal}`;
    const hit = webViewCache.get(key);

    if (hit) {
      if (hit.error) {
        throw new Error(hit.error);
      }

      return hit;
    }

    const pendingError = new PendingWebViewError(key, request);
    pendingWebViews.push(pendingError);
    throw pendingError;
  };

  /** 后台 WebView 加载页面时携带的请求头：书源 header、登录 header、CookieJar 与全局 UA */
  const sourceHeaderMap = (url?: string): Record<string, string> => {
    const headers: Record<string, string> = { ...(input.sourceHeaders ?? {}) };
    const stored = state.locals[`loginHeader.${input.sourceUrl}`];

    if (typeof stored === 'string' && stored.trim()) {
      try {
        Object.assign(headers, toTextMap(JSON.parse(stored)));
      } catch {
        // 非 JSON 请求头忽略
      }
    }

    const targetUrl = url?.trim();

    if (targetUrl) {
      const jarCookie =
        options.enabledCookieJar !== false
          ? jarCookieFor(state, hostOfUrl(targetUrl))
          : (state.cookies[hostOfUrl(targetUrl)] ?? '');

      if (jarCookie) {
        const cookieKey = Object.keys(headers).find((key) => key.toLowerCase() === 'cookie');

        if (cookieKey && headers[cookieKey]) {
          headers[cookieKey] = mergeCookieStrings(jarCookie, headers[cookieKey]);
        } else if (cookieKey) {
          headers[cookieKey] = jarCookie;
        } else {
          headers.Cookie = jarCookie;
        }
      }
    }

    const cookieKey = Object.keys(headers).find((key) => key.toLowerCase() === 'cookie');

    if (cookieKey) {
      const compact = compactCookieHeader(headers[cookieKey] ?? '');

      if (compact) {
        headers[cookieKey] = compact;
      } else {
        delete headers[cookieKey];
      }
    }

    if (!hasHeader(headers, 'user-agent')) {
      headers['User-Agent'] = resolveUserAgent(getNetworkSettings());
    }

    return headers;
  };

  /** 图片验证码输入：未命中缓存时挂起，等待宿主弹窗返回 */
  const requestVerificationCode = (imageUrl: string): string => {
    const signature = hashString(imageUrl);
    const ordinal = (verificationCounters.get(signature) ?? 0) + 1;
    verificationCounters.set(signature, ordinal);

    const key = `verification:${signature}#${ordinal}`;
    const hit = verificationCache.get(key);

    if (hit) {
      if (hit.error) {
        throw new Error(hit.error);
      }

      return hit.value;
    }

    const pendingError = new PendingVerificationError(key, imageUrl);
    pendingVerifications.push(pendingError);
    throw pendingError;
  };

  let ruleContent: string | null = null;
  let ruleBaseUrl: string | undefined;

  const ruleBase = (): string => ruleBaseUrl || input.values.baseUrl || input.sourceUrl || '';

  const contentTextOf = (content?: unknown): string => {
    if (content === undefined || content === null) {
      if (ruleContent !== null) {
        return ruleContent;
      }

      const result = input.values.result;

      if (typeof result === 'string') {
        return result;
      }

      if (result === undefined || result === null) {
        return '';
      }

      try {
        return JSON.stringify(result);
      } catch {
        return String(result);
      }
    }

    if (typeof content === 'string') {
      return content;
    }

    if (isRecord(content)) {
      const node = (content as { __legadoNode?: unknown }).__legadoNode;

      if (node && typeof node === 'object') {
        return outerHtmlOf(node as HtmlNode);
      }
    }

    try {
      return JSON.stringify(content);
    } catch {
      return String(content);
    }
  };

  const contentNodeOf = (content: unknown): HtmlNode | null => {
    if (isRecord(content)) {
      const node = (content as { __legadoNode?: unknown }).__legadoNode;

      if (node && typeof node === 'object') {
        return node as HtmlNode;
      }
    }

    return null;
  };

  const normalizeRuleForContent = (rule: string, content: string): string => {
    const trimmed = rule.trim();

    if (/^@(?:json|css|regex|xpath):/i.test(trimmed)) {
      return trimmed;
    }

    if (isJsonContent(content) && trimmed.startsWith('$')) {
      return `@json:${trimmed}`;
    }

    return trimmed;
  };

  const extractRuleValues = (
    rule: string,
    content?: unknown,
    isUrl = false,
    allValues = false,
  ): string[] => {
    const trimmed = rule.trim();

    if (!trimmed) {
      return [];
    }

    const node = contentNodeOf(content);

    if (node) {
      let values: string[];

      if (allValues) {
        values = extractAllFromItem({ kind: 'html', node }, trimmed, ruleBase());
      } else {
        const item: RuleItem = { kind: 'html', node };
        const value = extractField(item, trimmed, ruleBase());
        values = value === null || value === '' ? [] : [value];
      }

      return isUrl ? values.map((entry) => resolveUrl(ruleBase(), entry)) : values;
    }

    const text = contentTextOf(content);
    const normalized = normalizeRuleForContent(trimmed, text);
    const values = extractAll(text, normalized, ruleBase());

    if (!isUrl) {
      return values;
    }

    const base = ruleBase();
    return values.map((entry) => (entry ? resolveUrl(base, entry) : base));
  };

  const selectRuleNodes = (rule: string, content?: unknown): HtmlNode[] => {
    const trimmed = rule.trim();

    if (!trimmed) {
      return [];
    }

    const node = contentNodeOf(content);

    if (node) {
      try {
        const direct = selectNodes(node, trimmed);

        if (direct.length > 0) {
          return direct;
        }
      } catch {
        // 非 CSS 规则交给完整规则引擎处理
      }
    }

    const text = contentTextOf(content);
    const normalized = normalizeRuleForContent(trimmed, text);
    const items = selectItems(text, normalized);

    return items
      .filter((item): item is { kind: 'html'; node: HtmlNode } => item.kind === 'html')
      .map((item) => item.node);
  };

  function wrapElements(nodes: HtmlNode[]): Record<string, unknown>[] {
    const wrapped = decorateList(nodes.map((item) => wrapElement(item)));

    Object.defineProperties(wrapped, {
      text: {
        value: () =>
          nodes
            .map((item) => textOf(item))
            .filter((item) => item.length > 0)
            .join(' '),
        enumerable: false,
      },
      eachText: {
        value: () => nodes.map((item) => textOf(item)),
        enumerable: false,
      },
      attr: {
        value: (name: unknown) =>
          nodes.map((item) => attributeOf(item, String(name ?? '')) ?? '')[0] ?? '',
        enumerable: false,
      },
      select: {
        value: (selector: unknown) =>
          wrapElements(nodes.flatMap((item) => selectNodes(item, String(selector ?? '')))),
        enumerable: false,
      },
      first: { value: () => (nodes[0] ? wrapElement(nodes[0]) : null), enumerable: false },
      last: {
        value: () => (nodes.length > 0 ? wrapElement(nodes[nodes.length - 1]!) : null),
        enumerable: false,
      },
    });

    return wrapped;
  }

  function wrapElement(node: HtmlNode): Record<string, unknown> {
    return {
      __legadoNode: node,
      text: () => textOf(node),
      ownText: () => ownTextOf(node),
      attr: (name: unknown) => attributeOf(node, String(name ?? '')) ?? '',
      select: (selector: unknown) => wrapElements(selectNodes(node, String(selector ?? ''))),
      outerHtml: () => outerHtmlOf(node),
      html: () => htmlOf(node),
      children: () => wrapElements((node.children ?? []) as unknown as HtmlNode[]),
      toString: () => textOf(node),
      valueOf: () => textOf(node),
    };
  }

  const isHttpUrlTarget = (value: unknown): boolean => {
    if (typeof value !== 'string') {
      return false;
    }

    const trimmed = value.trim();

    return (
      /^(?:https?:|data:)/i.test(trimmed) ||
      trimmed.startsWith('/') ||
      trimmed.startsWith('./') ||
      trimmed.startsWith('../')
    );
  };

  const requestDirect = (
    method: LegadoHttpRequest['method'],
    urlValue: unknown,
    headersValue?: unknown,
    bodyValue?: unknown,
    timeoutValue?: unknown,
  ): Record<string, unknown> => {
    const overrides: RequestOverrides = {
      method,
      headers: headersArgument(headersValue),
      timeoutMs: timeoutArgument(timeoutValue),
    };

    if (method === 'POST') {
      overrides.body =
        bodyValue === undefined || bodyValue === null
          ? null
          : typeof bodyValue === 'string'
            ? bodyValue
            : JSON.stringify(bodyValue);
    }

    const response = requestOnce(firstUrlString(urlValue), overrides);
    return createResponseObject(response);
  };

  const readJavaValue = (key: unknown): unknown => {
    const name = String(key ?? '');

    if (name === 'bookName') {
      return (input.values.book as Record<string, unknown> | undefined)?.name ?? '';
    }

    if (name === 'title') {
      return (input.values.chapter as Record<string, unknown> | undefined)?.title ?? '';
    }

    const value = state.locals[name];
    return value === undefined || value === null ? '' : value;
  };

  const java: Record<string, unknown> = {
    ajax: (raw: unknown, timeout?: unknown) =>
      requestOnce(
        firstUrlString(raw),
        timeout === undefined ? undefined : { timeoutMs: timeoutArgument(timeout) },
      ).text,
    ajaxAll: (urls: unknown) => requestAll(urls).map((response) => createResponseObject(response)),
    ajaxTestAll: (urls: unknown, timeout?: unknown) => {
      void timeout;
      return requestAll(urls).map((response) => createResponseObject(response));
    },
    connect: (url: unknown, header?: unknown, timeout?: unknown) =>
      requestDirect('GET', url, header, undefined, timeout),
    get: (keyOrUrl: unknown, ...rest: unknown[]) => {
      if (rest.length > 0 || isHttpUrlTarget(keyOrUrl)) {
        return requestDirect('GET', keyOrUrl, rest[0], undefined, rest[1]);
      }

      return readJavaValue(keyOrUrl);
    },
    head: (url: unknown, headers?: unknown, timeout?: unknown) =>
      requestDirect('HEAD', url, headers, undefined, timeout),
    post: (url: unknown, body?: unknown, headers?: unknown, timeout?: unknown) =>
      requestDirect('POST', url, headers, body, timeout),
    log: (message: unknown) => {
      options.onLog?.(String(message ?? ''));
      return message;
    },
    logType: (value: unknown) => {
      options.onLog?.(value === null || value === undefined ? 'null' : typeof value);
    },
    toast: (message: unknown) => options.onToast?.(String(message ?? '')),
    longToast: (message: unknown) => options.onToast?.(String(message ?? '')),
    base64Encode: (value: unknown) => base64Encode(String(value ?? '')),
    base64Decode: (value: unknown) => base64Decode(String(value ?? '')),
    base64DecodeToByteArray: (value: unknown) =>
      value === null || value === undefined || value === '' ? null : base64DecodeList(value),
    hexEncodeToString: (value: unknown) => hexEncodeToString(String(value ?? '')),
    hexDecodeToString: (value: unknown) => hexDecodeToString(String(value ?? '')),
    hexDecodeToByteArray: (value: unknown) => hexDecodeList(String(value ?? '')),
    strToBytes: (value: unknown) => toByteList(String(value ?? '')),
    bytesToStr: (value: unknown) => bytesToText(value),
    md5Encode: (value: unknown) => md5Hex(String(value ?? '')),
    md5Encode16: (value: unknown) => md5Hex16(String(value ?? '')),
    digestHex: (data: unknown, algorithm: unknown) => {
      const output = digestBytes(String(algorithm ?? ''), utf8Encode(String(data ?? '')));
      return output ? hexEncodeList(Array.from(output)) : '';
    },
    digestBase64Str: (data: unknown, algorithm: unknown) => {
      const output = digestBytes(String(algorithm ?? ''), utf8Encode(String(data ?? '')));
      return output ? base64EncodeList(Array.from(output)) : '';
    },
    HMacHex: (data: unknown, algorithm: unknown, key: unknown) => {
      const output = hmacBytes(
        String(algorithm ?? ''),
        utf8Encode(String(key ?? '')),
        utf8Encode(String(data ?? '')),
      );
      return output ? hexEncodeList(Array.from(output)) : '';
    },
    HMacBase64: (data: unknown, algorithm: unknown, key: unknown) => {
      const output = hmacBytes(
        String(algorithm ?? ''),
        utf8Encode(String(key ?? '')),
        utf8Encode(String(data ?? '')),
      );
      return output ? base64EncodeList(Array.from(output)) : '';
    },
    createSymmetricCrypto: (transformation: unknown, key: unknown, iv?: unknown) =>
      createSymmetricCryptoApi(transformation, key, iv),
    randomUUID: () => createUuidString(),
    encodeURI: (value: unknown) => formUrlEncode(String(value ?? '')),
    htmlFormat: (value: unknown) => String(value ?? '').replace(/<[^>]*>/g, ''),
    utf8ToGbk: (value: unknown) => String(value ?? ''),
    timeFormat: (value: unknown) => formatTime(value),
    timeFormatUTC: (time: unknown, format: unknown, sh: unknown) => {
      const milliseconds = Number(time);
      const rawOffset = sh === undefined || sh === null || sh === '' ? NaN : Number(sh);
      const offsetHours = Number.isFinite(rawOffset) ? rawOffset : 8;

      return formatJavaTime(
        Number.isFinite(milliseconds) ? milliseconds : 0,
        String(format ?? 'yyyy-MM-dd HH:mm:ss'),
        offsetHours * 3600000,
      );
    },
    getCookie: (tag: unknown, key?: unknown) =>
      readCookie(state, String(tag ?? ''), key ? String(key) : undefined),
    // 对应 Legado 的 java.androidId()，书源用它拼 Cookie 里的 deviceId
    androidId: () => readAndroidId(),
    // 书源常用它拼请求头，跟随「网络设置」里的全局 UA
    getWebViewUA: () => resolveUserAgent(getNetworkSettings()),
    // 后台 WebView：加载页面并执行 JS，js 为空时返回整个页面源码
    webView: (html?: unknown, url?: unknown, js?: unknown, cacheFirst?: unknown) => {
      const targetUrl = url === undefined || url === null ? '' : String(url);
      const result = runWebView({
        html: html === undefined || html === null ? '' : String(html),
        url: targetUrl,
        js: js === undefined || js === null ? '' : String(js),
        headers: sourceHeaderMap(targetUrl),
        cacheFirst: cacheFirst === true || cacheFirst === 'true',
      });

      return result.body;
    },
    // 后台 WebView：嗅探页面加载的资源地址，按正则返回第一个匹配项
    webViewGetSource: (
      html?: unknown,
      url?: unknown,
      js?: unknown,
      sourceRegex?: unknown,
      cacheFirst?: unknown,
      delayTime?: unknown,
    ) => {
      const targetUrl = url === undefined || url === null ? '' : String(url);
      const result = runWebView({
        html: html === undefined || html === null ? '' : String(html),
        url: targetUrl,
        js: js === undefined || js === null ? '' : String(js),
        sourceRegex: String(sourceRegex ?? ''),
        delayMs: parseWebViewDelay(delayTime),
        headers: sourceHeaderMap(targetUrl),
        cacheFirst: cacheFirst === true || cacheFirst === 'true',
      });

      return result.body;
    },
    // 后台 WebView：嗅探页面跳转地址，按正则返回第一个匹配项
    webViewGetOverrideUrl: (
      html?: unknown,
      url?: unknown,
      js?: unknown,
      overrideUrlRegex?: unknown,
      cacheFirst?: unknown,
      delayTime?: unknown,
    ) => {
      const targetUrl = url === undefined || url === null ? '' : String(url);
      const result = runWebView({
        html: html === undefined || html === null ? '' : String(html),
        url: targetUrl,
        js: js === undefined || js === null ? '' : String(js),
        overrideUrlRegex: String(overrideUrlRegex ?? ''),
        delayMs: parseWebViewDelay(delayTime),
        headers: sourceHeaderMap(targetUrl),
        cacheFirst: cacheFirst === true || cacheFirst === 'true',
      });

      return result.body;
    },
    getVerificationCode: (imageUrl: unknown) => requestVerificationCode(String(imageUrl ?? '')),
    put: (key: unknown, value: unknown) => {
      state.locals[String(key)] = value;
      return value;
    },
    getTag: () => input.sourceUrl,
    getSource: () => source,
    toNumChapter: (value: unknown) => convertChapterNumber(value),
    toURL: (url: unknown, baseUrl?: unknown) => createJsUrl(url, baseUrl),
    openUrl: (url: unknown) => options.onOpenUrl?.(String(url ?? '')),
    clearTtsCache: () => true,
    setContent: (content: unknown, baseUrl?: unknown) => {
      ruleContent = content === undefined || content === null ? '' : contentTextOf(content);

      if (baseUrl !== undefined && baseUrl !== null && baseUrl !== '') {
        ruleBaseUrl = String(baseUrl);
      }

      return java;
    },
    getString: (rule: unknown, content?: unknown, isUrl?: unknown) => {
      let actualContent = content;
      let actualIsUrl = isUrl === true;

      if (typeof content === 'boolean') {
        actualContent = undefined;
        actualIsUrl = false;
      }

      return extractRuleValues(String(rule ?? ''), actualContent, actualIsUrl).join('\n');
    },
    getStringList: (rule: unknown, content?: unknown, isUrl?: unknown) => {
      let actualContent = content;
      let actualIsUrl = isUrl === true;

      if (typeof content === 'boolean') {
        actualContent = undefined;
        actualIsUrl = false;
      }

      return decorateList(extractRuleValues(String(rule ?? ''), actualContent, actualIsUrl, true));
    },
    getElement: (rule: unknown, content?: unknown) => {
      const nodes = selectRuleNodes(String(rule ?? ''), content);
      return nodes[0] ? wrapElement(nodes[0]) : null;
    },
    getElements: (rule: unknown, content?: unknown) =>
      wrapElements(selectRuleNodes(String(rule ?? ''), content)),
    startBrowser: (url: unknown, title?: unknown, html?: unknown) => {
      const initialHtml =
        html === undefined || html === null || html === '' ? undefined : String(html);

      options.onOpenUrl?.(
        String(url ?? ''),
        title === undefined ? undefined : String(title),
        initialHtml,
      );
    },
    showBrowser: (url: unknown) => options.onOpenUrl?.(String(url ?? '')),
    /**
     * 书源设置页依赖网页里的操作结果：先把网页交给界面，
     * 用户完成后把最终 HTML 缓存下来，重放时直接返回。
     *
     * 对齐 Legado：默认在用户完成后用 HTTP 重新请求原地址，拿到验证
     * 通过后的服务端响应；传 refetchAfterSuccess = false 时直接使用
     * WebView 返回的 HTML。第四个参数是 startBrowserAwait 的 html 初始页面。
     */
    startBrowserAwait: (
      url: unknown,
      title?: unknown,
      refetchAfterSuccess?: unknown,
      html?: unknown,
    ) => {
      const targetUrl = String(url ?? '');
      let refetch = true;
      let initialHtml: string | undefined;

      if (typeof refetchAfterSuccess === 'boolean') {
        refetch = refetchAfterSuccess;
      } else if (typeof refetchAfterSuccess === 'string' && refetchAfterSuccess) {
        // 兼容书源把 html 作为第三个参数传入的写法
        const lowered = refetchAfterSuccess.toLowerCase();

        if (lowered === 'true') {
          refetch = true;
        } else if (lowered === 'false') {
          refetch = false;
        } else {
          initialHtml = refetchAfterSuccess;
        }
      }

      if (html !== undefined && html !== null && html !== '') {
        initialHtml = String(html);
      }

      const request: LegadoBrowserRequest = {
        url: targetUrl,
        title: String(title ?? ''),
        html: initialHtml,
        refetchAfterSuccess: refetch,
      };
      const ordinal = (browserCounters.get(request.url) ?? 0) + 1;
      browserCounters.set(request.url, ordinal);

      const key = `browser:${request.url}#${ordinal}`;
      const hit = browserCache.get(key);

      if (hit === undefined) {
        const error = new PendingBrowserError(key, request);
        pendingBrowsers.push(error);
        throw error;
      }

      return createResponseObject({ url: request.url, status: 200, text: hit });
    },
    reLoginView: () => undefined,
    refreshExplore: () => undefined,
    searchBook: () => undefined,
    open: (url: unknown) => options.onOpenUrl?.(String(url ?? '')),
  };

  const cookie = {
    getCookie: (tag: unknown, key?: unknown) =>
      readCookie(state, String(tag ?? ''), key ? String(key) : undefined),
    setCookie: (tag: unknown, value: unknown) =>
      writeCookie(state, String(tag ?? ''), String(value ?? '')),
    removeCookie: (tag: unknown, key?: unknown) =>
      removeCookie(state, String(tag ?? ''), key ? String(key) : undefined),
  };

  const assignSourceVariables = (value: unknown) => {
    try {
      const parsed: unknown = JSON.parse(String(value ?? '{}'));
      state.variables = isRecord(parsed) ? parsed : {};
    } catch {
      state.variables = {};
    }
  };

  const source = {
    bookSourceName: input.sourceName,
    bookSourceUrl: input.sourceUrl,
    loginUi: input.loginUi,
    getKey: () => input.sourceUrl,
    getVariable: (key?: unknown) => {
      if (key === undefined || key === null || key === '') {
        return JSON.stringify(state.variables);
      }

      return state.variables[String(key)];
    },
    setVariable: assignSourceVariables,
    putVariable: assignSourceVariables,
    getLoginInfo: () => JSON.stringify(state.loginInfo),
    getLoginInfoMap: () => ({ ...state.loginInfo }),
    putLoginInfo: (value: unknown) => {
      try {
        const parsed: unknown = JSON.parse(String(value ?? '{}'));
        state.loginInfo = isRecord(parsed) ? toTextMap(parsed) : {};
      } catch {
        state.loginInfo = {};
      }
    },
    getLoginHeader: () => {
      const value = state.locals[`loginHeader.${input.sourceUrl}`];
      return typeof value === 'string' ? value : null;
    },
    putLoginHeader: (value: unknown) => {
      const text = String(value ?? '');
      state.locals[`loginHeader.${input.sourceUrl}`] = text;

      try {
        const parsed: unknown = JSON.parse(text);

        if (isRecord(parsed)) {
          const map = toTextMap(parsed);
          const cookieKey = Object.keys(map).find((key) => key.toLowerCase() === 'cookie');

          if (cookieKey && map[cookieKey]) {
            removeCookie(state, input.sourceUrl);
            writeCookie(state, input.sourceUrl, map[cookieKey]);
          }
        }
      } catch {
        // 非 JSON 请求头不影响保存
      }

      return text;
    },
    removeLoginHeader: () => {
      delete state.locals[`loginHeader.${input.sourceUrl}`];
      removeCookie(state, input.sourceUrl);
    },
    getHeaderMap: (includeLoginHeader?: unknown) => {
      const map: Record<string, unknown> = {};

      if (includeLoginHeader !== false) {
        const stored = state.locals[`loginHeader.${input.sourceUrl}`];

        if (typeof stored === 'string' && stored.trim()) {
          try {
            Object.assign(map, toTextMap(JSON.parse(stored)));
          } catch {
            // 忽略非 JSON 请求头
          }
        }
      }

      const hasUserAgent = Object.keys(map).some((key) => key.toLowerCase() === 'user-agent');

      if (!hasUserAgent) {
        map['User-Agent'] = resolveUserAgent(getNetworkSettings());
      }

      Object.defineProperties(map, {
        put: {
          value: (key: unknown, value: unknown) => {
            map[String(key ?? '')] = String(value ?? '');
            return map[String(key ?? '')];
          },
          enumerable: false,
        },
        putAll: {
          value: (other: unknown) => {
            if (isRecord(other)) {
              Object.keys(other).forEach((key) => {
                if (typeof other[key] !== 'function') {
                  map[key] = other[key];
                }
              });
            }
          },
          enumerable: false,
        },
      });

      return map;
    },
  };

  const cacheApi = {
    get: (key: unknown) => cache.get(String(key)),
    put: (key: unknown, value: unknown) => {
      cache.set(String(key), value as LegadoHttpResponse);
    },
    delete: (key: unknown) => {
      cache.delete(String(key));
    },
    /**
     * Legado 的 CacheManager 内存缓存。
     *
     * 书源的段评气泡用 putMemory / getFromMemory 记录每个段落点了没有，
     * 缺少这两个方法时 paraForAndroid 会抛「undefined is not a function」，
     * 整段正文脚本失败。
     */
    putMemory: (key: unknown, value: unknown) => {
      state.locals[`cache.${String(key)}`] = value;
    },
    getFromMemory: (key: unknown) => state.locals[`cache.${String(key)}`],
    deleteMemory: (key: unknown) => {
      delete state.locals[`cache.${String(key)}`];
    },
  };

  const values = input.values;
  const book = {
    type: 0,
    order: 0,
    durChapterIndex: 0,
    durChapterTitle: '',
    name: '',
    author: '',
    kind: '',
    coverUrl: '',
    intro: '',
    bookUrl: '',
    tocUrl: '',
    latestChapterTitle: '',
    totalChapterNum: 0,
    wordCount: '',
    ...(values.book ?? {}),
    getVariable: (key: unknown) => state.locals[`book.${String(key)}`] ?? '',
    setUseReplaceRule: () => undefined,
  };

  const chapter = {
    url: '',
    title: '',
    isVolume: false,
    baseUrl: '',
    bookUrl: '',
    index: 0,
    isVip: false,
    isPay: false,
    tag: '',
    ...(values.chapter ?? {}),
  };

  const rssArticle = values.rssArticle ? createRssArticleHost(values.rssArticle) : undefined;

  return { java, cookie, source, cache: cacheApi, book, chapter, rssArticle };
}

/**
 * 已加载 jsLib 的书源标识。
 *
 * jsLib 有一百多 KB，而目录规则会对每个章节执行一次 chapterUrl 脚本，
 * 每次执行都重新加载会让几百章的目录解析耗时几十秒。这里按书源缓存：
 * 同一书源只在第一次执行时加载，后续脚本与重放轮直接复用全局函数。
 */
let loadedLib: string | null = null;

function ensureLibLoaded(lib: string): void {
  if (loadedLib === lib) {
    return;
  }

  if (lib.trim()) {
    (0, eval)(hoisted(lib));
  }

  loadedLib = lib;
}

function executeOnce(context: ExecutionContext, includeLib: boolean): unknown {
  const { input } = context;
  const host = createHostObjects(context);

  const globals = globalThis as unknown as Record<string, unknown>;
  const chapterTitle = input.values.chapter?.title;
  const injected: Record<string, unknown> = {
    ...host,
    ...createJavaBridgeGlobals(),
    result: input.values.result,
    baseUrl: input.values.baseUrl ?? '',
    key: input.values.key ?? '',
    page: input.values.page ?? 1,
    infoMap: input.values.infoMap ?? {},
    title: input.values.title ?? (typeof chapterTitle === 'string' ? chapterTitle : ''),
    src: input.values.src ?? input.values.result ?? '',
    nextChapterUrl: input.values.nextChapterUrl ?? '',
  };

  const backup = new Map<string, { exists: boolean; value: unknown }>();

  HOST_GLOBAL_KEYS.forEach((key) => {
    backup.set(key, { exists: key in globals, value: globals[key] });
    globals[key] = injected[key];
  });

  // Node 等环境里的 globalThis.crypto 是只读 getter，书源若写 var crypto = ... 会静默失败。
  // 执行期间换成可写属性，结束后恢复原定义。
  const cryptoDescriptor = Object.getOwnPropertyDescriptor(globals, 'crypto');
  let overrideCrypto = false;

  if (
    cryptoDescriptor &&
    cryptoDescriptor.configurable &&
    typeof cryptoDescriptor.get === 'function' &&
    !cryptoDescriptor.set
  ) {
    Object.defineProperty(globals, 'crypto', {
      value: undefined,
      writable: true,
      configurable: true,
      enumerable: cryptoDescriptor.enumerable,
    });
    overrideCrypto = true;
  }

  let before: Set<string> | null = null;

  try {
    // jsLib 也是普通脚本，加载时必须能看到 java / source 这些宿主对象。
    if (includeLib) {
      ensureLibLoaded(input.lib);
    }

    // jsLib 声明的全局函数此时已经存在，不会被下面的清理逻辑删除。
    before = new Set(Object.getOwnPropertyNames(globals));

    if (typeof eval !== 'function') {
      throw new AppError('RULE_UNSUPPORTED', '当前运行环境不支持动态执行书源脚本');
    }

    // 间接 eval 让脚本运行在全局作用域：
    // 1. 能拿到与 Rhino 一致的「最后一条语句完成值」；
    // 2. jsLib 里的 this.java、this.getToken() 能命中全局宿主对象。
    return (0, eval)(hoisted(input.code)) as unknown;
  } catch (error) {
    // 少数书源会在规则顶层写 return，全局脚本不允许，
    // 这种情况下退化为函数体执行，返回值由 return 提供。
    if (isTopLevelReturnError(error)) {
      return (0, eval)(`(function(){\n${hoisted(input.code)}\n})()`) as unknown;
    }

    throw error;
  } finally {
    HOST_GLOBAL_KEYS.forEach((key) => {
      const saved = backup.get(key);

      if (saved?.exists) {
        globals[key] = saved.value;
      } else {
        try {
          delete globals[key];
        } catch {
          // 忽略不可删除的注入项
        }
      }
    });

    if (before) {
      const snapshot = before;

      Object.getOwnPropertyNames(globals).forEach((key) => {
        if (!snapshot.has(key)) {
          try {
            delete globals[key];
          } catch {
            // var 与 function 声明创建的全局属性不可删除，交给下一次执行覆盖
          }
        }
      });
    }

    if (overrideCrypto && cryptoDescriptor) {
      try {
        Object.defineProperty(globals, 'crypto', cryptoDescriptor);
      } catch {
        // 脚本声明为不可配置属性时忽略恢复
      }
    }
  }
}

function isTopLevelReturnError(error: unknown): boolean {
  if (!(error instanceof SyntaxError)) {
    return false;
  }

  return /return/i.test(error.message);
}

function normalizeValue(value: unknown): unknown {
  if (value === undefined || value === null) {
    return '';
  }

  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined || item === null ? '' : item));
  }

  return value;
}

/** 一次宿主往返最多并行发送的请求数，避免批量抓取把连接打满 */
const SEND_CONCURRENCY = 6;

/** 收集本轮尚未打开完成的网页（按 key 去重） */
function collectUnresolvedBrowsers(
  pending: PendingBrowserError[],
  cache: Map<string, string>,
): PendingBrowserError[] {
  const result: PendingBrowserError[] = [];
  const seen = new Set<string>();

  pending.forEach((item) => {
    if (cache.has(item.key) || seen.has(item.key)) {
      return;
    }

    seen.add(item.key);
    result.push(item);
  });

  return result;
}

/** 逐个打开网页并缓存最终 HTML；没有界面实现时按空页面处理 */
async function openPendingBrowsers(
  items: PendingBrowserError[],
  cache: Map<string, string>,
  openBrowser: LegadoScriptOptions['openBrowser'],
  context?: {
    state: LegadoSessionState;
    send: LegadoHttpSender;
  },
): Promise<void> {
  for (const item of items) {
    let result: LegadoBrowserResult = { html: '' };

    if (openBrowser) {
      try {
        const raw = await openBrowser(item.request);
        result = typeof raw === 'string' ? { html: raw } : raw;
      } catch {
        result = { html: '' };
      }
    }

    const targetUrl = item.request.url;

    // 网页弹层里拿到的 Cookie 写回 CookieJar，后续请求与重新请求都会带上
    if (context && result.cookie) {
      const cookies = result.cookie
        .split(';')
        .map((part) => part.trim())
        .filter((part) => part.includes('='));

      if (cookies.length > 0) {
        applyResponseCookies(context.state, targetUrl, cookies);
      }
    }

    let html = result.html ?? '';
    const refetch = item.request.refetchAfterSuccess !== false;
    const canRefetch =
      refetch &&
      Boolean(openBrowser) &&
      Boolean(context) &&
      Boolean(targetUrl) &&
      !/^data:/i.test(targetUrl) &&
      !targetUrl.startsWith('about:');

    if (canRefetch && context) {
      try {
        const headers: Record<string, string> = {};
        const cookie = jarCookieFor(context.state, hostOfUrl(targetUrl));

        if (cookie) {
          headers.Cookie = cookie;
        }

        if (!hasHeader(headers, 'user-agent')) {
          headers['User-Agent'] = resolveUserAgent(getNetworkSettings());
        }

        const response = await context.send({
          url: targetUrl,
          method: 'GET',
          headers,
          body: null,
        });

        if (response.setCookie && response.setCookie.length > 0) {
          applyResponseCookies(context.state, targetUrl, response.setCookie);
        }

        if (response.text) {
          html = response.text;
        }
      } catch {
        // 重新请求失败时回退到弹层返回的 HTML
      }
    }

    cache.set(item.key, html);
  }
}

/** 收集本轮尚未拿到结果的 WebView 任务（按 key 去重） */
function collectUnresolvedWebViews(
  pending: PendingWebViewError[],
  cache: Map<string, CachedWebView>,
): PendingWebViewError[] {
  const result: PendingWebViewError[] = [];
  const seen = new Set<string>();

  pending.forEach((item) => {
    if (cache.has(item.key) || seen.has(item.key)) {
      return;
    }

    seen.add(item.key);
    result.push(item);
  });

  return result;
}

async function runPendingWebViews(
  items: PendingWebViewError[],
  cache: Map<string, CachedWebView>,
  runWebView: LegadoScriptOptions['runWebView'],
  signal?: AbortSignal,
): Promise<void> {
  for (const item of items) {
    if (signal?.aborted) {
      throw new AppError('CANCELLED', '已停止测试');
    }

    try {
      const result = await (runWebView ?? runSourceWebView)({ ...item.request, signal });

      if (signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      cache.set(item.key, {
        url: result.url ?? '',
        body: result.body ?? '',
        cookie: result.cookie,
      });
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') {
        throw error;
      }

      if (signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      cache.set(item.key, {
        url: item.request.url ?? '',
        body: '',
        error: getErrorMessage(error),
      });
    }
  }
}

/** 收集本轮尚未输入的图片验证码（按 key 去重） */
function collectUnresolvedVerifications(
  pending: PendingVerificationError[],
  cache: Map<string, CachedVerification>,
): PendingVerificationError[] {
  const result: PendingVerificationError[] = [];
  const seen = new Set<string>();

  pending.forEach((item) => {
    if (cache.has(item.key) || seen.has(item.key)) {
      return;
    }

    seen.add(item.key);
    result.push(item);
  });

  return result;
}

async function runPendingVerifications(
  items: PendingVerificationError[],
  cache: Map<string, CachedVerification>,
  requestCode: LegadoScriptOptions['requestVerificationCode'],
): Promise<void> {
  for (const item of items) {
    try {
      if (!requestCode) {
        throw new Error('当前环境不支持弹出图片验证码输入框');
      }

      const value = await requestCode(item.imageUrl);
      cache.set(item.key, { value: String(value ?? '') });
    } catch (error) {
      cache.set(item.key, { value: '', error: getErrorMessage(error) });
    }
  }
}

/** 收集本轮尚未拿到响应的请求（按 key 去重） */
function collectUnresolved(
  pending: PendingHttpError[],
  cache: Map<string, LegadoHttpResponse>,
): PendingHttpError[] {
  const result: PendingHttpError[] = [];
  const seen = new Set<string>();

  pending.forEach((item) => {
    if (cache.has(item.key) || seen.has(item.key)) {
      return;
    }

    seen.add(item.key);
    result.push(item);
  });

  return result;
}

/**
 * 挑选本轮要补发的请求。
 *
 * 书源换线时会把同一地址依次换成不同线路的地址，这些请求互为替代，
 * 只发第一个就能拿到结果；ajaxAll 一次登记多个地址属于真并发，
 * 必须整批发完，否则轮数会随批量大小线性增长。
 */
function pickPending(items: PendingHttpError[]): PendingHttpError[] {
  if (items.length <= 1) {
    return items;
  }

  return items[0]?.batch ? items : items.slice(0, 1);
}

/**
 * 并行取回本轮登记的请求；单个地址失败缓存为异常，交回脚本处理。
 *
 * jar 是跨轮次保留的 Cookie 状态：响应里的 Set-Cookie 直接写进去，
 * 下一轮重放时 buildRequest 会自动带上，等价于 Legado 的 CookieJar。
 */
const RETRY_BASE_DELAY_MS = 200;

function waitForRetryDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new AppError('CANCELLED', '已停止测试'));
  }

  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;

    const onAbort = () => {
      clearTimeout(timer);
      reject(new AppError('CANCELLED', '已停止测试'));
    };

    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function sendPending(
  items: PendingHttpError[],
  cache: Map<string, LegadoHttpResponse>,
  send: LegadoHttpSender,
  jar: LegadoSessionState,
  signal?: AbortSignal,
): Promise<void> {
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;

      const retry = Math.min(MAX_OPTION_RETRY, Math.max(0, Math.floor(item.request.retry ?? 0)));
      // POST 可能带副作用，不自动重试，与 requestSourceContent 保持一致
      const attempts = item.request.method === 'POST' ? 1 : retry + 1;
      let lastError: unknown = null;
      let settled = false;

      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          const response = await send(item.request, { signal });
          cache.set(item.key, response);

          if (response.setCookie && response.setCookie.length > 0) {
            applyResponseCookies(jar, item.request.url, response.setCookie);
          }

          lastError = null;
          settled = true;
          break;
        } catch (error) {
          if (error instanceof AppError && error.code === 'CANCELLED') {
            throw error;
          }

          lastError = error;

          if (attempt < attempts - 1) {
            await waitForRetryDelay(RETRY_BASE_DELAY_MS * (attempt + 1), signal);
          }
        }
      }

      if (!settled) {
        // 书源常把 java.ajax 包在 try/catch 里换线路，失败不能中断整段脚本：
        // 缓存失败原因，重放时在调用点抛出，让书源自己的容错继续跑。
        cache.set(item.key, {
          url: item.request.url,
          status: 0,
          text: '',
          error: getErrorMessage(lastError),
        });
      }
    }
  };

  const workers: Promise<void>[] = [];

  for (let index = 0; index < Math.min(SEND_CONCURRENCY, items.length); index += 1) {
    workers.push(worker());
  }

  await Promise.all(workers);
}

async function runWithReplay(options: LegadoScriptOptions): Promise<LegadoScriptResult> {
  const maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const initial = cloneSessionState(options.state);
  const cache = new Map<string, LegadoHttpResponse>();
  const browserCache = new Map<string, string>();
  const webViewCache = new Map<string, CachedWebView>();
  const verificationCache = new Map<string, CachedVerification>();
  // 文章上下文按轮次从初始值克隆，重放时不会带着失败轮次的修改继续执行
  const initialArticle = options.input.values.rssArticle
    ? cloneRssArticleState(options.input.values.rssArticle)
    : undefined;

  for (let round = 1; round <= maxRounds; round += 1) {
    if (options.signal?.aborted) {
      throw new AppError('CANCELLED', '已停止测试');
    }

    const state = cloneSessionState(initial);
    const roundArticle = initialArticle ? cloneRssArticleState(initialArticle) : undefined;
    const roundInput =
      roundArticle === undefined
        ? options.input
        : { ...options.input, values: { ...options.input.values, rssArticle: roundArticle } };
    const counters = new Map<string, number>();
    const pending: PendingHttpError[] = [];
    const browserCounters = new Map<string, number>();
    const pendingBrowsers: PendingBrowserError[] = [];
    const webViewCounters = new Map<string, number>();
    const pendingWebViews: PendingWebViewError[] = [];
    const verificationCounters = new Map<string, number>();
    const pendingVerifications: PendingVerificationError[] = [];
    const messages: string[] = [];
    const roundOptions: LegadoScriptOptions = {
      ...options,
      // 先缓冲本轮提示：重放过程中的中间轮次会走脚本的失败分支，
      // 那些提示不该展示给用户，只有最终轮的结果才有意义。
      onToast: (message: string) => messages.push(message),
    };

    try {
      const value = await runExclusive(() =>
        executeOnce(
          {
            input: roundInput,
            state,
            cache,
            counters,
            options: roundOptions,
            pending,
            browserCache,
            browserCounters,
            pendingBrowsers,
            webViewCache,
            webViewCounters,
            pendingWebViews,
            verificationCache,
            verificationCounters,
            pendingVerifications,
          },
          // jsLib 按书源缓存：同一书源只在首次执行时加载，
          // 重放轮与后续章节脚本直接复用全局函数。
          true,
        ),
      );

      // 异常可能被书源脚本自己的 try/catch 吞掉，导致执行"正常"结束，
      // 但请求其实还没发出去。这里补发本轮登记的请求并重放。
      const unresolved = collectUnresolved(pending, cache);

      if (unresolved.length > 0) {
        await sendPending(pickPending(unresolved), cache, options.send, initial, options.signal);
        continue;
      }

      const unresolvedBrowsers = collectUnresolvedBrowsers(pendingBrowsers, browserCache);

      if (unresolvedBrowsers.length > 0) {
        // 与 Legado 的同步语义一致：一次只等一个网页，
        // 后面的等待要等脚本真正执行到那里再打开。
        await openPendingBrowsers(
          unresolvedBrowsers.slice(0, 1),
          browserCache,
          options.openBrowser,
          { state: initial, send: options.send },
        );
        continue;
      }

      const unresolvedWebViews = collectUnresolvedWebViews(pendingWebViews, webViewCache);

      if (unresolvedWebViews.length > 0) {
        await runPendingWebViews(
          unresolvedWebViews,
          webViewCache,
          options.runWebView,
          options.signal,
        );
        continue;
      }

      const unresolvedVerifications = collectUnresolvedVerifications(
        pendingVerifications,
        verificationCache,
      );

      if (unresolvedVerifications.length > 0) {
        await runPendingVerifications(
          unresolvedVerifications,
          verificationCache,
          options.requestVerificationCode,
        );
        continue;
      }

      messages.forEach((message) => options.onToast?.(message));

      return {
        value: normalizeValue(value),
        state,
        rssArticle: roundArticle,
        rounds: round,
      };
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') {
        throw error;
      }

      if (error instanceof PendingHttpError) {
        const unresolved = collectUnresolved(pending, cache);

        if (unresolved.length === 0) {
          throw new AppError(
            'RULE_UNSUPPORTED',
            `书源脚本重复请求同一地址但未命中缓存：${error.request.url}`,
          );
        }

        await sendPending(pickPending(unresolved), cache, options.send, initial, options.signal);
        continue;
      }

      if (error instanceof PendingBrowserError) {
        const unresolved = collectUnresolvedBrowsers(pendingBrowsers, browserCache);

        if (unresolved.length === 0) {
          throw new AppError(
            'RULE_UNSUPPORTED',
            `书源脚本重复打开同一网页但未拿到结果：${error.request.url}`,
          );
        }

        await openPendingBrowsers(unresolved.slice(0, 1), browserCache, options.openBrowser, {
          state: initial,
          send: options.send,
        });
        continue;
      }

      if (error instanceof PendingWebViewError) {
        const unresolved = collectUnresolvedWebViews(pendingWebViews, webViewCache);

        if (unresolved.length === 0) {
          throw new AppError(
            'RULE_UNSUPPORTED',
            `书源脚本重复执行 WebView 但未拿到结果：${error.request.url ?? ''}`,
          );
        }

        await runPendingWebViews(unresolved, webViewCache, options.runWebView, options.signal);
        continue;
      }

      if (error instanceof PendingVerificationError) {
        const unresolved = collectUnresolvedVerifications(pendingVerifications, verificationCache);

        if (unresolved.length === 0) {
          throw new AppError('RULE_UNSUPPORTED', '书源脚本重复请求图片验证码但未拿到结果');
        }

        await runPendingVerifications(
          unresolved,
          verificationCache,
          options.requestVerificationCode,
        );
        continue;
      }

      // 书源常用 try/catch 包住请求并在失败分支里连续换线，重试耗尽后
      // 对空值取属性会抛出普通异常。此时本轮登记的请求还没发出去，
      // 必须先补发并重放，否则目录这类多请求脚本永远拿不到数据。
      const unresolvedRequests = collectUnresolved(pending, cache);

      if (unresolvedRequests.length > 0) {
        await sendPending(
          pickPending(unresolvedRequests),
          cache,
          options.send,
          initial,
          options.signal,
        );
        continue;
      }

      const unresolvedBrowserTasks = collectUnresolvedBrowsers(pendingBrowsers, browserCache);

      if (unresolvedBrowserTasks.length > 0) {
        await openPendingBrowsers(
          unresolvedBrowserTasks.slice(0, 1),
          browserCache,
          options.openBrowser,
          { state: initial, send: options.send },
        );
        continue;
      }

      const unresolvedWebViewTasks = collectUnresolvedWebViews(pendingWebViews, webViewCache);

      if (unresolvedWebViewTasks.length > 0) {
        await runPendingWebViews(
          unresolvedWebViewTasks,
          webViewCache,
          options.runWebView,
          options.signal,
        );
        continue;
      }

      const unresolvedVerificationTasks = collectUnresolvedVerifications(
        pendingVerifications,
        verificationCache,
      );

      if (unresolvedVerificationTasks.length > 0) {
        await runPendingVerifications(
          unresolvedVerificationTasks,
          verificationCache,
          options.requestVerificationCode,
        );
        continue;
      }

      messages.forEach((message) => options.onToast?.(message));
      throw new AppError('RULE_UNSUPPORTED', `书源脚本执行失败：${getErrorMessage(error)}`, error);
    }
  }

  throw new AppError(
    'RULE_UNSUPPORTED',
    `书源脚本超过 ${maxRounds} 轮仍未结束，脚本可能依赖时间或随机数，无法重放`,
  );
}

export const replayScriptEngine: LegadoScriptEngine = {
  kind: 'replay',
  run: runWithReplay,
};

/**
 * 引擎自检。
 *
 * Hermes 对 eval 的支持取决于构建配置，这里用一次最小求值
 * 提前暴露「脚本无法执行」的环境问题，而不是让书源报出难懂的错。
 */
export function isScriptEngineAvailable(): boolean {
  try {
    return (0, eval)('1+1') === 2;
  } catch {
    return false;
  }
}

/** 供调用方按同一接口替换为 QuickJS 实现 */
export async function runLegadoScript(options: LegadoScriptOptions): Promise<LegadoScriptResult> {
  if (!isScriptEngineAvailable()) {
    throw new AppError(
      'RULE_UNSUPPORTED',
      '当前运行环境不支持执行书源脚本（eval 不可用），请使用 development build',
    );
  }

  return replayScriptEngine.run(options);
}

export { utf8Decode };
export type { LegadoHttpSender, LegadoScriptValues };
