import { AppError } from '@/utils/errors';

import { resolveRuleUrl } from '../network/url';
import type { SourceBookDetail, SourceChapter } from './legadoBook';
import type { LegadoBookSourceType } from './legadoConfig';
import type { SourceSearchBook } from './legadoSearch';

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
] as const;

export type JsSourceFunctionName = (typeof JS_SOURCE_FUNCTION_NAMES)[number];

/** JS 源 config 对象里与执行流程相关的字段（完整 config 其余字段只保留在 mainJs 中） */
export interface JsSourceConfigMeta {
  bookSourceUrl: string;
  bookSourceName: string;
  bookSourceType: LegadoBookSourceType;
  /** 发现页分类定义文本（数组会序列化为 JSON 字符串，空数组为空串） */
  exploreUrl: string;
  loginUi: string;
  /** config.maxBatchSize，未声明时为 null */
  maxBatchSize: number | null;
}

export interface JsSourceMeta {
  config: JsSourceConfigMeta;
  functions: Record<JsSourceFunctionName, boolean>;
}

/** JS 源批量正文每批上限（对齐 BookSource.MAX_CONTENT_BATCH_SIZE） */
export const JS_SOURCE_MAX_BATCH_SIZE = 50;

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
    "  if (typeof config !== 'undefined') { __rfConfig = config; }",
    "  else if (typeof source === 'object' && source !== null && typeof source.getKey !== 'function') { __rfConfig = source; }",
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

/** 校验并解析 mainJs 顶层收集到的 config 与函数声明信息 */
export function parseJsSourceMeta(value: unknown): JsSourceMeta {
  if (!isRecord(value)) {
    throw new AppError('RULE_UNSUPPORTED', 'JS源配置读取结果格式错误');
  }

  const rawConfig = value.config;
  const rawFunctions = value.functions;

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

  const loginUi = readLoginUiText(plainConfig.loginUi);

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

  return {
    config: {
      bookSourceUrl,
      bookSourceName,
      bookSourceType,
      exploreUrl,
      loginUi,
      maxBatchSize,
    },
    functions,
  };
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
export function parseJsSearchBooks(value: unknown): SourceSearchBook[] {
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
 * 合并 getBookInfo 结果与搜索/详情阶段已有的书籍字段，产出 SourceBookDetail。
 *
 * 对齐 JsSourceMarshaller.mergeBookInfo 的字段覆盖规则：
 * name 仅在 canReName 时覆盖；author 在 canReName 或本地为空时覆盖；
 * 其余字段有非 null 值即覆盖；下载地址过滤 javascript: 并相对 bookUrl 绝对化。
 */
export function mergeJsBookInfo(
  base: Record<string, unknown>,
  info: Record<string, unknown> | null,
  options: { canReName?: boolean; bookKind: string },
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
  };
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
