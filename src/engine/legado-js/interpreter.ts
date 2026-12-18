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
  base64Decode,
  base64Encode,
  hexDecodeToString,
  hexEncodeToString,
  utf8Decode,
} from './encoding';
import type {
  LegadoBrowserRequest,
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

const DEFAULT_MAX_ROUNDS = 24;

/** 执行期间临时挂到全局的宿主对象，脚本里的 this.java 依赖它们 */
const HOST_GLOBAL_KEYS = [
  'java',
  'cookie',
  'source',
  'cache',
  'book',
  'chapter',
  'result',
  'baseUrl',
  'key',
  'page',
  'infoMap',
  'rssArticle',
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

/** 拆分 Legado 的「地址 + 选项 JSON」，选项缺失时按 GET 处理 */
export function splitUrlOptions(raw: string): { url: string; options: Record<string, unknown> } {
  const trimmed = raw.trim();
  const index = trimmed.indexOf(',{');

  if (index < 0) {
    return { url: trimmed, options: {} };
  }

  try {
    const parsed: unknown = JSON.parse(trimmed.slice(index + 1));
    return { url: trimmed.slice(0, index).trim(), options: isRecord(parsed) ? parsed : {} };
  } catch {
    return { url: trimmed, options: {} };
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

function buildRequest(
  raw: string,
  state: LegadoSessionState,
  enabledCookieJar: boolean,
): LegadoHttpRequest {
  const { url, options } = splitUrlOptions(raw);
  const method =
    typeof options.method === 'string' && options.method.toUpperCase() === 'POST' ? 'POST' : 'GET';
  const headers = toTextMap(options.headers);

  let body: string | null = null;

  if (options.body !== undefined && options.body !== null) {
    body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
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
    headers['Content-Type'] = 'application/json';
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

  return { url, method, headers, body };
}

function signatureOf(request: LegadoHttpRequest): string {
  const headers = Object.keys(request.headers)
    .sort()
    .map((key) => [key.toLowerCase(), request.headers[key]]);

  return JSON.stringify([request.method, request.url, request.body, headers]);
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
  const { browserCache, browserCounters, pendingBrowsers } = context;

  interface LocatedRequest {
    key: string;
    request: LegadoHttpRequest;
    hit: LegadoHttpResponse | undefined;
  }

  const locateRequest = (raw: string): LocatedRequest => {
    const request = buildRequest(raw, state, options.enabledCookieJar !== false);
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

  const requestOnce = (raw: string): LegadoHttpResponse => {
    const located = locateRequest(raw);

    if (located.hit) {
      return resolveHit(located.hit);
    }

    const synthetic = synthesize(located);

    if (synthetic) {
      return synthetic;
    }

    const error = new PendingHttpError(located.key, located.request);
    pending.push(error);
    throw error;
  };

  /**
   * 批量请求。
   *
   * Legado 的 ajaxAll 会把整批地址交给宿主并行请求。这里同样先把整批
   * 未命中的请求全部登记下来再中断，宿主一次发完，重放轮数不会随批量增大。
   */
  const requestAll = (urls: unknown): string[] => {
    const list = Array.isArray(urls) ? urls : [];
    const texts: string[] = [];
    let firstMiss: PendingHttpError | null = null;

    for (const item of list) {
      const located = locateRequest(String(item));
      const response = located.hit ?? synthesize(located);

      if (response) {
        texts.push(resolveHit(response).text);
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

    return texts;
  };

  const java: Record<string, unknown> = {
    ajax: (raw: string) => requestOnce(String(raw)).text,
    ajaxAll: (urls: unknown) => requestAll(urls),
    log: (message: unknown) => options.onLog?.(String(message ?? '')),
    toast: (message: unknown) => options.onToast?.(String(message ?? '')),
    longToast: (message: unknown) => options.onToast?.(String(message ?? '')),
    base64Encode: (value: unknown) => base64Encode(String(value ?? '')),
    base64Decode: (value: unknown) => base64Decode(String(value ?? '')),
    hexEncodeToString: (value: unknown) => hexEncodeToString(String(value ?? '')),
    hexDecodeToString: (value: unknown) => hexDecodeToString(String(value ?? '')),
    encodeURI: (value: unknown) => encodeURIComponent(String(value ?? '')),
    htmlFormat: (value: unknown) => String(value ?? '').replace(/<[^>]*>/g, ''),
    utf8ToGbk: (value: unknown) => String(value ?? ''),
    timeFormat: (value: unknown) => formatTime(value),
    getCookie: (tag: unknown, key?: unknown) =>
      readCookie(state, String(tag ?? ''), key ? String(key) : undefined),
    // 对应 Legado 的 java.androidId()，书源用它拼 Cookie 里的 deviceId
    androidId: () => readAndroidId(),
    // 书源常用它拼请求头，跟随「网络设置」里的全局 UA
    getWebViewUA: () => resolveUserAgent(getNetworkSettings()),
    put: (key: unknown, value: unknown) => {
      state.locals[String(key)] = value;
      return value;
    },
    get: (key: unknown) => state.locals[String(key)],
    startBrowser: (url: unknown, title?: unknown) =>
      options.onOpenUrl?.(String(url ?? ''), title === undefined ? undefined : String(title)),
    showBrowser: (url: unknown) => options.onOpenUrl?.(String(url ?? '')),
    /**
     * 书源设置页依赖网页里的操作结果：先把网页交给界面，
     * 用户完成后把最终 HTML 缓存下来，重放时直接返回。
     */
    startBrowserAwait: (url: unknown, title?: unknown) => {
      const request: LegadoBrowserRequest = {
        url: String(url ?? ''),
        title: String(title ?? ''),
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

      return { body: () => hit, toString: () => hit };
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
    setVariable: (value: unknown) => {
      try {
        const parsed: unknown = JSON.parse(String(value ?? '{}'));
        state.variables = isRecord(parsed) ? parsed : {};
      } catch {
        state.variables = {};
      }
    },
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
    coverUrl: '',
    ...(values.book ?? {}),
    getVariable: (key: unknown) => state.locals[`book.${String(key)}`] ?? '',
    setUseReplaceRule: () => undefined,
  };

  const chapter = {
    index: 0,
    title: '',
    url: '',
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
  const injected: Record<string, unknown> = {
    ...host,
    result: input.values.result,
    baseUrl: input.values.baseUrl ?? '',
    key: input.values.key ?? '',
    page: input.values.page ?? 1,
    infoMap: input.values.infoMap ?? {},
  };

  const backup = new Map<string, { exists: boolean; value: unknown }>();

  HOST_GLOBAL_KEYS.forEach((key) => {
    backup.set(key, { exists: key in globals, value: globals[key] });
    globals[key] = injected[key];
  });

  // jsLib 也是普通脚本，加载时必须能看到 java / source 这些宿主对象。
  if (includeLib) {
    ensureLibLoaded(input.lib);
  }

  // jsLib 声明的全局函数此时已经存在，不会被下面的清理逻辑删除。
  const before = new Set(Object.getOwnPropertyNames(globals));

  try {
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

    Object.getOwnPropertyNames(globals).forEach((key) => {
      if (!before.has(key)) {
        try {
          delete globals[key];
        } catch {
          // var 与 function 声明创建的全局属性不可删除，交给下一次执行覆盖
        }
      }
    });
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
): Promise<void> {
  for (const item of items) {
    let html = '';

    if (openBrowser) {
      try {
        html = await openBrowser(item.request);
      } catch {
        html = '';
      }
    }

    cache.set(item.key, html);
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
async function sendPending(
  items: PendingHttpError[],
  cache: Map<string, LegadoHttpResponse>,
  send: LegadoHttpSender,
  jar: LegadoSessionState,
): Promise<void> {
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;

      try {
        const response = await send(item.request);
        cache.set(item.key, response);

        if (response.setCookie && response.setCookie.length > 0) {
          applyResponseCookies(jar, item.request.url, response.setCookie);
        }
      } catch (error) {
        if (error instanceof AppError && error.code === 'CANCELLED') {
          throw error;
        }

        // 书源常把 java.ajax 包在 try/catch 里换线路，失败不能中断整段脚本：
        // 缓存失败原因，重放时在调用点抛出，让书源自己的容错继续跑。
        cache.set(item.key, {
          url: item.request.url,
          status: 0,
          text: '',
          error: getErrorMessage(error),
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
  // 文章上下文按轮次从初始值克隆，重放时不会带着失败轮次的修改继续执行
  const initialArticle = options.input.values.rssArticle
    ? cloneRssArticleState(options.input.values.rssArticle)
    : undefined;

  for (let round = 1; round <= maxRounds; round += 1) {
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
        await sendPending(pickPending(unresolved), cache, options.send, initial);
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

        await sendPending(pickPending(unresolved), cache, options.send, initial);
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

        await openPendingBrowsers(unresolved.slice(0, 1), browserCache, options.openBrowser);
        continue;
      }

      // 书源常用 try/catch 包住请求并在失败分支里连续换线，重试耗尽后
      // 对空值取属性会抛出普通异常。此时本轮登记的请求还没发出去，
      // 必须先补发并重放，否则目录这类多请求脚本永远拿不到数据。
      const unresolvedRequests = collectUnresolved(pending, cache);

      if (unresolvedRequests.length > 0) {
        await sendPending(pickPending(unresolvedRequests), cache, options.send, initial);
        continue;
      }

      const unresolvedBrowserTasks = collectUnresolvedBrowsers(pendingBrowsers, browserCache);

      if (unresolvedBrowserTasks.length > 0) {
        await openPendingBrowsers(
          unresolvedBrowserTasks.slice(0, 1),
          browserCache,
          options.openBrowser,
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
