import { AppError } from '@/utils/errors';

import { resolveRuleUrl } from '../network/url';
import type { SourceBookDetail, SourceChapter } from './legadoBook';
import {
  parseSourceHeaders,
  type LegadoBookSourceType,
  type LegadoSourceConfig,
} from './legadoConfig';
import { LOGIN_UI_V2_MARKER } from './loginUiV2';
import type { SourceSearchBook } from './legadoSearch';
import {
  absolutizeReviewUrl,
  parseReviewContentProtocol,
  splitBadgeValue,
  type LegadoReviewDetailItem,
  type ReviewDetailPageResult,
  type ReviewSummaryResult,
} from './legadoReview';

/**
 * 纯 JS 单文件书源（mainJs）协议层。
 *
 * 对齐 LegadoTeam `model/jsSource/`：
 * - `JsSourceEngine`：每次调用在脚本作用域内绑定 `key/page/url/book/chapter/chapters/
 *   nextChapterUrl` 等参数后先执行 mainJs，再执行「函数名(参数)」调用表达式；
 * - `JsSourceConfig`：从 mainJs 顶层读取 `config`（兼容旧版 `source`），校验必备函数、
 *   exploreUrl/explore、maxBatchSize/getContentBatch 与段评函数配对；
 * - `JsSourceMarshaller`：把 search/explore 的数组、getBookInfo 的对象、getChapters 的数组
 *   编组为仓库现有的 SourceSearchBook / SourceBookDetail / SourceChapter。
 */

export const JS_SOURCE_FUNCTION_NAMES = [
  'search',
  'explore',
  'getBookInfo',
  'getChapters',
  'getContent',
  'getContentBatch',
  'getReviewSummary',
  'getReviewDetail',
  'getReviewReplies',
  // 登录相关函数：目前只做静态协议配对校验；登录 UI v2 的求值由后续节点接入
  'login',
  'loginUi',
  'loginAction',
] as const;

export type JsSourceFunctionName = (typeof JS_SOURCE_FUNCTION_NAMES)[number];

/** JS 源 config 对象投影出的书源级运行配置（对齐 JsSourceConfig 把 config 视作完整 BookSource） */
export interface JsSourceConfigMeta {
  bookSourceUrl: string;
  bookSourceName: string;
  bookSourceType: LegadoBookSourceType;
  /** config 是否显式声明了 bookSourceType，未声明时运行层不覆盖 rawConfig 类型 */
  bookSourceTypeDeclared: boolean;
  /** 发现页分类定义文本（数组会序列化为 JSON 字符串，空数组为空串） */
  exploreUrl: string;
  loginUi: string;
  /** config.maxBatchSize，未声明时为 null */
  maxBatchSize: number | null;
  bookSourceGroup: string;
  /** 请求头原文（对象会序列化为 JSON 字符串）与解析结果 */
  headerText: string;
  header: Record<string, string>;
  jsLib: string;
  coverDecodeJs: string;
  concurrentRate: string;
  bookUrlPattern: string;
  loginCheckJs: string;
  loginUrl: string;
  charset: string | null;
  enabledCookieJar: boolean;
}

export interface JsSourceMeta {
  config: JsSourceConfigMeta;
  functions: Record<JsSourceFunctionName, boolean>;
}

/** JS 源批量正文每批上限（对齐 BookSource.MAX_CONTENT_BATCH_SIZE） */
export const JS_SOURCE_MAX_BATCH_SIZE = 50;

/** 书籍类型位掩码（Legado BookType：video 4 | text 8 | audio 32 | image 64 | webFile 128） */
export const JS_BOOK_TYPE_ALL = 4 | 8 | 32 | 64 | 128;

/** 书源类型 bookSourceType 对应的 BookType 位掩码（对齐 BookSource.getBookType） */
export function jsSourceBookTypeOf(type: LegadoBookSourceType): number {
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

/** 校验 JS 源返回的 type 位掩码：0 或包含未知位时无效（对齐 JsSourceMarshaller.validateBookType） */
export function validateJsBookType(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return null;
  }

  if (value === 0 || (value & ~JS_BOOK_TYPE_ALL) !== 0) {
    return null;
  }

  return value;
}

/** JS 源批量正文每批上限：取自已校验的 config.maxBatchSize，未声明或缺少 getContentBatch 时为 1 */
export function jsSourceBatchSize(meta: Pick<JsSourceMeta, 'config' | 'functions'>): number {
  if (!meta.functions.getContentBatch || meta.config.maxBatchSize === null) {
    return 1;
  }

  return Math.min(JS_SOURCE_MAX_BATCH_SIZE, Math.max(1, Math.floor(meta.config.maxBatchSize)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return '';
}

function readTrimmedText(value: unknown): string {
  return readText(value).trim();
}

function readBooleanFlag(value: unknown): boolean {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    return value !== 0;
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === '1';
  }

  return false;
}

/**
 * 构造「执行 mainJs 并读取 config 与函数存在性」的脚本。
 *
 * 沿用 JsSourceEngine 的语义：mainJs 顶层声明先求值，再在同一作用域内读取 config；
 * 旧版书源把配置对象命名为 `source`，与宿主桥接对象 `source` 重名，
 * 这里按「source 没有 getKey 函数」识别为旧版配置对象。
 */
export function buildJsSourceConfigScript(mainJs: string): string {
  const lines = [
    mainJs,
    ';',
    '(function(){',
    '  var __rfConfig = null;',
    '  var __rfHasCompleteConfig = false;',
    "  if (typeof config !== 'undefined' && config !== null) {",
    '    __rfConfig = config;',
    '    try {',
    "      __rfHasCompleteConfig = !!(config && typeof config.bookSourceUrl === 'string' && config.bookSourceUrl.replace(/\\s+/g, '') && typeof config.bookSourceName === 'string' && config.bookSourceName.replace(/\\s+/g, ''));",
    '    } catch (e) { __rfHasCompleteConfig = false; }',
    '  }',
    "  if (!__rfHasCompleteConfig && typeof source === 'object' && source !== null && typeof source.getKey !== 'function') { __rfConfig = source; }",
    '  var __rfFunctions = {};',
    ...JS_SOURCE_FUNCTION_NAMES.map(
      (name) => `  __rfFunctions[${JSON.stringify(name)}] = (typeof ${name} === 'function');`,
    ),
    '  return { config: __rfConfig, functions: __rfFunctions };',
    '})()',
  ];

  return lines.join('\n');
}

/** 构造「执行 mainJs 后调用顶层函数」的脚本，参数以调用表达式传入（变量已由解释器注入） */
export function buildJsSourceCallScript(
  mainJs: string,
  functionName: JsSourceFunctionName,
  argsExpression: string,
): string {
  return [mainJs, ';', `(function(){ return (${functionName}(${argsExpression})); })()`].join('\n');
}

/** 把脚本返回值转成 JSON 可读值：字符串尝试按 JSON 解析，数组/对象原样返回 */
function readResponseValue(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }

  const trimmed = value.trim();

  if (!trimmed) {
    return null;
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

/** 读取并复制 mainJs 收集到的 config 对象（对齐 GSON 序列化，丢弃函数等不可序列化属性） */
export function readJsSourceConfigRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new AppError('RULE_UNSUPPORTED', 'JS源配置读取结果格式错误');
  }

  const rawConfig = value.config;

  if (rawConfig === null || rawConfig === undefined) {
    throw new AppError('RULE_UNSUPPORTED', 'JS源缺少顶层 config 配置对象（兼容旧版 source）');
  }

  // 对齐 GSON 序列化：函数等不可序列化属性被忽略，只保留可 JSON 化的配置字段
  let plainConfig: unknown;

  try {
    plainConfig = JSON.parse(JSON.stringify(rawConfig));
  } catch {
    plainConfig = null;
  }

  if (!isRecord(plainConfig)) {
    throw new AppError('RULE_UNSUPPORTED', 'config 配置对象不是合法对象');
  }

  return plainConfig;
}

/** 校验并解析 mainJs 顶层收集到的 config 与函数声明信息 */
export function parseJsSourceMeta(value: unknown): JsSourceMeta {
  const plainConfig = readJsSourceConfigRecord(value);
  const rawFunctions = isRecord(value) ? value.functions : undefined;

  const functions = {} as Record<JsSourceFunctionName, boolean>;

  JS_SOURCE_FUNCTION_NAMES.forEach((name) => {
    functions[name] = isRecord(rawFunctions) && rawFunctions[name] === true;
  });

  const bookSourceUrl = readTrimmedText(plainConfig.bookSourceUrl);
  const bookSourceName = readTrimmedText(plainConfig.bookSourceName);

  if (!bookSourceUrl) {
    throw new AppError('RULE_UNSUPPORTED', 'JS源 config.bookSourceUrl 不能为空');
  }

  if (!bookSourceName) {
    throw new AppError('RULE_UNSUPPORTED', 'JS源 config.bookSourceName 不能为空');
  }

  const bookSourceType = readJsSourceBookType(plainConfig.bookSourceType);
  const required: JsSourceFunctionName[] =
    bookSourceType === 3 ? ['search', 'getBookInfo'] : ['search', 'getChapters', 'getContent'];

  required.forEach((name) => {
    if (!functions[name]) {
      throw new AppError('RULE_UNSUPPORTED', `JS源缺少必备函数 ${name}`);
    }
  });

  const exploreUrl = readExploreUrlText(plainConfig.exploreUrl);

  if (exploreUrl.trim() && !functions.explore) {
    throw new AppError('RULE_UNSUPPORTED', 'JS源声明了 exploreUrl,缺少配对的 explore 函数');
  }

  const loginUiData = readLoginUiText(plainConfig.loginUi);

  // 登录协议静态校验（对齐 JsSourceConfig 的 login/loginUi/loginAction 配对）：
  // loginUi 函数启用登录 UI v2，与 config.loginUi 数据只能二选一，且必须成对声明 loginAction
  if (functions.loginUi) {
    if (loginUiData) {
      throw new AppError('RULE_UNSUPPORTED', 'loginUi 函数与 config.loginUi 数据只能二选一');
    }

    if (!functions.loginAction) {
      throw new AppError('RULE_UNSUPPORTED', 'JS源声明了 loginUi 函数,缺少配对的 loginAction 函数');
    }
  } else if (loginUiData && !functions.login) {
    throw new AppError('RULE_UNSUPPORTED', 'JS源声明了 loginUi,缺少配对的 login 函数');
  }

  // 对齐 JsSourceConfig：动态 loginUi 函数把书源 loginUi 标记为 v2 协议
  const loginUi = functions.loginUi ? LOGIN_UI_V2_MARKER : loginUiData;

  // 段评函数配对校验（对齐 JsSourceConfig.declaresReviewFunctions 系列检查）
  const declaresSummary = functions.getReviewSummary;
  const declaresDetail = functions.getReviewDetail;
  const declaresReplies = functions.getReviewReplies;

  if (declaresSummary !== declaresDetail) {
    throw new AppError(
      'RULE_UNSUPPORTED',
      declaresSummary
        ? 'JS源声明了 getReviewSummary,缺少配对的 getReviewDetail 函数'
        : 'JS源声明了 getReviewDetail,缺少配对的 getReviewSummary 函数',
    );
  }

  if (declaresReplies && !declaresSummary) {
    throw new AppError(
      'RULE_UNSUPPORTED',
      'JS源声明了 getReviewReplies,缺少配对的 getReviewSummary/getReviewDetail 函数',
    );
  }

  const maxBatchSize = readJsMaxBatchSize(plainConfig.maxBatchSize);

  if (maxBatchSize !== null) {
    if (!functions.getContentBatch) {
      throw new AppError(
        'RULE_UNSUPPORTED',
        'JS源声明了 maxBatchSize,缺少配对的 getContentBatch 函数',
      );
    }
  } else if (functions.getContentBatch) {
    throw new AppError(
      'RULE_UNSUPPORTED',
      'JS源声明了 getContentBatch,缺少配对的 config.maxBatchSize',
    );
  }

  const rawTypeValue = plainConfig.bookSourceType;
  const bookSourceTypeDeclared =
    rawTypeValue !== undefined && rawTypeValue !== null && rawTypeValue !== '';
  const headerText = readJsHeaderText(plainConfig.header);
  const charsetText = readTrimmedText(plainConfig.charset);

  return {
    config: {
      bookSourceUrl,
      bookSourceName,
      bookSourceType,
      bookSourceTypeDeclared,
      exploreUrl,
      loginUi,
      maxBatchSize,
      bookSourceGroup: readTrimmedText(plainConfig.bookSourceGroup),
      headerText,
      header: parseSourceHeaders(plainConfig.header),
      jsLib: typeof plainConfig.jsLib === 'string' ? plainConfig.jsLib : '',
      coverDecodeJs: typeof plainConfig.coverDecodeJs === 'string' ? plainConfig.coverDecodeJs : '',
      concurrentRate: readJsConcurrentRate(plainConfig.concurrentRate),
      bookUrlPattern: readTrimmedText(plainConfig.bookUrlPattern),
      loginCheckJs: typeof plainConfig.loginCheckJs === 'string' ? plainConfig.loginCheckJs : '',
      loginUrl: typeof plainConfig.loginUrl === 'string' ? plainConfig.loginUrl : '',
      charset: charsetText || null,
      enabledCookieJar: plainConfig.enabledCookieJar !== false,
    },
    functions,
  };
}

/** 把 JS 源 config 里声明的书源级字段投影到运行配置（缺省字段不覆盖 rawConfig 已有值） */
export function applyJsSourceConfigMeta(
  config: LegadoSourceConfig,
  meta: JsSourceConfigMeta,
): void {
  if (meta.headerText) {
    config.headerText = meta.headerText;
    config.header = meta.header;
  }

  if (meta.jsLib) {
    config.jsLib = meta.jsLib;
  }

  if (meta.coverDecodeJs) {
    config.coverDecodeJs = meta.coverDecodeJs;
  }

  if (meta.concurrentRate) {
    config.concurrentRate = meta.concurrentRate;
  }

  if (meta.bookUrlPattern) {
    config.bookUrlPattern = meta.bookUrlPattern;
  }

  if (meta.loginCheckJs) {
    config.loginCheckJs = meta.loginCheckJs;
  }

  if (meta.loginUrl) {
    config.loginUrl = meta.loginUrl;
  }

  if (meta.loginUi) {
    config.loginUi = meta.loginUi;
  }

  if (meta.exploreUrl) {
    config.exploreUrl = meta.exploreUrl;
  }

  if (meta.charset) {
    config.charset = meta.charset;
  }

  if (meta.enabledCookieJar === false) {
    config.enabledCookieJar = false;
  }

  if (meta.bookSourceTypeDeclared) {
    config.bookSourceType = meta.bookSourceType;
  }

  if (meta.maxBatchSize !== null) {
    config.maxBatchSize = meta.maxBatchSize;
  }
}

function readJsHeaderText(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }

  if (isRecord(value)) {
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }

  return '';
}

function readJsConcurrentRate(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  return '';
}

function readJsSourceBookType(value: unknown): LegadoBookSourceType {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;

  return parsed === 1 || parsed === 2 || parsed === 3 || parsed === 4 ? parsed : 0;
}

function readExploreUrlText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.length > 0 ? JSON.stringify(value) : '';
  }

  return '';
}

function readLoginUiText(value: unknown): string {
  if (typeof value === 'string') {
    const compact = value.replace(/\s+/g, '');
    return compact === '[]' ? '' : value.trim();
  }

  if (Array.isArray(value)) {
    return value.length > 0 ? JSON.stringify(value) : '';
  }

  return '';
}

/** 读取 config.maxBatchSize：缺省返回 null；非整数或 <=1 时按 JsSourceConfig 语义报错 */
function readJsMaxBatchSize(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new AppError('RULE_UNSUPPORTED', 'config.maxBatchSize 必须是整数');
  }

  if (value <= 1) {
    throw new AppError('RULE_UNSUPPORTED', 'config.maxBatchSize 必须大于1,不启用批量时删除该字段');
  }

  return Math.min(JS_SOURCE_MAX_BATCH_SIZE, value);
}

/** 解析 search / explore 返回值（对齐 JsSourceMarshaller.parseSearchBooks） */
export function parseJsSearchBooks(
  value: unknown,
  options: { bookSourceType?: LegadoBookSourceType } = {},
): SourceSearchBook[] {
  const parsed = readResponseValue(value);

  if (parsed === null || parsed === undefined) {
    return [];
  }

  if (!Array.isArray(parsed)) {
    throw new AppError('RULE_UNSUPPORTED', 'JS源 search/explore 返回值不是数组');
  }

  const books: SourceSearchBook[] = [];

  parsed.forEach((entry) => {
    if (!isRecord(entry)) {
      return;
    }

    const name = readTrimmedText(entry.name);
    const bookUrl = readTrimmedText(entry.bookUrl);

    if (!name || !bookUrl) {
      // 对齐 JsSourceMarshaller：丢弃缺少 name/bookUrl 的搜索条目
      return;
    }

    const parsedType = validateJsBookType(entry.type);
    const type =
      parsedType ??
      (options.bookSourceType === undefined
        ? undefined
        : jsSourceBookTypeOf(options.bookSourceType));

    books.push({
      name,
      author: readTrimmedText(entry.author) || null,
      bookUrl,
      // JS 源返回的书址来自脚本本身，不是列表规则缺失时回落的响应地址
      bookUrlFromRule: true,
      coverUrl: readTrimmedText(entry.coverUrl) || null,
      intro: readText(entry.intro) || null,
      kind: readTrimmedText(entry.kind) || null,
      latestChapter: readTrimmedText(entry.latestChapterTitle ?? entry.latestChapter) || null,
      updateTime: readTrimmedText(entry.updateTime) || null,
      wordCount: readTrimmedText(entry.wordCount) || null,
      ...(type !== undefined ? { type } : {}),
    });
  });

  return books;
}

/** 解析 getBookInfo 返回值（对齐 JsSourceMarshaller.mergeBookInfo） */
export function parseJsBookInfo(value: unknown): Record<string, unknown> | null {
  const parsed = readResponseValue(value);

  if (parsed === null || parsed === undefined) {
    return null;
  }

  if (!isRecord(parsed)) {
    throw new AppError('RULE_UNSUPPORTED', 'JS源 getBookInfo 返回值不是对象');
  }

  return parsed;
}

function readBookField(info: Record<string, unknown> | null, key: string): string | undefined {
  if (!info) {
    return undefined;
  }

  const value = info[key];

  if (value === null || value === undefined) {
    return undefined;
  }

  return readText(value);
}

function resolveBookInfoDownloadUrls(value: unknown, bookUrl: string): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const urls: string[] = [];

  for (const item of value) {
    if (typeof item !== 'string') {
      // 对齐 JsSourceMarshaller：downloadUrls 必须全部是字符串，否则整项忽略
      return null;
    }

    const trimmed = item.trim();

    if (!trimmed || /^javascript/i.test(trimmed)) {
      continue;
    }

    const resolved = resolveRuleUrl(bookUrl, trimmed) || trimmed;

    if (resolved && !urls.includes(resolved)) {
      urls.push(resolved);
    }
  }

  return urls;
}

/**
 * 解析 getBookInfo 返回的 variable 字段（对象或 JSON 字符串）。
 * 对齐 JsSourceMarshaller.mergeVariable：Gson 映射到 Map<String,String>，
 * 含非标量值或非法 JSON 时整体忽略；空对象返回空映射，表示清空书籍变量。
 */
export function parseJsBookVariables(value: unknown): Record<string, string> | null {
  let source: unknown = value;

  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      return null;
    }
  }

  if (!isRecord(source)) {
    return null;
  }

  const variables: Record<string, string> = {};

  for (const [key, item] of Object.entries(source)) {
    if (typeof item === 'string') {
      variables[key] = item;
    } else if (typeof item === 'number' || typeof item === 'boolean') {
      variables[key] = String(item);
    } else {
      return null;
    }
  }

  return variables;
}

/**
 * 合并 getBookInfo 结果与搜索/详情阶段已有的书籍字段，产出 SourceBookDetail。
 *
 * 对齐 JsSourceMarshaller.mergeBookInfo 的字段覆盖规则：
 * name 仅在 canReName 时覆盖；author 在 canReName 或本地为空时覆盖；
 * 其余字段有非 null 值即覆盖；下载地址过滤 javascript: 并相对 bookUrl 绝对化；
 * variable 按 clear + putAll 语义整体替换变量表，type 校验位掩码后覆盖。
 */
export function mergeJsBookInfo(
  base: Record<string, unknown>,
  info: Record<string, unknown> | null,
  options: { canReName?: boolean; bookKind: string; bookSourceType?: LegadoBookSourceType },
): SourceBookDetail {
  const canReName = options.canReName !== false;
  const bookUrl = readTrimmedText(base.bookUrl);
  const baseName = readTrimmedText(base.name);
  const baseAuthor = readTrimmedText(base.author);
  const returnedName = readTrimmedText(info?.name);
  const returnedAuthor = readTrimmedText(info?.author);

  const name =
    returnedName && (canReName || !baseName) ? returnedName : baseName || returnedName || null;
  const author =
    returnedAuthor && (canReName || !baseAuthor)
      ? returnedAuthor
      : baseAuthor || returnedAuthor || null;
  const intro = readBookField(info, 'intro') ?? (readText(base.intro) || null);
  const kind = readBookField(info, 'kind') ?? (readText(base.kind) || null);
  const coverUrl = readBookField(info, 'coverUrl') ?? (readText(base.coverUrl) || null);
  const wordCount = readBookField(info, 'wordCount') ?? (readText(base.wordCount) || null);
  const lastChapter =
    readBookField(info, 'latestChapterTitle') ?? (readText(base.latestChapterTitle) || null);
  const updateTime = readBookField(info, 'updateTime') ?? (readText(base.updateTime) || null);
  const tocRaw = readBookField(info, 'tocUrl') ?? readText(base.tocUrl);
  let tocUrl = tocRaw.trim() ? resolveRuleUrl(bookUrl, tocRaw.trim()) || tocRaw.trim() : '';
  const baseDownloads = Array.isArray(base.downloadUrls)
    ? base.downloadUrls.filter((item): item is string => typeof item === 'string')
    : [];
  const downloadField = info && 'downloadUrls' in info ? info.downloadUrls : undefined;
  const parsedDownloads =
    downloadField === undefined ? null : resolveBookInfoDownloadUrls(downloadField, bookUrl);
  const downloadUrls = parsedDownloads ?? baseDownloads;
  const returnedType =
    info && 'type' in info && info.type !== null && info.type !== undefined
      ? validateJsBookType(info.type)
      : null;
  const baseType = validateJsBookType(base.type) ?? undefined;
  const type =
    returnedType ??
    baseType ??
    (options.bookSourceType === undefined ? undefined : jsSourceBookTypeOf(options.bookSourceType));
  const variableField = info && 'variable' in info ? info.variable : undefined;
  const variableMap =
    variableField === undefined || variableField === null
      ? undefined
      : (parseJsBookVariables(variableField) ?? undefined);

  // 对齐 JsSourceBook.getBookInfoAwait：非文件书源 tocUrl 为空时回落书籍地址
  if (options.bookKind !== 'file' && !tocUrl) {
    tocUrl = bookUrl;
  }

  return {
    name,
    parsedName: returnedName || null,
    author,
    parsedAuthor: returnedAuthor || null,
    intro,
    kind,
    lastChapter,
    updateTime,
    coverUrl,
    wordCount,
    tocUrl: tocUrl || null,
    tocHtml: null,
    downloadUrls,
    ...(type !== undefined ? { type } : {}),
    ...(variableMap !== undefined ? { variableMap } : {}),
  };
}

/** 读取 JS 源章节的 start/end（BookChapter 的 Long?）：只接受有限数字或数字字符串，其余为 null */
function readJsChapterPosition(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : null;
  }

  if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

/** 读取 chapters 表 variables 列文本（JS 章节对象 variable）：字符串保留原文，对象/数组序列化 */
function readJsChapterVariable(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.trim() ? value : null;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  if (typeof value === 'object' && value !== null) {
    try {
      return JSON.stringify(value);
    } catch {
      return null;
    }
  }

  return null;
}

/** 解析 getChapters 返回值（对齐 JsSourceMarshaller.parseChapters） */
export function parseJsChapters(
  value: unknown,
  base: { bookUrl: string; tocUrl: string },
): SourceChapter[] {
  const parsed = readResponseValue(value);

  if (parsed === null || parsed === undefined) {
    return [];
  }

  if (!Array.isArray(parsed)) {
    throw new AppError('RULE_UNSUPPORTED', 'JS源 getChapters 返回值不是数组');
  }

  const chapters: SourceChapter[] = [];
  const resolveBase = base.tocUrl || base.bookUrl;

  parsed.forEach((entry) => {
    if (!isRecord(entry)) {
      return;
    }

    const title = readTrimmedText(entry.title);
    const rawUrl = readTrimmedText(entry.url);

    if (!title || !rawUrl) {
      return;
    }

    const isVolume = readBooleanFlag(entry.isVolume);
    let url = rawUrl;

    if (!(isVolume && rawUrl === title)) {
      url = resolveRuleUrl(resolveBase, rawUrl) || rawUrl;
    }

    const tag = readTrimmedText(entry.tag) || null;

    chapters.push({
      name: title,
      url,
      index: chapters.length,
      isVolume,
      isVip: readBooleanFlag(entry.isVip),
      isPay: readBooleanFlag(entry.isPay),
      tag,
      updateTime: tag,
      wordCount: readTrimmedText(entry.wordCount) || null,
      imgUrl: readTrimmedText(entry.imgUrl) || null,
      resourceUrl: readTrimmedText(entry.resourceUrl) || null,
      variable: readJsChapterVariable(entry.variable),
      start: readJsChapterPosition(entry.start),
      end: readJsChapterPosition(entry.end),
    });
  });

  return chapters;
}

/** 把 getContent 返回值归一化为正文字符串（对齐 JsSourceEngine.normalizeJsResult） */
export function normalizeJsContent(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'string') {
    return value;
  }

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** JS 段评对象的标量字符串：对齐 Gson optString，对象/数组返回 null */
function readJsReviewScalarString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return null;
}

/** JS 段评对象的整数：对齐 Gson asInt（数字取整、数字串解析，布尔/对象/数组为 null） */
function readJsReviewInt(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : null;
  }

  if (typeof value === 'boolean') {
    return null;
  }

  if (typeof value === 'string') {
    const text = value.trim();

    if (!text) {
      return null;
    }

    if (/^[+-]?\d+$/.test(text)) {
      const parsed = Number.parseInt(text, 10);
      return Number.isFinite(parsed) ? parsed : null;
    }

    const parsed = Number(text);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
  }

  return null;
}

/** JS 段评 content 字段：对象按紧凑 JSON 文本处理，其它标量转字符串（对齐 JsSourceReview.optContent） */
function readJsReviewContent(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (isRecord(value)) {
    try {
      return JSON.stringify(value);
    } catch {
      return null;
    }
  }

  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return null;
}

/** JS 段评 badge 字段：数组逐项取值，单值按一项处理（对齐 JsSourceReview.optStrings） */
function readJsReviewStringList(value: unknown): string[] {
  if (value === null || value === undefined) {
    return [];
  }

  if (Array.isArray(value)) {
    return value
      .map((item) => (item === null || item === undefined ? null : readJsReviewScalarString(item)))
      .filter((item): item is string => item !== null);
  }

  const single = readJsReviewScalarString(value);
  return single === null ? [] : [single];
}

function parseJsReviewItem(
  item: Record<string, unknown>,
  baseUrl: string,
  replies: LegadoReviewDetailItem[],
): LegadoReviewDetailItem | null {
  const rawContent = readJsReviewContent(item.content);

  // 对齐 JsSourceReview.parseDetailItem：content 为空白的条目直接丢弃
  if (!rawContent || !rawContent.trim()) {
    return null;
  }

  const protocol = parseReviewContentProtocol(rawContent, baseUrl);
  const content = protocol ? (protocol.text ?? '') : rawContent;
  const avatarRaw = readJsReviewScalarString(item.avatar);
  // 空白头像按无头像处理，与规则版 legadoReview 的返回口径保持一致
  const avatar =
    avatarRaw === null || !avatarRaw.trim() ? null : absolutizeReviewUrl(baseUrl, avatarRaw);
  const badges = Array.from(
    new Set(readJsReviewStringList(item.badge).flatMap((value) => splitBadgeValue(value))),
  );

  return {
    id: readJsReviewScalarString(item.id),
    avatar,
    name: readJsReviewScalarString(item.name),
    replyToName: protocol?.replyToName ?? null,
    badges,
    content,
    imageUrl: protocol?.imageUrl ?? null,
    audioUrl: protocol?.audioUrl ?? null,
    time: protocol?.time ?? null,
    likeCount: protocol?.likeCount ?? null,
    replyCount: protocol?.replyCount ?? null,
    replies,
  };
}

/**
 * 扁平化嵌套 replies（对齐 JsSourceReview.flattenReplies）。
 * 预序深度优先：父条目被丢弃（content 空白）时仍继续遍历其子回复。
 */
function flattenJsReviewReplies(value: unknown, baseUrl: string): LegadoReviewDetailItem[] {
  if (!Array.isArray(value) || value.length === 0) {
    return [];
  }

  const flattened: LegadoReviewDetailItem[] = [];

  const visit = (items: unknown[]): void => {
    items.forEach((entry) => {
      if (!isRecord(entry)) {
        return;
      }

      const parsed = parseJsReviewItem(entry, baseUrl, []);

      if (parsed) {
        flattened.push(parsed);
      }

      if (Array.isArray(entry.replies)) {
        visit(entry.replies);
      }
    });
  };

  visit(value);
  return flattened;
}

/**
 * 解析 getReviewSummary 返回值（对齐 JsSourceReview.getReviewSummaryAwait）。
 *
 * JSON 数组条目按 paraIndex / count / paraData 编组为段落统计；
 * 非数组、空值和非法条目忽略，只收录段落序号为 -1 或正数且 count > 0 的段落。
 */
export function parseJsReviewSummary(value: unknown): ReviewSummaryResult {
  const parsed = readResponseValue(value);
  const counts: Record<number, number> = {};
  const keys: Record<number, string> = {};

  if (!Array.isArray(parsed)) {
    return { counts, keys };
  }

  parsed.forEach((entry) => {
    if (!isRecord(entry)) {
      return;
    }

    const paragraphIndex = readJsReviewInt(entry.paraIndex);

    if (paragraphIndex === null) {
      return;
    }

    const count = readJsReviewInt(entry.count) ?? 0;

    if ((paragraphIndex === -1 || paragraphIndex > 0) && count > 0) {
      counts[paragraphIndex] = count;
      keys[paragraphIndex] = readJsReviewScalarString(entry.paraData) ?? String(paragraphIndex);
    }
  });

  return { counts, keys };
}

/** 解析 getReviewDetail 返回对象（对齐 JsSourceReview.parseDetailObject）；缺少 items 数组返回 null */
export function parseJsReviewDetail(
  value: unknown,
  baseUrl: string,
): ReviewDetailPageResult | null {
  const parsed = readResponseValue(value);

  if (!isRecord(parsed) || !Array.isArray(parsed.items)) {
    return null;
  }

  const items: LegadoReviewDetailItem[] = [];

  parsed.items.forEach((entry) => {
    if (!isRecord(entry)) {
      return;
    }

    const replies = flattenJsReviewReplies(entry.replies, baseUrl);
    const item = parseJsReviewItem(entry, baseUrl, replies);

    if (item) {
      items.push(item);
    }
  });

  const nextRaw = readJsReviewScalarString(parsed.nextPageUrl);
  const nextPageUrl = nextRaw !== null && nextRaw.trim() ? nextRaw : null;

  return { items, nextPageUrl };
}

/**
 * 解析 getReviewReplies 返回对象（对齐 JsSourceReview.parseReplyObject）。
 *
 * 返回 null/undefined 视为空列表；JSON 解析失败或缺少 items 数组抛出格式错误。
 */
export function parseJsReviewReplies(value: unknown, baseUrl: string): LegadoReviewDetailItem[] {
  if (value === null || value === undefined) {
    return [];
  }

  const parsed = readResponseValue(value);

  if (!isRecord(parsed)) {
    throw new AppError('RULE_UNSUPPORTED', 'JS源 getReviewReplies 返回格式错误');
  }

  if (!Array.isArray(parsed.items)) {
    throw new AppError('RULE_UNSUPPORTED', 'JS源 getReviewReplies 返回格式错误,缺少 items 数组');
  }

  return flattenJsReviewReplies(parsed.items, baseUrl);
}
