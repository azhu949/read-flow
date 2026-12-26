import { AppError } from '@/utils/errors';

import { parseLooseJson, readProxyHeader } from '../legado-js/urlOptions';
import { tryCompileJavaRegex } from '../rule/javaRegex';
import { migrateLegadoSourceConfig } from './legadoLegacy';

/**
 * Legado 书源规则配置读取。
 *
 * 原始 JSON 完整保存在 book_sources.raw_config 中，
 * 这里只抽取当前引擎支持的规则集合，其余字段保持原样不动。
 */

/** Legado bookSourceType：0 文本 / 1 音频 / 2 图片 / 3 文件 / 4 视频 */
export type LegadoBookSourceType = 0 | 1 | 2 | 3 | 4;

/** 规范化后的书源类型名 */
export type LegadoBookKind = 'text' | 'audio' | 'image' | 'file' | 'video';

export interface LegadoSourceConfig {
  /** 书源类型 bookSourceType：0 文本 / 1 音频 / 2 图片 / 3 文件 / 4 视频 */
  bookSourceType: LegadoBookSourceType;
  /** 封面解密脚本 coverDecodeJs（对封面图片字节执行 JS 解密） */
  coverDecodeJs: string;
  /** 书源原始配置里的 bookSourceUrl，作为书源级限速的共享键 */
  sourceUrl: string;
  /** 书源级并发限速（concurrentRate 原文），空串表示不限制 */
  concurrentRate: string;
  /** reader-js 的同时在途请求数，独立于 concurrentRate 的时间窗口。 */
  concurrencyLimit: number;
  noShelfWarm: boolean;
  noExport: boolean;
  header: Record<string, string>;
  /** 书源 header 原文，可能是 JSON 字符串或 @js: / <js> 脚本 */
  headerText: string;
  charset: string | null;
  searchUrl: string;
  /** 书籍详情页地址匹配规则 */
  bookUrlPattern: string;
  ruleSearch: Record<string, string>;
  ruleExplore: Record<string, string>;
  ruleBookInfo: Record<string, string>;
  ruleToc: Record<string, string>;
  ruleContent: Record<string, string>;
  /** ruleToc.tocCountWords：是否从目录 updateTime 剥离字数（Legado 默认 true） */
  tocCountWords: boolean;
  /** ruleContent.contentBatch 批量正文规则原文（支持 JS） */
  contentBatch: string;
  /** ruleContent.maxBatchSize 最大批量数量（0 表示未配置，上限 50） */
  maxBatchSize: number;
  /** 段评/本章说评论规则，字段与 Legado 的 ruleReview 对齐 */
  ruleReview: Record<string, string>;
  /** 书源公共函数库，脚本规则会先加载它 */
  jsLib: string;
  /** 纯 JS 单文件书源主脚本（mainJs），非空时书源按 JS 源流程执行 */
  mainJs: string;
  /** 登录 JS 或登录说明，存在时说明书源支持登录 */
  loginUrl: string;
  /** 登录界面定义，JSON 字符串或数组 */
  loginUi: string;
  /** 登录状态检查脚本 */
  loginCheckJs: string;
  /** 发现页地址，可能同样包含脚本 */
  exploreUrl: string;
  /** MD3 首页模块定义，保留脚本和模块参数原文。 */
  homepageModules: string;
  /** 发现筛选定义原文 exploreScreen（BookSource.exploreScreen） */
  exploreScreen: string;
  /** 是否监听事件并派发 ruleContent.callBackJs（BookSource.eventListener） */
  eventListener: boolean;
  /** 是否由书源控制自定义按钮（BookSource.customButton，按钮 UI 见第 82 条） */
  customButton: boolean;
  /** 是否启用书源自己的 Cookie 管理 */
  enabledCookieJar: boolean;
  /**
   * 加载地址时是否拼接书源地址（loadWithBaseUrl）。
   * 非 Legado Android 标准扩展字段：Android BookSource 实体没有该字段，
   * Rust 版 book_source.rs 只解析存储，当前引擎同样只读取承载，不改变请求行为。
   */
  loadWithBaseUrl: boolean;
  /**
   * 单地址条目书源标记（singleUrl）。
   * 非 Legado Android 标准扩展字段：Android 只有 RssSource 有该字段，
   * Rust 版 book_source.rs 只解析存储（RSS 订阅源另有消费），这里只读取承载，不改变请求行为。
   */
  singleUrl: boolean;
}

export function isThemeAware(config: Pick<LegadoSourceConfig, 'ruleContent'>): boolean {
  return readLegadoBoolean(config.ruleContent.themeAware);
}

/** 浏览缓存时只读取开关，不必迁移整份规则或初始化脚本会话。 */
export function sourceUsesChapterTheme(rawConfig?: string | null): boolean {
  if (!rawConfig) return false;
  try {
    const source: unknown = JSON.parse(rawConfig);
    return (
      isRecord(source) &&
      isRecord(source.ruleContent) &&
      readLegadoBoolean(source.ruleContent.themeAware)
    );
  } catch {
    // 已删除或配置损坏的书源仍可阅读本地正文。
    return false;
  }
}

export function getLegadoCallBackJs(config: Pick<LegadoSourceConfig, 'ruleContent'>): string {
  return (config.ruleContent.callBackJs ?? '').trim();
}

export function getLegadoPayAction(config: Pick<LegadoSourceConfig, 'ruleContent'>): string {
  return (config.ruleContent.payAction ?? '').trim();
}

export function isJsSource(config: Pick<LegadoSourceConfig, 'mainJs'>): boolean {
  return typeof config.mainJs === 'string' && config.mainJs.trim().length > 0;
}

/** 书源登录脚本：对齐 BookSource.getLoginJs()，纯 JS 源的登录函数写在 mainJs 中 */
export function resolveSourceLoginScript(
  config: Pick<LegadoSourceConfig, 'mainJs' | 'loginUrl'>,
): string {
  return isJsSource(config) ? config.mainJs : config.loginUrl;
}

export function getLegadoBookKind(type: LegadoBookSourceType): LegadoBookKind {
  switch (type) {
    case 1:
      return 'audio';
    case 2:
      return 'image';
    case 3:
      return 'file';
    case 4:
      return 'video';
    default:
      return 'text';
  }
}

/**
 * 书源类型 bookSourceType 对应的书籍类型位掩码（对齐 Legado BookSource.getBookType）。
 *
 * 位掩码含义：video 4 | text 8 | audio 32 | image 64 | webFile 128。
 */
export function legadoBookTypeOf(type: LegadoBookSourceType): number {
  switch (type) {
    case 1:
      return 32;
    case 2:
      return 64;
    case 3:
      return 8 | 128;
    case 4:
      return 4;
    default:
      return 8;
  }
}

export const LEGADO_BOOK_TYPE_ALL = 4 | 8 | 32 | 64 | 128;

/** 只接收在线书籍类型位，避免将书源枚举或本地书标记当成 BookType。 */
export function validateLegadoBookType(value: unknown): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value <= 0 ||
    value > LEGADO_BOOK_TYPE_ALL
  ) {
    return null;
  }

  return (value & ~LEGADO_BOOK_TYPE_ALL) === 0 ? value : null;
}

export function bookKindForType(value: unknown, fallback: LegadoBookSourceType): LegadoBookKind {
  const type = validateLegadoBookType(value) ?? legadoBookTypeOf(fallback);
  if (type & 128) return 'file';
  if (type & 4) return 'video';
  if (type & 32) return 'audio';
  if (type & 64) return 'image';
  return 'text';
}

/** 旧书没有持久化 BookType，按关联书源回退；损坏或已删除的书源仍可读缓存。 */
export function fallbackBookType(rawConfig?: string | null): number {
  if (rawConfig) {
    try {
      return legadoBookTypeOf(readLegadoSourceConfig(rawConfig).bookSourceType);
    } catch {
      // 保留默认文本阅读能力。
    }
  }
  return legadoBookTypeOf(0);
}

function readBookSourceType(value: unknown): LegadoBookSourceType {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;

  return parsed === 1 || parsed === 2 || parsed === 3 || parsed === 4 ? parsed : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 请求头名只允许 RFC 7230 token 字符 */
const INVALID_HEADER_NAME_PATTERN = /[^A-Za-z0-9!#$%&'*+\-.^_`|~]/;

/** 网页复制请求头时可能混入的 Unicode 连字符变体（U+2010..U+2015、U+2212） */
const HEADER_DASH_VARIANT_PATTERN = /[\u2010-\u2015\u2212]/g;

/** 归一化请求头名：去掉首尾空白并把 Unicode 连字符还原为 ASCII `-` */
export function sanitizeSourceHeaderName(name: string): string {
  return name.trim().replace(HEADER_DASH_VARIANT_PATTERN, '-');
}

/** 请求头名是否合法：空名、空白、冒号与非 ASCII 字符一律丢弃 */
export function isValidSourceHeaderName(name: string): boolean {
  return name.length > 0 && !INVALID_HEADER_NAME_PATTERN.test(name);
}

/** 请求头值转字符串：标量转文本，对象/数组按 JSON 文本保留（对齐 Rust value_to_header_string） */
function headerValueToString(value: unknown): string | null {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  if (Array.isArray(value) || isRecord(value)) {
    try {
      return JSON.stringify(value);
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * 合并一条请求头。
 *
 * 头名先清洗；非法头名和代理配置不进入 HTTP 请求头；同名不区分大小写覆盖
 * （保留首次出现的键名写法）。
 */
export function mergeSourceHeader(
  headers: Record<string, string>,
  rawName: string,
  value: string,
): void {
  const name = sanitizeSourceHeaderName(rawName);

  if (!isValidSourceHeaderName(name) || name.toLowerCase() === 'proxy') {
    return;
  }

  const existingKey = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase());

  headers[existingKey ?? name] = value;
}

// 书源头在补 UA、合并 Cookie、构建搜索请求时会被多次浅拷贝。Symbol 可随展开保留，
// 不会成为 HTTP 头名，也不会出现在 Object.entries、日志 JSON 或脚本的 getHeaderMap 中。
const SOURCE_PROXY = Symbol('sourceProxy');
type SourceHeaders = Record<string, string> & { [SOURCE_PROXY]?: string };

export function sourceHeaderProxy(headers?: SourceHeaders): string | undefined {
  return headers?.[SOURCE_PROXY] ?? readProxyHeader(headers);
}

/** 将 URL 选项头覆盖到已解析的书源头，代理由 readUrlNetworkOptions 单独提取。 */
export function mergeOptionHeaders(
  source: SourceHeaders,
  options: Record<string, string>,
): SourceHeaders {
  const headers = { ...source };
  for (const [name, value] of Object.entries(options)) mergeSourceHeader(headers, name, value);
  return headers;
}

/**
 * 解析书源请求头。
 *
 * 对齐 Legado 的宽松解析：严格 JSON 失败后按 Gson lenient 语义继续（单引号、
 * 裸键、裸值、尾逗号），再清洗头名、丢弃非法头与 `proxy`、同名大小写归一。
 * 解析失败或结果不是对象时返回空对象。
 */
export function parseSourceHeaders(value: unknown): Record<string, string> {
  const parsed = typeof value === 'string' ? parseLooseJson(value) : value;

  if (!isRecord(parsed)) {
    return {};
  }

  const headers: SourceHeaders = {};

  Object.entries(parsed).forEach(([rawName, item]) => {
    const text = headerValueToString(item);

    if (text !== null) {
      if (rawName.trim().toLowerCase() === 'proxy' && text.trim()) {
        headers[SOURCE_PROXY] = text.trim();
        return;
      }
      mergeSourceHeader(headers, rawName, text);
    }
  });

  return headers;
}

/** 书源的动态 header 可同时覆盖普通字段与静态代理。 */
export function mergeScriptedHeaders(
  source: SourceHeaders,
  scripted: SourceHeaders,
): SourceHeaders {
  const headers = mergeOptionHeaders(source, scripted);
  const proxy = sourceHeaderProxy(scripted);
  if (proxy) headers[SOURCE_PROXY] = proxy;
  return headers;
}

/** 书籍地址规则是否完整匹配地址：按 Java 正则语义以 ^(?:pattern)$ 锚定；空串与 NONE 视为不匹配 */
export function matchesBookUrlPattern(pattern: string, url: string): boolean {
  const trimmed = pattern.trim();

  if (!trimmed || trimmed.toUpperCase() === 'NONE') {
    return false;
  }

  const regex = tryCompileJavaRegex(`^(?:${trimmed})$`);

  return regex ? regex.test(url) : false;
}

function readHeaderText(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }

  if (isRecord(value)) {
    return JSON.stringify(value);
  }

  return '';
}

function readRuleSet(value: unknown): Record<string, string> {
  if (!isRecord(value)) {
    return {};
  }

  const rules: Record<string, string> = {};

  Object.entries(value).forEach(([key, item]) => {
    if (typeof item === 'string' && item.trim().length > 0) {
      rules[key] = item;
    } else if (typeof item === 'boolean') {
      // Legado 导出中 ruleBookInfo.canReName 等开关字段可能是布尔值，按文本保留
      rules[key] = String(item);
    } else if (typeof item === 'number' && Number.isFinite(item)) {
      // ruleContent.maxBatchSize 等数字字段按文本保留，避免被静默丢弃
      rules[key] = String(item);
    }
  });

  return rules;
}

/** ruleContent.maxBatchSize：保留数字形态并限制在 0..50（BookSource.MAX_CONTENT_BATCH_SIZE） */
function readContentBatchSize(value: unknown): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim().length > 0
        ? Number(value.trim())
        : NaN;

  if (!Number.isFinite(parsed)) {
    return 0;
  }

  return Math.min(50, Math.max(0, Math.floor(parsed)));
}

/** ruleToc.tocCountWords：Legado 默认 true，缺省时保持开启 */
function readTocCountWords(value: unknown): boolean {
  return value === undefined || value === null ? true : readLegadoBoolean(value);
}

export function readLegadoSourceConfig(rawConfig: string): LegadoSourceConfig {
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawConfig);
  } catch {
    throw new AppError('VALIDATION_FAILED', '书源原始配置不是合法 JSON');
  }

  if (!isRecord(parsed)) {
    throw new AppError('VALIDATION_FAILED', '书源原始配置格式不正确');
  }

  // 旧版书源字段、旧 URL 语法与 Gson 宽松类型在这里统一迁移，下游只读新字段
  const config = migrateLegadoSourceConfig(parsed);
  const limited = readLegadoBoolean(config.limited);
  const rawLimit =
    typeof config.concurrencyLimit === 'number' || typeof config.concurrencyLimit === 'string'
      ? Math.trunc(Number(config.concurrencyLimit))
      : 0;
  const rawRuleToc = isRecord(config.ruleToc) ? config.ruleToc : {};
  const rawRuleContent = isRecord(config.ruleContent) ? config.ruleContent : {};
  const contentBatchRaw = rawRuleContent.contentBatch;
  const mainJs = typeof config.mainJs === 'string' ? config.mainJs : '';
  // JS 源的批量大小写在 config.maxBatchSize（被导出到顶层或 ruleContent），缺省回落 ruleContent.maxBatchSize
  const maxBatchSize =
    readContentBatchSize(rawRuleContent.maxBatchSize) ||
    (mainJs.trim().length > 0 ? readContentBatchSize(config.maxBatchSize) : 0);

  return {
    bookSourceType: readBookSourceType(config.bookSourceType),
    coverDecodeJs: typeof config.coverDecodeJs === 'string' ? config.coverDecodeJs : '',
    sourceUrl: typeof config.bookSourceUrl === 'string' ? config.bookSourceUrl.trim() : '',
    concurrentRate: readConcurrentRate(config.concurrentRate),
    concurrencyLimit: Number.isSafeInteger(rawLimit) && rawLimit > 0 ? rawLimit : limited ? 3 : 0,
    noShelfWarm:
      limited || readLegadoBoolean(config.noShelfWarm) || readLegadoBoolean(config.noPrewarm),
    noExport: limited || readLegadoBoolean(config.noExport),
    header: parseSourceHeaders(config.header),
    headerText: readHeaderText(config.header),
    charset:
      typeof config.charset === 'string' && config.charset.trim().length > 0
        ? config.charset.trim()
        : null,
    searchUrl: typeof config.searchUrl === 'string' ? config.searchUrl : '',
    bookUrlPattern: typeof config.bookUrlPattern === 'string' ? config.bookUrlPattern.trim() : '',
    ruleSearch: readRuleSet(config.ruleSearch),
    ruleExplore: readRuleSet(config.ruleExplore),
    ruleBookInfo: readRuleSet(config.ruleBookInfo),
    ruleToc: readRuleSet(config.ruleToc),
    ruleContent: readRuleSet(config.ruleContent),
    tocCountWords: readTocCountWords(rawRuleToc.tocCountWords),
    contentBatch:
      typeof contentBatchRaw === 'string' && contentBatchRaw.trim().length > 0
        ? contentBatchRaw
        : '',
    maxBatchSize,
    ruleReview: readRuleSet(config.ruleReview),
    jsLib: typeof config.jsLib === 'string' ? config.jsLib : '',
    mainJs,
    loginUrl: typeof config.loginUrl === 'string' ? config.loginUrl : '',
    loginUi: readLoginUi(config.loginUi),
    loginCheckJs: typeof config.loginCheckJs === 'string' ? config.loginCheckJs : '',
    exploreUrl: typeof config.exploreUrl === 'string' ? config.exploreUrl : '',
    homepageModules: typeof config.homepageModules === 'string' ? config.homepageModules : '',
    exploreScreen: typeof config.exploreScreen === 'string' ? config.exploreScreen : '',
    eventListener: readLegadoBoolean(config.eventListener),
    customButton: readLegadoBoolean(config.customButton),
    enabledCookieJar: config.enabledCookieJar !== false,
    loadWithBaseUrl: readLegadoBoolean(config.loadWithBaseUrl),
    singleUrl: readLegadoBoolean(config.singleUrl),
  };
}

/** 容错读取书源布尔开关：true/false、'true'/'false'（忽略大小写）、1/0，缺省或非法值按 false */
function readLegadoBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    return value === 1;
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();

    return normalized === 'true' || normalized === '1';
  }

  return false;
}

/** concurrentRate 在导出里可能是字符串或数字，统一保留去空白后的原文字符串 */
function readConcurrentRate(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  return '';
}

/** loginUi 在不同导出里可能是数组、JSON 字符串或空字符串，统一保留原文 */
function readLoginUi(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }

  if (Array.isArray(value) || isRecord(value)) {
    return JSON.stringify(value);
  }

  return '';
}
