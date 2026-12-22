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

import { decodeHtmlEntities } from '@/features/local-books/epub/html';
import { getNetworkSettings, resolveUserAgent } from '@/services/networkSettings';
import { encodeTextWithCharset, javaUrlEncode, normalizePostBody } from '@/engine/network/charset';
import { AppError, getErrorMessage } from '@/utils/errors';

import {
  applyCleanRules,
  applyRuleTemplatesToRuleText,
  extractAll,
  extractAllFromItem,
  parseHtml,
  selectItems,
  splitCleanRule,
  type HtmlNode,
} from '@/engine/rule';
import {
  attributeOf,
  innerHtmlOf,
  outerHtmlOf,
  ownTextOf,
  selectNodes,
  textOf,
} from '@/engine/rule/html';
import {
  getSubDomain,
  hostNameOf,
  isPublicSuffixHost,
  matchesCookieDomain,
  resolveUrl,
} from '@/engine/network/url';
import {
  isWebViewEnabled,
  parseWebViewDelay,
  runSourceWebView,
  type SourceWebViewRequest,
  type SourceWebViewResult,
} from '@/engine/network/webView';
import { mergeSourceHeader, parseSourceHeaders } from '../source/legadoConfig';

import { digestBytes, hmacBytes, md5Hex, md5Hex16 } from './crypto';
import { simplifiedToTraditional, traditionalToSimplified } from './chineseTransfer';
import {
  createFileBridge,
  deleteCacheFile,
  FILE_BRIDGE_MAX_BYTES,
  readCacheRecordPath,
} from './fileBridge';
import { formatKeepImg } from './htmlFormat';
import { createInfoMapHost } from './infoMap';
import { queryTTF as queryTtf, replaceFont as replaceFontGlyphs, type QueryTTF } from './queryTTF';
import { getReadBookConfig as buildReadBookConfig } from './readBookConfig';
import {
  Packages,
  base64DecodeList,
  base64EncodeList,
  bytesToTextWithCharset,
  convertChapterNumber,
  createJavaBridgeGlobals,
  createLegadoStrResponse,
  createSymmetricCryptoApi,
  formatJavaTime,
  hexDecodeList,
  hexEncodeList,
  installJavaStringMethods,
  stringBytesWithCharset,
  toByteList,
} from './javaBridge';
import {
  BOOK_BIG_VARIABLE_MAX_BYTES,
  readBookBigVariable,
  writeBookBigVariable,
} from './ruleBigData';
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
  defaultOptionRetry,
  encodeEscapeQuery,
  isEscapeCharset,
  looksLikeUrl,
  readOptionBody,
  readOptionBodyJs,
  readOptionCharset,
  readOptionFollowRedirects,
  readOptionHeaders,
  readOptionJs,
  readOptionMethod,
  readOptionRetry,
  readOptionTimeout,
  readOptionType,
  splitUrlOptions,
} from './urlOptions';

const DEFAULT_MAX_ROUNDS = 24;

/**
 * java.cacheFile 的下载缓存索引（md5 键 → 缓存记录 JSON）。
 *
 * 记录只用于命中进程内已下载的文件，放会话 locals 会让书源会话 JSON 无界增长，
 * 并在每次脚本执行时随 cloneSessionState 全量深拷贝；这里改为进程内表，
 * 冷启动后索引为空时按未命中重新下载，与缓存文件被系统清理时的现有行为一致。
 */
const fileCacheRecords = new Map<string, string>();

/** 缓存索引条数上限，超出后按插入顺序淘汰最旧记录，避免长期运行无界增长 */
const FILE_CACHE_RECORD_LIMIT = 512;

/**
 * queryTTF 下载字体文件的字节上限。
 *
 * 中文全字库通常 5~20MB，与阅读器自定义字体上限（12MB）保持一致；
 * 超出说明地址多半不是字体文件（整站备份、视频等），必须在读取阶段拒绝。
 */
const QUERY_TTF_MAX_BYTES = 12 * 1024 * 1024;

/** 执行期间临时挂到全局的宿主对象，脚本里的 this.java 依赖它们 */
const HOST_GLOBAL_KEYS = [
  'java',
  'cookie',
  'source',
  'sourceApi',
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
  'index',
  'gInt',
  'infoMap',
  'saveKeys',
  'fromBookInfo',
  'GSON',
  'org',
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

/** 引擎控制流错误（挂起请求、取消）必须继续上抛，不能按普通失败兜底 */
function isScriptControlFlowError(error: unknown): boolean {
  return (
    error instanceof PendingHttpError ||
    error instanceof PendingBrowserError ||
    error instanceof PendingWebViewError ||
    error instanceof PendingVerificationError ||
    (error instanceof AppError && error.code === 'CANCELLED')
  );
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

/**
 * 把文本按 GBK 编码成百分号形式，供 java.utf8ToGbk 拼进请求地址或表单。
 *
 * 对齐 Java URLEncoder 的保留字符集（字母数字与 `-._*` 原样输出），其余字节统一
 * 写成 `%XX`；查询串里 `%20` 与服务端的 `+` 等价，因此不额外输出 `+`，
 * 避免结果再被 URL 模板编码一次时 `+` 变成 `%2B`。
 */
function gbkPercentEncode(text: string): string {
  const bytes = encodeTextWithCharset(text, 'GBK');

  if (!bytes) {
    // 存在无法映射到 GBK 的字符（例如 emoji）时退回 UTF-8 编码，至少不输出乱码替换符
    return encodeURIComponent(text);
  }

  let output = '';

  for (const byte of bytes) {
    const unreserved =
      (byte >= 0x30 && byte <= 0x39) ||
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      byte === 0x2d ||
      byte === 0x2e ||
      byte === 0x5f ||
      byte === 0x2a;

    output += unreserved
      ? String.fromCharCode(byte)
      : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }

  return output;
}

/**
 * 会话 locals 的容量上限。
 *
 * locals 会整份写入 app_settings 并在每次脚本执行时深拷贝，
 * 无界增长会让书源会话越用越大、单次脚本越跑越慢。这里给出三个维度的防护值：
 * 键数、单条值的字符数、以及所有键的字符总量。
 */
const LOCALS_MAX_KEYS = 512;
const LOCALS_VALUE_MAX_CHARS = 8192;
const LOCALS_MAX_CHARS = 262144;

/** 不允许被淘汰的键前缀：登录态相关与书源级共享变量 */
const LOCALS_PROTECTED_PREFIXES = ['loginHeader.'];

/**
 * 优先淘汰的临时键前缀。
 *
 * cache.putMemory 这类缓存可按段写入，一本书就能产生数百个键；它们可随时重建，
 * 必须先于业务键淘汰，否则会把 java.put 写入的 token 一起挤掉。
 */
const LOCALS_TEMP_PREFIXES = ['cache.'];

/**
 * 淘汰级别：0 最先淘汰（可再生临时数据），1 为普通业务键（含 java.put 的裸键），
 * 2 为书籍分桶变量 book.<bucket>.<key>（登录态常写在这里，最后才动）。
 * 分级只决定淘汰顺序，不改变键数与字符总量的上限。
 */
function localsEvictTier(name: string): number {
  if (LOCALS_PROTECTED_PREFIXES.some((prefix) => name.startsWith(prefix))) {
    return -1;
  }

  if (LOCALS_TEMP_PREFIXES.some((prefix) => name.startsWith(prefix))) {
    return 0;
  }

  return name.startsWith('book.') ? 2 : 1;
}

/** 先写入的键在键数超限时被淘汰，记录插入顺序 */
const localsInsertOrder = new WeakMap<Record<string, unknown>, string[]>();

/**
 * locals 所有值的字符总量缓存。
 *
 * 每次写入都重算一次全量字符数会随 java.put 次数放大（目录/正文脚本高频写变量），
 * 这里按 locals 对象缓存累加值：写入加减差值，淘汰时扣减，对象被替换后由 WeakMap 自动失效。
 */
const localsTotalChars = new WeakMap<Record<string, unknown>, number>();

/** 会话变量值的计量文本；返回 null 表示无法安全序列化，调用方应拒绝写入 */
function localValueText(value: unknown): string | null {
  if (typeof value === 'string') {
    return value;
  }

  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'object') {
    try {
      const text = JSON.stringify(value);
      return typeof text === 'string' ? text : null;
    } catch {
      return null;
    }
  }

  return String(value);
}

/** 单个值的长度口径：字符串取长度，对象/数组按 JSON 序列化文本折算，与容量上限的语义保持一致 */
function localValueLength(value: unknown): number {
  return localValueText(value)?.length ?? 0;
}

/** 全量统计一次字符总数，仅用于 locals 对象首次写入时的初始化 */
function countLocalsChars(locals: Record<string, unknown>): number {
  let total = 0;

  Object.keys(locals).forEach((name) => {
    total += localValueLength(locals[name]);
  });

  return total;
}

/** 旧版本 source.put 使用 source.put.<key> 前缀保存，读取时兼容一次 */
const LEGACY_SOURCE_PUT_PREFIX = 'source.put.';

function readLegacySourcePut(state: LegadoSessionState, key: string): unknown {
  const legacyKey = `${LEGACY_SOURCE_PUT_PREFIX}${key}`;
  return key.startsWith(LEGACY_SOURCE_PUT_PREFIX) ? undefined : state.locals[legacyKey];
}

/** 从会话 locals 删除一个键，并同步扣减字符总量缓存、清理插入顺序表 */
function deleteLocal(state: LegadoSessionState, key: string): void {
  const locals = state.locals;

  if (!Object.prototype.hasOwnProperty.call(locals, key)) {
    return;
  }

  const cached = localsTotalChars.get(locals);

  if (cached !== undefined) {
    localsTotalChars.set(locals, Math.max(0, cached - localValueLength(locals[key])));
  }

  delete locals[key];

  // 插入顺序表必须同步删除：否则「删除后再写入同名键」会在表里留下重复项，
  // order.length 虚高会让淘汰逻辑提前清掉登录态等有效变量
  const order = localsInsertOrder.get(locals);

  if (order) {
    const index = order.indexOf(key);

    if (index >= 0) {
      order.splice(index, 1);
    }
  }
}

/**
 * 统一的会话 locals 写入入口：按上限保护，超限时淘汰最早写入的键并告警。
 *
 * 值按原类型保存（java.put 可能写对象），只有长度核算按文本折算；
 * 值为 null / undefined 时按删除处理，超长值直接丢弃。
 */
function writeLocal(
  state: LegadoSessionState,
  options: Pick<LegadoScriptOptions, 'onWarning'>,
  key: string,
  value: unknown,
): void {
  const locals = state.locals;

  if (value === null || value === undefined) {
    deleteLocal(state, key);
    return;
  }

  const text = localValueText(value);

  if (text === null) {
    options.onWarning?.(`会话变量 ${key} 无法序列化，已丢弃本次写入`);
    return;
  }

  if (text.length > LOCALS_VALUE_MAX_CHARS) {
    options.onWarning?.(
      `会话变量 ${key} 长度 ${text.length} 超过上限 ${LOCALS_VALUE_MAX_CHARS}，已丢弃本次写入`,
    );
    return;
  }

  // 从数据库读出的 locals 没有插入顺序记录，首次写入时按既有键序补齐，
  // 否则历史遗留的超大会话永远凑不满淘汰条件
  let order = localsInsertOrder.get(locals);

  if (!order) {
    order = Object.keys(locals);
    localsInsertOrder.set(locals, order);
  }

  const existingIndex = order.indexOf(key);

  if (existingIndex >= 0) {
    // 重写视为「最近使用」：移到队尾，避免长期使用的登录态被后面的临时键挤掉
    order.splice(existingIndex, 1);
  }

  order.push(key);

  // 字符总量按增量维护：全量重算会随 java.put 次数放大（长目录每章写一次变量时尤其明显）；
  // 覆盖已有键时先扣掉旧值长度，再累加新值长度
  const previousChars = localsTotalChars.get(locals) ?? countLocalsChars(locals);
  const previousValueLength = Object.prototype.hasOwnProperty.call(locals, key)
    ? localValueLength(locals[key])
    : 0;
  let totalChars = Math.max(0, previousChars - previousValueLength + text.length);

  locals[key] = value;
  localsTotalChars.set(locals, totalChars);

  if (order.length <= LOCALS_MAX_KEYS && totalChars <= LOCALS_MAX_CHARS) {
    return;
  }

  // 淘汰前统一对账：历史数据或旧逻辑遗留可能让 order 含重复项或已删除的键，
  // 此时 order.length 虚高会提前淘汰有效变量。按实际键序重建只在超限时才发生
  if (order.length !== Object.keys(locals).length) {
    order = Object.keys(locals);
    localsInsertOrder.set(locals, order);
  }

  const evicted: string[] = [];

  while ((order.length > LOCALS_MAX_KEYS || totalChars > LOCALS_MAX_CHARS) && order.length > 1) {
    let oldest: string | undefined;

    // 按级别取最早的键：cache.* 先淘汰，其次是业务键，书籍分桶变量最后
    for (let tier = 0; tier <= 2 && oldest === undefined; tier += 1) {
      oldest = order.find((name) => name !== key && localsEvictTier(name) === tier);
    }

    if (oldest === undefined) {
      break;
    }

    // order 与 locals 可能不同步（cache.deleteMemory 等直接删 locals），先清掉残留键
    if (!Object.prototype.hasOwnProperty.call(locals, oldest)) {
      order.splice(order.indexOf(oldest), 1);
      continue;
    }

    const removed = locals[oldest];
    totalChars -= localValueLength(removed);
    // 这里直接删键：字符总量在本轮结束时统一写回缓存，避免与 deleteLocal 重复扣减
    delete locals[oldest];
    order.splice(order.indexOf(oldest), 1);
    evicted.push(oldest);
  }

  localsTotalChars.set(locals, Math.max(0, totalChars));

  if (evicted.length > 0) {
    options.onWarning?.(
      `会话变量超过上限（键数 ${order.length}、字符 ${totalChars}），已淘汰 ${evicted.length} 个最早写入的键：${evicted.join(
        '、',
      )}`,
    );
  }
}

/**
 * 规则变量表视图：规则引擎的 @put 等写入统一转调 writeLocal，
 * 与 java.put 共用键数/单值/总量上限与淘汰记录；state.locals 本身仍是原始对象。
 */
export function createRuleVariableView(
  state: LegadoSessionState,
  options: Pick<LegadoScriptOptions, 'onWarning'> = {},
): Record<string, unknown> {
  return new Proxy(state.locals, {
    set(target, property, value) {
      if (typeof property === 'string') {
        if (property !== '__proto__') {
          writeLocal(state, options, property, value);
        }

        return true;
      }

      return Reflect.set(target, property, value);
    },
    deleteProperty(target, property) {
      if (typeof property === 'string') {
        deleteLocal(state, property);
        return true;
      }

      return Reflect.deleteProperty(target, property);
    },
  });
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
  responseType?: string;
  maxBytes?: number;
  /** 跳过书源限速（ajaxAll / ajaxTestAll 的 skipRateLimit 参数） */
  skipRateLimit?: boolean;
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

function skipRateLimitArgument(value: unknown): boolean {
  return value === true || value === 1 || value === 'true';
}

function firstUrlString(value: unknown): string {
  if (Array.isArray(value)) {
    return value.length > 0 ? String(value[0] ?? '') : '';
  }

  return value === null || value === undefined ? '' : String(value);
}

interface RequestItemSpec {
  raw: string;
  options?: Record<string, unknown>;
}

/**
 * 归一化 ajaxAll / ajaxTestAll 的入参。
 *
 * 支持字符串、逗号分隔的 http(s) 地址串、数组，以及 `{url, options}` 对象；
 * 对象没有 options 时，url 之外的字段按 URL 选项处理。逗号串只在后续每段都是
 * http(s) 地址时才拆分，避免把 data: 地址或查询串里的逗号误当成多条。
 */
function normalizeRequestItems(urls: unknown): RequestItemSpec[] {
  let list: unknown[];

  if (Array.isArray(urls)) {
    list = urls;
  } else if (typeof urls === 'string') {
    const trimmed = urls.trim();

    if (!trimmed) {
      return [];
    }

    const parts = trimmed
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    const commaList =
      parts.length > 1 &&
      !trimmed.toLowerCase().startsWith('data:') &&
      parts.every((part, index) => index === 0 || /^(?:https?:)?\/\//i.test(part));

    list = commaList ? parts : [trimmed];
  } else if (urls === null || urls === undefined) {
    list = [];
  } else {
    list = [urls];
  }

  const specs: RequestItemSpec[] = [];

  for (const item of list) {
    if (isRecord(item)) {
      const rawValue = item.url ?? item.urlStr ?? '';
      const raw = rawValue === null || rawValue === undefined ? '' : String(rawValue);

      if (isRecord(item.options)) {
        specs.push({ raw, options: item.options });
        continue;
      }

      const rest: Record<string, unknown> = {};

      Object.keys(item).forEach((key) => {
        if (key === 'url' || key === 'urlStr') {
          return;
        }

        rest[key] = item[key];
      });
      specs.push({ raw, options: Object.keys(rest).length > 0 ? rest : undefined });
    } else if (item !== null && item !== undefined) {
      specs.push({ raw: String(item) });
    }
  }

  return specs;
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
export function createResponseObject(
  response: LegadoHttpResponse,
  messageOverride?: string,
): Record<string, unknown> {
  const text = response.text ?? '';
  const status = response.status;
  const urlText = response.url ?? '';
  const headers = response.headers ?? {};
  const callTime = response.callTimeMs ?? 0;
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

  const base = createLegadoStrResponse({
    url: urlText,
    body: text,
    code: status,
    message: messageOverride ?? statusMessageOf(status),
    headers,
    callTime,
  });
  const result = base as unknown as Record<string, unknown>;
  const headersFn = (() => headersObject) as unknown as Record<string, unknown>;

  headersFn.get = (name: unknown) => headerValueOf(headers, String(name ?? ''));
  headersFn.getOrDefault = (name: unknown, fallback: unknown) =>
    headerValueOf(headers, String(name ?? '')) ?? fallback;
  result.header = (name: unknown) => headerValueOf(headers, String(name ?? ''));
  result.headers = headersFn;
  result.bodyBytes = () => Array.from(utf8Encode(text));
  result.raw = () => result;

  const body = result.body as unknown as Record<string, unknown>;

  RESPONSE_BODY_FORWARDERS.forEach((name) => {
    const forward = (...args: unknown[]) => {
      const method = (text as unknown as Record<string, (...inputs: unknown[]) => unknown>)[name];
      return typeof method === 'function' ? method.apply(text, args) : undefined;
    };

    (body as Record<string, unknown>)[name] = forward;

    if (!(name in result)) {
      result[name] = forward;
    }
  });

  try {
    Object.defineProperty(result, 'length', {
      get: () => text.length,
      enumerable: false,
      configurable: true,
    });
  } catch {
    // 函数自身 length 不可覆盖时忽略
  }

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
    infoMap: {},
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
    infoMap: { ...(state.infoMap ?? {}) },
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

  if (trimmed.includes('://') || !/[/\s?#]/.test(trimmed)) {
    const domain = getSubDomain(trimmed);

    if (!domain || isPublicSuffixHost(domain)) {
      return '';
    }

    return domain || trimmed.toLowerCase();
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

  const merged = mergeCookieValues(state.cookies[host] ?? '', value);

  if (!merged) {
    delete state.cookies[host];
    return;
  }

  state.cookies[host] = merged;
}

function removeCookie(state: LegadoSessionState, tag: string, key?: string): void {
  const host = normalizeCookieTarget(tag);

  if (!host) {
    return;
  }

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

const COOKIE_ATTRIBUTE_NAMES =
  /^(?:expires|path|domain|version|max-age|samesite|httponly|secure|priority)$/i;

/**
 * 合并多段 Cookie 串，只保留 name=value。
 *
 * 对齐 Legado `CookieManager.mergeCookies` / JS `mergeCookies`：忽略
 * expires/path/domain/version 等响应属性；`max-age<=0` 与已过期的 `expires`
 * 只让紧邻的那条 Cookie 失效，不影响同域其它字段。
 */
function mergeCookieValues(...texts: string[]): string {
  const merged = new Map<string, string>();

  texts.forEach((text) => {
    if (!text) {
      return;
    }

    // 响应属性只作用于紧邻前一条 name=value，每段文本单独跟踪
    let currentName = '';

    text.split(';').forEach((rawPart) => {
      const part = rawPart.trim();

      if (!part) {
        return;
      }

      const index = part.indexOf('=');

      if (index <= 0) {
        return;
      }

      const name = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();

      if (!name) {
        return;
      }

      if (/^max-age$/i.test(name)) {
        if (currentName && value !== '' && Number(value) <= 0) {
          merged.delete(currentName);
          currentName = '';
        }

        return;
      }

      if (/^expires$/i.test(name)) {
        if (currentName && value) {
          const time = Date.parse(value);

          if (!Number.isNaN(time) && time <= Date.now()) {
            merged.delete(currentName);
            currentName = '';
          }
        }

        return;
      }

      if (COOKIE_ATTRIBUTE_NAMES.test(name)) {
        return;
      }

      merged.set(name, value);
      currentName = name;
    });
  });

  return [...merged.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

/** 按域名从宽到窄合并 Cookie，子域里的同名字段优先；兼容旧版按完整主机名保存的条目 */
export function jarCookieFor(state: LegadoSessionState, host: string): string {
  const trimmed = host.trim();

  if (!trimmed) {
    return '';
  }

  const fullHost = hostNameOf(trimmed) || trimmed.toLowerCase();

  if (isPublicSuffixHost(fullHost)) {
    return '';
  }

  const baseDomain = getSubDomain(fullHost);

  if (!baseDomain || isPublicSuffixHost(baseDomain)) {
    return '';
  }

  const labels = fullHost.split('.').filter(Boolean);
  const baseLabelCount = baseDomain.split('.').filter(Boolean).length;
  const texts: string[] = [];

  for (let index = labels.length - baseLabelCount; index >= 0; index -= 1) {
    const cookie = state.cookies[labels.slice(index).join('.')];

    if (cookie) {
      texts.push(cookie);
    }
  }

  return mergeCookieValues(...texts);
}

/** 合并两段 Cookie 串，override 中的同名字段覆盖 base；丢弃响应属性 */
export function mergeCookieStrings(base: string, override: string): string {
  return mergeCookieValues(base, override);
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
export function applyResponseCookies(
  jar: LegadoSessionState,
  url: string,
  setCookie: string[],
): void {
  if (!/^https?:\/\//i.test(url)) {
    return;
  }

  // 对齐 Legado CookieManager：Cookie 域一律按实际请求 URL 的 eTLD+1 归一
  const domain = getSubDomain(url);

  if (!domain || isPublicSuffixHost(domain)) {
    return;
  }

  const responseHost = hostNameOf(url);

  setCookie.forEach((raw) => {
    const parts = raw.split(';').map((part) => part.trim());
    const pair = parts[0] ?? '';
    const index = pair.indexOf('=');

    if (index <= 0) {
      return;
    }

    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1);
    let expired = false;
    let declaredDomain: string | null = null;

    parts.slice(1).forEach((attribute) => {
      const attrIndex = attribute.indexOf('=');
      const key = (attrIndex < 0 ? attribute : attribute.slice(0, attrIndex)).trim().toLowerCase();
      const attrValue = attrIndex < 0 ? '' : attribute.slice(attrIndex + 1).trim();

      if (key === 'domain') {
        declaredDomain = attrValue;
      } else if (key === 'max-age' && attrValue !== '' && Number(attrValue) <= 0) {
        expired = true;
      } else if (key === 'expires' && attrValue) {
        const time = Date.parse(attrValue);

        if (!Number.isNaN(time) && time <= Date.now()) {
          expired = true;
        }
      }
    });

    // Domain 指向其它注册域或公共后缀时整条丢弃，避免作用域被请求域之外放宽
    if (declaredDomain !== null && !matchesCookieDomain(responseHost, declaredDomain)) {
      return;
    }

    if (expired) {
      removeCookie(jar, domain, name);
      return;
    }

    writeCookie(jar, domain, `${name}=${value}`);
  });
}

/** 读取书源登录脚本保存的登录 header，宽松解析并清洗头名；无值或解析失败时返回空对象 */
function readLoginHeaderMap(state: LegadoSessionState, sourceUrl: string): Record<string, string> {
  const stored = state.locals[`loginHeader.${sourceUrl}`];

  if (typeof stored !== 'string' || !stored.trim()) {
    return {};
  }

  return parseSourceHeaders(stored);
}

/** 依次合并多个请求头表：头名清洗、非法头与 proxy 丢弃、同名不区分大小写覆盖 */
function mergeHeaderMaps(...maps: (Record<string, string> | undefined)[]): Record<string, string> {
  const headers: Record<string, string> = {};

  maps.forEach((map) => {
    if (!map) {
      return;
    }

    Object.entries(map).forEach(([name, value]) => {
      mergeSourceHeader(headers, name, value);
    });
  });

  return headers;
}

function buildRequest(
  raw: string,
  state: LegadoSessionState,
  enabledCookieJar: boolean,
  overrides: RequestOverrides = {},
  resolveUrlScript?: (code: string, currentUrl: string) => string | null,
  input?: Pick<LegadoScriptInput, 'sourceHeaders' | 'sourceUrl'>,
  extraOptions?: Record<string, unknown>,
): LegadoHttpRequest {
  const { url: optionUrl, options: urlOptions } = splitUrlOptions(raw);
  const options = extraOptions ? { ...urlOptions, ...extraOptions } : urlOptions;
  const optionMethod = readOptionMethod(options);
  const method: LegadoHttpRequest['method'] = overrides.method ?? optionMethod ?? 'GET';
  const optionCharset = readOptionCharset(options);
  const charset = optionCharset ?? undefined;
  const optionHeaders = readOptionHeaders(options);
  // 对齐 Legado AnalyzeUrl：先合并书源 header 与登录 header，
  // 再由脚本传入的 headers、URL 选项 headers 依次覆盖；最后补默认 UA
  const headers = mergeHeaderMaps(
    input?.sourceHeaders,
    readLoginHeaderMap(state, input?.sourceUrl ?? ''),
    overrides.headers,
    optionHeaders,
  );

  if (!hasHeader(headers, 'user-agent')) {
    headers['User-Agent'] = resolveUserAgent(getNetworkSettings());
  }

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

  if (escapeCharset && method !== 'POST') {
    url = encodeEscapeQuery(url);
  }

  // 统一 POST 正文编码与默认 Content-Type，与 URL 选项请求（transport）保持完全一致
  body = normalizePostBody({
    method,
    body,
    headers,
    charset,
  });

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
    const cookie = jarCookieFor(state, hostOfUrl(url));

    if (cookie) {
      headers.Cookie = cookie;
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

  const webViewEnabled = isWebViewEnabled(options.webView);
  const rawWebJs = typeof options.webJs === 'string' ? options.webJs.trim() : '';
  const followRedirects = readOptionFollowRedirects(options);
  const rawSourceRegex = typeof options.sourceRegex === 'string' ? options.sourceRegex.trim() : '';

  return {
    url,
    method,
    headers,
    body,
    timeoutMs: overrides.timeoutMs ?? readOptionTimeout(options) ?? undefined,
    charset,
    responseType: overrides.responseType ?? readOptionType(options) ?? undefined,
    retry: readOptionRetry(options, method),
    bodyJs: readOptionBodyJs(options) ?? undefined,
    webView: webViewEnabled || undefined,
    webViewDelayMs: webViewEnabled ? parseWebViewDelay(options.webViewDelayTime) : undefined,
    webViewJs: webViewEnabled && rawWebJs ? rawWebJs : undefined,
    sourceRegex: rawSourceRegex || undefined,
    followRedirects: followRedirects ?? undefined,
    maxBytes: overrides.maxBytes,
    skipRateLimit: overrides.skipRateLimit || undefined,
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
    request.sourceRegex ?? '',
    request.followRedirects ?? null,
    // 上限不同会得到不同的响应结果，必须参与缓存签名，否则受限请求会复用
    // 未受限请求的结果、反之亦然
    request.maxBytes ?? 0,
    // 超时不同可能导致一次失败一次成功，必须参与缓存签名
    request.timeoutMs ?? 0,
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
   * 入参支持字符串数组、单个字符串、逗号分隔字符串与 `{url, options}` 对象；
   * tolerant 用于 ajaxTestAll：失败线路返回错误响应，而不是让整批抛错。
   */
  const requestAll = (
    urls: unknown,
    overrides: RequestOverrides = {},
    tolerant = false,
  ): LegadoHttpResponse[] => {
    const specs = normalizeRequestItems(urls);
    const responses: LegadoHttpResponse[] = [];
    let firstMiss: PendingHttpError | null = null;

    for (const spec of specs) {
      const request = buildRequest(
        spec.raw,
        state,
        options.enabledCookieJar !== false,
        overrides,
        resolveUrlScript,
        input,
        spec.options,
      );
      const located = locateRequest(request);

      if (located.hit) {
        if (tolerant && located.hit.error) {
          responses.push({
            url: located.request.url,
            status: 0,
            text: located.hit.error,
            callTimeMs: -1,
          });
          continue;
        }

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
        request.result ?? '',
        request.isRule ? 1 : 0,
        request.sourceUrl ?? '',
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
    const headers = mergeHeaderMaps(
      input.sourceHeaders,
      readLoginHeaderMap(state, input.sourceUrl),
    );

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

  /**
   * 规则取值转文本：字符串原样、null/undefined 为空串、对象与数组为 JSON 文本。
   * 与 JSONPath 路径保持一致的文本形态，避免对象被 String() 成 [object Object]。
   */
  const valueTextOf = (value: unknown): string => {
    if (typeof value === 'string') {
      return value;
    }

    if (value === null || value === undefined) {
      return '';
    }

    if (typeof value === 'object') {
      try {
        const text = JSON.stringify(value);
        return typeof text === 'string' ? text : '';
      } catch {
        return '';
      }
    }

    return String(value);
  };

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

  const ruleHasScriptSegment = (rule: string): boolean =>
    /<js>/i.test(rule) || /@js:/i.test(rule) || /@webjs:/i.test(rule);

  const isPlainObjectContent = (content: unknown): content is Record<string, unknown> => {
    if (!isRecord(content) || Array.isArray(content)) {
      return false;
    }

    return !Object.prototype.hasOwnProperty.call(content, '__legadoNode');
  };

  /**
   * 对应 Legado AnalyzeRule 的对象快路径：仅当内容为普通对象、规则链为单段且不含
   * 脚本段时，直接按属性名读取；模板、组合规则与 JS 链走通用规则引擎。
   */
  const readDirectObjectProperty = (
    rule: string,
    content: unknown,
  ): { matched: boolean; value: unknown } => {
    if (!isPlainObjectContent(content)) {
      return { matched: false, value: undefined };
    }

    const trimmed = rule.trim();

    if (!trimmed || ruleHasScriptSegment(trimmed)) {
      return { matched: false, value: undefined };
    }

    if (!Object.prototype.hasOwnProperty.call(content, trimmed)) {
      return { matched: false, value: undefined };
    }

    return { matched: true, value: content[trimmed] };
  };

  const extractRuleValues = (rule: string, content?: unknown): string[] => {
    const trimmed = rule.trim();

    if (!trimmed) {
      return [];
    }

    const node = contentNodeOf(content);
    const ruleVariables = createRuleVariableView(state, options);

    if (node) {
      return extractAllFromItem({ kind: 'html', node }, trimmed, ruleBase(), {
        variables: ruleVariables,
      });
    }

    const text = contentTextOf(content);
    const normalized = normalizeRuleForContent(trimmed, text);

    return extractAll(text, normalized, ruleBase(), { variables: ruleVariables });
  };

  const resolveRuleUrlValue = (value: string): string => {
    const trimmed = value.trim();

    if (!trimmed) {
      return '';
    }

    if (/^javascript:/i.test(trimmed)) {
      return '';
    }

    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
      return trimmed;
    }

    return resolveUrl(ruleBase(), trimmed);
  };

  const isRegexModeRule = (rule: string): boolean => /^@regex:/i.test(rule.trim());

  const isTemplateRule = (rule: string): boolean => /@get:\{|{{/.test(rule);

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
    const items = selectItems(text, normalized, {
      variables: createRuleVariableView(state, options),
    });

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
      html: {
        value: () => (nodes[0] ? innerHtmlOf(nodes[0]) : ''),
        enumerable: false,
      },
      outerHtml: {
        value: () => (nodes[0] ? outerHtmlOf(nodes[0]) : ''),
        enumerable: false,
      },
      tagName: {
        value: () => (nodes[0] ? (nodes[0].rawTagName ?? '').toLowerCase() : ''),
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
      html: () => innerHtmlOf(node),
      tagName: () => (node.rawTagName ?? '').toLowerCase(),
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
      const bookName = (input.values.book as Record<string, unknown> | undefined)?.name;

      if (typeof bookName === 'string' && bookName !== '') {
        return bookName;
      }
    }

    if (name === 'title') {
      const title = (input.values.chapter as Record<string, unknown> | undefined)?.title;

      if (typeof title === 'string' && title !== '') {
        return title;
      }
    }

    const value = state.locals[name];
    return value === undefined || value === null ? '' : value;
  };

  const assertPreUpdateJs = (): void => {
    if (input.values.preUpdateJs !== true) {
      throw new Error('只能在 preUpdateJs 中调用');
    }
  };

  // 文件桥接：Paths.cache 作为书源缓存根，缓存记录存在进程内表（java.cacheFile.<md5>），不进会话状态
  const fileBridge = createFileBridge({
    // 上限在网络层生效：先拒绝超大响应，避免完整读成十六进制字符串后才发现超限
    requestBinary: (url) =>
      requestOnce(url, { responseType: 'bin', maxBytes: FILE_BRIDGE_MAX_BYTES }).text,
    log: (message) => options.onLog?.(message),
    getCacheRecord: (key) => fileCacheRecords.get(key),
    setCacheRecord: (key, value) => {
      // 重写已有记录只刷新插入顺序，不触发淘汰，避免把刚写入的缓存文件删掉
      if (fileCacheRecords.has(key)) {
        fileCacheRecords.delete(key);
        fileCacheRecords.set(key, value);
        return;
      }

      if (fileCacheRecords.size >= FILE_CACHE_RECORD_LIMIT) {
        const oldest = fileCacheRecords.keys().next();

        if (!oldest.done && oldest.value !== key) {
          // 淘汰记录时同步删掉磁盘文件，否则缓存索引只清 Map、缓存目录会一直膨胀
          const evictedPath = readCacheRecordPath(fileCacheRecords.get(oldest.value));

          fileCacheRecords.delete(oldest.value);

          if (evictedPath) {
            deleteCacheFile(evictedPath);
          }
        }
      }

      fileCacheRecords.set(key, value);
    },
  });

  const queryTtfValue = (data: unknown, useCache?: unknown): unknown => {
    const enabled = !(
      useCache === false ||
      useCache === 'false' ||
      useCache === 0 ||
      useCache === '0'
    );

    return queryTtf(data, enabled, {
      fetchBinaryHex: (url) =>
        requestOnce(url, { responseType: 'bin', maxBytes: QUERY_TTF_MAX_BYTES }).text,
      log: (message) => options.onLog?.(message),
      shouldRethrow: isScriptControlFlowError,
    });
  };

  /** 在已挂载宿主对象的全局作用域执行内联脚本（source.login 等） */
  const evaluateInlineScript = (code: string): void => {
    const source = hoisted(code);

    try {
      (0, eval)(source);
    } catch (error) {
      if (isTopLevelReturnError(error)) {
        (0, eval)(`(function(){\n${source}\n})()`);
        return;
      }

      throw error;
    }
  };

  const sourceUrlText = input.sourceUrl ?? '';
  const sourceNameText = input.sourceName ?? '';
  const sourceBookSourceType = input.bookSourceType ?? 0;
  const sourceBookType =
    sourceBookSourceType === 3
      ? 136
      : sourceBookSourceType === 2
        ? 64
        : sourceBookSourceType === 1
          ? 32
          : sourceBookSourceType === 4
            ? 4
            : 8;
  const sourceLoginUrl = input.loginUrl ?? '';
  const sourceLoginJs = (() => {
    if (!sourceLoginUrl) {
      return null;
    }

    if (sourceLoginUrl.startsWith('@js:')) {
      return sourceLoginUrl.slice(4);
    }

    if (sourceLoginUrl.startsWith('<js>')) {
      const end = sourceLoginUrl.lastIndexOf('<');
      return end > 4 ? sourceLoginUrl.slice(4, end) : sourceLoginUrl.slice(4);
    }

    return sourceLoginUrl;
  })();

  const java: Record<string, unknown> = {
    ...(Packages.java as unknown as Record<string, unknown>),
    ajax: (raw: unknown, timeout?: unknown) =>
      requestOnce(
        firstUrlString(raw),
        timeout === undefined ? undefined : { timeoutMs: timeoutArgument(timeout) },
      ).text,
    ajaxAll: (urls: unknown, skipRateLimit?: unknown) =>
      requestAll(urls, {
        skipRateLimit: skipRateLimitArgument(skipRateLimit) || undefined,
      }).map((response) => createResponseObject(response)),
    ajaxTestAll: (urls: unknown, timeout?: unknown, skipRateLimit?: unknown) => {
      const timeoutMs = timeout === undefined ? undefined : timeoutArgument(timeout);

      return requestAll(
        urls,
        {
          timeoutMs,
          skipRateLimit: skipRateLimitArgument(skipRateLimit) || undefined,
        },
        true,
      ).map((response) => createResponseObject(response));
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
    base64Decode: (value: unknown, charsetOrFlags?: unknown) => {
      let text = String(value ?? '');

      if (typeof charsetOrFlags === 'number') {
        if ((charsetOrFlags & 8) !== 0) {
          text = text.replace(/-/g, '+').replace(/_/g, '/');
        }

        return bytesToTextWithCharset(base64DecodeList(text));
      }

      return bytesToTextWithCharset(base64DecodeList(value), charsetOrFlags);
    },
    base64DecodeToByteArray: (value: unknown) =>
      value === null || value === undefined || value === '' ? null : base64DecodeList(value),
    hexEncodeToString: (value: unknown) => hexEncodeToString(String(value ?? '')),
    hexDecodeToString: (value: unknown) => hexDecodeToString(String(value ?? '')),
    hexDecodeToByteArray: (value: unknown) => hexDecodeList(String(value ?? '')),
    strToBytes: (value: unknown, charset?: unknown) =>
      stringBytesWithCharset(String(value ?? ''), charset),
    bytesToStr: (value: unknown, charset?: unknown) =>
      bytesToTextWithCharset(toByteList(value), charset),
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
    encodeURI: (value: unknown, charset?: unknown) =>
      javaUrlEncode(
        String(value ?? ''),
        charset === undefined || charset === null || String(charset).trim() === ''
          ? undefined
          : String(charset),
      ),
    htmlFormat: (value: unknown, redirectUrl?: unknown) => {
      const base =
        redirectUrl === undefined || redirectUrl === null ? undefined : String(redirectUrl);
      return formatKeepImg(value === null || value === undefined ? '' : String(value), base);
    },
    // Legado 的 utf8ToGbk 用于把 UTF-8 文本换成站点要求的 GBK 编码，供书源拼进请求参数；
    // 这里输出 GBK 字节的百分号形式，避免中文关键词被按 UTF-8 发出后服务端解码成乱码
    utf8ToGbk: (value: unknown) => gbkPercentEncode(String(value ?? '')),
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
    // @webjs 规则专用：规则模式 WebView（注入 java/source/cache 与 window.result）
    webViewRule: (html?: unknown, url?: unknown, js?: unknown, result?: unknown) => {
      const targetUrl = url === undefined || url === null ? '' : String(url);
      const resultJson = result === undefined || result === null ? 'null' : String(result);
      const view = runWebView({
        html: html === undefined || html === null ? '' : String(html),
        url: targetUrl,
        js: js === undefined || js === null ? '' : String(js),
        headers: sourceHeaderMap(targetUrl || input.sourceUrl),
        cacheFirst: true,
        timeoutMs: 10000,
        result: resultJson,
        isRule: true,
        sourceUrl: input.sourceUrl,
      });

      return view.body;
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
    importScript: (path: unknown) => fileBridge.importScript(path),
    cacheFile: (urlStr: unknown, saveTime?: unknown) => fileBridge.cacheFile(urlStr, saveTime),
    downloadFile: (...args: unknown[]) => {
      if (args.length >= 2 && args[1] !== undefined && args[1] !== null) {
        return fileBridge.downloadFromContent(args[0], args[1]);
      }

      return fileBridge.downloadFile(args[0]);
    },
    t2s: (value: unknown) => traditionalToSimplified(String(value ?? '')),
    s2t: (value: unknown) => simplifiedToTraditional(String(value ?? '')),
    queryTTF: (data: unknown, useCache?: unknown) => queryTtfValue(data, useCache),
    queryBase64TTF: (data: unknown) => {
      options.onLog?.('queryBase64TTF(String)方法已过时，请使用 queryTTF 替代');
      return queryTtfValue(data);
    },
    replaceFont: (
      text: unknown,
      errorQueryTTF: unknown,
      correctQueryTTF: unknown,
      filter?: unknown,
    ) =>
      replaceFontGlyphs(
        text,
        errorQueryTTF as QueryTTF | null | undefined,
        correctQueryTTF as QueryTTF | null | undefined,
        filter === true || filter === 'true',
      ),
    getReadBookConfig: () => buildReadBookConfig(),
    put: (key: unknown, value: unknown) => {
      writeLocal(state, options, String(key), value);
      return value;
    },
    getTag: () => sourceNameText,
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
    getString: (rule: unknown, content?: unknown, isUrl?: unknown, unescape?: unknown) => {
      const ruleText = String(rule ?? '');
      let actualContent = content;
      let actualIsUrl = isUrl === true;
      let actualUnescape = unescape !== false;

      if (typeof content === 'boolean') {
        actualContent = undefined;
        actualIsUrl = false;
        actualUnescape = content;
      }

      if (!ruleText.trim()) {
        return '';
      }

      const decode = (text: string): string =>
        actualUnescape && text.includes('&') ? decodeHtmlEntities(text) : text;
      const direct = readDirectObjectProperty(ruleText, actualContent);

      if (direct.matched) {
        const text = valueTextOf(direct.value);

        if (actualIsUrl) {
          const value = decode(text);
          return value.trim() === '' ? ruleBase() : resolveRuleUrlValue(value);
        }

        return decode(text);
      }

      const values = extractRuleValues(ruleText, actualContent);

      if (actualIsUrl) {
        const value = decode(values[0] ?? '');
        return value.trim() === '' ? ruleBase() : resolveRuleUrlValue(value);
      }

      const text = isRegexModeRule(ruleText) ? (values[0] ?? '') : values.join('\n');

      return decode(text);
    },
    getStringList: (rule: unknown, content?: unknown, isUrl?: unknown) => {
      const ruleText = String(rule ?? '');
      let actualContent = content;
      let actualIsUrl = isUrl === true;

      if (typeof content === 'boolean') {
        actualContent = undefined;
        actualIsUrl = false;
      }

      if (!ruleText.trim()) {
        return decorateList([]);
      }

      const direct = readDirectObjectProperty(ruleText, actualContent);
      let values: string[];

      if (direct.matched) {
        if (typeof direct.value === 'string') {
          values = direct.value.split('\n');
        } else if (Array.isArray(direct.value)) {
          values = direct.value
            .filter((entry) => entry !== null && entry !== undefined)
            .map((entry) => valueTextOf(entry));
        } else if (direct.value === null || direct.value === undefined) {
          values = [];
        } else {
          values = [valueTextOf(direct.value)];
        }
      } else {
        values = extractRuleValues(ruleText, actualContent);

        // 模板规则在 Legado 中产出单个字符串结果，getStringList 结尾按换行拆行
        if (isTemplateRule(ruleText)) {
          values = values.flatMap((value) => value.split('\n'));
        }
      }

      if (!actualIsUrl) {
        return decorateList(values);
      }

      const seen = new Set<string>();
      const urls: string[] = [];

      values.forEach((entry) => {
        const text = entry.trim();
        // Legado：getAbsoluteURL(base, "") 返回 base 本身，空白项因此回落 ruleBase；
        // javascript: 在 getAbsoluteURL 中返回空串并被丢弃，两者不能合并处理。
        const absolute = text ? resolveRuleUrlValue(text) : ruleBase();

        if (!absolute || seen.has(absolute)) {
          return;
        }

        seen.add(absolute);
        urls.push(absolute);
      });

      return decorateList(urls);
    },
    getElement: (rule: unknown, content?: unknown) => {
      const ruleText = String(rule ?? '');

      if (!ruleText.trim()) {
        return null;
      }

      const resolved = applyRuleTemplatesToRuleText(contentTextOf(content), ruleText, ruleBase(), {
        variables: createRuleVariableView(state, options),
      });

      if (!resolved.trim()) {
        return null;
      }

      const cleaned = splitCleanRule(resolved, false);
      const [first] = selectRuleNodes(cleaned.rule, content);

      if (!first) {
        return null;
      }

      if (cleaned.cleans.length === 0) {
        return wrapElement(first);
      }

      // getElement 保持单元素语义：净化只作用于首元素自身的 outerHtml，
      // 再重新解析取首元素；集合语义只留给 getElements。
      const reparsed = parseHtml(
        applyCleanRules(outerHtmlOf(first), cleaned.cleans),
      ).firstElementChild;

      return reparsed ? wrapElement(reparsed) : null;
    },
    getElements: (rule: unknown, content?: unknown) => {
      const ruleText = String(rule ?? '');

      if (!ruleText.trim()) {
        return wrapElements([]);
      }

      const resolved = applyRuleTemplatesToRuleText(contentTextOf(content), ruleText, ruleBase(), {
        variables: createRuleVariableView(state, options),
      });

      if (!resolved.trim()) {
        return wrapElements([]);
      }

      // 集合结果无法应用净化：只剥离 ## 净化段，避免尾部把整条规则变成非法选择器后返回空集合
      const cleaned = splitCleanRule(resolved, false);

      return wrapElements(selectRuleNodes(cleaned.rule, content));
    },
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
    reLoginView: () => {
      options.onSourceAction?.({ type: 'reLoginView' });
      return '';
    },
    refreshExplore: () => {
      options.onSourceAction?.({ type: 'refreshExplore' });
      return '';
    },
    searchBook: (key: unknown, searchScope?: unknown) => {
      const keyword = String(key ?? '').trim();
      const scope = searchScope === undefined || searchScope === null ? '' : String(searchScope);

      options.onSourceAction?.({ type: 'searchBook', key: keyword, searchScope: scope });
      return '';
    },
    refreshTocUrl: () => {
      assertPreUpdateJs();
      options.onSourceAction?.({ type: 'refreshTocUrl' });
      return '';
    },
    reGetBook: () => {
      assertPreUpdateJs();
      options.onSourceAction?.({ type: 'reGetBook' });
      return '';
    },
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

  const source: Record<string, unknown> = {
    get key() {
      return sourceUrlText;
    },
    get tag() {
      return sourceNameText;
    },
    get bookType() {
      return sourceBookType;
    },
    get loginJs() {
      return sourceLoginJs;
    },
    get name() {
      return sourceNameText;
    },
    get url() {
      return sourceUrlText;
    },
    bookSourceName: sourceNameText,
    bookSourceUrl: sourceUrlText,
    bookSourceType: sourceBookSourceType,
    loginUrl: sourceLoginUrl || null,
    loginUi: input.loginUi,
    getKey: () => sourceUrlText,
    getTag: () => sourceNameText,
    getBookType: () => sourceBookType,
    getLoginJs: () => sourceLoginJs,
    getVariable: (key?: unknown) => {
      if (key === undefined || key === null || key === '') {
        return JSON.stringify(state.variables);
      }

      const value = state.variables[String(key)];
      return value === undefined || value === null ? '' : value;
    },
    setVariable: assignSourceVariables,
    putVariable: assignSourceVariables,
    // 对齐 BaseSource.put/get：与 java.put / @put 共用同一个变量表，无值时 get 返回空串
    put: (key: unknown, value: unknown) => {
      const text = String(value ?? '');
      writeLocal(state, options, String(key ?? ''), text);
      return text;
    },
    get: (key: unknown) => {
      const name = String(key ?? '');
      const stored = state.locals[name];
      const value =
        stored === undefined || stored === null ? readLegacySourcePut(state, name) : stored;
      return value === undefined || value === null ? '' : String(value);
    },
    // 对齐 BaseSource.login()：loginUrl 为空时什么都不做，否则定义 login 后立即调用
    login: () => {
      const loginSource = (input.loginUrl ?? '').trim();

      if (!loginSource) {
        return;
      }

      const inlineMatch = /^<js>([\s\S]*?)<\/js>$|^@js:([\s\S]*)$/i.exec(loginSource);
      const loginJs = (inlineMatch ? (inlineMatch[1] ?? inlineMatch[2] ?? '') : loginSource).trim();

      if (!loginJs) {
        return;
      }

      evaluateInlineScript(
        `${loginJs}\nif(typeof login=='function'){ login.apply(this); } else { throw new Error('Function login not implements!!!'); }`,
      );
    },
    // 对齐 BaseSource.putConcurrent：运行期修改书源限速，非法值在宿主侧忽略
    putConcurrent: (value: unknown) => {
      options.onPutConcurrent?.(String(value ?? ''));
    },
    // 对齐 BaseSource.refreshJSLib：失效 jsLib 缓存，下一轮/下一次脚本重新加载
    refreshJSLib: () => {
      loadedLib = null;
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
    getLoginHeader: () => {
      const value = state.locals[`loginHeader.${input.sourceUrl}`];
      return typeof value === 'string' ? value : null;
    },
    getLoginHeaderMap: () => {
      const raw = state.locals[`loginHeader.${input.sourceUrl}`];

      if (typeof raw !== 'string' || !raw.trim() || raw.trim() === '{}') {
        return null;
      }

      try {
        const parsed: unknown = JSON.parse(raw);
        return isRecord(parsed) ? parsed : null;
      } catch {
        return null;
      }
    },
    putLoginHeader: (value: unknown) => {
      const text = String(value ?? '');
      writeLocal(state, options, `loginHeader.${input.sourceUrl}`, text);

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
      deleteLocal(state, `loginHeader.${input.sourceUrl}`);
      removeCookie(state, input.sourceUrl);
    },
    getHeaderMap: (includeLoginHeader?: unknown) => {
      // 对齐 Legado BaseSource.getHeaderMap：书源 header + 默认 UA + 可选登录 header
      const headers = mergeHeaderMaps(
        input.sourceHeaders,
        includeLoginHeader !== false ? readLoginHeaderMap(state, input.sourceUrl) : undefined,
      );

      if (!hasHeader(headers, 'user-agent')) {
        headers['User-Agent'] = resolveUserAgent(getNetworkSettings());
      }

      const map: Record<string, unknown> = { ...headers };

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

  // 书源级脚本里 java === source === sourceApi，补齐 source 上的 JsExtensions 方法
  Object.keys(java).forEach((key) => {
    if (!(key in source)) {
      source[key] = java[key];
    }
  });

  const cacheApi = {
    get: (key: unknown) => cache.get(String(key)),
    put: (key: unknown, value: unknown) => {
      cache.set(String(key), value as LegadoHttpResponse);
    },
    delete: (key: unknown) => {
      const name = String(key);
      // 先取路径再删记录：记录删掉后就找不到对应缓存文件了
      const cachedPath = readCacheRecordPath(fileCacheRecords.get(name));

      cache.delete(name);
      // cache.delete(java.md5Encode16(url)) 同时让 java.cacheFile 的缓存记录失效
      fileCacheRecords.delete(name);
      deleteLocal(state, `java.cacheFile.${name}`);

      if (cachedPath) {
        deleteCacheFile(cachedPath);
      }
    },
    /**
     * Legado 的 CacheManager 内存缓存。
     *
     * 书源的段评气泡用 putMemory / getFromMemory 记录每个段落点了没有，
     * 缺少这两个方法时 paraForAndroid 会抛「undefined is not a function」，
     * 整段正文脚本失败。
     */
    putMemory: (key: unknown, value: unknown) => {
      writeLocal(state, options, `cache.${String(key)}`, value);
    },
    getFromMemory: (key: unknown) => state.locals[`cache.${String(key)}`],
    deleteMemory: (key: unknown) => {
      deleteLocal(state, `cache.${String(key)}`);
    },
  };

  const values = input.values;

  /**
   * book 变量的分桶键。
   *
   * book 变量原本只按 `book.<key>` 存在书源级会话里，同一书源下的多本书会互相读到对方写的值
   * （例如 A 书写的 token 被 B 书读到）。这里用 bookUrl 的哈希分桶隔离；
   * 搜索、发现等没有 bookUrl 的场景回落到共享桶，行为与升级前一致。
   *
   * 早期实现用 32 位 FNV-1a 取桶名，桶空间只有 2^32：同一书源下几百本书时已有可观的碰撞概率，
   * 一旦碰撞就是 A 书的登录态被 B 书读到。这里改用 MD5 前 16 位十六进制（64 位）取桶名。
   */
  const bucketOf = (bookUrl: string): string =>
    bookUrl ? `b${md5Hex(bookUrl).slice(0, 16)}` : 'shared';

  const bookBucket = (): string => {
    const bookUrl = typeof values.book?.bookUrl === 'string' ? values.book.bookUrl.trim() : '';
    return bucketOf(bookUrl);
  };

  /** 升级前的 32 位桶名，仅用于读取旧会话里的迁移数据 */
  const legacyBookBucket = (): string => {
    const bookUrl = typeof values.book?.bookUrl === 'string' ? values.book.bookUrl.trim() : '';
    return bookUrl ? `b${hashString(bookUrl)}` : 'shared';
  };

  const legacyBookKey = (key: string): string => `book.${key}`;

  const bookVariable = (key: unknown): string => {
    const name = String(key);
    const bucket = bookBucket();
    const storageKey = `book.${bucket}.${name}`;
    const stored = state.locals[storageKey];

    if (stored !== undefined && stored !== null) {
      return String(stored);
    }

    // 兼容 32 位桶名时期写入的 book 变量：读到后迁到新桶再删旧键，
    // 否则升级后书源登录态会整体失效。旧桶只在本桶未命中时读取，避免读串到别的书。
    const legacyBucket = legacyBookBucket();

    if (bucket !== 'shared' && legacyBucket !== bucket) {
      const legacyStorageKey = `book.${legacyBucket}.${name}`;
      const legacyStored = state.locals[legacyStorageKey];

      if (legacyStored !== undefined && legacyStored !== null) {
        writeLocal(state, options, storageKey, legacyStored);

        // 新键确实写入成功才删旧键：写失败（超长丢弃等）时保留旧数据，下次还能读到
        if (state.locals[storageKey] !== undefined) {
          deleteLocal(state, legacyStorageKey);
        }

        return String(legacyStored);
      }
    }

    // 搜索、发现、段评等没有书籍地址的场景写入共享桶，详情/目录/正文要能读到。
    // 这里只读不迁移：把共享值复制进每本书的书桶会直接挤占会话变量配额。
    if (bucket !== 'shared') {
      const shared = state.locals[`book.shared.${name}`];

      if (shared !== undefined && shared !== null) {
        return String(shared);
      }
    }

    // 兼容升级前写入的无分桶键：读到即迁到分桶键，避免书源登录态在升级后失效。
    // 旧键在升级前是全源共享值，迁移时同时写一份共享兜底，
    // 否则第一本读到的书会把值独占走，同源其它书再读不到登录态。
    const legacy = state.locals[legacyBookKey(name)];

    if (legacy === undefined || legacy === null) {
      return '';
    }

    writeLocal(state, options, storageKey, legacy);

    const sharedStorageKey = `book.shared.${name}`;

    if (bucket !== 'shared') {
      writeLocal(state, options, sharedStorageKey, legacy);
    }

    // 两处都确实写入成功才删旧键：写失败（超长丢弃等）时保留旧数据，下次仍能读到
    const bucketWritten = state.locals[storageKey] !== undefined;
    const sharedWritten = bucket === 'shared' || state.locals[sharedStorageKey] !== undefined;

    if (bucketWritten && sharedWritten) {
      deleteLocal(state, legacyBookKey(name));
    }

    return String(legacy);
  };

  const bookInput = isRecord(values.book) ? values.book : {};
  const bookVariableMap: Record<string, unknown> = {};

  if (isRecord(bookInput.variableMap)) {
    Object.assign(bookVariableMap, bookInput.variableMap);
  }

  const hydrateBookVariables = (prefix: string) => {
    Object.keys(state.locals).forEach((storageKey) => {
      if (!storageKey.startsWith(prefix)) {
        return;
      }

      const name = storageKey.slice(prefix.length);

      if (!name || Object.prototype.hasOwnProperty.call(bookVariableMap, name)) {
        return;
      }

      const stored = state.locals[storageKey];

      if (stored !== undefined && stored !== null) {
        bookVariableMap[name] = stored;
      }
    });
  };

  const currentBookBucket = bookBucket();
  hydrateBookVariables(`book.${currentBookBucket}.`);

  if (currentBookBucket !== 'shared') {
    hydrateBookVariables('book.shared.');
  }

  const BIG_VARIABLE_TEXT_LIMIT = 10000;
  const bookStorageKey = (name: string): string => `book.${bookBucket()}.${name}`;

  const readBookBigVariableValue = (name: string): string | null => {
    const fromFile = readBookBigVariable(bookBucket(), name);

    if (fromFile !== null) {
      return fromFile;
    }

    const fromMap = bookVariableMap[name];

    if (fromMap !== undefined && fromMap !== null) {
      return String(fromMap);
    }

    // 兼容旧版 putBigVariable 写入 locals 的数据
    const stored = state.locals[bookStorageKey(name)];
    return stored === undefined || stored === null ? null : String(stored);
  };

  const putBookVariable = (key: unknown, value: unknown): boolean => {
    const name = String(key);
    const bucket = bookBucket();
    const storageKey = bookStorageKey(name);

    if (value === null || value === undefined) {
      // 先删文件，成功后再删内存：避免文件删不掉时内存值被清空、旧值反而复活
      if (!writeBookBigVariable(bucket, name, null)) {
        options.onWarning?.(`book 变量 ${name} 的文件删除失败，旧值可能残留`);
        return false;
      }

      delete bookVariableMap[name];
      deleteLocal(state, storageKey);
      return true;
    }

    const text = String(value);

    if (text.length < BIG_VARIABLE_TEXT_LIMIT) {
      // locals 单值上限为 LOCALS_VALUE_MAX_CHARS，超过时改存大变量文件，避免旧值残留
      if (text.length <= LOCALS_VALUE_MAX_CHARS) {
        bookVariableMap[name] = text;
        writeLocal(state, options, storageKey, text);

        if (!writeBookBigVariable(bucket, name, null)) {
          options.onWarning?.(`book 变量 ${name} 的旧大文件删除失败，后续可能读到过期值`);
        }

        return true;
      }

      deleteLocal(state, storageKey);

      if (writeBookBigVariable(bucket, name, text)) {
        delete bookVariableMap[name];
        return true;
      }

      bookVariableMap[name] = text;
      options.onWarning?.(
        `book 变量 ${name} 写入文件失败或超过单值上限 ${Math.round(BOOK_BIG_VARIABLE_MAX_BYTES / (1024 * 1024))}MB，本次仅在内存可用，后续执行会丢失`,
      );
      return false;
    }

    delete bookVariableMap[name];

    if (writeBookBigVariable(bucket, name, text)) {
      deleteLocal(state, storageKey);
      return true;
    }

    // 文件写入失败时保留在内存变量表，至少当前脚本执行内可读回
    bookVariableMap[name] = text;
    options.onWarning?.(
      `book 变量 ${name} 写入文件失败或超过单值上限 ${Math.round(BOOK_BIG_VARIABLE_MAX_BYTES / (1024 * 1024))}MB，本次仅在内存可用，后续执行会丢失`,
    );
    return false;
  };

  const bookDefaults: Record<string, unknown> = {
    type: 0,
    order: 0,
    durChapterIndex: 0,
    durChapterPos: 0,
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
    updateTime: '',
    latestChapterTime: 0,
    lastCheckTime: 0,
    lastCheckCount: 0,
    downloadUrls: [],
  };
  const book: Record<string, unknown> = { ...bookDefaults, ...bookInput };

  Object.keys(bookDefaults).forEach((key) => {
    if (book[key] === undefined || book[key] === null) {
      book[key] = bookDefaults[key];
    }
  });

  book.variableMap = bookVariableMap;
  book.variable = JSON.stringify(bookVariableMap);
  book.getVariable = (key: unknown) => {
    const name = String(key);

    if (Object.prototype.hasOwnProperty.call(bookVariableMap, name)) {
      const value = bookVariableMap[name];
      return value === undefined || value === null ? '' : String(value);
    }

    const big = readBookBigVariable(bookBucket(), name);

    if (big !== null) {
      return big;
    }

    return bookVariable(key);
  };
  book.putVariable = (key: unknown, value: unknown) => {
    const written = putBookVariable(key, value);
    book.variable = JSON.stringify(bookVariableMap);
    return written;
  };
  book.getBigVariable = (key: unknown) => readBookBigVariableValue(String(key));
  book.putBigVariable = (key: unknown, value: unknown) => {
    const name = String(key);
    const bucket = bookBucket();
    let written = true;

    if (value === null || value === undefined) {
      if (writeBookBigVariable(bucket, name, null)) {
        delete bookVariableMap[name];
        deleteLocal(state, bookStorageKey(name));
      } else {
        options.onWarning?.(`book 变量 ${name} 的文件删除失败，旧值可能残留`);
        written = false;
      }
    } else {
      const text = String(value);
      delete bookVariableMap[name];

      if (writeBookBigVariable(bucket, name, text)) {
        deleteLocal(state, bookStorageKey(name));
      } else {
        bookVariableMap[name] = text;
        options.onWarning?.(
          `book 变量 ${name} 写入文件失败或超过单值上限 ${Math.round(BOOK_BIG_VARIABLE_MAX_BYTES / (1024 * 1024))}MB，本次仅在内存可用，后续执行会丢失`,
        );
        written = false;
      }
    }

    book.variable = JSON.stringify(bookVariableMap);
    return written;
  };
  // 兼容早期脚本对 book.put 的调用，读写同一变量表
  book.put = (key: unknown, value: unknown) => {
    putBookVariable(key, value);
    book.variable = JSON.stringify(bookVariableMap);
    return value;
  };
  book.setUseReplaceRule = () => undefined;

  /**
   * chapter 变量的存储。
   *
   * 由 createLegadoChapterContext 构造的 chapter 上下文带 variableMap / bigVariableMap，
   * 同一次正文解析的多次脚本执行共用这两个 map：不足 10000 字符的变量写入 variableMap，
   * 超长变量写入 bigVariableMap；没有传入时只在本次脚本执行内有效。
   */
  const chapterInput = isRecord(values.chapter) ? values.chapter : null;
  let chapterVariableMap: Record<string, unknown>;
  let chapterBigVariableMap: Record<string, unknown>;

  if (chapterInput) {
    if (isRecord(chapterInput.variableMap)) {
      chapterVariableMap = chapterInput.variableMap;
    } else {
      chapterVariableMap = {};

      try {
        chapterInput.variableMap = chapterVariableMap;
      } catch {
        // 冻结的上下文对象无法挂载共享变量表，本次执行仍可用局部表
      }
    }

    if (isRecord(chapterInput.bigVariableMap)) {
      chapterBigVariableMap = chapterInput.bigVariableMap;
    } else {
      chapterBigVariableMap = {};

      try {
        chapterInput.bigVariableMap = chapterBigVariableMap;
      } catch {
        // 冻结的上下文对象无法挂载共享变量表，本次执行仍可用局部表
      }
    }
  } else {
    chapterVariableMap = {};
    chapterBigVariableMap = {};
  }

  const readChapterFlag = (value: unknown): boolean => {
    const resolved = typeof value === 'function' ? (value as () => unknown)() : value;

    if (typeof resolved === 'boolean') {
      return resolved;
    }

    if (typeof resolved === 'number') {
      return resolved !== 0;
    }

    if (typeof resolved === 'string') {
      const trimmed = resolved.trim();
      return (
        trimmed !== '' && trimmed !== 'null' && !/^(?:false|no|not|none|off|0|0\.0)$/i.test(trimmed)
      );
    }

    return Boolean(resolved);
  };
  let chapterVip = readChapterFlag(chapterInput?.isVip ?? chapterInput?._isVip);
  let chapterPay = readChapterFlag(chapterInput?.isPay ?? chapterInput?._isPay);

  const chapterVariable = (key: unknown): string => {
    const name = String(key);
    const stored = Object.prototype.hasOwnProperty.call(chapterVariableMap, name)
      ? chapterVariableMap[name]
      : chapterBigVariableMap[name];
    return stored === undefined || stored === null ? '' : String(stored);
  };

  const putChapterVariable = (key: unknown, value: unknown): boolean => {
    const name = String(key);

    if (value === null || value === undefined) {
      delete chapterVariableMap[name];
      delete chapterBigVariableMap[name];
      chapter.variable = JSON.stringify(chapterVariableMap);
      return true;
    }

    const text = String(value);

    if (text.length < BIG_VARIABLE_TEXT_LIMIT) {
      delete chapterBigVariableMap[name];
      chapterVariableMap[name] = text;
    } else {
      delete chapterVariableMap[name];
      chapterBigVariableMap[name] = text;
    }

    chapter.variable = JSON.stringify(chapterVariableMap);
    return true;
  };

  const putChapterBigVariable = (key: unknown, value: unknown): boolean => {
    const name = String(key);

    if (value === null || value === undefined) {
      delete chapterBigVariableMap[name];
    } else {
      delete chapterVariableMap[name];
      chapterBigVariableMap[name] = String(value);
    }

    chapter.variable = JSON.stringify(chapterVariableMap);
    return true;
  };

  const chapterRest: Record<string, unknown> = { ...(chapterInput ?? {}) };
  delete chapterRest.isVip;
  delete chapterRest.isPay;
  const chapterDefaults: Record<string, unknown> = {
    url: '',
    title: '',
    isVolume: false,
    baseUrl: '',
    bookUrl: '',
    index: 0,
    tag: '',
    wordCount: '',
  };
  const chapter: Record<string, unknown> = { ...chapterDefaults, ...chapterRest };

  Object.keys(chapterDefaults).forEach((key) => {
    if (chapter[key] === undefined || chapter[key] === null) {
      chapter[key] = chapterDefaults[key];
    }
  });

  chapter.variableMap = chapterVariableMap;
  chapter.bigVariableMap = chapterBigVariableMap;
  chapter.variable = JSON.stringify(chapterVariableMap);
  chapter.getVariable = (key: unknown) => chapterVariable(key);
  chapter.getBigVariable = (key: unknown) => {
    const stored = chapterBigVariableMap[String(key)];
    return stored === undefined || stored === null ? null : String(stored);
  };
  chapter.putVariable = (key: unknown, value: unknown) => putChapterVariable(key, value);
  chapter.putBigVariable = (key: unknown, value: unknown) => putChapterBigVariable(key, value);
  chapter.putLyric = (value: unknown) => putChapterVariable('lyric', value);
  chapter.putDanmaku = (value: unknown) => putChapterVariable('danmaku', value);

  const defineChapterFlag = (
    name: 'isVip' | 'isPay',
    alias: '_isVip' | '_isPay',
    read: () => boolean,
    write: (value: boolean) => void,
  ) => {
    Object.defineProperty(chapter, name, {
      enumerable: true,
      configurable: true,
      get: read,
      set: (value: unknown) => {
        write(readChapterFlag(value));
      },
    });
    Object.defineProperty(chapter, alias, {
      enumerable: false,
      configurable: true,
      get: read,
      set: (value: unknown) => {
        write(readChapterFlag(value));
      },
    });
  };

  defineChapterFlag(
    'isVip',
    '_isVip',
    () => chapterVip,
    (value) => {
      chapterVip = value;
    },
  );
  defineChapterFlag(
    'isPay',
    '_isPay',
    () => chapterPay,
    (value) => {
      chapterPay = value;
    },
  );
  chapter.getAbsoluteURL = () => {
    const url = String(chapter.url ?? '');
    const title = String(chapter.title ?? '');

    if (chapter.isVolume && title && url.startsWith(title)) {
      return String(chapter.baseUrl ?? '');
    }

    const match = /\s*,\s*(?=\s*\{)/.exec(url);
    const urlBefore = match ? url.slice(0, match.index) : url;
    const absolute = resolveUrl(String(chapter.baseUrl ?? ''), urlBefore);

    return match ? `${absolute},${url.slice(match.index + match[0].length)}` : absolute;
  };
  chapter.toString = () => String(chapter.title ?? '');

  const rssArticle = values.rssArticle ? createRssArticleHost(values.rssArticle) : undefined;
  const providedInfoMap = values.infoMap;
  const infoMapHost = providedInfoMap
    ? createInfoMapHost({ directTarget: providedInfoMap })
    : createInfoMapHost({
        initial: context.state.infoMap ?? {},
        onSave: (snapshot) => {
          context.state.infoMap = snapshot;
        },
      });
  const saveKeys = (target: unknown): string => {
    try {
      const map =
        target &&
        typeof target === 'object' &&
        typeof (target as { saveNow?: unknown }).saveNow === 'function'
          ? (target as { saveNow: () => unknown })
          : (infoMapHost as { saveNow?: () => unknown });

      map.saveNow?.();
    } catch {
      // 书源自定义 saveKeys 失败不影响脚本继续执行
    }

    return '';
  };

  return {
    java,
    cookie,
    source,
    sourceApi: source,
    cache: cacheApi,
    book,
    chapter,
    rssArticle: rssArticle ?? null,
    infoMap: infoMapHost,
    saveKeys,
  };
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

function executeOnce(
  context: ExecutionContext,
  includeLib: boolean,
): { value: unknown; gInt: unknown } {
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
    index: input.values.index ?? 0,
    gInt: input.values.gInt ?? 0,
    title: input.values.title ?? (typeof chapterTitle === 'string' ? chapterTitle : ''),
    src: input.values.src ?? input.values.result ?? '',
    nextChapterUrl: input.values.nextChapterUrl ?? '',
    fromBookInfo: input.values.fromBookInfo === true,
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
  let restoreStringMethods: (() => void) | null = null;

  try {
    // 字符串的 Java 风格方法只在脚本执行窗口内可用，结束后立即还原，
    // 避免改写宿主 String.prototype 或把污染带到其它请求。
    restoreStringMethods = installJavaStringMethods();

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
    let value: unknown;

    try {
      value = (0, eval)(hoisted(input.code)) as unknown;
    } catch (error) {
      // 少数书源会在规则顶层写 return，全局脚本不允许，
      // 这种情况下退化为函数体执行，返回值由 return 提供。
      if (!isTopLevelReturnError(error)) {
        throw error;
      }

      value = (0, eval)(`(function(){\n${hoisted(input.code)}\n})()`) as unknown;
    }

    // 脚本可能在执行期间修改 gInt（formatJs 依赖它跨章节累加），
    // 必须在 finally 恢复宿主全局前读取终值。
    return { value, gInt: globals.gInt };
  } catch (error) {
    // catch 早于 finally：此刻 globals.gInt 仍是脚本抛错瞬间写下的值。
    // formatJs 的脚本常先累加 gInt 再处理标题，失败章留下的终值必须能续接到下一章，
    // 否则后续章节编号会从上一章成功时的旧值继续累加而整体偏移。
    throw attachScriptGInt(error, globals.gInt);
  } finally {
    // 先恢复内置原型：下面的宿主全局恢复在脚本锁死属性时可能抛错。
    restoreStringMethods?.();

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

/** 脚本失败时携带的 gInt 终值属性名，仅供 readScriptGInt 读取，不进入日志与文案 */
const SCRIPT_GINT_KEY = 'legadoGInt';

/**
 * 把脚本抛错瞬间的 gInt 终值附加到错误对象上。
 *
 * 属性设为不可枚举，避免出现在日志与序列化输出里；原始值抛出或对象不可写时原样返回。
 */
function attachScriptGInt(error: unknown, gInt: unknown): unknown {
  if (typeof gInt !== 'number' || !Number.isFinite(gInt)) {
    return error;
  }

  if (typeof error !== 'object' || error === null) {
    return error;
  }

  try {
    Object.defineProperty(error, SCRIPT_GINT_KEY, {
      value: gInt,
      configurable: true,
      enumerable: false,
      writable: true,
    });
  } catch {
    // 冻结对象等无法附加时忽略，退化为「本次执行没有留下 gInt」
  }

  return error;
}

/**
 * 读取脚本失败时留下的 gInt 终值。
 *
 * 沿原始错误链查找（AppError 会把底层错误放进 originalError，标准错误用 cause），
 * 找不到时返回 undefined，表示本次执行未改写 gInt。
 */
export function readScriptGInt(error: unknown): number | undefined {
  let current: unknown = error;

  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }

    const value = (current as Record<string, unknown>)[SCRIPT_GINT_KEY];

    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }

    const next =
      (current as { originalError?: unknown }).originalError ??
      (current as { cause?: unknown }).cause;

    if (!next || next === current) {
      return undefined;
    }

    current = next;
  }

  return undefined;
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
    enabledCookieJar?: boolean;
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
    if (context && context.enabledCookieJar !== false && result.cookie) {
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

        if (
          context.enabledCookieJar !== false &&
          response.setCookie &&
          response.setCookie.length > 0
        ) {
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
  enabledCookieJar: boolean,
  signal?: AbortSignal,
): Promise<void> {
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;

      const retry = Math.min(
        MAX_OPTION_RETRY,
        Math.max(0, Math.floor(item.request.retry ?? defaultOptionRetry(item.request.method))),
      );
      const attempts = retry + 1;
      let lastError: unknown = null;
      let settled = false;

      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          // 同一次逻辑请求的重试不再重复占用书源限速额度
          const startedAt = Date.now();
          const response = await send(
            attempt === 0 ? item.request : { ...item.request, skipRateLimit: true },
            { signal },
          );
          const callTimeMs = response.callTimeMs ?? Date.now() - startedAt;
          cache.set(item.key, { ...response, callTimeMs });

          if (enabledCookieJar && response.setCookie && response.setCookie.length > 0) {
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

  if (options.stateSink) {
    options.stateSink.current = initial;
  }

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

    // 每轮都把最新状态暴露给宿主：脚本抛错时走不到 4662 的 return，
    // 失败轮已写入的 Cookie / 会话变量只能靠这个引用取回。
    if (options.stateSink) {
      options.stateSink.current = state;
    }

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
      const outcome = await runExclusive(() =>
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
      const value = outcome.value;
      const roundGInt =
        typeof outcome.gInt === 'number' && Number.isFinite(outcome.gInt)
          ? outcome.gInt
          : undefined;

      // 异常可能被书源脚本自己的 try/catch 吞掉，导致执行"正常"结束，
      // 但请求其实还没发出去。这里补发本轮登记的请求并重放。
      const unresolved = collectUnresolved(pending, cache);

      if (unresolved.length > 0) {
        await sendPending(
          pickPending(unresolved),
          cache,
          options.send,
          initial,
          options.enabledCookieJar !== false,
          options.signal,
        );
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
          {
            state: initial,
            send: options.send,
            enabledCookieJar: options.enabledCookieJar !== false,
          },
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
        ...(roundGInt !== undefined ? { gInt: roundGInt } : {}),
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

        await sendPending(
          pickPending(unresolved),
          cache,
          options.send,
          initial,
          options.enabledCookieJar !== false,
          options.signal,
        );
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
          enabledCookieJar: options.enabledCookieJar !== false,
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
          options.enabledCookieJar !== false,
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
          {
            state: initial,
            send: options.send,
            enabledCookieJar: options.enabledCookieJar !== false,
          },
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
