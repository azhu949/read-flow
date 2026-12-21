import { AppError } from '@/utils/errors';

import { encodeQueryValue, escapeEncode } from '../network/charset';
import { resolveRuleUrl, resolveUrl } from '../network/url';
import { isWebViewEnabled, parseWebViewDelay } from '../network/webView';
import {
  findTemplateEnd,
  isEscapeCharset,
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
} from '../legado-js/urlOptions';
import {
  extractFieldAsync,
  parseScriptRule,
  scriptValueToText,
  selectItemsAsync,
  tracedExtractField,
  tracedSelectItems,
  type RuleEvaluationContext,
  type RuleScriptRunner,
  type RuleTraceRecorder,
} from '../rule/script';
import { createLegadoBookContext, parseBookDetail } from './legadoBook';
import { matchesBookUrlPattern, readLegadoSourceConfig } from './legadoConfig';
import { resolveSourceHeaders } from './legadoHeader';

/**
 * Legado 搜索规则解析。
 *
 * searchUrl 既可以是相对路径，也可以携带请求配置：
 *   /search?q={{key}},{"method":"POST","body":"key={{key}}"}
 * 还可以是脚本（<js>...</js>），由脚本生成真实地址或 data: 伪地址。
 */

export interface LegadoSearchConfig {
  searchUrl: string;
  /** 检测/调试书源时使用的搜索关键词（ruleSearch.checkKeyWord） */
  checkKeyWord: string;
  /** 书籍详情页地址匹配规则，搜索响应地址命中时按详情页解析 */
  bookUrlPattern: string;
  header: Record<string, string>;
  /** 书源 header 原文，可能是 JSON 字符串或 @js: / <js> 脚本 */
  headerText: string;
  charset: string | null;
  rules: Record<string, string>;
  /** 详情规则，未配置 bookList 与 bookUrlPattern 时搜索无结果回退按详情页解析 */
  ruleBookInfo: Record<string, string>;
}

export interface SearchRequest {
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
  /** URL 选项 retry：失败重试次数，总尝试次数 max(0, retry)+1 */
  retry: number;
  /** URL 选项 type：非空时响应体按原始字节转十六进制 */
  responseType?: string;
  /** URL 选项 bodyJs：响应二次处理脚本 */
  bodyJs?: string;
}

export interface SourceSearchBook {
  name: string;
  author: string | null;
  bookUrl: string | null;
  coverUrl: string | null;
  intro: string | null;
  kind: string | null;
  latestChapter: string | null;
  updateTime: string | null;
  wordCount: string | null;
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

export function readLegadoSearchConfig(rawConfig: string): LegadoSearchConfig {
  const config = readLegadoSourceConfig(rawConfig);

  return {
    searchUrl: config.searchUrl,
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

/** 匹配模板表达式中引用 key 变量的写法，忽略字符串字面量里的 key */
const QUOTED_SEGMENT_PATTERN = /(['"`])(?:\\.|(?!\1)[\s\S])*\1/g;
const KEY_IDENTIFIER_PATTERN = /\bkey\b/;
const PAGE_RANGE_PATTERN = /<([^<>]*?)>/g;
/** URL 中可直接保留的 ASCII 字符（RFC 3986 保留/非保留字符与 %；#、&、+ 会破坏查询串结构或语义，不保留） */
const URL_PRESERVED_ASCII = "-._~!$'()*,;=:@/?[]%";

function expressionReferencesKey(expression: string): boolean {
  return KEY_IDENTIFIER_PATTERN.test(expression.replace(QUOTED_SEGMENT_PATTERN, ''));
}

function templateValueToText(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return String(value);
    }

    return Number.isInteger(value) ? value.toFixed(0) : String(value);
  }

  if (typeof value === 'boolean') {
    return String(value);
  }

  return scriptValueToText(value);
}

/** 编码 URL 模板表达式结果中不能直接出现在地址里的字符，仅保留不会破坏查询值语义的 URL 字符 */
function encodeUrlTemplateResult(text: string, charset: string | null): string {
  let output = '';

  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;

    if (code < 0x80) {
      if (code === 0x20) {
        output += '%20';
      } else if (code >= 0x20 && code !== 0x7f && URL_PRESERVED_ASCII.includes(char)) {
        output += char;
      } else {
        output += encodeQueryValue(char, charset);
      }
      continue;
    }

    output += encodeQueryValue(char, charset);
  }

  return output;
}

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
}

async function evaluateTemplateExpression(
  expression: string,
  context: TemplateRenderContext,
): Promise<{ text: string; usesKey: boolean }> {
  const value = expression.trim();

  if (!value) {
    return { text: '', usesKey: false };
  }

  const usesKey = expressionReferencesKey(value);

  if (value === 'key') {
    return { text: context.encodedKey, usesKey: true };
  }

  if (value === 'page') {
    return { text: context.pageText, usesKey };
  }

  if (!context.runner) {
    throw new AppError('RULE_UNSUPPORTED', '搜索地址模板包含脚本表达式，但没有提供脚本执行器');
  }

  const result = await context.runner(value, {
    key: context.keyword,
    page: context.page,
    baseUrl: context.baseUrl,
  });
  const text = templateValueToText(result);

  // charset=escape 时整个表达式结果按 escape 编码，已编码的 %XX 会被原样保留；
  // 其余字符集下表达式结果里的 #、&、+ 由 encodeUrlTemplateResult 编码，避免破坏查询串/表单结构。
  return {
    text: isEscapeCharset(context.charset)
      ? escapeEncode(text)
      : context.encodeUrlResult
        ? encodeUrlTemplateResult(text, context.charset)
        : text,
    usesKey,
  };
}

async function renderTemplate(
  template: string,
  context: TemplateRenderContext,
): Promise<{ text: string; usesKey: boolean }> {
  let output = '';
  let cursor = 0;
  let usesKey = false;

  while (cursor < template.length) {
    const open = template.indexOf('{{', cursor);

    if (open < 0) {
      break;
    }

    const close = findTemplateEnd(template, open);

    if (close < 0) {
      break;
    }

    output += template.slice(cursor, open);

    const result = await evaluateTemplateExpression(template.slice(open + 2, close), context);

    output += result.text;
    usesKey = usesKey || result.usesKey;
    cursor = close + 2;
  }

  output += template.slice(cursor);

  return { text: output, usesKey };
}

/** 替换 `<1,2,3>` 形式的页码区间：页码超出时取最后一个 */
function replacePageRanges(template: string, page: number): string {
  return template.replace(PAGE_RANGE_PATTERN, (match, content: string) => {
    const pages = content.split(',').map((item) => item.trim());

    if (pages.length === 0) {
      return match;
    }

    const index = page < pages.length ? page - 1 : pages.length - 1;

    return pages[index] ?? match;
  });
}

async function resolveSearchUrl(
  raw: string,
  keyword: string,
  runner: RuleScriptRunner | undefined,
  page: number,
): Promise<string> {
  const script = parseScriptRule(raw);

  if (!script) {
    return raw;
  }

  if (!runner) {
    throw new AppError('RULE_UNSUPPORTED', '书源搜索地址是脚本，但没有提供脚本执行器');
  }

  const result = await runner(script.code, { key: keyword, page });
  const text = scriptValueToText(result).trim();

  return text;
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
  const resolved = await resolveSearchUrl(raw, keyword, runner, safePage);
  const { url: urlTemplate, options } = splitUrlOptions(resolved, { skipTemplates: true });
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
  };
  const renderedUrl = await renderTemplate(urlTemplate, templateContext);
  let urlPart = replacePageRanges(renderedUrl.text, safePage);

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
    } catch {
      // js 选项执行失败时保留原地址
    }
  }

  const bodyTemplate = readOptionBody(options);
  const body = bodyTemplate
    ? (
        await renderTemplate(bodyTemplate, {
          ...templateContext,
          encodeUrlResult: false,
        })
      ).text
    : null;

  const webViewJs = typeof options.webJs === 'string' ? options.webJs.trim() : '';
  const sourceHeaders = await resolveSourceHeaders(config.headerText, config.header, runner, {
    key: keyword,
    page: safePage,
    baseUrl: sourceUrl,
  });
  const headers = {
    ...sourceHeaders,
    ...readOptionHeaders(options),
  };

  return {
    url: finalUrl,
    method,
    body,
    headers,
    charset,
    encodeCharset: isEscapeCharset(encodeCharset) ? (encodeCharset ?? undefined) : undefined,
    webView: isWebViewEnabled(options.webView),
    webViewDelayMs: parseWebViewDelay(options.webViewDelayTime),
    webViewJs: webViewJs || undefined,
    retry: readOptionRetry(options),
    responseType: readOptionType(options) ?? undefined,
    bodyJs: readOptionBodyJs(options) ?? undefined,
  };
}

async function parseSearchBookFromDetail(
  content: string,
  config: LegadoSearchConfig,
  baseUrl: string,
  runner: RuleScriptRunner,
  trace?: RuleTraceRecorder,
): Promise<SourceSearchBook | null> {
  const detail = await parseBookDetail(content, { ruleBookInfo: config.ruleBookInfo }, baseUrl, {
    runner,
    baseUrl,
    values: { book: createLegadoBookContext({ bookUrl: baseUrl }) },
    trace,
  });
  const name = detail.name?.trim() ?? '';

  if (!name || isPlaceholderBookName(name)) {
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
  };
}

export async function parseSearchResults(
  content: string,
  config: LegadoSearchConfig,
  baseUrl: string,
  runner: RuleScriptRunner,
  trace?: RuleTraceRecorder,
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
    books = await parseBookList(content, config.rules, baseUrl, runner, 'ruleSearch', trace);
  }

  // 未配置 bookUrlPattern 时回退详情页解析；响应地址命中 bookUrlPattern 的情况已在上方处理，
  // 配置了 bookUrlPattern（含 NONE，NONE 视为已配置）但响应地址未命中时不回退；
  // 列表规则存在但结果为空时也不回退，避免把无结果页里的站点标题或推荐块解析成一本假书。
  if (books.length === 0 && !listRule && !pattern) {
    if (!(config.ruleBookInfo.name ?? '').trim()) {
      throw new AppError(
        'RULE_UNSUPPORTED',
        '书源没有配置 ruleSearch.bookList 或 ruleBookInfo.name',
      );
    }

    trace?.({
      field: 'ruleSearch.bookList',
      rule: listRule,
      status: 'empty',
      output: '未配置书籍列表规则，按详情页解析',
    });

    try {
      const book = await parseSearchBookFromDetail(content, config, baseUrl, runner, trace);

      if (book) {
        books = [book];
      }
    } catch (error) {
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
    const extract = (field: string, rule: string): Promise<string | null> =>
      shouldTrace
        ? tracedExtractField(item, rule, `${scope}.${field}`, context, index)
        : extractFieldAsync(item, rule, context);

    const name = await extract('name', rules.name ?? '');
    const bookUrlRaw = await extract('bookUrl', rules.bookUrl ?? '');
    const coverRaw = await extract('coverUrl', rules.coverUrl ?? '');

    if (!name || isPlaceholderBookName(name)) {
      continue;
    }

    books.push({
      name,
      author: await extract('author', rules.author ?? ''),
      bookUrl: bookUrlRaw ? resolveRuleUrl(baseUrl, bookUrlRaw) : null,
      coverUrl: coverRaw ? resolveRuleUrl(baseUrl, coverRaw) : null,
      intro: await extract('intro', rules.intro ?? ''),
      kind: await extract('kind', rules.kind ?? ''),
      latestChapter: await extract('lastChapter', rules.lastChapter ?? ''),
      updateTime: await extract('updateTime', rules.updateTime ?? ''),
      wordCount: await extract('wordCount', rules.wordCount ?? ''),
    });
  }

  if (reverse) {
    books.reverse();
  }

  return books;
}
