import { AppError, isScriptAbortError } from '@/utils/errors';

import { encodeQueryValue, escapeEncode } from '../network/charset';
import { resolveRuleUrl, resolveUrl } from '../network/url';
import { isWebViewEnabled, parseWebViewDelay } from '../network/webView';
import { formatIntro } from '../legado-js/htmlFormat';
import {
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
  readUrlNetworkOptions,
  splitUrlOptions,
  type UrlNetworkOptions,
} from '../legado-js/urlOptions';
import {
  evaluateUrlScriptSegments,
  scriptValueToText,
  selectItemsAsync,
  tracedExtractField,
  tracedExtractFieldValues,
  tracedSelectItems,
  type RuleEvaluationContext,
  type RuleScriptRunner,
  type RuleTraceRecorder,
} from '../rule/script';
import { createLegadoBookContext, parseBookDetail, type SourceBookDetail } from './legadoBook';
import type { RuleFieldOptions } from '../rule';
import {
  formatBookAuthor,
  formatBookName,
  joinBookKind,
  wordCountFormat,
} from './legadoBookFields';
import {
  matchesBookUrlPattern,
  mergeOptionHeaders,
  readLegadoSourceConfig,
  legadoBookTypeOf,
  type LegadoBookSourceType,
} from './legadoConfig';
import { resolveSourceHeaders } from './legadoHeader';
import { bindBookUrlId } from './legadoIntro';
import { replacePageRanges } from './pageRange';
import { encodeUrlTemplateResult, renderUrlTemplate } from './urlTemplate';

/**
 * Legado 搜索规则解析。
 *
 * searchUrl 既可以是相对路径，也可以携带请求配置：
 *   /search?q={{key}},{"method":"POST","body":"key={{key}}"}
 * 还可以是脚本（<js>...</js>），由脚本生成真实地址或 data: 伪地址。
 */

export interface LegadoSearchConfig {
  searchUrl: string;
  /** 书源类型 bookSourceType，详情回退与文件书源判断使用 */
  bookSourceType: LegadoBookSourceType;
  /** 检测/调试书源时使用的搜索关键词（ruleSearch.checkKeyWord） */
  checkKeyWord: string;
  /** 书籍详情页地址匹配规则，搜索响应地址命中时按详情页解析 */
  bookUrlPattern: string;
  header: Record<string, string>;
  /** 书源 header 原文，可能是 JSON 字符串或 @js: / <js> 脚本 */
  headerText: string;
  charset: string | null;
  rules: Record<string, string>;
  /** 详情规则，列表为空且未配置 bookUrlPattern 时搜索回退按详情页解析 */
  ruleBookInfo: Record<string, string>;
}

export interface SearchRequest extends UrlNetworkOptions {
  url: string;
  method: 'GET' | 'POST';
  body: string | null;
  headers: Record<string, string>;
  /** 响应解码字符集（搜索规则选项或书源配置声明的字符集，已排除 escape） */
  charset: string | null;
  /** 请求参数编码方式（如 escape）；仅用于查询串/表单编码 */
  encodeCharset?: string;
  /** URL 选项声明用 WebView 加载页面获取渲染后的源码 */
  webView: boolean;
  /** WebView 页面加载完成后的额外等待（毫秒） */
  webViewDelayMs: number;
  /** WebView 页面加载完成后执行的 JS */
  webViewJs?: string;
  sourceRegex?: string;
  overrideUrlRegex?: string;
  /** URL 选项 retry：失败重试次数，总尝试次数 max(0, retry)+1 */
  retry: number;
  /** URL 选项 type：非空时响应体按原始字节转十六进制 */
  responseType?: string;
  /** URL 选项 bodyJs：响应二次处理脚本 */
  bodyJs?: string;
  /** URL 选项 timeout：请求超时（毫秒），未配置时跟随网络设置 */
  timeoutMs?: number;
  /** URL 选项 followRedirects：false 时不跟随重定向 */
  followRedirects?: boolean;
}

export interface SourceSearchBook {
  name: string;
  author: string | null;
  bookUrl: string | null;
  /**
   * bookUrl 是否来自规则或已确认的详情跳转：false 表示列表规则没有取到地址，bookUrl 只是回落的响应地址，
   * 只能用于展示，不能当详情页地址使用。
   */
  bookUrlFromRule?: boolean;
  coverUrl: string | null;
  intro: string | null;
  kind: string | null;
  latestChapter: string | null;
  updateTime: string | null;
  wordCount: string | null;
  /** 书籍类型位掩码（Legado BookType，JS 源 search/explore 返回值或来源书源类型） */
  type?: number;
}

/**
 * 判断搜索结果的书址能否作为详情地址使用。
 *
 * 列表规则取不到 bookUrl 时 bookUrl 会回落到搜索页地址（对齐 Legado 的 getAbsoluteURL 语义），
 * 该地址只能用于展示；测源与 reGetBook 也可以使用已确认的详情跳转地址。
 */
export function hasRuleBookUrl(
  book: SourceSearchBook,
): book is SourceSearchBook & { bookUrl: string } {
  return Boolean(book.bookUrl) && book.bookUrlFromRule !== false;
}

/**
 * 聚合书源在搜不到内容时会返回一条「伪书」占位条目，例如
 * 「没有找到包含：我在当铺鉴宝的那几年的书」，它不是真实书籍。
 *
 * 判定同时要求「无结果前缀」和「结果类措辞」，避免误伤
 * 书名确实以「找不到」等词开头的作品。
 */
const NO_RESULT_PREFIX = /^(没有找到|未找到|找不到|搜索不到|搜不到|抱歉|暂无|无相关|没有相关)/;
const NO_RESULT_MARKER = /(包含|相关|结果|书籍|小说|的书|的作品|关键词)/;

export function isPlaceholderBookName(name: string): boolean {
  const trimmed = name.trim();

  return trimmed.length <= 60 && NO_RESULT_PREFIX.test(trimmed) && NO_RESULT_MARKER.test(trimmed);
}

/** 列表未命中时，推荐区的作者、封面等也可能被详情规则取到。仅在回退路径过滤搜索页标题。 */
function isSearchResultHeading(name: string): boolean {
  if (
    /^(?:搜索结果|搜索列表|全部结果|暂无数据|暂无结果|无搜索结果|search results?)(?:$|[：:\s（(])/i.test(
      name,
    )
  ) {
    return true;
  }
  if (/(?:的|[”’」』】》"'\s])搜索(?:结果|列表)(?:$|[：:\s（(])/.test(name)) {
    return true;
  }
  return /^(?:抱歉[，,！!\s]*)?(?:没有找到|未找到|找不到|搜索不到|搜不到)\s*[：:]?\s*[“‘「『【《"']/.test(
    name,
  );
}

/** 列表为空回退详情解析时，要求详情命中实际书籍特征，避免空结果页生成伪书 */
function hasBookDetailEvidence(detail: SourceBookDetail, baseUrl: string): boolean {
  const strong =
    Boolean(detail.author?.trim()) ||
    Boolean(detail.lastChapter?.trim()) ||
    (Boolean(detail.tocUrl) && detail.tocUrl !== baseUrl) ||
    detail.downloadUrls.length > 0;

  if (strong) {
    return true;
  }

  const weak = [detail.intro, detail.kind, detail.wordCount, detail.updateTime].filter((value) =>
    Boolean(value?.trim()),
  );

  return weak.length >= 2;
}

export function readLegadoSearchConfig(rawConfig: string): LegadoSearchConfig {
  const config = readLegadoSourceConfig(rawConfig);

  return {
    searchUrl: config.searchUrl,
    bookSourceType: config.bookSourceType,
    checkKeyWord: config.ruleSearch.checkKeyWord ?? '',
    bookUrlPattern: config.bookUrlPattern,
    header: config.header,
    headerText: config.headerText,
    charset: config.charset,
    rules: config.ruleSearch,
    ruleBookInfo: config.ruleBookInfo,
  };
}

/** Legado 检测书源时未配置有效 checkKeyWord 的回退关键词 */
export const DEFAULT_CHECK_KEYWORD = '我的';

/** checkKeyWord 里出现这些片段说明填的是地址或规则语法，不能当搜索词 */
const INVALID_CHECK_KEYWORD_TOKENS = ['http', '::', '++', '--'];

/**
 * 对齐 Legado BookSource.getCheckKeyword(default)：
 * 关键词 trim 后非空且不含 http / :: / ++ / -- 才采用，否则回退 fallback（缺省为「我的」）。
 */
export function resolveCheckKeyWord(
  checkKeyWord: string | null | undefined,
  fallback: string = DEFAULT_CHECK_KEYWORD,
): string {
  const trimmed = String(checkKeyWord ?? '').trim();

  if (
    trimmed.length > 0 &&
    !INVALID_CHECK_KEYWORD_TOKENS.some((token) => trimmed.includes(token))
  ) {
    return trimmed;
  }

  const fallbackText = fallback.trim();
  return fallbackText || DEFAULT_CHECK_KEYWORD;
}

/** URL 模板结果需要按 URL 规则编码；POST body 保持原文 */
interface TemplateRenderContext {
  keyword: string;
  page: number;
  pageText: string;
  encodedKey: string;
  charset: string | null;
  baseUrl: string;
  runner?: RuleScriptRunner;
  /** URL 模板结果需要按 URL 规则编码；POST body 保持原文 */
  encodeUrlResult: boolean;
  /** 是否按尾部 `,{...}` 拆分选项 JSON；POST body 传 false 渲染全文 */
  splitUrlOptions: boolean;
}

async function renderTemplate(
  template: string,
  context: TemplateRenderContext,
): Promise<{ text: string; usesKey: boolean }> {
  return renderUrlTemplate(template, {
    runner: context.runner,
    key: context.keyword,
    keyText: context.encodedKey,
    page: context.page,
    baseUrl: context.baseUrl,
    url: context.baseUrl,
    formatResult: (text) =>
      isEscapeCharset(context.charset)
        ? escapeEncode(text)
        : context.encodeUrlResult
          ? encodeUrlTemplateResult(text, context.charset)
          : text,
    missingRunner: 'throw',
    missingRunnerMessage: '搜索地址模板包含脚本表达式，但没有提供脚本执行器',
    splitUrlOptions: context.splitUrlOptions,
  });
}

async function resolveSearchUrl(
  raw: string,
  keyword: string,
  runner: RuleScriptRunner | undefined,
  page: number,
  baseUrl: string,
): Promise<string> {
  const resolved = await evaluateUrlScriptSegments(raw, async (code, current) => {
    if (!runner) {
      throw new AppError('RULE_UNSUPPORTED', '书源搜索地址是脚本，但没有提供脚本执行器');
    }

    return runner(code, { key: keyword, page, baseUrl, result: current });
  });

  return resolved.text;
}

export async function buildSearchRequest(
  sourceUrl: string,
  config: LegadoSearchConfig,
  keyword: string,
  runner?: RuleScriptRunner,
  page = 1,
): Promise<SearchRequest> {
  const raw = config.searchUrl.trim();

  if (!raw) {
    throw new AppError('RULE_UNSUPPORTED', '书源没有配置搜索地址 searchUrl');
  }

  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const resolved = await resolveSearchUrl(raw, keyword, runner, safePage, sourceUrl);
  const { url: urlTemplate, options } = splitUrlOptions(resolved, { skipTemplates: true });
  const optionHeaders = readOptionHeaders(options);
  const optionCharset = readOptionCharset(options) ?? '';
  // charset=escape 只用于请求参数编码；响应解码使用真实的显式字符集或书源配置
  const encodeCharset = optionCharset || config.charset || null;
  const charset = isEscapeCharset(encodeCharset)
    ? isEscapeCharset(config.charset)
      ? null
      : config.charset || null
    : encodeCharset;
  // charset=escape 时按 escape 编码关键词，已编码的 %XX 会被 transport 原样保留
  const encodedKey = isEscapeCharset(encodeCharset)
    ? escapeEncode(keyword)
    : encodeQueryValue(keyword, encodeCharset);
  const pageText = String(safePage);
  const method = readOptionMethod(options) === 'POST' ? 'POST' : 'GET';
  const templateContext: TemplateRenderContext = {
    keyword,
    page: safePage,
    pageText,
    encodedKey,
    charset: encodeCharset,
    baseUrl: sourceUrl,
    runner,
    encodeUrlResult: true,
    splitUrlOptions: true,
  };
  const renderedUrl = await renderTemplate(urlTemplate, templateContext);
  // `{{}}` 整体替换为空时不覆盖原地址（Legado replaceKeyPageJs 的 if (url) 语义）
  const urlText = renderedUrl.text !== '' ? renderedUrl.text : urlTemplate;
  let urlPart = replacePageRanges(urlText, safePage);

  if (!renderedUrl.usesKey && method === 'GET') {
    urlPart += encodedKey;
  }

  let finalUrl = resolveUrl(sourceUrl, urlPart);
  const jsOption = readOptionJs(options);

  if (jsOption && runner) {
    try {
      const result = await runner(jsOption, {
        key: keyword,
        page: safePage,
        baseUrl: sourceUrl,
        result: finalUrl,
      });
      const text = scriptValueToText(result).trim();

      if (looksLikeUrl(text)) {
        finalUrl = resolveUrl(finalUrl, text);
      }
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }
      // 其他 js 选项执行失败时保留原地址
    }
  }

  const bodyTemplate = readOptionBody(options);
  const body = bodyTemplate
    ? (
        await renderTemplate(bodyTemplate, {
          ...templateContext,
          encodeUrlResult: false,
          splitUrlOptions: false,
        })
      ).text
    : null;

  const webViewJs = typeof options.webJs === 'string' ? options.webJs.trim() : '';
  const sourceHeaders = await resolveSourceHeaders(config.headerText, config.header, runner, {
    key: keyword,
    page: safePage,
    baseUrl: sourceUrl,
  });
  const headers = mergeOptionHeaders(sourceHeaders, optionHeaders);

  return {
    ...readUrlNetworkOptions(options, optionHeaders),
    url: finalUrl,
    method,
    body,
    headers,
    charset,
    encodeCharset: isEscapeCharset(encodeCharset) ? (encodeCharset ?? undefined) : undefined,
    webView: isWebViewEnabled(options.webView),
    webViewDelayMs: parseWebViewDelay(options.webViewDelayTime),
    webViewJs: webViewJs || undefined,
    sourceRegex:
      typeof options.sourceRegex === 'string' ? options.sourceRegex.trim() || undefined : undefined,
    overrideUrlRegex:
      typeof options.overrideUrlRegex === 'string'
        ? options.overrideUrlRegex.trim() || undefined
        : undefined,
    retry: readOptionRetry(options, method),
    responseType: readOptionType(options) ?? undefined,
    bodyJs: readOptionBodyJs(options) ?? undefined,
    timeoutMs: readOptionTimeout(options) ?? undefined,
    followRedirects: readOptionFollowRedirects(options) ?? undefined,
  };
}

async function parseSearchBookFromDetail(
  content: string,
  config: LegadoSearchConfig,
  baseUrl: string,
  runner: RuleScriptRunner,
  trace?: RuleTraceRecorder,
  requireEvidence = false,
): Promise<SourceSearchBook | null> {
  const detail = await parseBookDetail(
    content,
    { ruleBookInfo: config.ruleBookInfo, bookSourceType: config.bookSourceType },
    baseUrl,
    {
      runner,
      baseUrl,
      values: {
        book: createLegadoBookContext({
          bookUrl: baseUrl,
          type: legadoBookTypeOf(config.bookSourceType),
        }),
      },
      trace,
    },
  );
  const name = detail.name?.trim() ?? '';

  if (!name || isPlaceholderBookName(name)) {
    return null;
  }

  if (requireEvidence && (isSearchResultHeading(name) || !hasBookDetailEvidence(detail, baseUrl))) {
    trace?.({
      field: 'ruleSearch.bookInfo',
      rule: config.ruleBookInfo.name ?? '',
      status: 'empty',
      output: '列表规则结果为空，详情解析未命中书籍特征，已忽略',
    });

    return null;
  }

  return {
    name,
    author: detail.author,
    bookUrl: baseUrl,
    coverUrl: detail.coverUrl,
    intro: detail.intro,
    kind: detail.kind,
    latestChapter: detail.lastChapter,
    updateTime: detail.updateTime,
    wordCount: detail.wordCount,
    type: detail.type ?? legadoBookTypeOf(config.bookSourceType),
  };
}

/** 搜索端点常自补分页、排序或跟踪参数。同路径跳转需有新的书籍标识。 */
function redirectedToDetail(requestUrl: string | undefined, responseUrl: string): boolean {
  const identity = (url: string) => {
    const match = /^https?:\/\/([^/?#\s]+)([^?#]*)(\?[^#]*)?/i.exec(url.trim());
    if (!match) return null;
    const path = match[1].toLowerCase() + match[2].replace(/\/+$/, '');
    const bookId = /[?&](?:book_?id|novel_?id|bid|id|book)=([^&#]+)/i.exec(match[3] ?? '')?.[1];
    return { path, bookId };
  };

  const from = identity(requestUrl ?? '');
  const to = identity(responseUrl);
  return Boolean(from && to && (from.path !== to.path || (to.bookId && to.bookId !== from.bookId)));
}

export async function parseSearchResults(
  content: string,
  config: LegadoSearchConfig,
  baseUrl: string,
  runner: RuleScriptRunner,
  trace?: RuleTraceRecorder,
  requestUrl?: string,
): Promise<SourceSearchBook[]> {
  const pattern = config.bookUrlPattern.trim();

  // Legado：搜索响应地址直接命中 bookUrlPattern 时按详情页解析（单条结果型书源）
  if (pattern && matchesBookUrlPattern(pattern, baseUrl)) {
    trace?.({
      field: 'ruleSearch.bookUrlPattern',
      rule: pattern,
      status: 'success',
      output: '响应地址命中 bookUrlPattern，按详情页解析',
    });

    const book = await parseSearchBookFromDetail(content, config, baseUrl, runner, trace);

    return book ? [book] : [];
  }

  const listRule = (config.rules.bookList ?? '').trim();
  let books: SourceSearchBook[] = [];

  if (listRule) {
    books = await parseBookList(
      content,
      config.rules,
      baseUrl,
      runner,
      'ruleSearch',
      trace,
      legadoBookTypeOf(config.bookSourceType),
    );
  }

  // 对齐 Legado BookList.analyzeBookList：不要求 bookList 为空，列表结果为空且未配置 bookUrlPattern
  // （含 NONE）时都回退按详情页解析；配置了 bookList 时要求详情命中书籍特征，避免空结果页生成伪书。
  // 列表为空时还需确认响应已离开搜索页，避免把搜索地址作为书址保存。
  if (books.length === 0 && !pattern) {
    if (!listRule && !(config.ruleBookInfo.name ?? '').trim()) {
      throw new AppError(
        'RULE_UNSUPPORTED',
        '书源没有配置 ruleSearch.bookList 或 ruleBookInfo.name',
      );
    }

    trace?.({
      field: 'ruleSearch.bookList',
      rule: listRule,
      status: 'empty',
      output: listRule ? '列表规则结果为空，按详情页解析' : '未配置书籍列表规则，按详情页解析',
    });

    try {
      const book = await parseSearchBookFromDetail(
        content,
        config,
        baseUrl,
        runner,
        trace,
        Boolean(listRule),
      );

      if (book) {
        books = [
          listRule ? { ...book, bookUrlFromRule: redirectedToDetail(requestUrl, baseUrl) } : book,
        ];
      }
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }
      trace?.({
        field: 'ruleSearch.bookInfo',
        rule: config.ruleBookInfo.name ?? '',
        status: 'error',
        error: error instanceof Error ? error.message : '详情页解析失败',
      });
    }
  }

  return books;
}

/** 调试时每个阶段最多记录前两条目的字段结果，避免步骤列表过长 */
const TRACE_ITEM_LIMIT = 2;

/**
 * 按字段规则解析书籍列表。
 *
 * 搜索与发现页共用同一套结构（bookList/name/author/...），
 * 只是规则集合不同。
 */
export async function parseBookList(
  content: string,
  rules: Record<string, string>,
  baseUrl: string,
  runner: RuleScriptRunner,
  scope = 'ruleSearch',
  trace?: RuleTraceRecorder,
  bookType?: number,
): Promise<SourceSearchBook[]> {
  let listRule = (rules.bookList ?? '').trim();
  /** 前导 `-` 表示结果倒序：解析后反转；前导 `+` 仅去掉前缀 */
  let reverse = false;

  if (listRule.startsWith('-')) {
    reverse = true;
    listRule = listRule.slice(1).trim();
  } else if (listRule.startsWith('+')) {
    listRule = listRule.slice(1).trim();
  }

  if (!listRule) {
    throw new AppError('RULE_UNSUPPORTED', `书源没有配置书籍列表规则 ${scope}.bookList`);
  }

  const context: RuleEvaluationContext = { runner, baseUrl, trace };
  const items = trace
    ? await tracedSelectItems(content, listRule, `${scope}.bookList`, context)
    : await selectItemsAsync(content, listRule, context);
  const books: SourceSearchBook[] = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];

    if (!item) {
      continue;
    }

    const shouldTrace = Boolean(trace) && index < TRACE_ITEM_LIMIT;
    // 非 trace 条目同样经 traced 提取：单个字段的规则语法错误按空值降级，不中断整次搜索
    const fieldContext: RuleEvaluationContext = shouldTrace
      ? context
      : { ...context, trace: undefined };
    const extract = (
      field: string,
      rule: string,
      options?: RuleFieldOptions,
    ): Promise<string | null> =>
      tracedExtractField(item, rule, `${scope}.${field}`, fieldContext, index, options);
    const extractValues = (field: string, rule: string): Promise<string[]> =>
      tracedExtractFieldValues(item, rule, `${scope}.${field}`, fieldContext, index);

    const name = formatBookName(await extract('name', rules.name ?? ''));

    if (!name || isPlaceholderBookName(name)) {
      continue;
    }

    const author = formatBookAuthor(await extract('author', rules.author ?? '')) || null;
    const kind = joinBookKind(await extractValues('kind', rules.kind ?? ''));
    const wordCount = wordCountFormat(await extract('wordCount', rules.wordCount ?? '')) || null;
    const lastChapter = (await extract('lastChapter', rules.lastChapter ?? ''))?.trim() || null;
    const introRaw = await extract('intro', rules.intro ?? '');
    const intro = formatIntro(introRaw ?? '') || null;
    // URL 字段按 Legado isUrl 语义只取首个值，其余字段默认按多值合并
    const coverRaw = await extract('coverUrl', rules.coverUrl ?? '', { mergeHtmlValues: false });
    const coverUrl = coverRaw ? resolveRuleUrl(baseUrl, coverRaw) || null : null;
    const bookUrlRule = rules.bookUrl ?? '';
    const bookUrlRaw = await extract(
      'bookUrl',
      item.kind === 'json' ? bindBookUrlId(bookUrlRule, item.value) : bookUrlRule,
      { mergeHtmlValues: false },
    );
    const bookUrlResolved = bookUrlRaw ? resolveRuleUrl(baseUrl, bookUrlRaw) : '';
    const bookUrl = bookUrlResolved || baseUrl;

    books.push({
      name,
      author,
      bookUrl,
      bookUrlFromRule: Boolean(bookUrlResolved),
      coverUrl,
      intro,
      kind,
      latestChapter: lastChapter,
      updateTime: (await extract('updateTime', rules.updateTime ?? ''))?.trim() || null,
      wordCount,
      ...(typeof bookType === 'number' && bookType > 0 ? { type: bookType } : {}),
    });
  }

  if (reverse) {
    books.reverse();
  }

  return books;
}
