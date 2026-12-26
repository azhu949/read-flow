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
import { cleanupHttpTtsCache } from '@/features/reader/tts/httpTts';
import { getNetworkSettings, resolveUserAgent } from '@/services/networkSettings';
import { encodeTextWithCharset, javaUrlEncode, normalizePostBody } from '@/engine/network/charset';
import { AppError, getErrorMessage, isScriptAbortError } from '@/utils/errors';
import { lengthIndex, type JsonPathScriptRunner } from '@/engine/rule/jsonpath';

import {
  applyCleanRules,
  applyRuleTemplatesToRuleText,
  extractAll,
  extractAllFromItem,
  parseHtml,
  selectItems,
  splitCleanRule,
  type RuleItem,
} from '@/engine/rule';
import {
  applyRuleTemplatesSyncScripts,
  extractFieldSyncScripts,
  extractValuesSyncScripts,
  parsePutStrippedScriptRule,
  ruleRequiresSyncScripts,
  scriptValueToText,
  selectItemsSyncScripts,
  toRuleItem,
  type SyncRuleEvaluationContext,
} from '@/engine/rule/script';
import { outerHtmlOf, selectNodes } from '@/engine/rule/html';
import {
  contentNodeOf,
  decorateList,
  isCaptureRow,
  wrapElement,
  wrapRuleElement,
  wrapRuleItems,
} from '@/engine/rule/scriptItems';
import {
  getSubDomain,
  hostNameOf,
  isLoginHeaderSite,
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
import { extractLoginUiJs, isLoginUiV2, parseLoginUiRowDefaults } from '../source/loginUiV2';
import { mergeSourceHeader, parseSourceHeaders, sourceHeaderProxy } from '../source/legadoConfig';

import {
  captureHostCryptoRandomSource,
  getCryptoJs,
  isCryptoJsGraphNode,
  restoreCryptoJsState,
  setCryptoJsRandomWordSource,
} from './cryptoJs';
import { digestBytes, hmacBytes, md5Hex, md5Hex16 } from './crypto';
import { simplifiedToTraditional, traditionalToSimplified } from './chineseTransfer';
import { PendingArchive, type ArchiveReplay } from './archiveBridge';
import {
  createFileBridge,
  deleteCacheFile,
  FILE_BRIDGE_FILE_SOURCE_MAX_BYTES,
  FILE_BRIDGE_MAX_BYTES,
  readCacheRecordPath,
} from './fileBridge';
import {
  deleteFileCacheRecord,
  ensureFileCacheLoaded,
  getFileCacheRecord,
  setFileCacheRecord,
} from './fileCacheIndex';
import { formatKeepImg } from './htmlFormat';
import { addLoopChecks, EVAL_CHECK_KEY, LOOP_CHECK_KEY } from './loopChecks';
import { createInfoMapHost } from './infoMap';
import { queryTTF as queryTtf, replaceFont as replaceFontGlyphs, type QueryTTF } from './queryTTF';
import {
  getReadBookConfig,
  getReadBookConfigMap,
  getThemeConfig,
  getThemeConfigMap,
  getThemeMode,
} from './readBookConfig';
import {
  buildSourceConcurrencyKey,
  nextSourceTick,
  normalizeSourceLockTimeout,
  runSourceLock,
  runSourceSingleFlight,
} from './sourceLock';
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
  clearBookBigVariables,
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
  LegadoChapterUpdate,
  LegadoHttpRequest,
  LegadoHttpResponse,
  LegadoHttpSender,
  LegadoLoginRequest,
  LegadoRssArticleState,
  LegadoScriptEngine,
  LegadoScriptInput,
  LegadoScriptOptions,
  LegadoScriptResult,
  LegadoScriptValues,
  LegadoSessionState,
} from './types';
import {
  InvalidRequestHeaderError,
  MAX_OPTION_RETRY,
  defaultOptionRetry,
  encodeEscapeQuery,
  isEscapeCharset,
  looksLikeUrl,
  parseDnsIpAddresses,
  parseRequestHeaders,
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
  readProxyHeader,
  readUrlNetworkOptions,
  splitUrlOptions,
  validateDnsIpProxyCompatibility,
} from './urlOptions';

const DEFAULT_MAX_ROUNDS = 24;

/**
 * 缺口 70：source.getLoginInfoMap() 从 loginUi 派生默认值时的重入保护。
 * 动态 loginUi 脚本在派生过程中可能再次读取 getLoginInfoMap，此时返回空表避免递归。
 */
const loginInfoInitializingKeys = new Set<string>();

/** 规则脚本默认超时时间（毫秒），与参考实现 READER_JS_TIMEOUT 默认值一致 */
const DEFAULT_SCRIPT_TIMEOUT_MS = 120000;

/** 单次同步执行窗口（毫秒），避免纯计算循环占满包含网络等待在内的整轮预算 */
const SYNC_SLICE_MS = 2000;

/**
 * 宿主真实时钟与真实随机源（缺口 62）。
 *
 * 脚本执行窗口内会把 globalThis.Date / Math.random / crypto 换成单次 run 的
 * 确定性版本；宿主自己的超时、Cookie 过期、缓存 deadline 与网络耗时必须继续
 * 读这里的原始实现，不受脚本冻结时间影响。
 */
const hostDateNow = Date.now.bind(Date);
const hostMathRandom = Math.random.bind(Math);

/**
 * 宿主原生 eval 与 Function 构造器。脚本窗口内会把全局 eval/Function 换成
 * 注入循环检查的包装，解释器自身与 CryptoJS 初始化必须继续调用原生实现。
 */
const hostEval: ((source: unknown) => unknown) | null =
  typeof eval === 'function' ? (eval as (source: unknown) => unknown) : null;
const hostFunctionCtor: typeof Function | null = typeof Function === 'function' ? Function : null;

/** 动态源码注入循环检查；解析失败时交回原源码，由原生 eval/Function 报告语法错误 */
function addLoopChecksSafely(source: string): string {
  try {
    return addLoopChecks(source);
  } catch {
    return source;
  }
}

function hostEvalSource(source: string): unknown {
  if (!hostEval) {
    throw new AppError('RULE_UNSUPPORTED', '当前运行环境不支持动态执行书源脚本');
  }

  return hostEval(source);
}

function createEvalGuard(host: (source: unknown) => unknown, globals: Record<string, unknown>) {
  const unchanged = (value: unknown) => value;
  const prepare = (value: unknown) =>
    typeof value === 'string' ? addLoopChecksSafely(value) : value;
  const indirect = (value: unknown) => host(prepare(value));

  // JS 先取被调用的函数，再求实参。只有标识符 eval 解析到原生函数才是直接调用。
  // 在任何用户实参执行前恢复包装，嵌套调用、抛错和别名都沿用当前轮的检查。
  const source = () => {
    if (globals.eval !== host) return unchanged;
    globals.eval = indirect;
    return prepare;
  };
  return {
    indirect,
    enter(callee: unknown) {
      if (callee === indirect) globals.eval = host;
      return unchanged;
    },
    source,
    args() {
      const prepareFirst = source();
      return (args: unknown[]) => {
        if (args.length) args[0] = prepareFirst(args[0]);
        return args;
      };
    },
  };
}

function createWrappedFunction(host: typeof Function): typeof Function {
  const wrapped = function (this: unknown, ...args: unknown[]): unknown {
    if (args.length === 0) {
      return host();
    }

    const params = args.slice(0, -1).map((arg) => String(arg));
    const body = String(args[args.length - 1]);

    return host(...params, addLoopChecksSafely(body));
  };

  // 保持 instanceof Function 与 constructor 链的基本兼容
  try {
    Object.defineProperty(wrapped, 'prototype', {
      value: host.prototype,
      writable: false,
      enumerable: false,
      configurable: false,
    });
  } catch {
    // 宿主函数属性不可调整时忽略，动态代码仍会注入循环检查
  }

  return wrapped as unknown as typeof Function;
}

/**
 * 进入脚本窗口前抓取宿主 crypto.getRandomValues：首次生成确定性随机结果时使用，
 * 保证脚本窗口内 globalThis.crypto 被替换后仍能取到真实随机源。
 */
const hostCryptoGetRandomValues = (() => {
  try {
    const hostCrypto = (
      globalThis as unknown as {
        crypto?: { getRandomValues?: (buffer: ArrayBufferView) => unknown };
      }
    ).crypto;
    const getRandomValues = hostCrypto?.getRandomValues;

    return hostCrypto && typeof getRandomValues === 'function'
      ? getRandomValues.bind(hostCrypto)
      : null;
  } catch {
    return null;
  }
})();

/**
 * queryTTF 下载字体文件的字节上限。
 *
 * 中文全字库常见 12~20MB（缺口 109），上限取 20MB；再大说明地址多半不是字体
 * 文件（整站备份、视频等），必须在读取阶段拒绝。
 */
const QUERY_TTF_MAX_BYTES = 20 * 1024 * 1024;

/** 执行期间临时挂到全局的宿主对象，脚本里的 this.java 依赖它们 */
const HOST_GLOBAL_KEYS = [
  LOOP_CHECK_KEY,
  EVAL_CHECK_KEY,
  'eval',
  'Function',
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
  'searchKey',
  'url',
  'page',
  'chapters',
  'paraIndex',
  'paraData',
  'reviewId',
  'index',
  'gInt',
  'infoMap',
  'saveKeys',
  'fromBookInfo',
  'isLongClick',
  'event',
  '__loginState',
  '__loginAction',
  '__loginForm',
  'GSON',
  'org',
  'CryptoJS',
  'rssArticle',
  'Packages',
  'JavaImporter',
  'importClass',
  'importPackage',
] as const;

class PendingLoginCall extends Error {
  constructor() {
    super('LEGADO_LOGIN_PENDING');
  }
}

type LoginCallResult<T> = { state: LegadoSessionState } & ({ value: T } | { error: unknown });

interface LoginReplay {
  request: LegadoLoginRequest;
  urls: LoginCallResult<LegadoLoginRequest>[];
  responses: LoginCallResult<LegadoHttpResponse>[];
  pending?: () => Promise<void>;
}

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

/** 脚本执行超过 timeoutMs 时抛出；使用独立错误码，避免与普通规则不支持错误混淆，也不会被搜索取消逻辑当成 CANCELLED */
class ScriptTimeoutError extends AppError {
  constructor(timeoutMs: number, syncWindowMs?: number) {
    super(
      'SCRIPT_TIMEOUT',
      syncWindowMs === undefined
        ? `规则脚本执行超时（${timeoutMs}ms）`
        : `规则脚本单次同步执行超过 ${syncWindowMs}ms 窗口（脚本总超时配置 ${timeoutMs}ms）`,
    );
    this.name = 'ScriptTimeoutError';
    this.timeoutMs = timeoutMs;
  }

  readonly timeoutMs: number;
}

/** 脚本运行守卫：统一检查超时与外部取消信号 */
interface ScriptRuntimeGuard {
  readonly deadline: number;
  readonly timeoutMs: number;
  check(): void;
  /** 只检查外部取消信号：用户交互等待期间不判超时 */
  checkCancel(): void;
  /** 顺延截止时间：交互等待结束后把等待耗时补回脚本超时预算 */
  extend(ms: number): void;
}

function normalizeScriptTimeout(timeoutMs: number | undefined): number {
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return Math.floor(timeoutMs);
  }

  return DEFAULT_SCRIPT_TIMEOUT_MS;
}

function createScriptRuntimeGuard(
  options: Pick<LegadoScriptOptions, 'signal' | 'timeoutMs'>,
): ScriptRuntimeGuard {
  const timeoutMs = normalizeScriptTimeout(options.timeoutMs);
  let deadline = hostDateNow() + timeoutMs;
  const checkCancel = () => {
    if (options.signal?.aborted) {
      throw new AppError('CANCELLED', '已停止测试');
    }
  };

  return {
    get deadline() {
      return deadline;
    },
    timeoutMs,
    check() {
      checkCancel();

      if (hostDateNow() >= deadline) {
        throw new ScriptTimeoutError(timeoutMs);
      }
    },
    checkCancel,
    extend(ms: number) {
      if (Number.isFinite(ms) && ms > 0) {
        deadline += ms;
      }
    },
  };
}

/** 宿主不能把挂起、取消、超时或请求头配置错误降级为普通网络失败。 */
function shouldRethrowScriptError(error: unknown): boolean {
  return (
    isScriptAbortError(error) ||
    error instanceof PendingArchive ||
    error instanceof PendingLoginCall ||
    error instanceof PendingHttpError ||
    error instanceof PendingBrowserError ||
    error instanceof PendingWebViewError ||
    error instanceof PendingVerificationError
  );
}

type CachedWebView = SourceWebViewResult & { error?: string };
type CachedBrowser = LegadoHttpResponse & { pageCookies?: { url: string; values: string[] } };
type CachedVerification = { value: string; error?: string };

/** Legado evalJS 注入 page：字符串数字转整数，其它值保持原样 */
function normalizeInjectedPage(value: unknown): unknown {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : value;
  }

  if (typeof value === 'string' && /^\s*[+-]?\d+\s*$/.test(value)) {
    return Number.parseInt(value, 10);
  }

  return value;
}

type ScriptConcurrencyAction = () => unknown;

/**
 * 解析 singleFlight/lock 参数。
 *
 * 同时兼容任务约定的 (name, timeoutMs, fn) 与 Legado 的 (name, fn, timeoutMs)；
 * 未传超时时按 Legado 默认 15 秒。
 */
function parseConcurrencyArgs(args: unknown[]): {
  timeoutMs: number;
  action?: ScriptConcurrencyAction;
} {
  const second = args[1];
  const third = args[2];

  if (typeof second === 'function') {
    return {
      timeoutMs: normalizeSourceLockTimeout(third === undefined ? undefined : third),
      action: second as ScriptConcurrencyAction,
    };
  }

  return {
    timeoutMs: normalizeSourceLockTimeout(second),
    action: typeof third === 'function' ? (third as ScriptConcurrencyAction) : undefined,
  };
}

const REQUEST_FAILURE_SSL_PATTERN =
  /ssl|handshake|certificate|x509|pkix|self[- ]signed|cert verify|证书|(?:^|[^a-z])tls(?:[^a-z]|$)/;
const REQUEST_FAILURE_DNS_PATTERN =
  /enotfound|eai_again|eai_nodata|eai_noname|enotdata|unknownhost|unknown host|nodename or servname|name or service not known|no such host|getaddrinfo|域名/;
const REQUEST_FAILURE_SOCKET_TIMEOUT_PATTERN =
  /sockettimeout|socket timeout|read timed out|readtimeout|connect timed out|connecttimeout|etimedout|esockettimedout|und_err_connect_timeout|und_err_headers_timeout|und_err_body_timeout/;
const REQUEST_FAILURE_TIMEOUT_PATTERN = /请求超时|超时|timeout|timed out|aborted|中断/;
const REQUEST_FAILURE_CONNECT_REFUSED_PATTERN =
  /econnrefused|connection refused|connectexception|failed to connect|unable to connect|连接被拒绝/;
const REQUEST_FAILURE_SOCKET_PATTERN =
  /econnreset|epipe|enetreset|enetunreach|ehostunreach|hostunreach|connection reset|broken pipe|socket closed|socketexception|und_err_socket|connection aborted|连接被重置|网络不可达/;

/**
 * 把网络失败映射为 Legado AnalyzeUrl 测试模式的错误码。
 *
 * 对齐 AnalyzeUrl.kt 的异常分类：-1 超过设定时间（含测试调用超时）、
 * -2 Socket 超时、-3 域名解析失败、-4 连接被拒绝、-5 Socket 错误（连接重置等）、
 * -6 SSL 证书或握手错误、-7 其它错误。
 */
function classifyRequestFailure(error: unknown): number {
  const texts: string[] = [];
  const seen = new WeakSet<object>();

  const collect = (value: unknown, depth: number): void => {
    if (depth > 5 || value === null || value === undefined) {
      return;
    }

    if (typeof value === 'string') {
      texts.push(value);
      return;
    }

    if (typeof value === 'object') {
      if (seen.has(value as object)) {
        return;
      }

      seen.add(value as object);
      const record = value as Record<string, unknown>;
      ['name', 'message', 'code', 'errno', 'cause', 'originalError'].forEach((field) => {
        collect(record[field], depth + 1);
      });
      return;
    }

    if (typeof value === 'number' || typeof value === 'boolean') {
      texts.push(String(value));
    }
  };

  collect(error, 0);

  const text = texts.join(' ').toLowerCase();

  if (!text) {
    return -7;
  }

  if (REQUEST_FAILURE_SSL_PATTERN.test(text)) {
    return -6;
  }

  if (REQUEST_FAILURE_DNS_PATTERN.test(text)) {
    return -3;
  }

  if (REQUEST_FAILURE_SOCKET_TIMEOUT_PATTERN.test(text)) {
    return -2;
  }

  if (REQUEST_FAILURE_TIMEOUT_PATTERN.test(text)) {
    return -1;
  }

  if (REQUEST_FAILURE_CONNECT_REFUSED_PATTERN.test(text)) {
    return -4;
  }

  if (REQUEST_FAILURE_SOCKET_PATTERN.test(text)) {
    return -5;
  }

  return -7;
}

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
 * ruleData.* 是规则求值上下文的临时变量（流程结束即清空），同样先于业务键淘汰。
 */
const CACHE_MEMORY_PREFIX = 'cacheMemory.';
const CACHE_ENTRY_PREFIX = 'cacheEntry.';
const LOCALS_TEMP_PREFIXES = ['cache.', CACHE_MEMORY_PREFIX, CACHE_ENTRY_PREFIX, 'ruleData.'];

function parseTimedCacheEntry(raw: unknown): { value: string; deadline: number } | null {
  if (typeof raw !== 'string' || !raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      isRecord(parsed) &&
      typeof parsed.v === 'string' &&
      typeof parsed.d === 'number' &&
      Number.isFinite(parsed.d)
    ) {
      return { value: parsed.v, deadline: parsed.d };
    }
  } catch {
    // 旧版 entry.* 也可能只是普通的内存键。
  }
  return null;
}

/** 在新会话副本建立容量统计前迁移，保留原插入顺序。旧键冲突时按实际存储格式判别。 */
function migrateScriptCache(locals: Record<string, unknown>): Record<string, unknown> {
  const keys = Object.keys(locals);
  if (!keys.some((key) => key.startsWith('cache.'))) return locals;

  const migrated: Record<string, unknown> = {};
  for (const key of keys) {
    let target = key;
    if (key.startsWith('cache.')) {
      target =
        key.startsWith('cache.entry.') && parseTimedCacheEntry(locals[key])
          ? CACHE_ENTRY_PREFIX + key.slice('cache.entry.'.length)
          : CACHE_MEMORY_PREFIX + key.slice('cache.'.length);
      if (Object.prototype.hasOwnProperty.call(locals, target)) continue;
    }
    migrated[target] = locals[key];
  }
  return migrated;
}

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

/** ruleData 变量层在会话 locals 里的键前缀：规则求值上下文的 @put / java.put 落点 */
export const RULE_DATA_KEY_PREFIX = 'ruleData.';

/** 章节 / 书籍大变量的字符阈值，与 Legado RuleDataInterface.putVariable 的 10000 字符一致 */
const VARIABLE_BIG_TEXT_LIMIT = 10000;

/**
 * 变量层级上下文（缺口 65）。
 *
 * 对齐 Legado AnalyzeRule.put / get 的四层优先级：
 * - chapter：当前章节的 variableMap / bigVariableMap；
 * - book：书籍分桶变量（state.locals 的 book.<bucket>.<key>）；
 * - ruleData：规则求值上下文的临时变量（state.locals 的 ruleData.<key>）；
 * - source：书源会话变量（state.locals 的裸键，source.put / source.get 只读写这一层）。
 *
 * 读取按 chapter → book → ruleData → source 逐层回落，空串视为未命中继续下一层；
 * 写入落在第一个存在的层（只看层是否存在，不看键是否有值，对齐 Legado 的 `?:` 链）。
 */
export interface RuleVariableLayers {
  /** 章节上下文：读写 chapter.variableMap / chapter.bigVariableMap */
  chapter?: unknown;
  /** 书籍上下文：book.bookUrl 决定分桶，book.variableMap 作为宿主快照兜底 */
  book?: unknown;
  /**
   * 是否启用会话 ruleData 层，默认启用。
   * 规则求值（@put / @get 与规则脚本里的 java.put / java.get）启用；
   * 直接执行的来源脚本（登录等）关闭，写入回到来源层，对齐 Legado BaseSource.evalJs 的 java === source。
   */
  ruleData?: boolean;
}

/** 变量层级中的一层：读取返回候选值（空串由层级链判为未命中），写入 null 表示删除该键 */
interface VariableLayer {
  read(key: string): unknown;
  write(key: string, value: unknown): void;
}

/** 变量层级链：读取按层回落，写入与删除落在第一个存在的层 */
interface VariableChain {
  read(key: string): unknown;
  write(key: string, value: unknown): void;
  delete(key: string): void;
}

/** 层级读取时把候选值折算成文本；null / undefined / 空串都算未命中 */
function variableLayerText(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  const text = localValueText(value);
  return text ? text : null;
}

/** 写入章节 / 书籍变量层的文本：字符串原样，其余按会话变量口径折算（对象转 JSON） */
function variableLayerValueText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  return localValueText(value) ?? '';
}

function createVariableChain(
  layers: {
    chapter: VariableLayer | null;
    book: VariableLayer | null;
    ruleData: VariableLayer | null;
    source: VariableLayer;
  },
  preferredWriteLayer?: VariableLayer | null,
): VariableChain {
  const readOrder = [layers.chapter, layers.book, layers.ruleData, layers.source].filter(
    (layer): layer is VariableLayer => layer !== null,
  );

  const writeLayer = preferredWriteLayer ?? readOrder[0];

  return {
    read(key) {
      for (const layer of readOrder) {
        const value = layer.read(key);

        if (variableLayerText(value) !== null) {
          return value;
        }
      }

      return undefined;
    },
    write(key, value) {
      writeLayer?.write(key, value);
    },
    delete(key) {
      writeLayer?.write(key, null);
    },
  };
}

/** 来源层：会话 locals 裸键，兼容旧版 source.put.<key> 前缀读取 */
function createSourceVariableLayer(
  state: LegadoSessionState,
  options: Pick<LegadoScriptOptions, 'onWarning'>,
): VariableLayer {
  return {
    read(key) {
      if (Object.prototype.hasOwnProperty.call(state.locals, key)) {
        return state.locals[key];
      }

      return readLegacySourcePut(state, key);
    },
    write(key, value) {
      writeLocal(state, options, key, value);
    },
  };
}

/** ruleData 层：规则求值上下文的临时变量，键为 state.locals 的 ruleData.<key> */
function createRuleDataVariableLayer(
  state: LegadoSessionState,
  options: Pick<LegadoScriptOptions, 'onWarning'>,
): VariableLayer {
  return {
    read(key) {
      const storageKey = `${RULE_DATA_KEY_PREFIX}${key}`;
      return Object.prototype.hasOwnProperty.call(state.locals, storageKey)
        ? state.locals[storageKey]
        : undefined;
    },
    write(key, value) {
      writeLocal(state, options, `${RULE_DATA_KEY_PREFIX}${key}`, value);
    },
  };
}

/** 取消规则求值临时变量（ruleData.*）：会话流程结束、落盘前调用，避免临时变量长期占用 locals 配额 */
export function clearRuleDataVariables(state: LegadoSessionState): void {
  Object.keys(state.locals).forEach((key) => {
    if (key.startsWith(RULE_DATA_KEY_PREFIX)) {
      deleteLocal(state, key);
    }
  });
}

/** 取章节 / 书籍对象上的变量表；缺失时挂一张新表（冻对象挂不上时退化为本次执行内的局部表） */
function ensureVariableMapRecord(
  record: Record<string, unknown>,
  field: 'variableMap' | 'bigVariableMap',
): Record<string, unknown> {
  const current = record[field];

  if (isRecord(current)) {
    return current;
  }

  const created: Record<string, unknown> = {};

  try {
    record[field] = created;
  } catch {
    // 冻结的上下文对象无法挂载共享变量表，本次执行仍可用这张局部表
  }

  return created;
}

/** 章节层：chapter.variableMap（<10000 字符）与 chapter.bigVariableMap（超长） */
function createChapterVariableLayer(chapter: unknown): VariableLayer | null {
  if (!isRecord(chapter)) {
    return null;
  }

  const variables = ensureVariableMapRecord(chapter, 'variableMap');
  const bigVariables = ensureVariableMapRecord(chapter, 'bigVariableMap');

  const syncVariableText = (): void => {
    try {
      chapter.variable = JSON.stringify(variables);
    } catch {
      // 冻结的章节上下文无法同步 variable 文本，变量表本身仍可读写
    }
  };

  return {
    read(key) {
      if (Object.prototype.hasOwnProperty.call(variables, key)) {
        return variables[key];
      }

      return Object.prototype.hasOwnProperty.call(bigVariables, key)
        ? bigVariables[key]
        : undefined;
    },
    write(key, value) {
      if (value === null || value === undefined) {
        delete variables[key];
        delete bigVariables[key];
        syncVariableText();
        return;
      }

      const text = variableLayerValueText(value);

      if (text.length < VARIABLE_BIG_TEXT_LIMIT) {
        delete bigVariables[key];
        variables[key] = text;
      } else {
        delete variables[key];
        bigVariables[key] = text;
      }

      syncVariableText();
    },
  };
}

/** 书籍层：state.locals 的 book.<bucket>.<key>，book.variableMap 作为宿主快照兜底 */
function createBookVariableLayer(
  state: LegadoSessionState,
  options: Pick<LegadoScriptOptions, 'onWarning'>,
  book: unknown,
): VariableLayer | null {
  if (!isRecord(book)) {
    return null;
  }

  const bookUrl = typeof book.bookUrl === 'string' ? book.bookUrl.trim() : '';
  const bucket = bookVariableBucket(bookUrl);
  const prefix = bookVariablePrefix(bookUrl);
  const snapshot = isRecord(book.variableMap) ? book.variableMap : null;

  return {
    read(key) {
      const storageKey = `${prefix}${key}`;

      if (Object.prototype.hasOwnProperty.call(state.locals, storageKey)) {
        return state.locals[storageKey];
      }

      if (snapshot && Object.prototype.hasOwnProperty.call(snapshot, key)) {
        return snapshot[key];
      }

      // 搜索、发现等没有书籍地址的场景写入共享桶，详情 / 目录 / 正文要能读到
      if (bucket !== 'shared') {
        const sharedKey = `book.shared.${key}`;

        if (Object.prototype.hasOwnProperty.call(state.locals, sharedKey)) {
          return state.locals[sharedKey];
        }
      }

      // 兼容升级前未分桶的 book.<key>：只读不迁移，迁移由脚本内 book.getVariable 负责
      const legacyKey = `book.${key}`;

      if (Object.prototype.hasOwnProperty.call(state.locals, legacyKey)) {
        return state.locals[legacyKey];
      }

      const big = readBookBigVariable(bucket, key);
      return big === null ? undefined : big;
    },
    write(key, value) {
      const storageKey = `${prefix}${key}`;

      if (value === null || value === undefined) {
        if (snapshot) {
          delete snapshot[key];
        }

        deleteLocal(state, storageKey);
        writeBookBigVariable(bucket, key, null);
        return;
      }

      const text = variableLayerValueText(value);

      if (text.length < VARIABLE_BIG_TEXT_LIMIT && text.length <= LOCALS_VALUE_MAX_CHARS) {
        if (snapshot) {
          snapshot[key] = text;
        }

        writeLocal(state, options, storageKey, text);
        writeBookBigVariable(bucket, key, null);
        return;
      }

      // 超过 locals 单值上限的变量改存大变量文件，避免旧值残留
      if (snapshot) {
        delete snapshot[key];
      }

      deleteLocal(state, storageKey);

      if (writeBookBigVariable(bucket, key, text)) {
        return;
      }

      if (snapshot) {
        snapshot[key] = text;
      }

      options.onWarning?.(
        `book 变量 ${key} 写入文件失败或超过单值上限，本次仅在内存可用，后续执行会丢失`,
      );
    },
  };
}

/** 按层级上下文构造规则变量链（chapter → book → ruleData → source） */
function createRuleVariableChain(
  state: LegadoSessionState,
  options: Pick<LegadoScriptOptions, 'onWarning'>,
  layers: RuleVariableLayers = {},
): VariableChain {
  return createVariableChain({
    chapter: createChapterVariableLayer(layers.chapter),
    book: createBookVariableLayer(state, options, layers.book),
    ruleData: layers.ruleData === false ? null : createRuleDataVariableLayer(state, options),
    source: createSourceVariableLayer(state, options),
  });
}

/**
 * 用变量链构造规则变量表视图：读取按层级回落（空串视为未命中），写入落在第一个存在的层。
 * state.locals 本身仍是原始对象，写入统一经 writeLocal 受键数 / 单值 / 总量上限与淘汰记录保护。
 */
function createVariableViewProxy(
  state: LegadoSessionState,
  chain: VariableChain,
): Record<string, unknown> {
  return new Proxy(state.locals, {
    get(target, property) {
      if (typeof property !== 'string' || property === '__proto__') {
        return Reflect.get(target, property);
      }

      const value = chain.read(property);
      return value === undefined ? Reflect.get(target, property) : value;
    },
    has(target, property) {
      if (typeof property !== 'string') {
        return Reflect.has(target, property);
      }

      return chain.read(property) !== undefined || Reflect.has(target, property);
    },
    getOwnPropertyDescriptor(target, property) {
      if (typeof property === 'string') {
        const value = chain.read(property);

        if (value !== undefined) {
          return { value, writable: true, enumerable: true, configurable: true };
        }
      }

      return Reflect.getOwnPropertyDescriptor(target, property);
    },
    set(target, property, value) {
      if (typeof property === 'string') {
        if (property !== '__proto__') {
          chain.write(property, value);
        }

        return true;
      }

      return Reflect.set(target, property, value);
    },
    deleteProperty(target, property) {
      if (typeof property === 'string') {
        chain.delete(property);
        return true;
      }

      return Reflect.deleteProperty(target, property);
    },
  });
}

/**
 * 规则变量表视图（@put / @get 与规则脚本的 java.put / java.get 共用）。
 *
 * 按 chapter → book → ruleData → source 的层级解析，读取时空串视为未命中继续下一层；
 * 不传 layers 时只有 ruleData 与 source 两层（规则引擎的 @put / @get 走这一路径）。
 */
export function createRuleVariableView(
  state: LegadoSessionState,
  options: Pick<LegadoScriptOptions, 'onWarning'> = {},
  layers: RuleVariableLayers = {},
): Record<string, unknown> {
  return createVariableViewProxy(state, createRuleVariableChain(state, options, layers));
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
  /** 读取超时（毫秒）：java.get / head / post 的 timeout 参数 */
  timeoutMs?: number;
  /**
   * 整体调用超时（毫秒）：java.ajax / ajaxTestAll 的超时参数，以及 java.connect 的第三参。
   * 只设置它时读取超时保持书源 / 全局配置的缺省值（或 URL 选项 timeout）。
   */
  callTimeoutMs?: number;
  responseType?: string;
  maxBytes?: number;
  /** 跳过书源限速（ajaxAll / ajaxTestAll 的 skipRateLimit 参数） */
  skipRateLimit?: boolean;
  /** 调用方默认的 followRedirects；URL 选项显式声明时以 URL 选项为准 */
  followRedirects?: boolean;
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

// 登录检查可以返回原响应或另一次请求的响应。只关联宿主取得的元数据，
// 不调用书源可改写的 headers 方法，也不把 CookieJar 内容挂到脚本对象上。
type ResponseMetadata = Pick<LegadoHttpResponse, 'headers' | 'headerEntries' | 'setCookie'>;
const responseMetadata = new WeakMap<object, ResponseMetadata>();

export function readResponseMetadata(response: object): ResponseMetadata | undefined {
  return responseMetadata.get(response);
}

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
  const { headers, headerEntries, setCookie } = response;
  const callTime = response.callTimeMs ?? 0;

  const base = createLegadoStrResponse({
    url: urlText,
    body: text,
    code: status,
    message: messageOverride ?? statusMessageOf(status),
    headers,
    headerEntries,
    callTime,
  });
  const result = base as unknown as Record<string, unknown>;
  responseMetadata.set(result, { headers, headerEntries, setCookie });
  result.bodyBytes = () => Array.from(utf8Encode(text));
  // raw() 返回响应自身：补上 request.url()，与 StrResponse.raw().request 的读法一致
  result.request = { url: () => urlText };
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

function createUuidString(random: () => number = hostMathRandom): string {
  const hex = '0123456789abcdef';
  let value = '';

  for (let index = 0; index < 36; index += 1) {
    if (index === 8 || index === 13 || index === 18 || index === 23) {
      value += '-';
    } else if (index === 14) {
      value += '4';
    } else if (index === 19) {
      value += hex[((random() * 4) | 0) + 8];
    } else {
      value += hex[(random() * 16) | 0];
    }
  }

  return value;
}

/**
 * 单次 run 内脚本可见随机与时间窗口的确定性上下文（缺口 62）。
 *
 * 调用序号按随机来源分别计数，每轮重放从 1 重新开始；结果按「来源#序号」缓存在
 * run 级，保证同一调用点在后续重放轮次拿到同一结果，随机/时间派生的签名能收敛。
 */
interface DeterministicScriptContext {
  /** run 起点冻结的时间（毫秒） */
  readonly frozenTime: number;
  /** 每轮重放开始时重置调用序号；已缓存的结果跨重放轮次复用 */
  beginRound(): void;
  /** 0..1 随机数，按来源名与调用序号跨轮复用 */
  nextUnit(source: string): number;
  /** UUID 文本，按来源名与调用序号跨轮复用 */
  nextUuid(source: string): string;
  /** CryptoJS WordArray.random 的 32 位随机字，按调用序号跨轮复用 */
  nextRandomWord(): number;
  /** 用确定性随机字节填充 TypedArray（crypto.getRandomValues） */
  fillRandomValues(target: ArrayBufferView): void;
}

const MATH_RANDOM_SOURCE = 'Math.random';
const JAVA_RANDOM_UUID_SOURCE = 'java.randomUUID';
const CRYPTO_GET_RANDOM_VALUES_SOURCE = 'crypto.getRandomValues';
const CRYPTO_RANDOM_UUID_SOURCE = 'crypto.randomUUID';
const CRYPTO_JS_RANDOM_WORD_SOURCE = 'cryptoJs.WordArray.random';

function fillHostRandomBytes(bytes: Uint8Array): void {
  if (hostCryptoGetRandomValues) {
    try {
      hostCryptoGetRandomValues(bytes);
      return;
    } catch {
      // 宿主随机源不可用时退回宿主 Math.random
    }
  }

  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = (hostMathRandom() * 256) | 0;
  }
}

function createDeterministicScriptContext(frozenTime: number): DeterministicScriptContext {
  /** 每轮重置的「来源名 → 调用序号」计数表 */
  const ordinals = new Map<string, number>();
  const unitCache = new Map<string, number>();
  const uuidCache = new Map<string, string>();
  const wordCache = new Map<string, number>();
  const bytesCache = new Map<string, Uint8Array>();

  const nextOrdinal = (source: string): number => {
    const ordinal = (ordinals.get(source) ?? 0) + 1;

    ordinals.set(source, ordinal);
    return ordinal;
  };

  const readCached = <T>(cache: Map<string, T>, key: string, create: () => T): T => {
    const cached = cache.get(key);

    if (cached !== undefined) {
      return cached;
    }

    const value = create();

    cache.set(key, value);
    return value;
  };

  return {
    frozenTime,
    beginRound() {
      ordinals.clear();
    },
    nextUnit(source) {
      const ordinal = nextOrdinal(source);

      return readCached(unitCache, `${source}#${ordinal}`, hostMathRandom);
    },
    nextUuid(source) {
      const ordinal = nextOrdinal(source);

      return readCached(uuidCache, `${source}#${ordinal}`, () => createUuidString(hostMathRandom));
    },
    nextRandomWord() {
      const ordinal = nextOrdinal(CRYPTO_JS_RANDOM_WORD_SOURCE);

      return readCached(
        wordCache,
        `${CRYPTO_JS_RANDOM_WORD_SOURCE}#${ordinal}`,
        () => (hostMathRandom() * 0x100000000) >>> 0,
      );
    },
    fillRandomValues(target) {
      if (!ArrayBuffer.isView(target) || target instanceof DataView) {
        throw new TypeError('crypto.getRandomValues 需要 TypedArray 参数');
      }

      const view = target as { buffer: ArrayBuffer; byteOffset: number; byteLength: number };
      const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      const ordinal = nextOrdinal(CRYPTO_GET_RANDOM_VALUES_SOURCE);
      const key = `${CRYPTO_GET_RANDOM_VALUES_SOURCE}#${ordinal}`;
      let cached = bytesCache.get(key);

      if (!cached || cached.length < bytes.length) {
        const seed = new Uint8Array(bytes.length);

        if (cached) {
          seed.set(cached);
        }

        fillHostRandomBytes(seed.subarray(cached ? cached.length : 0));
        cached = seed;
        bytesCache.set(key, seed);
      }

      bytes.set(cached.subarray(0, bytes.length));
    },
  };
}

/**
 * 构造冻结时间的 Date 代理：无参 new Date() 与 Date.now() 固定为 run 起点，
 * 带参构造与 Date.parse/Date.UTC 等静态方法继续委托原生 Date。
 */
function createFrozenDate(RealDate: DateConstructor, frozenTime: number): DateConstructor {
  let frozenDate: DateConstructor;

  frozenDate = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      return Reflect.construct(
        target,
        args.length === 0 ? [frozenTime] : args,
        newTarget === frozenDate ? target : newTarget,
      );
    },
    apply(target) {
      return (Reflect.construct(target, [frozenTime]) as Date).toString();
    },
    get(target, property, receiver) {
      if (property === 'now') {
        return () => frozenTime;
      }

      return Reflect.get(target, property, receiver);
    },
  }) as DateConstructor;

  return frozenDate;
}

/** 脚本可见的确定性 crypto：getRandomValues 与 randomUUID 走调用序号缓存 */
function createDeterministicCrypto(
  deterministic: DeterministicScriptContext,
): Record<string, unknown> {
  const cryptoObject: Record<string, unknown> = {};

  Object.defineProperty(cryptoObject, 'getRandomValues', {
    value: (target: ArrayBufferView) => {
      deterministic.fillRandomValues(target);
      return target;
    },
    writable: true,
    configurable: true,
    enumerable: true,
  });
  Object.defineProperty(cryptoObject, 'randomUUID', {
    value: () => deterministic.nextUuid(CRYPTO_RANDOM_UUID_SOURCE),
    writable: true,
    configurable: true,
    enumerable: true,
  });

  return cryptoObject;
}

/**
 * 在脚本执行窗口内安装确定性全局：Date 冻结、Math.random / crypto 确定、CryptoJS
 * 随机字来源走上下文。返回的恢复函数在 finally 中调用，恢复宿主原始定义。
 */
function installDeterministicGlobals(deterministic: DeterministicScriptContext): () => void {
  const globals = globalThis as unknown as Record<string, unknown>;
  const undo: (() => void)[] = [];

  const restoreProperty = (
    target: object,
    key: string,
    descriptor: PropertyDescriptor | undefined,
  ): void => {
    try {
      if (descriptor) {
        Object.defineProperty(target, key, descriptor);
      } else {
        Reflect.deleteProperty(target, key);
      }
    } catch {
      // 恢复失败时保持原状
    }
  };

  // 1) 冻结脚本可见时间：无参 new Date() 与 Date.now() 固定为 run 起点
  const dateDescriptor = Object.getOwnPropertyDescriptor(globals, 'Date');
  const RealDate = globals.Date;

  if (typeof RealDate === 'function') {
    try {
      Object.defineProperty(globals, 'Date', {
        value: createFrozenDate(RealDate as DateConstructor, deterministic.frozenTime),
        writable: true,
        configurable: true,
        enumerable: dateDescriptor?.enumerable ?? false,
      });
      undo.push(() => restoreProperty(globals, 'Date', dateDescriptor));
    } catch {
      // 宿主 Date 不可替换时保持真实时钟
    }
  }

  // 2) Math.random 按调用序号确定：用继承自宿主 Math 的代理对象替换 globalThis.Math，
  //    不改写宿主 Math 对象本身，避免被内建对象快照当作本轮脚本改动记入作用域。
  const mathDescriptor = Object.getOwnPropertyDescriptor(globals, 'Math');
  const mathTarget = globals.Math as Record<string, unknown> | undefined;

  if (mathTarget) {
    try {
      const deterministicMath = Object.create(mathTarget) as Record<string, unknown>;

      Object.defineProperty(deterministicMath, 'random', {
        value: () => deterministic.nextUnit(MATH_RANDOM_SOURCE),
        writable: true,
        configurable: true,
        enumerable: false,
      });
      Object.defineProperty(globals, 'Math', {
        value: deterministicMath,
        writable: true,
        configurable: true,
        enumerable: mathDescriptor?.enumerable ?? false,
      });
      undo.push(() => restoreProperty(globals, 'Math', mathDescriptor));
    } catch {
      // 宿主 Math 不可替换时保持真实随机
    }
  }

  // 3) crypto.getRandomValues 确定，同时保持脚本可自由读写 crypto 变量
  const cryptoDescriptor = Object.getOwnPropertyDescriptor(globals, 'crypto');

  try {
    Object.defineProperty(globals, 'crypto', {
      value: createDeterministicCrypto(deterministic),
      writable: true,
      configurable: true,
      enumerable: cryptoDescriptor?.enumerable ?? false,
    });
    undo.push(() => restoreProperty(globals, 'crypto', cryptoDescriptor));
  } catch {
    // 宿主 crypto 不可替换时保持原样
  }

  // 4) CryptoJS WordArray.random 的底层随机字走确定性上下文
  setCryptoJsRandomWordSource(() => deterministic.nextRandomWord());
  undo.push(() => setCryptoJsRandomWordSource(null));

  return () => {
    for (let index = undo.length - 1; index >= 0; index -= 1) {
      undo[index]?.();
    }
  };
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

/** 书籍级变量在会话 locals 中的分桶名：bookUrl 为空的场景回落到共享桶 */
function bookVariableBucket(bookUrl: string): string {
  const trimmed = bookUrl.trim();
  return trimmed ? `b${md5Hex(trimmed).slice(0, 16)}` : 'shared';
}

/** 书籍级变量在会话 locals 中的分桶前缀，与脚本内 book.variableMap 的分桶规则一致 */
export function bookVariablePrefix(bookUrl: string): string {
  return `book.${bookVariableBucket(bookUrl)}.`;
}

/**
 * 用新变量表整体替换某本书的会话分桶变量（clear + putAll）。
 * 只清理该书的桶，其他书籍与共享桶保持不变；写入沿用会话 locals 的体积保护。
 */
export function replaceBookVariables(
  state: LegadoSessionState,
  bookUrl: string,
  variables: Record<string, string>,
  options: Pick<LegadoScriptOptions, 'onWarning'> = {},
): void {
  const prefix = bookVariablePrefix(bookUrl);
  const bucket = bookVariableBucket(bookUrl);

  // clear + putAll：先清空分桶内的大变量文件与会话 locals 键，避免旧值被 getVariable 读回
  clearBookBigVariables(bucket);

  Object.keys(state.locals).forEach((key) => {
    if (key.startsWith(prefix)) {
      deleteLocal(state, key);
    }
  });

  Object.entries(variables).forEach(([name, value]) => {
    if (!name) {
      return;
    }

    const text = String(value ?? '');

    if (text.length < VARIABLE_BIG_TEXT_LIMIT) {
      if (text.length <= LOCALS_VALUE_MAX_CHARS) {
        writeLocal(state, options, `${prefix}${name}`, text);
        return;
      }

      if (!writeBookBigVariable(bucket, name, text)) {
        options.onWarning?.(
          `book 变量 ${name} 写入文件失败或超过单值上限 ${Math.round(BOOK_BIG_VARIABLE_MAX_BYTES / (1024 * 1024))}MB，本次写入被丢弃`,
        );
      }

      return;
    }

    if (!writeBookBigVariable(bucket, name, text)) {
      options.onWarning?.(
        `book 变量 ${name} 写入文件失败或超过单值上限 ${Math.round(BOOK_BIG_VARIABLE_MAX_BYTES / (1024 * 1024))}MB，本次写入被丢弃`,
      );
    }
  });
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

/**
 * 兼容 Legado/Rhino 的宽松箭头解构写法：list.map([a, b] => ...)。
 *
 * 标准 JavaScript 必须写成 list.map(([a, b]) => ...)。只改写明确列出的数组迭代回调，
 * 且只在代码片段中替换：字符串、模板文本与注释里的相同文本保持原样。
 */
export function normalizeLegacyArrowDestructuring(source: string): string {
  const text = String(source ?? '');
  const pattern =
    /(\.\s*(?:map|forEach|filter|some|every|find|findIndex|reduce|flatMap)\s*\(\s*)\[([A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*)\]\s*=>/g;
  let output = '';
  let code = '';
  let index = 0;
  let state: 'code' | 'single' | 'double' | 'template' | 'lineComment' | 'blockComment' = 'code';
  let depth = 0;
  const templateDepths: number[] = [];

  const flushCode = () => {
    if (!code) {
      return;
    }

    output += code.replace(pattern, '$1([$2]) =>');
    code = '';
  };

  while (index < text.length) {
    const char = text[index] ?? '';
    const next = text[index + 1] ?? '';

    if (state === 'code') {
      if (char === "'") {
        flushCode();
        state = 'single';
        output += char;
        index += 1;
        continue;
      }

      if (char === '"') {
        flushCode();
        state = 'double';
        output += char;
        index += 1;
        continue;
      }

      if (char === '`') {
        flushCode();
        state = 'template';
        output += char;
        index += 1;
        continue;
      }

      if (char === '/' && next === '/') {
        flushCode();
        state = 'lineComment';
        output += '//';
        index += 2;
        continue;
      }

      if (char === '/' && next === '*') {
        flushCode();
        state = 'blockComment';
        output += '/*';
        index += 2;
        continue;
      }

      if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        if (depth === 0 && templateDepths.length > 0) {
          depth = templateDepths.pop() ?? 0;
          flushCode();
          state = 'template';
          output += char;
          index += 1;
          continue;
        }

        depth = Math.max(0, depth - 1);
      }

      code += char;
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
      output += text[index] ?? '';
      index += 1;
      continue;
    }

    if (state === 'single' && char === "'") {
      state = 'code';
    } else if (state === 'double' && char === '"') {
      state = 'code';
    } else if (state === 'template') {
      if (char === '`') {
        state = 'code';
      } else if (char === '$' && next === '{') {
        output += '{';
        index += 1;
        templateDepths.push(depth);
        depth = 0;
        state = 'code';
      }
    }
  }

  flushCode();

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

  // 旧式箭头解构必须先于顶层声明提升处理，避免提升逻辑把改写后的参数当成声明
  const normalized = normalizeLegacyArrowDestructuring(source);
  const output = addLoopChecks(hoistTopLevelDeclarations(normalized));

  if (hoistCache.size >= HOIST_CACHE_LIMIT) {
    const oldest = hoistCache.keys().next();

    if (!oldest.done) {
      hoistCache.delete(oldest.value);
    }
  }

  hoistCache.set(source, output);

  return output;
}

function isSyntaxErrorLike(error: unknown): boolean {
  if (error instanceof SyntaxError) {
    return true;
  }

  return (
    !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'SyntaxError'
  );
}

/** 只做语法编译探测：new Function 构造过程不执行函数体 */
function probeScriptCompile(body: string): unknown | null {
  if (!hostFunctionCtor) {
    return null;
  }

  try {
    new hostFunctionCtor(body);
    return null;
  } catch (error) {
    if (isSyntaxErrorLike(error)) {
      return error;
    }

    throw error;
  }
}

/**
 * 按参考实现顺序执行脚本文本，包装回退只在编译期语法错误时发生。
 *
 * 1. `{ ...code }`：保留最后一条语句的完成值，支持箭头函数与块内声明；
 * 2. `(function(){ ...code })()`：兼容脚本顶层 return；
 * 3. `(function(){ return ( ...code ); })()`：把单表达式/对象字面量作为返回值。
 *
 * 先编译探测再真正求值：运行期异常（包括 JSON.parse 抛出的 SyntaxError）必须原样抛出，
 * 不能被下一次包装掩盖。探测只构造函数，不执行脚本。
 */
function runScriptSource(source: string, guard: ScriptRuntimeGuard): unknown {
  guard.check();

  if (!hostEval) {
    throw new AppError('RULE_UNSUPPORTED', '当前运行环境不支持动态执行书源脚本');
  }

  const code = hoisted(source);
  const forms = [
    { code: `{\n${code}\n}`, probeBody: code, first: true },
    {
      code: `(function(){\n${code}\n})()`,
      probeBody: code,
      first: false,
    },
    {
      code: `(function(){ return (\n${code}\n); })()`,
      probeBody: `return (\n${code}\n);`,
      first: false,
    },
  ];
  const compileErrors: unknown[] = [];

  if (hostFunctionCtor) {
    for (const form of forms) {
      const probeError = probeScriptCompile(form.probeBody);

      if (probeError) {
        compileErrors.push(probeError);
        continue;
      }

      try {
        return hostEvalSource(form.code);
      } catch (error) {
        // 第一种包装按脚本语法编译，顶层 return 属于编译期语法错；
        // 退到函数体包装即可保留现有顶层 return 兼容。
        if (form.first && isTopLevelReturnError(error)) {
          compileErrors.push(error);
          continue;
        }

        // 编译通过后进入真实运行期：任何异常（包括运行期 SyntaxError）原样抛出
        throw error;
      }
    }

    const lastError = compileErrors[compileErrors.length - 1];

    if (lastError !== undefined) {
      throw lastError;
    }

    throw new SyntaxError('规则脚本无法编译');
  }

  // 极少数环境没有 Function 构造器：直接按包装顺序尝试，仅顶层 return 时降级
  let lastError: unknown = null;

  for (const form of forms) {
    try {
      return hostEvalSource(form.code);
    } catch (error) {
      if (form.first && isTopLevelReturnError(error)) {
        lastError = error;
        continue;
      }

      throw error;
    }
  }

  throw lastError ?? new SyntaxError('规则脚本无法编译');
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
    // 整串读取按上限裁剪（兼容升级前已超长的持久化 Cookie），单键读取不受影响
    return limitCookieValue(cookie);
  }

  const found = cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${key}=`));

  return found ? found.slice(key.length + 1) : '';
}

function writeCookie(
  state: LegadoSessionState,
  tag: string,
  value: string,
  mode: 'overwrite' | 'merge',
): void {
  const host = normalizeCookieTarget(tag);

  if (!host) {
    return;
  }

  // setCookie 只规范化新串；replaceCookie 和服务端逐条下发的 Cookie 才带入旧值。
  const base = mode === 'merge' ? (state.cookies[host] ?? '') : '';
  const next = limitCookieValue(mergeCookieValues(base, value));

  if (next) {
    state.cookies[host] = next;
  } else {
    delete state.cookies[host];
  }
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

          if (!Number.isNaN(time) && time <= hostDateNow()) {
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

/**
 * 单个域名 Cookie 串的长度上限（字符数，缺口 107）。
 *
 * 参考 CookieStore.getCookie 在拼接结果超过 4096 时丢弃字段；参考按随机键删除，
 * 这里改为确定性：按写入顺序淘汰最早写入的 Cookie，直到不超过上限。
 */
export const COOKIE_VALUE_MAX_LENGTH = 4096;

/** Cookie 串超过上限时按写入顺序淘汰最早的字段；单条本身就超限时同样淘汰 */
export function limitCookieValue(value: string): string {
  if (value.length <= COOKIE_VALUE_MAX_LENGTH) {
    return value;
  }

  const parts = value
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  while (parts.length > 0 && parts.join('; ').length > COOKIE_VALUE_MAX_LENGTH) {
    parts.shift();
  }

  return parts.join('; ');
}

/**
 * Cookie 串转键值表（对齐 Legado CookieStore.cookieToMap）。
 *
 * 按分号拆段、只认第一个等号分隔的键值，键值两端去空白；没有等号、键为空或值为空的段丢弃。
 * 与参考一致不识别响应属性：path / expires 等与普通字段一样保留为条目。
 */
export function cookieToMap(cookie: unknown): Record<string, string> {
  const map: Record<string, string> = {};
  const text = cookie === null || cookie === undefined ? '' : String(cookie);

  if (!text.trim()) {
    return map;
  }

  text.split(';').forEach((rawPair) => {
    const pair = rawPair.trim();
    const index = pair.indexOf('=');

    if (index <= 0) {
      return;
    }

    const key = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();

    if (!key || !value) {
      return;
    }

    map[key] = value;
  });

  return map;
}

/** 键值表拼回 Cookie 串（对齐 Legado CookieStore.mapToCookie）：空表或非对象返回 null */
export function mapToCookie(map: unknown): string | null {
  if (!isRecord(map)) {
    return null;
  }

  const pairs: string[] = [];

  Object.keys(map).forEach((key) => {
    const value = map[key];
    // 对齐 Kotlin 字符串模板：Java 侧的 null 值拼出来是字面量 null
    pairs.push(`${key}=${value === undefined ? 'null' : String(value)}`);
  });

  return pairs.length === 0 ? null : pairs.join('; ');
}

/**
 * Cookie 的合并写入（对齐 Legado CookieStore.replaceCookie：setCookie(url, mergeCookie(url, cookie))）。
 *
 * url 或 cookie 为空时什么都不写并返回空串；否则与该域名已有的 Cookie 合并：已有字段保留，
 * 同名字段以本次传入的值为准，其它字段追加。返回写入后的完整 Cookie 串。
 */
export function replaceCookieValue(state: LegadoSessionState, tag: string, value: string): string {
  if (!tag.trim() || !value.trim()) {
    return '';
  }

  writeCookie(state, tag, value, 'merge');
  return readCookie(state, tag);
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

  return limitCookieValue(mergeCookieValues(...texts));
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

/** 网页回传的 document.cookie 每一项都是独立的 name=value。 */
export function toSetCookieList(cookie: string | undefined): string[] {
  return (cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.includes('='));
}

/**
 * 保存响应下发的 Set-Cookie。
 *
 * 对齐 Legado 的 CookieJar：登录、换线等响应里的 Cookie 会被保存，后续请求
 * 自动带上。书源脚本只写了 qttoken，服务端下发的其它字段（尤其是设备标识）
 * 必须靠这里保存，否则下一次请求会被当成另一台设备。
 *
 * 会话 Cookie（没有 Expires / Max-Age）参考实现只放内存、应用重启后失效；这里有
 * 意保持现状同样写入 state.cookies 并随书源会话持久化：避免重启后登录态丢失，
 * 且 WebView 回传的 Cookie 没有过期属性，无法区分（缺口 107 记录的偏离）。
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

        if (!Number.isNaN(time) && time <= hostDateNow()) {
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

    writeCookie(jar, domain, `${name}=${value}`, 'merge');
  });
}

/** 读取书源登录脚本保存的登录 header，宽松解析并清洗头名；无值或解析失败时返回空对象 */
export function readLoginHeaderMap(
  state: LegadoSessionState,
  sourceUrl: string,
): Record<string, string> {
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
  context: Pick<ExecutionContext, 'state' | 'input' | 'options'>,
  overrides: RequestOverrides = {},
  resolveUrlScript?: (code: string, currentUrl: string) => string | null,
  extraOptions?: Record<string, unknown>,
): LegadoHttpRequest {
  const { state, input } = context;
  const { url: optionUrl, options: urlOptions } = splitUrlOptions(raw, {
    onWarning: context.options.onWarning,
  });
  const options = extraOptions ? { ...urlOptions, ...extraOptions } : urlOptions;
  const optionMethod = readOptionMethod(options);
  const method: LegadoHttpRequest['method'] = overrides.method ?? optionMethod ?? 'GET';
  const optionCharset = readOptionCharset(options);
  const charset = optionCharset ?? undefined;
  const optionHeaders = readOptionHeaders(options, context.options.onWarning);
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
    } catch (error) {
      if (shouldRethrowScriptError(error)) {
        throw error;
      }
      // 其他 js 选项执行失败时保留原地址，与 Legado 一致
    }
  }

  // URL 脚本可能改写站点。只在初始地址和实际目标都同站时继承登录头和登录代理。
  const loginBaseUrl = input.values.baseUrl?.trim() || input.sourceUrl;
  const loginHeaders =
    isLoginHeaderSite(input.sourceUrl, optionUrl, loginBaseUrl) &&
    isLoginHeaderSite(input.sourceUrl, url, loginBaseUrl)
      ? readLoginHeaderMap(state, input.sourceUrl)
      : undefined;
  const headers = mergeHeaderMaps(
    input.sourceHeaders,
    loginHeaders,
    overrides.headers,
    optionHeaders,
  );
  if (!hasHeader(headers, 'user-agent')) {
    headers['User-Agent'] = resolveUserAgent(getNetworkSettings());
  }

  const network = readUrlNetworkOptions(options, optionHeaders);
  const { dnsIp, serverID, origin } = network;
  const proxy =
    network.proxy ??
    readProxyHeader(overrides.headers) ??
    sourceHeaderProxy(loginHeaders) ??
    sourceHeaderProxy(input.sourceHeaders);
  validateDnsIpProxyCompatibility(proxy, dnsIp);
  if (dnsIp) parseDnsIpAddresses(dnsIp);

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

  // 对齐 Legado AnalyzeUrl.setCookie()：CookieJar 与请求自带的临时 Cookie 总是合并，
  // 临时 Cookie 优先，不能被 CookieJar 里的旧值盖掉。enabledCookieJar 只决定是否
  // 保存响应里的 Set-Cookie，不影响已有 Cookie 的发送（缺口 107）。
  const jarCookie = jarCookieFor(state, hostOfUrl(url));

  if (jarCookie) {
    if (cookieKey && headers[cookieKey]) {
      headers[cookieKey] = mergeCookieStrings(jarCookie, headers[cookieKey]);
    } else {
      headers.Cookie = jarCookie;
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
  // URL 选项 followRedirects 优先；缺省时用调用方默认值（java.get/head/post/connect 默认 false）
  const followRedirects = readOptionFollowRedirects(options) ?? overrides.followRedirects;
  const rawSourceRegex = typeof options.sourceRegex === 'string' ? options.sourceRegex.trim() : '';

  return {
    url,
    method,
    headers,
    body,
    // 读取超时：脚本 timeout 参数或 URL 选项 timeout；整体调用超时只在脚本显式传入时携带，
    // 否则由 transport 从读取超时派生（只传 callTimeoutMs 时读取超时保持默认值）
    timeoutMs: overrides.timeoutMs ?? readOptionTimeout(options) ?? undefined,
    callTimeoutMs: overrides.callTimeoutMs,
    charset,
    responseType: overrides.responseType ?? readOptionType(options) ?? undefined,
    retry: readOptionRetry(options, method),
    bodyJs: readOptionBodyJs(options) ?? undefined,
    webView: webViewEnabled || undefined,
    webViewDelayMs: webViewEnabled ? parseWebViewDelay(options.webViewDelayTime) : undefined,
    webViewJs: webViewEnabled && rawWebJs ? rawWebJs : undefined,
    sourceRegex: rawSourceRegex || undefined,
    overrideUrlRegex:
      typeof options.overrideUrlRegex === 'string'
        ? options.overrideUrlRegex.trim() || undefined
        : undefined,
    followRedirects: followRedirects ?? undefined,
    dnsIp,
    proxy,
    serverID,
    origin,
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
    request.overrideUrlRegex ?? '',
    request.followRedirects ?? null,
    // 剩余 URL 选项只参与携带与校验，但字段不同仍视为不同请求，避免跨选项复用缓存
    request.dnsIp ?? '',
    request.proxy ?? '',
    request.serverID ?? 0,
    request.origin ?? '',
    // 上限不同会得到不同的响应结果，必须参与缓存签名，否则受限请求会复用
    // 未受限请求的结果、反之亦然
    request.maxBytes ?? 0,
    // 超时不同可能导致一次失败一次成功，必须参与缓存签名
    request.timeoutMs ?? 0,
    request.callTimeoutMs ?? 0,
  ]);
}

/** 取缓存响应；失败过的地址在调用点抛出，由 java.ajax / java.connect 捕获后降级为错误文本 */
function resolveHit(response: LegadoHttpResponse): LegadoHttpResponse {
  if (response.error) {
    const error = new Error(response.error) as Error & { legadoResponse?: LegadoHttpResponse };
    error.legadoResponse = response;
    throw error;
  }

  return response;
}

/**
 * java.ajax / java.connect 的失败文本：优先取 LegadoHttpResponse.error，
 * 不暴露宿主异常堆栈（对齐 Legado 返回 stackTraceStr 的「脚本可嗅探失败」语义）。
 */
function requestFailureText(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const failed = (error as { legadoResponse?: LegadoHttpResponse }).legadoResponse;

    if (failed?.error) {
      return failed.error;
    }
  }

  return getErrorMessage(error);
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
  /** 超时/取消守卫，贯穿整个重放执行过程 */
  guard: ScriptRuntimeGuard;
  /**
   * 本轮遇到的待发请求。
   *
   * 脚本常用 try/catch 包裹请求，异常会被吞掉并改走失败分支，
   * 所以不仅要靠异常中断，还要记录请求本身，执行结束后补发并重放。
   */
  pending: PendingHttpError[];
  login?: LoginReplay;
  /** 网页弹层的最终内容与 Cookie，按调用序号区分，跨重放轮次复用 */
  browserCache: Map<string, CachedBrowser>;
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
  /** 跨重放轮次复用的 java.tick 结果：键为并发键 + 调用序号 */
  tickCache: Map<string, number>;
  archives: ArchiveReplay;
  commitDelete: (remove: () => void) => void;
  chapterWrites: Map<number, () => void>;
  /** 单次 run 的确定性随机/时间上下文（缺口 62）；关闭确定性时为 null */
  deterministic: DeterministicScriptContext | null;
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

/** 将 AnalyzeUrl 的同步接口绑定到当前登录检查。每轮从初始地址开始，重用已完成的调用。 */
function bindLoginRequest(java: Record<string, unknown>, context: ExecutionContext): void {
  const { login, state, options, pending, pendingWebViews, pendingBrowsers, pendingVerifications } =
    context;
  if (!login) {
    return;
  }

  const original = login.request;
  let current = original;
  let urlIndex = 0;
  let responseIndex = 0;

  // 地址模板和 bodyJs 也可以运行脚本。离开同步执行区后才调用宿主，按调用序号重放结果。
  const invoke = <T>(
    cache: LoginCallResult<T>[],
    index: number,
    execute: (snapshot: LegadoSessionState) => Promise<T>,
  ): T => {
    // 脚本可能捕获挂起信号。先完成前一项操作，避免用旧会话提前发送请求。
    const waiting =
      pending[0] ?? pendingWebViews[0] ?? pendingBrowsers[0] ?? pendingVerifications[0];
    if (waiting) {
      throw waiting;
    }

    const hit = cache[index];
    if (hit) {
      Object.assign(state, cloneSessionState(hit.state));
      if ('error' in hit) {
        throw hit.error;
      }
      return hit.value;
    }

    if (!login.pending) {
      const snapshot = cloneSessionState(state);
      login.pending = async () => {
        try {
          const value = await execute(snapshot);
          cache[index] = { state: snapshot, value };
        } catch (error) {
          if (isScriptAbortError(error)) {
            throw error;
          }
          // 在原调用点抛出网络错误，让脚本自行捕获。
          cache[index] = { state: snapshot, error };
        }
      };
    }
    throw new PendingLoginCall();
  };

  Object.defineProperty(java, 'ruleUrl', { get: () => current.ruleUrl, enumerable: true });
  java.initUrl = () => {
    current = original.initUrl ? invoke(login.urls, urlIndex++, original.initUrl) : original;
  };
  java.getStrResponse = (js?: unknown, sourceRegex?: unknown, useWebView = true) => {
    const request = current;
    const webJs = js == null ? undefined : String(js);
    const regex = sourceRegex == null ? undefined : String(sourceRegex);
    const response = invoke(login.responses, responseIndex++, (snapshot) =>
      request.getStrResponse(snapshot, options.send, webJs, regex, useWebView),
    );
    return createResponseObject(response);
  };
}

function createHostObjects(context: ExecutionContext): Record<string, unknown> {
  const { input, state, cache, counters, options, pending, guard } = context;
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
    tickCache,
    deterministic,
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
      return runScriptSource(code, guard);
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

  // 响应只在重放到该调用时生效。提前写入初始快照会改变请求签名，
  // 还会让调用前的 setCookie 在下一轮覆盖服务端刚下发的字段。
  const replayCookies = (url: string, response: LegadoHttpResponse) => {
    if (options.enabledCookieJar !== false && response.setCookie?.length) {
      applyResponseCookies(state, url, response.setCookie);
    }
  };

  const runRequest = (request: LegadoHttpRequest): LegadoHttpResponse => {
    const located = locateRequest(request);

    if (located.hit) {
      replayCookies(request.url, located.hit);
      return finalizeResponse(located.request, resolveHit(located.hit));
    }

    const synthetic = synthesize(located);

    if (synthetic) {
      return synthetic;
    }

    // 挂起前检查超时/取消：避免已经过期的脚本继续请求网络
    guard.check();
    const error = new PendingHttpError(located.key, located.request);
    pending.push(error);
    throw error;
  };

  const requestOnce = (raw: string, overrides?: RequestOverrides): LegadoHttpResponse => {
    guard.check();
    const request = buildRequest(raw, context, overrides, resolveUrlScript);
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
    const hits: { request: LegadoHttpRequest; response: LegadoHttpResponse }[] = [];
    const misses: PendingHttpError[] = [];

    for (const spec of specs) {
      const request = buildRequest(spec.raw, context, overrides, resolveUrlScript, spec.options);
      const located = locateRequest(request);
      const response = located.hit ?? synthesize(located);

      if (response) {
        hits.push({ request, response });
        continue;
      }

      guard.check();
      misses.push(new PendingHttpError(located.key, located.request, true));
    }

    // 整批校验通过再登记，避免脚本捕获后续地址的头错误时仍补发前面的请求。
    if (misses.length > 0) {
      misses.forEach((miss) => pending.push(miss));
      throw misses[0];
    }

    // 同批请求先全部确定签名，再按输入顺序写回；单个失败不丢掉其它响应的 Cookie。
    hits.forEach(({ request, response }) => replayCookies(request.url, response));
    return hits.map(({ request, response }) => {
      if (tolerant && response.error) {
        return {
          url: request.url,
          status: 0,
          text: response.error,
          callTimeMs: response.callTimeMs ?? classifyRequestFailure(response.error),
        };
      }

      return finalizeResponse(request, resolveHit(response));
    });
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

      if (
        (request.sourceRegex || request.overrideUrlRegex) &&
        hit.cookie &&
        options.enabledCookieJar !== false
      ) {
        applyResponseCookies(state, hit.url || request.url || '', toSetCookieList(hit.cookie));
      }
      return hit;
    }

    guard.check();
    const pendingError = new PendingWebViewError(key, request);
    pendingWebViews.push(pendingError);
    throw pendingError;
  };

  /**
   * 后台 WebView 加载页面时携带的请求头：书源 header、登录 header、CookieJar 与全局 UA。
   * 登录 header 只在目标地址与书源同站时附带；拿不到目标地址（未传 url 或为空）时
   * 保持原有行为，仍附带登录 header。
   */
  const sourceHeaderMap = (url?: string): Record<string, string> => {
    const targetUrl = url?.trim() ?? '';
    const loginHeaders =
      !targetUrl ||
      isLoginHeaderSite(input.sourceUrl, targetUrl, input.values.baseUrl || input.sourceUrl)
        ? readLoginHeaderMap(state, input.sourceUrl)
        : undefined;
    const headers = mergeHeaderMaps(input.sourceHeaders, loginHeaders);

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

    guard.check();
    const pendingError = new PendingVerificationError(key, imageUrl);
    pendingVerifications.push(pendingError);
    throw pendingError;
  };

  // AnalyzeRule.content 是当前条目。result 随规则阶段变化，仅在调用方未提供 src 时兜底。
  const src = input.values.src ?? input.values.result ?? '';
  const ruleScope = input.values.ruleContent;
  const originalItem = ruleScope?.item;
  let ruleContent: unknown =
    originalItem?.kind === 'html' ? wrapElement(originalItem.node) : (originalItem?.value ?? src);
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

  const contentTextOf = (content: unknown): string => {
    const node = contentNodeOf(content);
    return node ? outerHtmlOf(node) : scriptValueToText(content);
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

  const extractRuleValues = (rule: string, content: unknown): string[] => {
    const trimmed = rule.trim();

    if (!trimmed) {
      return [];
    }

    const node = contentNodeOf(content);

    // 缺口 66：规则含脚本段 / JS 模板 / @webjs 时改走同步脚本管线（与异步规则管线同构）
    if (ruleRequiresSyncScripts(trimmed)) {
      const text = contentTextOf(content);
      const item: RuleItem = node ? { kind: 'html', node } : toRuleItem(text);
      const working = node ? trimmed : normalizeRuleForContent(trimmed, text);
      const value = extractFieldSyncScripts(item, working, createSyncRuleContext(), {
        unescape: false,
      });

      return value === null || value === '' ? [] : [value];
    }

    const ruleVariables = scriptVariableView;

    if (node) {
      return extractAllFromItem({ kind: 'html', node }, trimmed, ruleBase(), {
        variables: ruleVariables,
        jsonPathRunner: runInlinedJsonPathScript,
        unescape: false,
      });
    }

    const text = contentTextOf(content);
    const normalized = normalizeRuleForContent(trimmed, text);

    return extractAll(text, normalized, ruleBase(), {
      variables: ruleVariables,
      jsonPathRunner: runInlinedJsonPathScript,
      unescape: false,
    });
  };

  /** 缺口 66：getStringList 的同步脚本多值求值（脚本数组逐项展开、字符串按行拆分） */
  const extractScriptRuleValues = (rule: string, content: unknown): string[] => {
    const trimmed = rule.trim();

    if (!trimmed) {
      return [];
    }

    const node = contentNodeOf(content);
    const text = contentTextOf(content);
    const item: RuleItem = node ? { kind: 'html', node } : toRuleItem(text);
    const working = node ? trimmed : normalizeRuleForContent(trimmed, text);

    return extractValuesSyncScripts(item, working, createSyncRuleContext(), { unescape: false });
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

  const selectRuleItems = (rule: string, content: unknown, single = false): RuleItem[] => {
    const ruleText = rule.trim();
    if (!ruleText) {
      return [];
    }
    const text = contentTextOf(content);
    const syncScripts = ruleRequiresSyncScripts(ruleText);
    if (syncScripts && parsePutStrippedScriptRule(ruleText)) {
      return selectItemsSyncScripts(text, ruleText, createSyncRuleContext());
    }
    const options = {
      variables: scriptVariableView,
      jsonPathRunner: runInlinedJsonPathScript,
      preserveJsonArray: single,
    };
    const resolved = syncScripts
      ? applyRuleTemplatesSyncScripts(text, ruleText, createSyncRuleContext())
      : applyRuleTemplatesToRuleText(text, ruleText, ruleBase(), options);
    const cleaned = splitCleanRule(resolved, false);
    if (!cleaned.rule.trim()) {
      return [];
    }

    const node = contentNodeOf(content);
    let items: RuleItem[] = [];
    if (node) {
      try {
        items = selectNodes(node, cleaned.rule).map((node) => ({ kind: 'html', node }));
      } catch {
        // 非 CSS 规则交给完整规则引擎处理。
      }
    }
    if (!items.length) {
      items = selectItems(text, normalizeRuleForContent(cleaned.rule, text), options);
    }

    const first = items[0];
    if (single && first?.kind === 'html' && cleaned.cleans.length) {
      // 单元素净化沿用首节点的 outerHTML，集合查询保留原节点。
      const element = parseHtml(
        applyCleanRules(outerHtmlOf(first.node), cleaned.cleans),
      ).firstElementChild;
      return element ? [{ kind: 'html', node: element }] : [];
    }
    return items;
  };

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
    callTimeoutValue?: unknown,
  ): Record<string, unknown> => {
    const overrides: RequestOverrides = {
      method,
      // 直传参数允许用 null 占位以传入后续 timeout，URL 选项里的显式 null 则需要报错。
      headers: parseRequestHeaders(headersValue ?? undefined, options.onWarning),
      timeoutMs: timeoutArgument(timeoutValue),
      // 仅 java.connect 的第三参传入；get / head / post 的 timeout 是读取超时
      callTimeoutMs: callTimeoutValue === undefined ? undefined : timeoutArgument(callTimeoutValue),
      // 对齐 Legado java.get/head/post/connect：Jsoup 侧 followRedirects(false)，3xx 原样返回；
      // URL 选项显式 followRedirects:true 可覆盖（见 buildRequest）
      followRedirects: false,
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

  const readLocalBinding = (name: string): { found: boolean; value: unknown } => {
    const values = input.values;

    if (name === 'chapters' && values.chapters !== undefined && values.chapters !== null) {
      return { found: true, value: values.chapters };
    }

    if (name === 'paraIndex' && values.paraIndex !== undefined && values.paraIndex !== null) {
      return { found: true, value: values.paraIndex };
    }

    if (name === 'paraData' && values.paraData !== undefined && values.paraData !== null) {
      return { found: true, value: values.paraData };
    }

    if (name === 'reviewId' && values.reviewId !== undefined && values.reviewId !== null) {
      return { found: true, value: values.reviewId };
    }

    if (name === 'page' && values.page !== undefined && values.page !== null) {
      return { found: true, value: normalizeInjectedPage(values.page) };
    }

    return { found: false, value: undefined };
  };

  const readJavaValue = (key: unknown): unknown => {
    const name = String(key ?? '');
    // 对齐 Legado AnalyzeRule.get(key)：先查局部绑定（chapters/paraIndex/paraData/page），
    // 再回落到 bookName/title，最后按 chapter → book → ruleData → source 逐层取第一个非空值
    const localBinding = readLocalBinding(name);

    if (localBinding.found) {
      return localBinding.value;
    }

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

    const value = readScriptVariable(name);
    return value === undefined || value === null ? '' : value;
  };

  const assertPreUpdateJs = (): void => {
    if (input.values.preUpdateJs !== true) {
      throw new Error('只能在 preUpdateJs 中调用');
    }
  };

  // 文件桥接：Paths.cache 作为书源缓存根；缓存索引不进会话状态（放 locals 会让书源会话
  // JSON 无界增长，且每次脚本执行都随 cloneSessionState 全量深拷贝），由 fileCacheIndex
  // 持久化到文档目录（缺口 106）。缺口 109：文件书源下载 zip / txt 等正文文件，上限放宽
  // 到 32MB，其它类型保持 8MB；上限在网络层同样生效，先拒绝超大响应，避免完整读成
  // 十六进制字符串后才发现超限
  const fileBridgeMaxBytes =
    input.bookSourceType === 3 ? FILE_BRIDGE_FILE_SOURCE_MAX_BYTES : FILE_BRIDGE_MAX_BYTES;
  const { downloadFromContent, ...fileBridge } = createFileBridge({
    maxBytes: fileBridgeMaxBytes,
    requestBinary: (url) =>
      requestOnce(url, { responseType: 'bin', maxBytes: fileBridgeMaxBytes }).text,
    log: (message) => options.onLog?.(message),
    getCacheRecord: (key) => getFileCacheRecord(key),
    setCacheRecord: (key, value) => setFileCacheRecord(key, value),
    ensureCacheLoaded: ensureFileCacheLoaded,
    deleteCacheRecord: deleteFileCacheRecord,
    archiveReplay: context.archives,
    commitDelete: context.commitDelete,
    canWrite: () =>
      !(
        pending.length ||
        context.login?.pending ||
        context.archives.pending ||
        pendingBrowsers.length ||
        pendingWebViews.length ||
        pendingVerifications.length
      ),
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
      shouldRethrow: shouldRethrowScriptError,
    });
  };

  /** 在已挂载宿主对象的全局作用域执行内联脚本（source.login 等） */
  const evaluateInlineScript = (code: string): void => {
    runScriptSource(code, guard);
  };

  /**
   * 缺口 70：getLoginInfoMap 里执行动态 <js> loginUi。
   * 对齐 BaseSource.configureScriptBindings：临时绑定 result={} / book=null / chapter=null，
   * 执行结束（含异常）恢复原全局属性；返回值按 normalizeJsResult 语义转文本。
   */
  const evaluateLoginUiInline = (code: string): string => {
    const globals = globalThis as unknown as Record<string, unknown>;
    const bindings: Record<string, unknown> = {
      result: {},
      book: null,
      chapter: null,
    };
    const saved = new Map<string, PropertyDescriptor | undefined>();

    Object.entries(bindings).forEach(([key, value]) => {
      saved.set(key, Object.getOwnPropertyDescriptor(globals, key));

      try {
        globals[key] = value;
      } catch {
        // 忽略宿主锁定全局属性时的绑定失败
      }
    });

    try {
      const value = runScriptSource(code, guard);

      if (typeof value === 'string') {
        return value;
      }

      if (value === null || value === undefined) {
        return '';
      }

      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    } finally {
      saved.forEach((descriptor, key) => {
        try {
          if (descriptor) {
            Object.defineProperty(globals, key, descriptor);
          } else {
            Reflect.deleteProperty(globals, key);
          }
        } catch {
          // 忽略无法恢复的全局绑定
        }
      });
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

  /**
   * 缺口 104：java.evalJS / source.evalJS（对齐 Legado BaseSource.evalJS）。
   *
   * 在当前已挂载宿主对象的全局作用域里执行代码，返回最后一条语句的值（java / source /
   * cookie / cache / baseUrl 等沿用外层脚本的绑定）。第二参为对象时，把其中的键临时挂到
   * 脚本全局（page 与外层脚本一样把字符串数字转成整数），执行结束（含异常）后恢复原属性；
   * 不支持参考实现的 lambda 形参（bindings 配置回调）。
   * 递归执行共用同一个 guard 的截止时间，计入外层脚本的超时预算；另限制嵌套层数，
   * 防止书源自调用把宿主调用栈打穿。
   */
  const MAX_EVAL_JS_DEPTH = 16;
  let evalJsDepth = 0;

  const evalJS = (code: unknown, bindings?: unknown): unknown => {
    guard.check();

    if (evalJsDepth >= MAX_EVAL_JS_DEPTH) {
      throw new AppError('RULE_UNSUPPORTED', 'evalJS 嵌套执行层数过深，已中止');
    }

    const script = code === null || code === undefined ? '' : String(code);
    const globals = globalThis as unknown as Record<string, unknown>;
    const entries = isRecord(bindings) ? Object.entries(bindings) : [];
    const saved = new Map<string, PropertyDescriptor | undefined>();

    entries.forEach(([key, value]) => {
      saved.set(key, Object.getOwnPropertyDescriptor(globals, key));

      try {
        globals[key] = key === 'page' ? normalizeInjectedPage(value) : value;
      } catch {
        // 忽略宿主锁定全局属性时的绑定失败
      }
    });

    evalJsDepth += 1;

    try {
      return runScriptSource(script, guard);
    } finally {
      evalJsDepth -= 1;
      saved.forEach((descriptor, key) => {
        try {
          if (descriptor) {
            Object.defineProperty(globals, key, descriptor);
          } else {
            Reflect.deleteProperty(globals, key);
          }
        } catch {
          // 忽略无法恢复的全局绑定
        }
      });
    }
  };

  // 第三方阅读器的段评接口使用地址与标题，额外的尺寸参数不是初始 HTML。
  const openReadingBrowser = (url: unknown, title?: unknown) => {
    options.onOpenUrl?.(String(url ?? ''), title == null ? undefined : String(title));
  };

  // Android 的普通规则使用 EmptyCoroutineContext。此处不暴露宿主任务或取消句柄。
  const navigationContext = Object.freeze({
    get: () => null,
    fold: (initial: unknown) => initial,
    minusKey: () => navigationContext,
    plus: (other: unknown) => other,
    toString: () => 'EmptyCoroutineContext',
  });
  const saveContent = (chapter: unknown, content: unknown) => {
    if (!options.onCacheContent) throw new Error('java.cacheContent 只能在批量正文规则中调用');
    guard.check();
    const saved = options.onCacheContent(chapter, String(content ?? ''));
    guard.check();
    return saved !== false;
  };
  const chapters = input.values.chapters ?? [];
  const isSaved = (item: unknown) =>
    isRecord(item) && context.chapterWrites.has(Number(item.index));
  const batchContext = options.onCacheContent
    ? {
        chapters,
        getChapters: () => chapters,
        get book() {
          return book;
        },
        getBook: () => book,
        get bookSource() {
          return source;
        },
        getBookSource: () => source,
        saveContent,
        isSaved,
        savedCount: () => context.chapterWrites.size,
        missingChapters: () => chapters.filter((item) => !isSaved(item)),
      }
    : null;

  const java: Record<string, unknown> = {
    ...(Packages.java as unknown as Record<string, unknown>),
    // java 与 source 是同一个实现，保持 java.evalJS === source.evalJS
    evalJS,
    ajax: (raw: unknown, timeout?: unknown) => {
      try {
        // 对齐 Legado JsExtensions.ajax(url, callTimeout)：第二参是整体调用超时，
        // 读取超时仍取书源 / 全局配置（或 URL 选项 timeout）
        return requestOnce(
          firstUrlString(raw),
          timeout === undefined ? undefined : { callTimeoutMs: timeoutArgument(timeout) },
        ).text;
      } catch (error) {
        // 对齐 Legado：网络失败返回错误文本，脚本可自行嗅探后换线；
        // 控制流错误与非法请求头原样上抛
        if (shouldRethrowScriptError(error)) {
          throw error;
        }

        return requestFailureText(error);
      }
    },
    ajaxAll: (urls: unknown, skipRateLimit?: unknown) =>
      requestAll(urls, {
        skipRateLimit: skipRateLimitArgument(skipRateLimit) || undefined,
      }).map((response) => createResponseObject(response)),
    ajaxTestAll: (urls: unknown, timeout?: unknown, skipRateLimit?: unknown) => {
      // 对齐 Legado ajaxTestAll(urlList, timeout, skipRateLimit)：timeout 是整体调用超时
      const callTimeoutMs = timeout === undefined ? undefined : timeoutArgument(timeout);

      return requestAll(
        urls,
        {
          callTimeoutMs,
          skipRateLimit: skipRateLimitArgument(skipRateLimit) || undefined,
        },
        true,
      ).map((response) => createResponseObject(response));
    },
    connect: (url: unknown, header?: unknown, timeout?: unknown) => {
      const raw = firstUrlString(url);

      try {
        // 对齐 Legado JsExtensions.connect(urlStr, header, callTimeout)：第三参是整体调用超时，
        // 读取超时仍取书源 / 全局配置（或 URL 选项 timeout）；get / head / post 的 timeout 才是读取超时
        return requestDirect('GET', raw, header, undefined, undefined, timeout);
      } catch (error) {
        // 对齐 Legado：connect 失败返回 status=0、body 为错误文本的响应对象；
        // 控制流错误与非法请求头必须原样上抛，不能被降级成错误文本
        if (shouldRethrowScriptError(error)) {
          throw error;
        }

        return createResponseObject({
          url: splitUrlOptions(raw).url || raw,
          status: 0,
          text: requestFailureText(error),
        });
      }
    },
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
    randomUUID: () =>
      deterministic
        ? deterministic.nextUuid(JAVA_RANDOM_UUID_SOURCE)
        : createUuidString(hostMathRandom),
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

      // 重放到 webView 后才更新本轮会话，保证后面的 getStrResponse 能读到页面的修改。
      if (options.loginRequest && options.enabledCookieJar !== false && result.cookie) {
        applyResponseCookies(state, result.url || targetUrl, toSetCookieList(result.cookie));
      }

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
    ...fileBridge,
    downloadFile: (...args: unknown[]) => {
      if (args.length >= 2 && args[1] !== undefined && args[1] !== null) {
        return downloadFromContent(args[0], args[1]);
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
    getReadBookConfig: () => getReadBookConfig(options.chapterTheme),
    getReadBookConfigMap: () => getReadBookConfigMap(options.chapterTheme),
    getThemeMode,
    getThemeConfig,
    getThemeConfigMap,
    getBatchContext: () => batchContext,
    getSourceNavigationContext: () => navigationContext,
    // 缺口 65：java.put 按 chapter → book → ruleData → source 的优先级落点，
    // 与规则 @put / 脚本 java.get 共用同一层级链
    put: (key: unknown, value: unknown) => {
      writeScriptVariable(String(key), value);
      return value;
    },
    getTag: () => sourceNameText,
    getSource: () => source,
    toNumChapter: (value: unknown) => convertChapterNumber(value),
    toURL: (url: unknown, baseUrl?: unknown) => createJsUrl(url, baseUrl),
    openUrl: (url: unknown) => options.onOpenUrl?.(String(url ?? '')),
    /**
     * legado-E 兼容接口：LT-E SourceLoginJsExtensions.clearTtsCache 仅在书源为 HttpTTS 时
     * 清理 cacheDir/httpTTS/ 目录（LT help/JsExtensions.kt 无此方法）。
     * ReadFlow 没有 HttpTTS 书源类型，朗读音频缓存（HTTP TTS 与 Edge TTS 共用）在
     * Paths.cache/readflow-tts，这里接到朗读模块的同一清理入口，只清该目录；
     * 清理入口会吞掉单个文件的删除异常，这里整体抛错时才返回 false。
     */
    clearTtsCache: () => {
      try {
        cleanupHttpTtsCache();
        return true;
      } catch (error) {
        options.onWarning?.(`清理朗读音频缓存失败：${getErrorMessage(error)}`);
        return false;
      }
    },
    setContent: (content: unknown, baseUrl?: unknown) => {
      ruleContent = content ?? '';

      if (baseUrl !== undefined && baseUrl !== null && baseUrl !== '') {
        ruleBaseUrl = String(baseUrl);
      }

      if (ruleScope) {
        const node = contentNodeOf(ruleContent);
        ruleScope.src = contentTextOf(ruleContent);
        if (node) {
          ruleScope.item = { kind: 'html', node };
        } else {
          ruleScope.item = isPlainObjectContent(ruleContent)
            ? { kind: 'json', value: ruleContent }
            : undefined;
        }
        ruleScope.baseUrl = ruleBaseUrl ?? ruleScope.baseUrl;
      }

      return java;
    },
    getString: (rule: unknown, content?: unknown, isUrl?: unknown, unescape?: unknown) => {
      const ruleText = String(rule ?? '');
      const booleanOverload = typeof content === 'boolean';
      const actualContent = booleanOverload ? ruleContent : (content ?? ruleContent);
      const actualIsUrl = !booleanOverload && isUrl === true;
      const actualUnescape = booleanOverload ? content : unescape !== false;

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
      const booleanOverload = typeof content === 'boolean';
      const actualContent = booleanOverload ? ruleContent : (content ?? ruleContent);
      const actualIsUrl = !booleanOverload && isUrl === true;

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
        values = ruleRequiresSyncScripts(ruleText)
          ? extractScriptRuleValues(ruleText, actualContent)
          : extractRuleValues(ruleText, actualContent);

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
    getElement: (rule: unknown, content?: unknown) =>
      wrapRuleElement(selectRuleItems(String(rule ?? ''), content ?? ruleContent, true)),
    getElements: (rule: unknown, content?: unknown) =>
      wrapRuleItems(selectRuleItems(String(rule ?? ''), content ?? ruleContent)),
    showReadingBrowser: openReadingBrowser,
    startBrowserDp: openReadingBrowser,
    startBrowser: (url: unknown, title?: unknown, html?: unknown) => {
      const initialHtml =
        html === undefined || html === null || html === '' ? undefined : String(html);

      options.onOpenUrl?.(
        String(url ?? ''),
        title === undefined ? undefined : String(title),
        initialHtml,
      );
    },
    showBrowser: (url: unknown, html?: unknown, preloadJs?: unknown, config?: unknown) => {
      const initialHtml =
        html === undefined || html === null || html === '' ? undefined : String(html);
      const pageOptions = {
        ...(preloadJs === undefined || preloadJs === null || preloadJs === ''
          ? {}
          : { preloadJs: String(preloadJs) }),
        ...(config === undefined || config === null || config === ''
          ? {}
          : { config: String(config) }),
      };

      options.onOpenUrl?.(
        String(url ?? ''),
        undefined,
        initialHtml,
        Object.keys(pageOptions).length > 0 ? pageOptions : undefined,
      );
    },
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
        guard.check();
        const error = new PendingBrowserError(key, request);
        pendingBrowsers.push(error);
        throw error;
      }

      if (hit.pageCookies) {
        applyResponseCookies(state, hit.pageCookies.url, hit.pageCookies.values);
      }
      replayCookies(hit.url, hit);
      return createResponseObject(hit);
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
    refreshBookInfo: () => {
      options.onSourceAction?.({ type: 'refreshBookInfo' });
      return '';
    },
    refreshBookToc: () => {
      options.onSourceAction?.({ type: 'refreshBookToc' });
      return '';
    },
    refreshContent: () => {
      options.onSourceAction?.({ type: 'refreshContent' });
      return '';
    },
    cacheContent: saveContent,
    openVideoPlayer: (url: unknown, title?: unknown, isFloat?: unknown) => {
      // 无内置播放器环境时记录动作交给宿主处理，不抛错
      options.onSourceAction?.({
        type: 'openVideoPlayer',
        url: String(url ?? ''),
        title: title === undefined || title === null ? '' : String(title),
        isFloat: isFloat === true || isFloat === 'true' || isFloat === 1 || isFloat === '1',
      });
      return '';
    },
    singleFlight: (...args: unknown[]) => {
      const { timeoutMs, action } = parseConcurrencyArgs(args);

      if (!action) {
        throw new Error('singleFlight 需要传入函数');
      }

      const key = buildSourceConcurrencyKey(sourceUrlText, args[0]);

      guard.check();
      const value = runSourceSingleFlight(key, timeoutMs, () => {
        guard.check();
        const result = action.call(globalThis);
        guard.check();
        return result;
      });
      guard.check();
      return value;
    },
    lock: (...args: unknown[]) => {
      const { timeoutMs, action } = parseConcurrencyArgs(args);
      const key = buildSourceConcurrencyKey(sourceUrlText, args[0]);

      guard.check();
      const value = runSourceLock(
        key,
        timeoutMs,
        action
          ? () => {
              guard.check();
              const result = action.call(globalThis);
              guard.check();
              return result;
            }
          : undefined,
      );
      guard.check();
      return value;
    },
    tick: (name: unknown) => {
      const key = buildSourceConcurrencyKey(sourceUrlText, name);
      const ordinalKey = `tick:${key}`;
      const ordinal = (counters.get(ordinalKey) ?? 0) + 1;
      counters.set(ordinalKey, ordinal);
      const cacheKey = `${key}#${ordinal}`;
      const cached = tickCache.get(cacheKey);

      if (cached !== undefined) {
        return cached;
      }

      const value = nextSourceTick(key);
      tickCache.set(cacheKey, value);
      return value;
    },
    open: (url: unknown) => options.onOpenUrl?.(String(url ?? '')),
  };

  const cookie = {
    getCookie: (tag: unknown, key?: unknown) =>
      readCookie(state, String(tag ?? ''), key ? String(key) : undefined),
    setCookie: (tag: unknown, value: unknown) =>
      writeCookie(state, String(tag ?? ''), String(value ?? ''), 'overwrite'),
    // 对齐 CookieStore.replaceCookie：空参数不写入，否则与已有 Cookie 合并且同名字段覆盖
    replaceCookie: (tag: unknown, value: unknown) =>
      replaceCookieValue(state, String(tag ?? ''), String(value ?? '')),
    removeCookie: (tag: unknown, key?: unknown) =>
      removeCookie(state, String(tag ?? ''), key ? String(key) : undefined),
    // 对齐 CookieStore.cookieToMap / mapToCookie：Cookie 串与键值表互转
    cookieToMap: (value: unknown) => cookieToMap(value),
    mapToCookie: (value: unknown) => mapToCookie(value),
  };

  bindLoginRequest(java, context);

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
    // 对齐 BaseSource.evalJS：source 与 java 共用同一个实现
    evalJS,
    getTag: () => sourceNameText,
    getBookType: () => sourceBookType,
    getLoginJs: () => sourceLoginJs,
    getVariable: (key?: unknown) => {
      if (key === undefined || key === null || key === '') {
        return input.temporaryVariable ?? JSON.stringify(state.variables);
      }

      const value = state.variables[String(key)];
      return value === undefined || value === null ? '' : value;
    },
    setVariable: assignSourceVariables,
    putVariable: assignSourceVariables,
    // 对齐 BaseSource.put/get：只读写来源层（state.locals 裸键，兼容旧版 source.put.<key>）；
    // 完整的 chapter → book → ruleData → source 层级只对 java.put / java.get 与规则 @put / @get 生效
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
      invalidateLibScope(input.lib);
    },
    getLoginInfo: () => JSON.stringify(state.loginInfo),
    // 缺口 70：对齐 BaseSource.getLoginInfoMap，已保存信息优先；否则从 loginUi 解析 RowUi 默认值
    // 回写 state.loginInfo；v2 协议直接返回空表；动态 <js> loginUi 先抽脚本内联求值
    getLoginInfoMap: () => {
      if (Object.keys(state.loginInfo).length > 0) {
        return { ...state.loginInfo };
      }

      const loginUiText = (input.loginUi ?? '').trim();

      if (!loginUiText || isLoginUiV2(loginUiText)) {
        return {};
      }

      const sourceKey = input.sourceUrl || input.sourceName || 'source';

      if (loginInfoInitializingKeys.has(sourceKey)) {
        return {};
      }

      loginInfoInitializingKeys.add(sourceKey);

      try {
        const loginUiJs = extractLoginUiJs(loginUiText);
        const loginUiJson =
          loginUiJs === null
            ? loginUiText
            : evaluateLoginUiInline(`${sourceLoginJs ?? ''}\n${loginUiJs}`);
        const derived = parseLoginUiRowDefaults(loginUiJson);

        if (Object.keys(derived).length > 0) {
          state.loginInfo = { ...derived };
          return { ...derived };
        }

        return {};
      } catch (error) {
        if (shouldRethrowScriptError(error)) {
          throw error;
        }

        return {};
      } finally {
        loginInfoInitializingKeys.delete(sourceKey);
      }
    },
    putLoginInfo: (value: unknown) => {
      try {
        const parsed: unknown = JSON.parse(String(value ?? '{}'));
        state.loginInfo = isRecord(parsed) ? toTextMap(parsed) : {};
      } catch {
        state.loginInfo = {};
      }
    },
    // 缺口 94：对齐 BaseSource.removeLoginInfo，只清登录信息（state.loginInfo）；
    // Cookie 与登录请求头由 removeLoginHeader / 宿主 logout 处理，两者互不清除
    removeLoginInfo: () => {
      state.loginInfo = {};
    },
    // 缺口 94：对齐 BaseSource.hasLoginForm，loginUi 去空白后非空且不是空数组 "[]"
    hasLoginForm: () => {
      const form = (input.loginUi ?? '').trim();
      return form.length > 0 && form.replace(/\s+/g, '') !== '[]';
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
            writeCookie(state, input.sourceUrl, map[cookieKey], 'overwrite');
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
    getHeaderMap: (includeLoginHeader?: unknown, url?: unknown) => {
      // 对齐 Legado BaseSource.getHeaderMap：书源 header + 默认 UA + 可选登录 header。
      // 传入目标地址时按同站判定过滤登录 header；不传时保持旧书源脚本的原有行为（总是附带）
      const targetUrl = typeof url === 'string' ? url.trim() : '';
      const loginAllowed =
        includeLoginHeader !== false &&
        (!targetUrl ||
          isLoginHeaderSite(input.sourceUrl, targetUrl, input.values.baseUrl || input.sourceUrl));
      const headers = mergeHeaderMaps(
        input.sourceHeaders,
        loginAllowed ? readLoginHeaderMap(state, input.sourceUrl) : undefined,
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

  /**
   * 脚本缓存（对齐 Legado CacheManager），与重放请求缓存（context.cache）彻底分离。
   *
   * 存储按书源会话落在 state.locals，键格式：
   * - cacheMemory.<key>：内存缓存，putMemory / getFromMemory 与不设 deadline 的 put；
   * - cacheEntry.<key>：put 写入的缓存项，d 为绝对到期毫秒，0 表示不过期。
   *
   * get 对齐参考 CacheManager.get：先命中内存中的字符串，再查带过期时间的缓存项；
   * 过期返回 null。值统一按字符串读写（参考返回 String?）。
   */
  const memoryCacheKey = (name: string): string => CACHE_MEMORY_PREFIX + name;
  const timedCacheKey = (name: string): string => CACHE_ENTRY_PREFIX + name;

  const cacheApi = {
    get: (key: unknown) => {
      const name = String(key);
      const memory = state.locals[memoryCacheKey(name)];

      if (typeof memory === 'string') {
        return memory;
      }

      const entry = parseTimedCacheEntry(state.locals[timedCacheKey(name)]);

      if (!entry) {
        return null;
      }

      if (entry.deadline > 0 && entry.deadline <= hostDateNow()) {
        // 过期项顺手清理，避免占用会话 locals 配额
        deleteLocal(state, timedCacheKey(name));
        return null;
      }

      return entry.value;
    },
    put: (key: unknown, value: unknown, saveTime?: unknown) => {
      const name = String(key);
      const seconds = Number(saveTime);
      const deadline = Number.isFinite(seconds) && seconds > 0 ? hostDateNow() + seconds * 1000 : 0;
      let text = '';

      if (value !== null && value !== undefined) {
        try {
          text = String(value);
        } catch {
          text = '';
        }
      }

      if (deadline > 0) {
        // 对照参考：带过期时间的项不进内存缓存
        deleteLocal(state, memoryCacheKey(name));
      }

      writeLocal(state, options, timedCacheKey(name), JSON.stringify({ v: text, d: deadline }));

      if (deadline === 0) {
        // saveTime<=0 不设 deadline，对照参考同时写内存缓存（put 后 getFromMemory 可读）
        writeLocal(state, options, memoryCacheKey(name), text);
      }
    },
    delete: (key: unknown) => {
      const name = String(key);
      // 先取路径再删记录：记录删掉后就找不到对应缓存文件了
      const cachedPath = readCacheRecordPath(getFileCacheRecord(name));

      deleteLocal(state, memoryCacheKey(name));
      deleteLocal(state, timedCacheKey(name));
      // cache.delete(java.md5Encode16(url)) 同时让 java.cacheFile 的缓存记录失效
      deleteFileCacheRecord(name);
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
      writeLocal(state, options, memoryCacheKey(String(key)), value);
    },
    getFromMemory: (key: unknown) => state.locals[memoryCacheKey(String(key))],
    deleteMemory: (key: unknown) => {
      deleteLocal(state, memoryCacheKey(String(key)));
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

  // 对齐 Legado Book 的类型扩展属性（BookExtensions）：按 book.type 位掩码实时判断
  const defineBookTypeFlag = (name: string, mask: number) => {
    Object.defineProperty(book, name, {
      enumerable: false,
      configurable: true,
      get: () => {
        const type = typeof book.type === 'number' ? book.type : Number(book.type) || 0;
        return (type & mask) > 0;
      },
    });
  };

  defineBookTypeFlag('isAudio', 32);
  defineBookTypeFlag('isVideo', 4);
  defineBookTypeFlag('isImage', 64);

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

  // 对齐 BaseBook.putCustomVariable / getCustomVariable：读写固定键 custom 的书籍变量
  book.putCustomVariable = (value: unknown) => {
    (book.putVariable as (key: unknown, value: unknown) => unknown)('custom', value);
  };
  book.getCustomVariable = () =>
    String((book.getVariable as (key: unknown) => unknown)('custom') ?? '');

  /**
   * 对齐 BaseBook.getKindList：字数非空时作为第一项，kind 按逗号与换行拆分、去空白、丢弃空项后依次接在后面。
   * 随 kind / wordCount 的修改实时重算；不参与序列化，避免把派生数组写回书籍数据。
   */
  const readBookKindList = (): string[] => {
    const list: string[] = [];
    const wordCount =
      book.wordCount === null || book.wordCount === undefined ? '' : String(book.wordCount);
    const kind = book.kind === null || book.kind === undefined ? '' : String(book.kind);

    if (wordCount.trim()) {
      list.push(wordCount);
    }

    kind
      .split(/[,\n]/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .forEach((item) => list.push(item));

    return list;
  };

  Object.defineProperty(book, 'kindList', {
    enumerable: false,
    configurable: true,
    get: () => readBookKindList(),
  });
  book.getKindList = () => readBookKindList();

  /**
   * chapter 变量的存储。
   *
   * 由 createLegadoChapterContext 构造的 chapter 上下文带 variableMap / bigVariableMap，
   * 同一次正文解析的多次脚本执行共用这两个 map：不足 10000 字符的变量写入 variableMap，
   * 超长变量写入 bigVariableMap；没有传入时只在本次脚本执行内有效。
   */
  const chapterInput = isRecord(values.chapter) ? values.chapter : null;
  const chapterVariableMap = chapterInput
    ? ensureVariableMapRecord(chapterInput, 'variableMap')
    : {};
  const chapterBigVariableMap = chapterInput
    ? ensureVariableMapRecord(chapterInput, 'bigVariableMap')
    : {};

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
    imgUrl: '',
    lyric: '',
    danmaku: '',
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

  /** book.getVariable / book.putVariable 的原始引用：层级链内部直接调用，不再被 guardHostFunctions 包装一次 */
  const bookVariableReader = book.getVariable as (key: unknown) => unknown;
  const bookVariableWriter = book.putVariable as (key: unknown, value: unknown) => unknown;

  /**
   * 缺口 65：脚本内 java.put / java.get 与规则 @put / @get 共用 chapter → book → ruleData → source 层级。
   *
   * 章节层与书籍层复用 chapter.putVariable / book.putVariable（保留大变量、分桶与迁移语义）；
   * 写入落点只看层级是否存在：values.chapter / values.book 缺失时直接落到下一层；
   * ruleData 层只在规则求值上下文（values.ruleContext）启用，直接执行的来源脚本写回来源层，
   * 对齐 Legado BaseSource.evalJs 里 java === source 的绑定（登录脚本 java.put 后 source.get 可读）。
   */
  const sourceVariableLayer = createSourceVariableLayer(state, options);
  const scriptVariableChain = createVariableChain(
    {
      chapter: chapterInput
        ? {
            read: (key: string) => chapterVariable(key),
            write: (key: string, value: unknown) => {
              putChapterVariable(key, value);
            },
          }
        : null,
      book: isRecord(values.book)
        ? {
            read: (key: string) => bookVariableReader(key),
            write: (key: string, value: unknown) => {
              bookVariableWriter(key, value);
            },
          }
        : null,
      ruleData: values.ruleContext === true ? createRuleDataVariableLayer(state, options) : null,
      source: sourceVariableLayer,
    },
    // 直接执行的来源脚本（登录、事件回调等）java.put 写回来源层，对齐 Legado BaseSource.evalJs 的 java === source
    values.ruleContext === true ? undefined : sourceVariableLayer,
  );

  const readScriptVariable = (key: string): unknown => scriptVariableChain.read(key);

  const writeScriptVariable = (key: string, value: unknown): void => {
    scriptVariableChain.write(key, value);
  };

  // 脚本内 java.getString / getElement / getElements 与 java.get 读取同一层级视图
  const scriptVariableView = createVariableViewProxy(state, scriptVariableChain);

  /**
   * 缺口 66：同步脚本桥的规则脚本内联求值。
   *
   * java.getString 等桥接方法运行在解释器的同步执行轮次里，不能 await 规则层的异步
   * runner；规则里的 @js: / <js> / JS 型 {{}} 于是在当前轮次内联执行：临时绑定
   * result/src/baseUrl 全局后调用 runScriptSource，结束（含异常）立即还原。
   * 嵌套脚本发出的请求仍走 runRequest 的常量缓存与 PendingHttpError 挂起机制，
   * 由外层重放轮次补齐后按相同调用序号命中缓存，不改动确定性上下文与请求缓存。
   */
  const MAX_INLINE_RULE_SCRIPT_DEPTH = 16;
  let inlineRuleScriptDepth = 0;

  const runInlinedRuleScript = (code: string, scriptValues: LegadoScriptValues): unknown => {
    if (inlineRuleScriptDepth >= MAX_INLINE_RULE_SCRIPT_DEPTH) {
      throw new AppError('RULE_UNSUPPORTED', '规则脚本嵌套求值层数过深，已中止');
    }

    guard.check();
    const globals = globalThis as unknown as Record<string, unknown>;
    // 显式内容只作为本次提取的输入。嵌套 evalJS 的 src 和默认取值仍指向 AnalyzeRule.content。
    const bindings: Record<string, unknown> = {
      result: scriptValues.result,
      src: ruleScope?.src ?? ruleContent,
      baseUrl: ruleBase(),
    };
    const saved = new Map<string, PropertyDescriptor | undefined>();

    Object.entries(bindings).forEach(([key, value]) => {
      saved.set(key, Object.getOwnPropertyDescriptor(globals, key));

      try {
        globals[key] = value;
      } catch {
        // 忽略宿主锁定全局属性时的绑定失败
      }
    });

    inlineRuleScriptDepth += 1;

    try {
      return runScriptSource(code, guard);
    } finally {
      inlineRuleScriptDepth -= 1;
      saved.forEach((descriptor, key) => {
        try {
          if (descriptor) {
            Object.defineProperty(globals, key, descriptor);
          } else {
            Reflect.deleteProperty(globals, key);
          }
        } catch {
          // 忽略无法恢复的全局绑定
        }
      });
    }
  };

  /** JSONPath 脚本索引的同步求值：绑定 current/root 后在当前轮次内联执行，受 guard 超时/取消约束 */
  const runInlinedJsonPathScript = (
    expression: string,
    scope: { current: unknown; root: unknown },
  ): unknown => {
    if (!expression.trim() || JSONPATH_SCRIPT_FORBIDDEN.test(expression)) {
      return undefined;
    }

    if (inlineRuleScriptDepth >= MAX_INLINE_RULE_SCRIPT_DEPTH) {
      throw new AppError('RULE_UNSUPPORTED', '规则脚本嵌套求值层数过深，已中止');
    }

    guard.check();
    const globals = globalThis as unknown as Record<string, unknown>;
    const bindings: Record<string, unknown> = {
      current: scope.current,
      root: scope.root,
    };
    const saved = new Map<string, PropertyDescriptor | undefined>();

    Object.entries(bindings).forEach(([key, value]) => {
      saved.set(key, Object.getOwnPropertyDescriptor(globals, key));

      try {
        globals[key] = value;
      } catch {
        // 忽略宿主锁定全局属性时的绑定失败
      }
    });

    inlineRuleScriptDepth += 1;

    try {
      return runScriptSource(expression, guard);
    } finally {
      inlineRuleScriptDepth -= 1;
      saved.forEach((descriptor, key) => {
        try {
          if (descriptor) {
            Object.defineProperty(globals, key, descriptor);
          } else {
            Reflect.deleteProperty(globals, key);
          }
        } catch {
          // 忽略无法恢复的全局绑定
        }
      });
    }
  };

  const createSyncRuleContext = (): SyncRuleEvaluationContext => ({
    runner: runInlinedRuleScript,
    jsonPathRunner: runInlinedJsonPathScript,
    values: input.values,
    baseUrl: ruleBase(),
    ruleVariables: scriptVariableView,
    onUnsupported: (message) => {
      if (options.onWarning) {
        options.onWarning(message);
      } else {
        options.onLog?.(message);
      }
    },
  });

  /** 歌词与弹幕作为章节文本单独落列，始终存进 variableMap 以便 getVariable 读取 */
  const putChapterTextVariable = (name: 'lyric' | 'danmaku', value: unknown): void => {
    if (value === null || value === undefined) {
      delete chapterVariableMap[name];
      delete chapterBigVariableMap[name];
    } else {
      delete chapterBigVariableMap[name];
      chapterVariableMap[name] = String(value);
    }

    chapter.variable = JSON.stringify(chapterVariableMap);
  };

  /** 章节文本类扩展字段同步回调用方传入的 chapter 上下文，调用方据此落盘 */
  const writeChapterField = (key: 'imgUrl' | 'lyric' | 'danmaku', value: unknown): string => {
    const text = value === null || value === undefined ? '' : String(value);

    chapter[key] = text;

    if (chapterInput) {
      try {
        chapterInput[key] = text;
      } catch {
        // 冻结的上下文对象无法写回，调用方只能读到本次执行内的局部值
      }
    }

    return text;
  };

  const chapterUpdateSnapshot = (): LegadoChapterUpdate => {
    const variables = JSON.stringify(chapterVariableMap);

    return {
      url: String(chapter.url ?? ''),
      title: String(chapter.title ?? ''),
      imgUrl: String(chapter.imgUrl ?? '').trim() || null,
      lyric: String(chapter.lyric ?? '').trim() || null,
      danmaku: String(chapter.danmaku ?? '').trim() || null,
      variables: variables === '{}' ? null : variables,
    };
  };

  // chapter.update()：章节自身不落盘，按 Legado 语义由脚本显式触发更新，宿主从动作回调取快照
  chapter.update = () => {
    options.onSourceAction?.({ type: 'updateChapter', chapter: chapterUpdateSnapshot() });
  };
  chapter.putLyric = (value: unknown) => {
    putChapterTextVariable('lyric', value);
    writeChapterField('lyric', value);
    // 对齐 Legado BookChapter.putLyric：写入后立即触发章节更新，与 putImgUrl 对称
    options.onSourceAction?.({ type: 'updateChapter', chapter: chapterUpdateSnapshot() });
  };
  chapter.putDanmaku = (value: unknown) => {
    putChapterTextVariable('danmaku', value);
    writeChapterField('danmaku', value);
    // 对齐 Legado BookChapter.putDanmaku：写入后立即触发章节更新，与 putImgUrl 对称
    options.onSourceAction?.({ type: 'updateChapter', chapter: chapterUpdateSnapshot() });
  };
  chapter.putImgUrl = (value: unknown) => {
    writeChapterField('imgUrl', value);
    // 对齐 Legado BookChapter.putImgUrl：写入后立即触发章节更新
    options.onSourceAction?.({ type: 'updateChapter', chapter: chapterUpdateSnapshot() });
  };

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

  // 宿主桥接对象的方法统一加超时/取消守卫；同一原函数共享包装，保持
  // source.ajax === java.ajax 这类方法引用一致。
  const hostFunctionCache = new WeakMap<object, unknown>();
  guardHostFunctions(java, guard, hostFunctionCache);
  guardHostFunctions(source, guard, hostFunctionCache);
  guardHostFunctions(cookie, guard, hostFunctionCache);
  guardHostFunctions(cacheApi, guard, hostFunctionCache);
  guardHostFunctions(book, guard, hostFunctionCache);
  guardHostFunctions(chapter, guard, hostFunctionCache);

  if (isRecord(infoMapHost)) {
    guardHostFunctions(infoMapHost, guard, hostFunctionCache);
  }

  if (rssArticle) {
    guardHostFunctions(rssArticle, guard, hostFunctionCache);
  }

  const guardedSaveKeys = (target?: unknown): string => {
    guard.check();
    return saveKeys(target);
  };

  return {
    ...createJavaBridgeGlobals(runWebView),
    java,
    src,
    cookie,
    source,
    sourceApi: source,
    cache: cacheApi,
    book,
    chapter,
    rssArticle: rssArticle ?? null,
    infoMap: infoMapHost,
    saveKeys: guardedSaveKeys,
  };
}

/** 给宿主桥接对象的方法统一加超时/取消守卫 */
function guardHostFunctions<T extends Record<string, unknown>>(
  target: T,
  guard: ScriptRuntimeGuard,
  cache: WeakMap<object, unknown>,
): T {
  Object.getOwnPropertyNames(target).forEach((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);

    if (!descriptor || typeof descriptor.value !== 'function') {
      return;
    }

    const original = descriptor.value as (...args: unknown[]) => unknown;
    let wrapped = cache.get(original) as ((...args: unknown[]) => unknown) | undefined;

    if (!wrapped) {
      wrapped = function guardedHostFunction(this: unknown, ...args: unknown[]): unknown {
        guard.check();
        return original.apply(this, args);
      };
      cache.set(original, wrapped);
    }

    try {
      Object.defineProperty(target, key, { ...descriptor, value: wrapped });
    } catch {
      // 宿主锁定属性时保持原函数，调用仍会经内部请求入口检查
    }
  });

  return target;
}

/**
 * 脚本作用域管理。
 *
 * Hermes/RN 没有 vm context，脚本仍在宿主 globalThis 上执行；为了保持
 * 「每书源一个作用域、jsLib 按 md5 共享作用域」的隔离语义，这里用快照模拟：
 * 执行前把对应作用域保存的全局键写回 globalThis，执行后把脚本新定义/修改的全局
 * 记入快照并从宿主全局清理（宿主原有的全局属性恢复原值）。
 * 所有执行都受 runExclusive 串行保护。
 */

/** 宿主 globalThis 原始属性快照，用于区分宿主全局与脚本作用域全局 */
const hostBaselineDescriptors = new Map<string, PropertyDescriptor>();
let hostBaselineReady = false;

interface ScriptGlobalEntry {
  descriptor: PropertyDescriptor;
  /** 是否覆盖了宿主原有全局属性（清理时应恢复宿主原值） */
  baseline: boolean;
  /** 估算体积，用于单作用域内存预算 */
  bytes?: number;
}

interface ScriptBuiltinEntry {
  target: string;
  key: PropertyKey;
  descriptor: PropertyDescriptor;
}

interface ScriptGlobalScope {
  entries: Map<string, ScriptGlobalEntry>;
  /** 作用域顶层对内置原型与内置对象自有属性的扩展（jsLib 与书源作用域均支持），每次应用作用域时重放 */
  builtinEntries?: ScriptBuiltinEntry[];
  /** 该作用域保存的条目可能持有 CryptoJS 对象别名，后续执行需要恢复对象图 */
  cryptoJsAliased?: boolean;
}

/** 书源自身作用域 LRU，超出后淘汰最旧书源并清理其全局键 */
const sourceScopes = new Map<string, ScriptGlobalScope>();
const SOURCE_SCOPE_LIMIT = 8;

/** jsLib 共享作用域按 md5(jsLib) 缓存，超出后淘汰最旧 jsLib */
const libScopes = new Map<string, ScriptGlobalScope>();
const LIB_SCOPE_LIMIT = 4;

/** 单作用域持久化的条目数量上限、单值估算上限与总估算上限 */
const SCOPE_ENTRY_LIMIT = 256;
const SCOPE_VALUE_MAX_BYTES = 512 * 1024;
const SCOPE_TOTAL_BYTES = 2 * 1024 * 1024;

/** 所有已纳入作用域快照的全局键，执行结束后统一恢复/清理 */
const managedGlobalKeys = new Set<string>();

const HOST_GLOBAL_KEY_SET: ReadonlySet<string> = new Set(HOST_GLOBAL_KEYS);

function ensureHostBaseline(): void {
  if (hostBaselineReady) {
    return;
  }

  const globals = globalThis as unknown as Record<string, unknown>;

  Object.getOwnPropertyNames(globals).forEach((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(globals, key);

    if (descriptor) {
      hostBaselineDescriptors.set(key, descriptor);
    }
  });
  hostBaselineReady = true;
  ensureBuiltinBaseline();
}

function descriptorsEqual(first: PropertyDescriptor, second: PropertyDescriptor): boolean {
  return (
    first.configurable === second.configurable &&
    first.enumerable === second.enumerable &&
    first.writable === second.writable &&
    Object.is(first.value, second.value) &&
    first.get === second.get &&
    first.set === second.set
  );
}

interface BuiltinTargetSnapshot {
  name: string;
  target: object;
  prototype: object | null;
  descriptors: Map<PropertyKey, PropertyDescriptor>;
}

/** 宿主内建原型与内置对象的原始描述符基线，用于每次脚本执行结束后恢复原生环境 */
const hostBuiltinSnapshots: BuiltinTargetSnapshot[] = [];
const hostBuiltinSnapshotByName = new Map<string, BuiltinTargetSnapshot>();

function collectOwnDescriptors(target: object): Map<PropertyKey, PropertyDescriptor> {
  const descriptors = new Map<PropertyKey, PropertyDescriptor>();

  Object.getOwnPropertyNames(target).forEach((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);

    if (descriptor) {
      descriptors.set(key, descriptor);
    }
  });

  Object.getOwnPropertySymbols(target).forEach((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);

    if (descriptor) {
      descriptors.set(key, descriptor);
    }
  });

  return descriptors;
}

function ensureBuiltinBaseline(): void {
  if (hostBuiltinSnapshots.length > 0) {
    return;
  }

  const globals = globalThis as unknown as Record<string, unknown>;

  const add = (name: string, value: unknown): void => {
    const isTarget = (typeof value === 'object' && value !== null) || typeof value === 'function';

    if (!isTarget || hostBuiltinSnapshotByName.has(name)) {
      return;
    }

    const target = value as object;
    let prototype: object | null = null;
    let descriptors: Map<PropertyKey, PropertyDescriptor>;

    try {
      prototype = Object.getPrototypeOf(target) as object | null;
      descriptors = collectOwnDescriptors(target);
    } catch {
      return;
    }

    const snapshot: BuiltinTargetSnapshot = { name, target, prototype, descriptors };

    hostBuiltinSnapshots.push(snapshot);
    hostBuiltinSnapshotByName.set(name, snapshot);
  };

  const constructorNames = [
    'Object',
    'Function',
    'Array',
    'String',
    'Number',
    'Boolean',
    'Symbol',
    'BigInt',
    'RegExp',
    'Date',
    'Promise',
    'Error',
    'TypeError',
    'RangeError',
    'SyntaxError',
    'ReferenceError',
    'EvalError',
    'URIError',
    'Map',
    'Set',
    'WeakMap',
    'WeakSet',
    'ArrayBuffer',
    'DataView',
  ];

  constructorNames.forEach((name) => {
    const ctor = globals[name];

    if (typeof ctor !== 'function') {
      return;
    }

    add(name, ctor);

    let prototype: unknown = undefined;

    try {
      prototype = (ctor as { prototype?: unknown }).prototype;
    } catch {
      prototype = undefined;
    }

    add(`${name}.prototype`, prototype);
  });

  ['JSON', 'Math', 'Reflect'].forEach((name) => add(name, globals[name]));

  try {
    const uint8 = globals.Uint8Array;

    if (typeof uint8 === 'function') {
      const typedArrayPrototype = (uint8 as { prototype?: object }).prototype;

      if (typedArrayPrototype) {
        add('TypedArray.prototype', Object.getPrototypeOf(typedArrayPrototype));
      }
    }
  } catch {
    // 运行时缺少 TypedArray 时忽略
  }

  const addIteratorPrototype = (name: string, readIterator: () => object): void => {
    try {
      add(name, Object.getPrototypeOf(readIterator()));
    } catch {
      // 运行时缺少对应迭代器原型时忽略
    }
  };

  addIteratorPrototype('ArrayIterator.prototype', () => [][Symbol.iterator]());
  addIteratorPrototype('StringIterator.prototype', () => ''[Symbol.iterator]());
  addIteratorPrototype('MapIterator.prototype', () => new Map()[Symbol.iterator]());
  addIteratorPrototype('SetIterator.prototype', () => new Set()[Symbol.iterator]());
}

function describeBuiltinKey(key: PropertyKey): string {
  return typeof key === 'symbol' ? key.toString() : String(key);
}

interface BuiltinTargetStartState {
  keys: PropertyKey[];
  /** 本轮执行前已存在的非基线属性（如宿主后加的内建属性），恢复时必须保留 */
  extras: Map<PropertyKey, PropertyDescriptor>;
}

interface BuiltinRoundStartState {
  targets: Map<string, BuiltinTargetStartState>;
}

function readOwnPropertyKeys(target: object): PropertyKey[] | null {
  try {
    return [...Object.getOwnPropertyNames(target), ...Object.getOwnPropertySymbols(target)];
  } catch {
    return null;
  }
}

/** 采集本轮脚本执行前的内建对象状态：只记录键集合与非基线宿主属性，不复制全量描述符 */
function captureBuiltinRoundStartState(): BuiltinRoundStartState {
  const targets = new Map<string, BuiltinTargetStartState>();

  hostBuiltinSnapshots.forEach((snapshot) => {
    const keys = readOwnPropertyKeys(snapshot.target);

    if (!keys) {
      return;
    }

    const extras = new Map<PropertyKey, PropertyDescriptor>();

    keys.forEach((key) => {
      if (snapshot.descriptors.has(key)) {
        return;
      }

      try {
        const descriptor = Object.getOwnPropertyDescriptor(snapshot.target, key);

        if (descriptor) {
          extras.set(key, descriptor);
        }
      } catch {
        // 读取失败按不存在处理
      }
    });

    targets.set(snapshot.name, {
      keys,
      extras,
    });
  });

  return { targets };
}

function groupBuiltinEntries(
  entries?: readonly ScriptBuiltinEntry[],
): Map<string, Map<PropertyKey, PropertyDescriptor>> {
  const grouped = new Map<string, Map<PropertyKey, PropertyDescriptor>>();

  (entries ?? []).forEach((entry) => {
    let target = grouped.get(entry.target);

    if (!target) {
      target = new Map();
      grouped.set(entry.target, target);
    }

    target.set(entry.key, entry.descriptor);
  });

  return grouped;
}

function isWindowStringMethodKey(
  targetName: string,
  key: PropertyKey,
  baseline: PropertyDescriptor | undefined,
): boolean {
  return (
    targetName === 'String.prototype' &&
    !baseline &&
    typeof key === 'string' &&
    (key === 'getBytes' || key === 'toCharArray')
  );
}

function containsCryptoJsNode(value: unknown, depth = 0): boolean {
  if ((typeof value !== 'object' || value === null) && typeof value !== 'function') {
    return false;
  }

  if (isCryptoJsGraphNode(value)) {
    return true;
  }

  if (depth >= 2 || typeof value === 'function') {
    return false;
  }

  if (Array.isArray(value) && value.length > 32) {
    return false;
  }

  let keys: string[] = [];

  try {
    keys = Object.keys(value as object);
  } catch {
    return false;
  }

  for (const key of keys.slice(0, 32)) {
    try {
      const descriptor = Object.getOwnPropertyDescriptor(value as object, key);

      if (
        descriptor &&
        'value' in descriptor &&
        containsCryptoJsNode(descriptor.value, depth + 1)
      ) {
        return true;
      }
    } catch {
      // 忽略不可读取的属性
    }
  }

  return false;
}

function descriptorReferencesTarget(descriptor: PropertyDescriptor): boolean {
  if ('value' in descriptor && containsCryptoJsNode(descriptor.value)) {
    return true;
  }

  return (
    (typeof descriptor.get === 'function' && containsCryptoJsNode(descriptor.get)) ||
    (typeof descriptor.set === 'function' && containsCryptoJsNode(descriptor.set))
  );
}

function upsertScopeBuiltinEntry(
  scope: ScriptGlobalScope,
  target: string,
  key: PropertyKey,
  descriptor: PropertyDescriptor,
): void {
  const entries = scope.builtinEntries ?? (scope.builtinEntries = []);
  const index = entries.findIndex((entry) => entry.target === target && entry.key === key);

  if (index >= 0) {
    entries[index] = { target, key, descriptor };
  } else {
    entries.push({ target, key, descriptor });
  }

  if (descriptorReferencesTarget(descriptor)) {
    scope.cryptoJsAliased = true;
  }
}

function removeScopeBuiltinEntry(scope: ScriptGlobalScope, target: string, key: PropertyKey): void {
  if (!scope.builtinEntries) {
    return;
  }

  const index = scope.builtinEntries.findIndex(
    (entry) => entry.target === target && entry.key === key,
  );

  if (index >= 0) {
    scope.builtinEntries.splice(index, 1);
  }
}

function restoreBuiltinDescriptor(
  target: object,
  targetName: string,
  key: PropertyKey,
  desired: PropertyDescriptor,
  current: PropertyDescriptor | undefined,
  onWarning?: (message: string) => void,
): void {
  try {
    if (!current || current.configurable) {
      Object.defineProperty(target, key, desired);
      return;
    }

    if ('value' in desired && 'value' in current && current.writable) {
      Object.defineProperty(target, key, { ...current, value: desired.value });
      return;
    }
  } catch {
    // 落到统一告警
  }

  onWarning?.(`内置对象 ${targetName}.${describeBuiltinKey(key)} 被书源脚本修改且无法恢复`);
}

/**
 * 以本轮执行前状态为基线，采集脚本对内建原型/内置对象的修改并合并进作用域，
 * 随后把内建对象恢复到本轮执行前状态。
 *
 * 只处理本轮实际出现变化的键；执行前已存在于内建对象上的非基线宿主属性
 * （如宿主后加的内建方法）会被保留，不再被无条件当成脚本新增键删除。
 */
function commitBuiltinChanges(
  scope: ScriptGlobalScope,
  roundStart: BuiltinRoundStartState,
  libEntries?: readonly ScriptBuiltinEntry[],
  onWarning?: (message: string) => void,
): void {
  const sourceApplied = groupBuiltinEntries(scope.builtinEntries);
  const libApplied = groupBuiltinEntries(libEntries);

  hostBuiltinSnapshots.forEach((snapshot) => {
    const start = roundStart.targets.get(snapshot.name);

    if (!start) {
      return;
    }

    const target = snapshot.target;

    try {
      if (snapshot.prototype && Object.getPrototypeOf(target) !== snapshot.prototype) {
        Object.setPrototypeOf(target, snapshot.prototype);
      }
    } catch {
      onWarning?.(`内置原型 ${snapshot.name} 的原型链被书源脚本修改且无法恢复`);
    }

    const currentKeys = readOwnPropertyKeys(target);

    if (!currentKeys) {
      return;
    }

    const current = new Map<PropertyKey, PropertyDescriptor>();

    currentKeys.forEach((key) => {
      try {
        const descriptor = Object.getOwnPropertyDescriptor(target, key);

        if (descriptor) {
          current.set(key, descriptor);
        }
      } catch {
        // 忽略无法读取的属性
      }
    });

    const sourceEntries = sourceApplied.get(snapshot.name);
    const libEntriesByName = libApplied.get(snapshot.name);

    // 1. 识别脚本本轮新增或改写的属性，合并进当前作用域
    current.forEach((descriptor, key) => {
      const baseline = snapshot.descriptors.get(key);
      const extra = start.extras.get(key);
      const sourceBaseline = sourceEntries?.get(key);
      const libBaseline = libEntriesByName?.get(key);
      const expected = sourceBaseline ?? libBaseline ?? extra ?? baseline;

      if (expected && descriptorsEqual(expected, descriptor)) {
        return;
      }

      if (isWindowStringMethodKey(snapshot.name, key, baseline)) {
        return;
      }

      upsertScopeBuiltinEntry(scope, snapshot.name, key, descriptor);
    });

    // 2. 脚本删除了作用域此前重放的内建属性时，从作用域中移除对应条目
    if (sourceEntries) {
      sourceEntries.forEach((_descriptor, key) => {
        if (!current.has(key)) {
          removeScopeBuiltinEntry(scope, snapshot.name, key);
        }
      });
    }

    // 3. 恢复到本轮执行前状态：保留非基线宿主属性，移除脚本与作用域重放的改动
    current.forEach((descriptor, key) => {
      const startDescriptor = start.extras.get(key) ?? snapshot.descriptors.get(key);

      if (!startDescriptor) {
        if (!descriptor.configurable) {
          onWarning?.(
            `内置对象 ${snapshot.name}.${describeBuiltinKey(key)} 被书源脚本新增且无法恢复`,
          );
          return;
        }

        try {
          Reflect.deleteProperty(target, key);
        } catch {
          onWarning?.(
            `内置对象 ${snapshot.name}.${describeBuiltinKey(key)} 被书源脚本新增且无法恢复`,
          );
        }
        return;
      }

      if (descriptorsEqual(startDescriptor, descriptor)) {
        return;
      }

      restoreBuiltinDescriptor(target, snapshot.name, key, startDescriptor, descriptor, onWarning);
    });

    start.keys.forEach((key) => {
      if (current.has(key)) {
        return;
      }

      const startDescriptor = start.extras.get(key) ?? snapshot.descriptors.get(key);

      if (!startDescriptor) {
        return;
      }

      restoreBuiltinDescriptor(target, snapshot.name, key, startDescriptor, undefined, onWarning);
    });
  });
}

function applyBuiltinEntries(entries?: ScriptBuiltinEntry[]): void {
  if (!entries || entries.length === 0) {
    return;
  }

  entries.forEach((entry) => {
    const snapshot = hostBuiltinSnapshotByName.get(entry.target);

    if (!snapshot) {
      return;
    }

    try {
      Object.defineProperty(snapshot.target, entry.key, entry.descriptor);
    } catch {
      // 属性被锁定时忽略，执行结束后的基线恢复会再兜底
    }
  });
}

function writeGlobalDescriptor(key: string, descriptor: PropertyDescriptor): void {
  const globals = globalThis as unknown as Record<string, unknown>;

  try {
    Object.defineProperty(globals, key, descriptor);
    return;
  } catch {
    // 非可配置的 var/function 全局只能修改值
  }

  try {
    const current = Object.getOwnPropertyDescriptor(globals, key);

    if (!current || current.writable) {
      globals[key] = descriptor.value;
    }
  } catch {
    // 宿主锁定的全局属性无法恢复，忽略
  }
}

/** 清理单个受管全局键：宿主原有键恢复原描述符，脚本新增键删除或置 undefined */
function clearManagedGlobal(key: string): void {
  const globals = globalThis as unknown as Record<string, unknown>;
  const baseline = hostBaselineDescriptors.get(key);

  if (baseline) {
    writeGlobalDescriptor(key, baseline);
    return;
  }

  try {
    Reflect.deleteProperty(globals, key);
  } catch {
    // 忽略不可删除的全局绑定
  }

  const current = Object.getOwnPropertyDescriptor(globals, key);

  if (current && !current.configurable && current.writable) {
    try {
      Object.defineProperty(globals, key, { ...current, value: undefined });
    } catch {
      // 极端情况下无法置空，保持原状
    }
  }
}

function deactivateManagedGlobals(): void {
  managedGlobalKeys.forEach((key) => clearManagedGlobal(key));
}

function applyScope(scope: ScriptGlobalScope): void {
  scope.entries.forEach((entry, key) => {
    // 宿主桥接对象优先，不被作用域快照覆盖
    if (HOST_GLOBAL_KEY_SET.has(key)) {
      return;
    }

    writeGlobalDescriptor(key, entry.descriptor);
  });
  applyBuiltinEntries(scope.builtinEntries);
}

function snapshotGlobalDescriptors(): Map<string, PropertyDescriptor> {
  const globals = globalThis as unknown as Record<string, unknown>;
  const snapshot = new Map<string, PropertyDescriptor>();

  Object.getOwnPropertyNames(globals).forEach((key) => {
    // 宿主注入键由 backup 单独恢复，作用域捕获也跳过它们，不进入快照
    if (HOST_GLOBAL_KEY_SET.has(key)) {
      return;
    }

    const descriptor = Object.getOwnPropertyDescriptor(globals, key);

    if (descriptor) {
      snapshot.set(key, descriptor);
    }
  });

  return snapshot;
}

const SCOPE_ESTIMATE_NODE_LIMIT = 2000;
const SCOPE_ESTIMATE_DEPTH_LIMIT = 4;

/** 估算作用域条目值占用的字节数，超过 maxBytes 时尽早返回，避免深遍历大对象 */
function estimateScopeValueBytes(value: unknown, maxBytes: number): number {
  if (typeof value === 'function') {
    return 0;
  }

  if (typeof value === 'string') {
    return value.length * 2;
  }

  if (value === null || typeof value !== 'object') {
    return 16;
  }

  try {
    if (ArrayBuffer.isView(value)) {
      return 32 + (value as ArrayBufferView).byteLength;
    }

    if (value instanceof ArrayBuffer) {
      return 32 + value.byteLength;
    }
  } catch {
    return 64;
  }

  let bytes = 32;
  const seen = new WeakSet<object>();
  const stack: { value: object; depth: number }[] = [{ value, depth: 0 }];
  let nodes = 0;

  while (stack.length > 0) {
    const item = stack.pop();

    if (!item) {
      break;
    }

    if (item.depth > SCOPE_ESTIMATE_DEPTH_LIMIT || nodes > SCOPE_ESTIMATE_NODE_LIMIT) {
      bytes += 1024;

      if (bytes > maxBytes) {
        return bytes;
      }

      continue;
    }

    if (seen.has(item.value)) {
      continue;
    }

    seen.add(item.value);
    nodes += 1;

    let keys: PropertyKey[] | null = null;

    try {
      keys = readOwnPropertyKeys(item.value);
    } catch {
      keys = null;
    }

    if (!keys) {
      bytes += 64;
      continue;
    }

    bytes += keys.length * 24;

    if (bytes > maxBytes) {
      return bytes;
    }

    for (const key of keys) {
      let descriptor: PropertyDescriptor | undefined;

      try {
        descriptor = Object.getOwnPropertyDescriptor(item.value, key);
      } catch {
        continue;
      }

      if (!descriptor || descriptor.get || descriptor.set) {
        bytes += 32;
        continue;
      }

      const child = descriptor.value;

      if (typeof child === 'function') {
        continue;
      }

      if (typeof child === 'string') {
        bytes += child.length * 2;
      } else if (child && typeof child === 'object') {
        try {
          if (ArrayBuffer.isView(child)) {
            bytes += 32 + (child as ArrayBufferView).byteLength;
          } else if (child instanceof ArrayBuffer) {
            bytes += 32 + child.byteLength;
          } else {
            stack.push({ value: child, depth: item.depth + 1 });
          }
        } catch {
          bytes += 64;
        }
      } else {
        bytes += 16;
      }

      if (bytes > maxBytes) {
        return bytes;
      }
    }
  }

  return bytes;
}

/** 超出条目数或总字节预算时，按插入顺序淘汰最旧的条目（优先非函数条目） */
function pruneScopeEntries(scope: ScriptGlobalScope): void {
  let totalBytes = 0;

  scope.entries.forEach((entry) => {
    totalBytes += entry.bytes ?? 0;
  });

  while (scope.entries.size > SCOPE_ENTRY_LIMIT || totalBytes > SCOPE_TOTAL_BYTES) {
    let victimKey: string | null = null;
    let victimBytes = 0;

    for (const [key, entry] of scope.entries) {
      if (typeof entry.descriptor.value === 'function') {
        continue;
      }

      victimKey = key;
      victimBytes = entry.bytes ?? 0;
      break;
    }

    if (victimKey === null) {
      const oldest = scope.entries.keys().next();

      if (oldest.done) {
        break;
      }

      victimKey = oldest.value;
      victimBytes = scope.entries.get(victimKey)?.bytes ?? 0;
    }

    scope.entries.delete(victimKey);
    totalBytes -= victimBytes;
  }
}

/**
 * 捕获本轮脚本对作用域快照的修改。
 *
 * 只记录相对执行前快照发生变化的全局键；未变化的宿主键、jsLib 键不会写进书源作用域。
 */
function captureScopeChanges(
  scope: ScriptGlobalScope,
  before: Map<string, PropertyDescriptor>,
): void {
  const globals = globalThis as unknown as Record<string, unknown>;
  const present = new Set<string>();

  Object.getOwnPropertyNames(globals).forEach((key) => {
    if (HOST_GLOBAL_KEY_SET.has(key)) {
      return;
    }

    const descriptor = Object.getOwnPropertyDescriptor(globals, key);

    if (!descriptor) {
      return;
    }

    present.add(key);

    const previous = before.get(key);

    if (previous && descriptorsEqual(previous, descriptor)) {
      return;
    }

    const baseline = hostBaselineDescriptors.get(key);

    if (baseline && descriptorsEqual(baseline, descriptor)) {
      // 脚本把宿主全局改回原值时不再保留作用域覆盖
      scope.entries.delete(key);
      return;
    }

    const value = descriptor.value;
    const isFunction = typeof value === 'function';
    const bytes = isFunction
      ? 0
      : estimateScopeValueBytes(value, Math.min(SCOPE_VALUE_MAX_BYTES, SCOPE_TOTAL_BYTES));

    managedGlobalKeys.add(key);

    // 非函数的大对象（响应 HTML/JSON、大数组）不持久化到作用域，避免内存长期驻留
    if (!isFunction && bytes > SCOPE_VALUE_MAX_BYTES) {
      scope.entries.delete(key);
      return;
    }

    // 重新插入以刷新 Map 顺序，便于超限时优先淘汰最旧条目
    scope.entries.delete(key);
    scope.entries.set(key, { descriptor, baseline: baseline !== undefined, bytes });

    if (containsCryptoJsNode(value)) {
      scope.cryptoJsAliased = true;
    }
  });

  Array.from(scope.entries.keys()).forEach((key) => {
    if (!present.has(key)) {
      // 脚本主动 delete 掉的全局从作用域快照中移除
      scope.entries.delete(key);
    }
  });

  pruneScopeEntries(scope);
}

function isManagedKeyReferenced(key: string): boolean {
  for (const scope of sourceScopes.values()) {
    if (scope.entries.has(key)) {
      return true;
    }
  }

  for (const scope of libScopes.values()) {
    if (scope.entries.has(key)) {
      return true;
    }
  }

  return false;
}

/** 作用域淘汰或失效后，清掉不再被任何作用域引用的全局键 */
function releaseScopeEntries(scope: ScriptGlobalScope): void {
  scope.entries.forEach((_entry, key) => {
    if (!isManagedKeyReferenced(key)) {
      clearManagedGlobal(key);
      managedGlobalKeys.delete(key);
    }
  });
  scope.entries.clear();
}

function pruneManagedGlobals(): void {
  Array.from(managedGlobalKeys).forEach((key) => {
    if (!isManagedKeyReferenced(key)) {
      managedGlobalKeys.delete(key);
    }
  });
}

/**
 * 清空某个书源 URL 对应的脚本作用域。
 *
 * 书源 mainJs 被编辑后，旧版本顶层声明的函数会残留在书源作用域里，
 * 新版本删掉的函数仍能被 typeof 命中；清空后下一次执行按新脚本重新建立作用域。
 */
export function resetSourceScriptScope(sourceUrl: string): void {
  const key = sourceUrl.trim();

  if (!key) {
    return;
  }

  const existing = sourceScopes.get(key);

  if (!existing) {
    return;
  }

  sourceScopes.delete(key);
  releaseScopeEntries(existing);
}

function getSourceScope(key: string): ScriptGlobalScope {
  const existing = sourceScopes.get(key);

  if (existing) {
    // 访问即刷新 LRU 顺序
    sourceScopes.delete(key);
    sourceScopes.set(key, existing);
    return existing;
  }

  if (sourceScopes.size >= SOURCE_SCOPE_LIMIT) {
    const oldest = sourceScopes.keys().next();

    if (!oldest.done) {
      const evicted = sourceScopes.get(oldest.value);
      sourceScopes.delete(oldest.value);

      if (evicted) {
        releaseScopeEntries(evicted);
      }
    }
  }

  const scope: ScriptGlobalScope = { entries: new Map(), builtinEntries: [] };
  sourceScopes.set(key, scope);
  return scope;
}

/**
 * 取得或加载 jsLib 共享作用域（按 md5(jsLib) 缓存，同一 jsLib 只加载一次）。
 *
 * 加载时宿主对象已经注入，jsLib 顶层可以直接使用 java/source；加载完成后
 * 记录它声明/修改的全局键，供后续执行按需恢复。
 */
function ensureLibScope(lib: string, guard: ScriptRuntimeGuard): ScriptGlobalScope | null {
  if (!lib.trim()) {
    return null;
  }

  const key = md5Hex(lib);
  const existing = libScopes.get(key);

  if (existing) {
    libScopes.delete(key);
    libScopes.set(key, existing);
    return existing;
  }

  if (libScopes.size >= LIB_SCOPE_LIMIT) {
    const oldest = libScopes.keys().next();

    if (!oldest.done) {
      const evicted = libScopes.get(oldest.value);
      libScopes.delete(oldest.value);

      if (evicted) {
        releaseScopeEntries(evicted);
      }
    }
  }

  const scope: ScriptGlobalScope = { entries: new Map(), builtinEntries: [] };
  const before = snapshotGlobalDescriptors();
  const roundStart = captureBuiltinRoundStartState();

  guard.check();

  try {
    hostEvalSource(hoisted(lib));
  } catch (error) {
    // 加载失败的 jsLib 可能留下半截全局绑定，先清理再抛出
    const failed: ScriptGlobalScope = { entries: new Map(), builtinEntries: [] };
    captureScopeChanges(failed, before);
    releaseScopeEntries(failed);
    commitBuiltinChanges(failed, roundStart);
    throw error;
  }

  captureScopeChanges(scope, before);
  commitBuiltinChanges(scope, roundStart);
  libScopes.set(key, scope);

  return scope;
}

/** source.refreshJSLib：失效当前书源 jsLib 缓存，下一轮/下一次执行重新加载 */
function invalidateLibScope(lib: string): void {
  if (!lib.trim()) {
    return;
  }

  // 正在执行的脚本仍会用到本轮已挂载的 jsLib 全局，这里只删除缓存条目，
  // 本轮结束时统一清理全局键，下一次执行按 md5 重新加载。
  libScopes.delete(md5Hex(lib));
}

function executeOnce(context: ExecutionContext): { value: unknown; gInt: unknown } {
  const { input, guard, deterministic } = context;
  const host = createHostObjects(context);

  // 每轮重放从 1 重新编号随机调用序号；已缓存结果在 run 级复用（缺口 62）
  deterministic?.beginRound();

  const chapterTitle = input.values.chapter?.title;
  const warn = (message: string): void => {
    if (context.options.onWarning) {
      context.options.onWarning(message);
    } else {
      context.options.onLog?.(message);
    }
  };
  const injected: Record<string, unknown> = {
    ...host,
    // CryptoJS 与 Legado SharedJsScope 一致：jsLib 与所有规则脚本都要能看到，
    // 改为执行期间的按需访问器，未访问的脚本不初始化也不恢复整棵对象图。
    result: input.values.result,
    baseUrl: input.values.baseUrl ?? '',
    key: input.values.key ?? '',
    searchKey: input.values.searchKey ?? input.values.key ?? '',
    url: input.values.url ?? '',
    page:
      input.values.page === undefined || input.values.page === null
        ? 1
        : normalizeInjectedPage(input.values.page),
    chapters: input.values.chapters,
    paraIndex: input.values.paraIndex,
    paraData: input.values.paraData,
    reviewId: input.values.reviewId ?? '',
    index: input.values.index ?? 0,
    gInt: input.values.gInt ?? 0,
    title: input.values.title ?? (typeof chapterTitle === 'string' ? chapterTitle : ''),
    nextChapterUrl: input.values.nextChapterUrl ?? '',
    fromBookInfo: input.values.fromBookInfo === true,
    isLongClick: input.values.isLongClick === true,
    event: input.values.event ?? '',
    __loginState: input.values.__loginState ?? '',
    __loginAction: input.values.__loginAction ?? '',
    __loginForm: input.values.__loginForm ?? '',
  };

  if (input.values.event === 'startShelfRefresh' || input.values.event === 'endShelfRefresh') {
    injected.book = null;
    injected.chapter = null;
  }

  return executeInScriptScope(input.code, injected, guard, { input, deterministic, warn });
}

/** 纯表达式共用全局与内建对象的隔离逻辑，不挂载书源的宿主方法或共享作用域。 */
function executeInScriptScope(
  code: string,
  injected: Record<string, unknown>,
  guard: ScriptRuntimeGuard,
  source?: {
    input: LegadoScriptInput;
    deterministic: DeterministicScriptContext | null;
    warn: (message: string) => void;
  },
): { value: unknown; gInt: unknown } {
  const globals = globalThis as unknown as Record<string, unknown>;
  const deterministic = source?.deterministic;
  const warn = source?.warn ?? (() => undefined);

  // 预抓宿主安全随机源：按需初始化 CryptoJS 时脚本窗口内 globalThis.crypto 已被隐藏
  captureHostCryptoRandomSource();
  ensureHostBaseline();
  // 兜底清理上一次异常中断可能残留的作用域全局
  deactivateManagedGlobals();

  // 记录本轮执行前的内建对象状态（含宿主后加的非基线属性），作为恢复基线
  const roundBuiltinStart = captureBuiltinRoundStartState();

  const backup = new Map<string, { exists: boolean; value: unknown }>();
  // 单次同步执行不能占满包含网络等待在内的整轮预算。使用宿主时钟，避免脚本冻结时间。
  // 窗口上限受脚本总超时约束，窗口触发的错误会说明窗口与配置超时的关系。
  const sliceMs = Math.min(guard.timeoutMs, SYNC_SLICE_MS);
  const sliceEnd = hostDateNow() + sliceMs;
  let loopTicks = 0;
  let loopError: unknown;
  const checkLoop = () => {
    if (loopError) throw loopError;
    if ((loopTicks++ & 255) !== 0) return;
    try {
      guard.check();

      if (hostDateNow() >= sliceEnd) {
        throw sliceMs < guard.timeoutMs
          ? new ScriptTimeoutError(guard.timeoutMs, sliceMs)
          : new ScriptTimeoutError(guard.timeoutMs);
      }
    } catch (error) {
      loopError = error;
      throw error;
    }
  };
  const hostOverrides = new Map<string, unknown>([[LOOP_CHECK_KEY, checkLoop]]);

  if (hostEval) {
    const evalGuard = createEvalGuard(hostEval, globals);
    hostOverrides.set(EVAL_CHECK_KEY, evalGuard);
    hostOverrides.set('eval', evalGuard.indirect);
  }

  if (hostFunctionCtor) {
    hostOverrides.set('Function', createWrappedFunction(hostFunctionCtor));
  }

  const cryptoJsBefore = Object.getOwnPropertyDescriptor(globals, 'CryptoJS');
  let cryptoJsTouched = false;

  HOST_GLOBAL_KEYS.forEach((key) => {
    if (key === 'CryptoJS') {
      return;
    }

    backup.set(key, { exists: key in globals, value: globals[key] });

    if (hostOverrides.has(key)) {
      globals[key] = hostOverrides.get(key);
    } else if (key !== 'eval' && key !== 'Function') {
      globals[key] = injected[key];
    }
  });

  // CryptoJS 按需初始化：首次访问时才求值内嵌源码并物化为普通数据属性
  const installCryptoJsGlobal = (): void => {
    try {
      Object.defineProperty(globals, 'CryptoJS', {
        configurable: true,
        enumerable: true,
        get() {
          cryptoJsTouched = true;
          const cryptoJs = getCryptoJs(warn);

          Object.defineProperty(globals, 'CryptoJS', {
            value: cryptoJs,
            writable: true,
            configurable: true,
            enumerable: true,
          });

          return cryptoJs;
        },
        set(value: unknown) {
          cryptoJsTouched = true;
          Object.defineProperty(globals, 'CryptoJS', {
            value,
            writable: true,
            configurable: true,
            enumerable: true,
          });
        },
      });
    } catch {
      // 宿主存在不可配置的同名属性时退回直接注入
      cryptoJsTouched = true;

      try {
        globals['CryptoJS'] = getCryptoJs(warn);
      } catch {
        // 忽略不可写全局属性
      }
    }
  };

  installCryptoJsGlobal();

  // Node 等环境里的 globalThis.crypto 是只读 getter，书源若写 var crypto = ... 会静默失败。
  // 执行期间换成可写属性，结束后恢复原定义。
  const cryptoDescriptor = Object.getOwnPropertyDescriptor(globals, 'crypto');
  let overrideCrypto = false;

  if (
    !deterministic &&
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

  let restoreStringMethods: (() => void) | null = null;
  let restoreDeterministicGlobals: (() => void) | null = null;
  let sourceScope: ScriptGlobalScope | null = null;
  let activeLibScope: ScriptGlobalScope | null = null;
  let preDescriptors: Map<string, PropertyDescriptor> | null = null;

  if (deterministic) {
    // 缺口 62：脚本窗口内注入确定性 Date / Math.random / crypto 与 CryptoJS 随机字来源，
    // 使随机与时间派生的签名在重放轮次间一致；finally 中恢复宿主原始定义。
    restoreDeterministicGlobals = installDeterministicGlobals(deterministic);
  }

  try {
    // 字符串的 Java 风格方法只在脚本执行窗口内可用，结束后立即还原，
    // 避免改写宿主 String.prototype 或把污染带到其它请求。
    restoreStringMethods = installJavaStringMethods();

    guard.check();

    // jsLib 共享作用域：存在时先按 md5 缓存加载/激活，再叠加书源自身作用域；
    // jsLib 顶层执行时只看到宿主桥接对象与已缓存的其它全局。
    if (source?.input.lib.trim()) {
      activeLibScope = ensureLibScope(source.input.lib, guard);

      if (activeLibScope) {
        applyScope(activeLibScope);
      }
    }

    if (source) {
      const sourceKey =
        source.input.sourceUrl?.trim() || source.input.sourceName?.trim() || 'unknown';
      sourceScope = getSourceScope(sourceKey);
      applyScope(sourceScope);
    } else {
      sourceScope = { entries: new Map() };
    }

    preDescriptors = snapshotGlobalDescriptors();

    // 间接 eval 让脚本运行在全局作用域：能拿到最后表达式完成值，
    // jsLib 里的 this.java、this.getToken() 也能命中全局宿主对象。
    // runScriptSource 内部按参考顺序包装并在编译期语法错时才降级。
    const value = runScriptSource(code, guard);
    if (loopError) throw loopError;

    // 脚本可能在执行期间修改 gInt（formatJs 依赖它跨章节累加），
    // 必须在 finally 恢复宿主全局前读取终值。
    return { value, gInt: globals.gInt };
  } catch (error) {
    // catch 早于 finally：此刻 globals.gInt 仍是脚本抛错瞬间写下的值。
    // formatJs 的脚本常先累加 gInt 再处理标题，失败章留下的终值必须能续接到下一章，
    // 否则后续章节编号会从上一章成功时的旧值继续累加而整体偏移。
    throw attachScriptGInt(loopError ?? error, globals.gInt);
  } finally {
    // 先恢复确定性注入的宿主全局：必须在采集作用域改动前还原 Date/Math.random/crypto，
    // 否则会被当作本轮脚本写入的改动记入作用域快照。
    restoreDeterministicGlobals?.();
    // 再恢复内置原型：下面的宿主全局恢复在脚本锁死属性时可能抛错。
    restoreStringMethods?.();

    // 脚本对内置原型与内置对象的修改不在 globalThis 自有属性快照里：
    // 以本轮执行前状态为基线采集进作用域并恢复，保留宿主后加的非基线内建属性。
    try {
      if (sourceScope) {
        commitBuiltinChanges(sourceScope, roundBuiltinStart, activeLibScope?.builtinEntries, warn);
      } else {
        const discarded: ScriptGlobalScope = { entries: new Map(), builtinEntries: [] };
        commitBuiltinChanges(discarded, roundBuiltinStart, undefined, warn);
      }
    } catch {
      // 采集中断不影响后续宿主全局恢复
    }

    // 捕获本轮脚本写入的全局（异常中断前已声明的也保留，供同书源后续执行复用）
    if (sourceScope && preDescriptors) {
      try {
        captureScopeChanges(sourceScope, preDescriptors);
      } catch {
        // 脚本把全局属性锁死时忽略捕获失败，不影响宿主恢复
      }
    }

    // CryptoJS 单例对象内部属性不会被 globalThis 快照覆盖：
    // 本轮访问过，或作用域中保存了 CryptoJS 别名（后续执行可能绕过 getter）时才恢复对象图。
    if (
      cryptoJsTouched ||
      sourceScope?.cryptoJsAliased === true ||
      activeLibScope?.cryptoJsAliased === true
    ) {
      try {
        restoreCryptoJsState();
      } catch {
        // 恢复失败时模块内部会丢弃缓存，下次取用重新求值
      }
    }

    HOST_GLOBAL_KEYS.forEach((key) => {
      const saved = backup.get(key);

      if (saved?.exists) {
        try {
          globals[key] = saved.value;
        } catch {
          // 忽略脚本锁定宿主键后的恢复失败
        }
      } else {
        try {
          delete globals[key];
        } catch {
          // 忽略不可删除的注入项
        }
      }
    });

    // CryptoJS 全局是执行期访问器或脚本改写后的数据属性，按执行前描述符恢复
    try {
      if (cryptoJsBefore) {
        Object.defineProperty(globals, 'CryptoJS', cryptoJsBefore);
      } else {
        Reflect.deleteProperty(globals, 'CryptoJS');
      }
    } catch {
      // 忽略无法恢复的全局绑定
    }

    // 执行结束从宿主 globalThis 清理所有脚本作用域全局，避免跨书源污染
    deactivateManagedGlobals();
    pruneManagedGlobals();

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

  if (Array.isArray(value) && !isCaptureRow(value)) {
    return value.map((item) => (item === undefined || item === null ? '' : item));
  }

  return value;
}

/** 一次宿主往返最多并行发送的请求数，避免批量抓取把连接打满 */
const SEND_CONCURRENCY = 6;

/** 收集本轮尚未打开完成的网页（按 key 去重） */
function collectUnresolvedBrowsers(
  pending: PendingBrowserError[],
  cache: Map<string, LegadoHttpResponse>,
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
  cache: Map<string, CachedBrowser>,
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

    const pageUrl = result.url || targetUrl;
    const cached: CachedBrowser = { url: pageUrl, status: 200, text: result.html ?? '' };

    // 弹层 Cookie 供本轮重新请求使用，同时缓存到重放调用点；不冒充 HTTP 响应头。
    if (context && context.enabledCookieJar !== false && result.cookie) {
      const cookies = toSetCookieList(result.cookie);

      if (cookies.length > 0) {
        cached.pageCookies = { url: pageUrl, values: cookies };
        applyResponseCookies(context.state, pageUrl, cookies);
      }
    }

    const refetch = item.request.refetchAfterSuccess !== false;
    const canRefetch =
      refetch &&
      Boolean(result.html || result.url || result.cookie) &&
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

        cached.url = response.url || targetUrl;
        cached.headers = response.headers;
        cached.headerEntries = response.headerEntries;
        cached.setCookie = response.setCookie;
        if (response.text) {
          cached.text = response.text;
        }
      } catch {
        // 重新请求失败时回退到弹层返回的 HTML
      }
    }

    cache.set(item.key, cached);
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
      if (isScriptAbortError(error)) {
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

/** 并行取回本轮登记的请求，只缓存响应；Cookie 由脚本命中缓存时按调用顺序写入。 */
async function sendPending(
  items: PendingHttpError[],
  cache: Map<string, LegadoHttpResponse>,
  send: LegadoHttpSender,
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
          const startedAt = hostDateNow();
          const response = await send(
            attempt === 0 ? item.request : { ...item.request, skipRateLimit: true },
            { signal },
          );
          const callTimeMs = response.callTimeMs ?? hostDateNow() - startedAt;
          cache.set(item.key, { ...response, callTimeMs });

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
          // ajaxTestAll 读这个字段作为失败错误码，按异常类型映射到 -1..-7
          callTimeMs: classifyRequestFailure(lastError),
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

const JSONPATH_SCRIPT_FORBIDDEN =
  /[;{}]|\b(?:while|for|do|if|else|switch|try|catch|function|class|return|throw|new|eval)\b/;

/** 普通 JSONPath 没有外层 JS 轮次。复用解释器的全局隔离与守卫，禁止同步索引发包。 */
export function createJsonPathScriptRunner(
  limits: Pick<LegadoScriptOptions, 'signal' | 'timeoutMs'> = {},
): JsonPathScriptRunner {
  return (expression, scope) => {
    const guard = createScriptRuntimeGuard(limits);
    guard.check();
    const offset = lengthIndex(expression, scope);
    if (offset !== undefined || !expression.trim() || JSONPATH_SCRIPT_FORBIDDEN.test(expression)) {
      return offset;
    }

    const code = '((current, root) => (' + expression + '))(result.current, result.root)';
    const outcome = executeInScriptScope(code, { result: scope }, guard);
    guard.check();
    return outcome.value;
  };
}

type ChapterSnapshot = Record<string, unknown> & {
  variableMap: Record<string, unknown>;
  bigVariableMap: Record<string, unknown>;
};

function snapshotChapter(chapter: Record<string, unknown>): ChapterSnapshot {
  return {
    ...chapter,
    variableMap: isRecord(chapter.variableMap) ? { ...chapter.variableMap } : {},
    bigVariableMap: isRecord(chapter.bigVariableMap) ? { ...chapter.bigVariableMap } : {},
  };
}

/** 只提交成功轮的增删改，保留规则变量视图持有的表引用和并发写入的其他键。 */
function commitChapterVariables(
  chapter: Record<string, unknown>,
  initial: ChapterSnapshot,
  finished: ChapterSnapshot,
): void {
  for (const field of ['variableMap', 'bigVariableMap'] as const) {
    const target = ensureVariableMapRecord(chapter, field);
    const before = initial[field];
    const after = finished[field];

    for (const key of Object.keys(before)) {
      if (!Object.prototype.hasOwnProperty.call(after, key)) {
        delete target[key];
      }
    }

    for (const [key, value] of Object.entries(after)) {
      if (value !== before[key]) {
        target[key] = value;
      }
    }
  }

  // putLyric / putDanmaku / putImgUrl 还会回写独立的章节列。
  for (const key of ['lyric', 'danmaku', 'imgUrl']) {
    if (finished[key] !== initial[key]) {
      Reflect.set(chapter, key, finished[key]);
    }
  }
}

async function runWithReplay(options: LegadoScriptOptions): Promise<LegadoScriptResult> {
  const maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const guard = createScriptRuntimeGuard(options);
  // 缺口 62：单次 run 起点冻结时间并建立随机/时间确定性上下文；
  // 传 deterministic: false 关闭，保持每次调用真实随机与真实时间。
  const deterministic =
    options.deterministic === false ? null : createDeterministicScriptContext(hostDateNow());
  // 所有挂起等待（网络、网页、WebView、验证码）前后都检查超时与取消信号
  const awaitWithGuard = async <T>(task: () => Promise<T>): Promise<T> => {
    guard.check();
    const result = await task();
    guard.check();
    return result;
  };
  // 用户交互等待（网页登录、验证码输入）只检查取消信号，等待耗时不计入脚本总超时预算
  const awaitInteractionWithGuard = async <T>(task: () => Promise<T>): Promise<T> => {
    guard.checkCancel();
    const startedAt = hostDateNow();

    try {
      const result = await task();
      guard.extend(hostDateNow() - startedAt);
      guard.checkCancel();
      return result;
    } catch (error) {
      guard.extend(hostDateNow() - startedAt);
      throw error;
    }
  };
  const initial = cloneSessionState(options.state);
  initial.locals = migrateScriptCache(initial.locals);
  const values = options.input.values;
  // 批量正文中 chapter、chapters[i] 与 result[i] 可以指向同一章。
  const initialChapters = new Map<Record<string, unknown>, ChapterSnapshot>();
  for (const chapter of [values.chapter, ...(values.chapters ?? [])]) {
    if (isRecord(chapter) && !initialChapters.has(chapter)) {
      initialChapters.set(chapter, snapshotChapter(chapter));
    }
  }

  if (options.stateSink) {
    options.stateSink.current = initial;
  }

  const cache = new Map<string, LegadoHttpResponse>();
  const login: LoginReplay | undefined = options.loginRequest
    ? { request: options.loginRequest, urls: [], responses: [] }
    : undefined;
  const browserCache = new Map<string, CachedBrowser>();
  const webViewCache = new Map<string, CachedWebView>();
  const verificationCache = new Map<string, CachedVerification>();
  // java.tick 的结果按调用序号跨重放轮次复用，避免重放把书源级计数器多加
  const tickCache = new Map<string, number>();
  const archives: ArchiveReplay = { decoded: [] };
  // 文章上下文按轮次从初始值克隆，重放时不会带着失败轮次的修改继续执行
  const initialArticle = options.input.values.rssArticle
    ? cloneRssArticleState(options.input.values.rssArticle)
    : undefined;

  for (let round = 1; round <= maxRounds; round += 1) {
    // 重放轮次之间检查超时/取消（同时兼容旧的 signal 中止语义）
    guard.check();

    const state = cloneSessionState(initial);

    // 每轮都把最新状态暴露给宿主：脚本抛错时走不到 4662 的 return，
    // 失败轮已写入的 Cookie / 会话变量只能靠这个引用取回。
    if (options.stateSink) {
      options.stateSink.current = state;
    }

    const roundArticle = initialArticle ? cloneRssArticleState(initialArticle) : undefined;
    const roundChapters = new Map<Record<string, unknown>, ChapterSnapshot>();
    initialChapters.forEach((snapshot, original) => {
      roundChapters.set(original, snapshotChapter(snapshot));
    });
    const chapters = values.chapters?.map((item) =>
      isRecord(item) ? roundChapters.get(item) : item,
    );
    const roundInput = {
      ...options.input,
      values: {
        ...values,
        // java.setContent 只在本轮成功后传给后续脚本，挂起重放仍从同一条目开始。
        ruleContent: values.ruleContent ? { ...values.ruleContent } : undefined,
        chapter: values.chapter ? roundChapters.get(values.chapter) : undefined,
        chapters,
        result: values.chapters && values.result === values.chapters ? chapters : values.result,
        rssArticle: roundArticle,
      },
    };
    const pending: PendingHttpError[] = [];
    const pendingBrowsers: PendingBrowserError[] = [];
    const pendingWebViews: PendingWebViewError[] = [];
    const pendingVerifications: PendingVerificationError[] = [];
    const messages: string[] = [];
    const actions: (() => void)[] = [];
    // 网络挂起可能被书源 catch，只有确定不再重放时才能把本轮正文交给批次。
    const chapterWrites = new Map<number, () => void>();
    const cacheContent = options.onCacheContent;
    const roundOptions: LegadoScriptOptions = {
      ...options,
      onCacheContent: cacheContent
        ? (chapter, text) => {
            // 挂起后的 catch / finally 只是在模拟同步执行，不能触发宿主回存。
            if (
              pending.length ||
              login?.pending ||
              archives.pending ||
              pendingBrowsers.length ||
              pendingWebViews.length ||
              pendingVerifications.length
            ) {
              return false;
            }
            return cacheContent(chapter, text, (index, write) => chapterWrites.set(index, write));
          }
        : undefined,
      // 先缓冲本轮提示：重放过程中的中间轮次会走脚本的失败分支，
      // 那些提示不该展示给用户，只有最终轮的结果才有意义。
      onToast: (message: string) => messages.push(message),
      // 非阻塞网页跳转也按脚本顺序只提交成功轮，等待型浏览器仍走挂起缓存。
      onOpenUrl: (url, title, html, pageOptions) => {
        actions.push(() => options.onOpenUrl?.(url, title, html, pageOptions));
      },
      onSourceAction: (action) => actions.push(() => options.onSourceAction?.(action)),
    };

    try {
      const outcome = await runExclusive(() =>
        executeOnce({
          input: roundInput,
          state,
          cache,
          counters: new Map(),
          pending,
          login,
          options: roundOptions,
          guard,
          browserCache,
          browserCounters: new Map(),
          pendingBrowsers,
          webViewCache,
          webViewCounters: new Map(),
          pendingWebViews,
          verificationCache,
          verificationCounters: new Map(),
          pendingVerifications,
          tickCache,
          archives,
          commitDelete: (remove) => actions.push(remove),
          chapterWrites,
          deterministic,
        }),
      );
      guard.check();
      const value = outcome.value;
      const roundGInt =
        typeof outcome.gInt === 'number' && Number.isFinite(outcome.gInt)
          ? outcome.gInt
          : undefined;

      // 异常可能被书源脚本自己的 try/catch 吞掉，导致执行"正常"结束，
      // 但请求其实还没发出去。这里补发本轮登记的请求并重放。
      if (archives.pending) throw new PendingArchive();
      if (login?.pending) {
        throw new PendingLoginCall();
      }
      const unresolved = collectUnresolved(pending, cache);

      if (unresolved.length > 0) {
        await awaitWithGuard(() =>
          sendPending(pickPending(unresolved), cache, options.send, options.signal),
        );
        continue;
      }

      const unresolvedBrowsers = collectUnresolvedBrowsers(pendingBrowsers, browserCache);

      if (unresolvedBrowsers.length > 0) {
        // 与 Legado 的同步语义一致：一次只等一个网页，
        // 后面的等待要等脚本真正执行到那里再打开。
        await awaitInteractionWithGuard(() =>
          openPendingBrowsers(unresolvedBrowsers.slice(0, 1), browserCache, options.openBrowser, {
            state,
            send: options.send,
            enabledCookieJar: options.enabledCookieJar !== false,
          }),
        );
        continue;
      }

      const unresolvedWebViews = collectUnresolvedWebViews(pendingWebViews, webViewCache);

      if (unresolvedWebViews.length > 0) {
        await awaitWithGuard(() =>
          runPendingWebViews(unresolvedWebViews, webViewCache, options.runWebView, options.signal),
        );
        continue;
      }

      const unresolvedVerifications = collectUnresolvedVerifications(
        pendingVerifications,
        verificationCache,
      );

      if (unresolvedVerifications.length > 0) {
        await awaitInteractionWithGuard(() =>
          runPendingVerifications(
            unresolvedVerifications,
            verificationCache,
            options.requestVerificationCode,
          ),
        );
        continue;
      }

      const normalized = normalizeValue(value);
      if (values.ruleContent && roundInput.values.ruleContent) {
        Object.assign(values.ruleContent, roundInput.values.ruleContent);
      }
      messages.forEach((message) => options.onToast?.(message));

      roundChapters.forEach((finished, original) => {
        const before = initialChapters.get(original);
        if (before) commitChapterVariables(original, before, finished);
      });

      chapterWrites.forEach((write) => write());
      chapterWrites.clear();
      actions.forEach((dispatch) => dispatch());

      return {
        value: normalized,
        state,
        rssArticle: roundArticle,
        rounds: round,
        ...(roundGInt !== undefined ? { gInt: roundGInt } : {}),
      };
    } catch (error) {
      if (
        error instanceof AppError &&
        (error.code === 'CANCELLED' || error.code === 'SCRIPT_TIMEOUT')
      ) {
        throw error;
      }

      if (archives.pending) {
        await awaitWithGuard(archives.pending);
        archives.pending = undefined;
        continue;
      }

      if (login?.pending) {
        await awaitWithGuard(login.pending);
        login.pending = undefined;
        continue;
      }

      if (error instanceof PendingHttpError) {
        const unresolved = collectUnresolved(pending, cache);

        if (unresolved.length === 0) {
          throw new AppError(
            'RULE_UNSUPPORTED',
            `书源脚本重复请求同一地址但未命中缓存：${error.request.url}`,
          );
        }

        await awaitWithGuard(() =>
          sendPending(pickPending(unresolved), cache, options.send, options.signal),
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

        await awaitInteractionWithGuard(() =>
          openPendingBrowsers(unresolved.slice(0, 1), browserCache, options.openBrowser, {
            state,
            send: options.send,
            enabledCookieJar: options.enabledCookieJar !== false,
          }),
        );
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

        await awaitWithGuard(() =>
          runPendingWebViews(unresolved, webViewCache, options.runWebView, options.signal),
        );
        continue;
      }

      if (error instanceof PendingVerificationError) {
        const unresolved = collectUnresolvedVerifications(pendingVerifications, verificationCache);

        if (unresolved.length === 0) {
          throw new AppError('RULE_UNSUPPORTED', '书源脚本重复请求图片验证码但未拿到结果');
        }

        await awaitInteractionWithGuard(() =>
          runPendingVerifications(unresolved, verificationCache, options.requestVerificationCode),
        );
        continue;
      }

      // 书源常用 try/catch 包住请求并在失败分支里连续换线，重试耗尽后
      // 对空值取属性会抛出普通异常。此时本轮登记的请求还没发出去，
      // 必须先补发并重放，否则目录这类多请求脚本永远拿不到数据。
      const unresolvedRequests = collectUnresolved(pending, cache);

      if (unresolvedRequests.length > 0) {
        await awaitWithGuard(() =>
          sendPending(pickPending(unresolvedRequests), cache, options.send, options.signal),
        );
        continue;
      }

      const unresolvedBrowserTasks = collectUnresolvedBrowsers(pendingBrowsers, browserCache);

      if (unresolvedBrowserTasks.length > 0) {
        await awaitInteractionWithGuard(() =>
          openPendingBrowsers(
            unresolvedBrowserTasks.slice(0, 1),
            browserCache,
            options.openBrowser,
            {
              state,
              send: options.send,
              enabledCookieJar: options.enabledCookieJar !== false,
            },
          ),
        );
        continue;
      }

      const unresolvedWebViewTasks = collectUnresolvedWebViews(pendingWebViews, webViewCache);

      if (unresolvedWebViewTasks.length > 0) {
        await awaitWithGuard(() =>
          runPendingWebViews(
            unresolvedWebViewTasks,
            webViewCache,
            options.runWebView,
            options.signal,
          ),
        );
        continue;
      }

      const unresolvedVerificationTasks = collectUnresolvedVerifications(
        pendingVerifications,
        verificationCache,
      );

      if (unresolvedVerificationTasks.length > 0) {
        await awaitInteractionWithGuard(() =>
          runPendingVerifications(
            unresolvedVerificationTasks,
            verificationCache,
            options.requestVerificationCode,
          ),
        );
        continue;
      }

      // 已排除挂起、取消和超时。普通脚本错误由批量调用方按 keepPartialOnError 决定是否保留部分结果。
      chapterWrites.forEach((write) => write());
      messages.forEach((message) => options.onToast?.(message));
      if (error instanceof InvalidRequestHeaderError || (login && error instanceof AppError)) {
        throw error;
      }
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
