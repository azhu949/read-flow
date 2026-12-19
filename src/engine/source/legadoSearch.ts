import { AppError } from '@/utils/errors';

import { encodeQueryValue } from '../network/charset';
import { resolveRuleUrl, resolveUrl } from '../network/url';
import { isWebViewEnabled, parseWebViewDelay } from '../network/webView';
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
import { parseSourceHeaders, readLegadoSourceConfig } from './legadoConfig';

/**
 * Legado 搜索规则解析。
 *
 * searchUrl 既可以是相对路径，也可以携带请求配置：
 *   /search?q={{key}},{"method":"POST","body":"key={{key}}"}
 * 还可以是脚本（<js>...</js>），由脚本生成真实地址或 data: 伪地址。
 */

export interface LegadoSearchConfig {
  searchUrl: string;
  header: Record<string, string>;
  charset: string | null;
  rules: Record<string, string>;
}

export interface SearchRequest {
  url: string;
  method: 'GET' | 'POST';
  body: string | null;
  headers: Record<string, string>;
  /** 搜索规则选项或书源配置声明的字符集，用于关键词编码与响应解码 */
  charset: string | null;
  /** URL 选项声明用 WebView 加载页面获取渲染后的源码 */
  webView: boolean;
  /** WebView 页面加载完成后的额外等待（毫秒） */
  webViewDelayMs: number;
  /** WebView 页面加载完成后执行的 JS */
  webViewJs?: string;
}

export interface SourceSearchBook {
  name: string;
  author: string | null;
  bookUrl: string | null;
  coverUrl: string | null;
  intro: string | null;
  kind: string | null;
  latestChapter: string | null;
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
    header: config.header,
    charset: config.charset,
    rules: config.ruleSearch,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function splitTemplate(raw: string): { urlTemplate: string; options: Record<string, unknown> } {
  const index = raw.indexOf(',{');

  if (index < 0) {
    return { urlTemplate: raw, options: {} };
  }

  try {
    const parsed: unknown = JSON.parse(raw.slice(index + 1));
    return { urlTemplate: raw.slice(0, index), options: isRecord(parsed) ? parsed : {} };
  } catch {
    return { urlTemplate: raw, options: {} };
  }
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
  const { urlTemplate, options } = splitTemplate(resolved);
  const optionCharset =
    typeof options.charset === 'string' && options.charset.trim() ? options.charset.trim() : '';
  const charset = optionCharset || config.charset || null;
  const encodedKey = encodeQueryValue(keyword, charset);
  const pageText = String(safePage);
  const method =
    typeof options.method === 'string' && options.method.toUpperCase() === 'POST' ? 'POST' : 'GET';
  const bodyTemplate = typeof options.body === 'string' ? options.body : null;
  const body = bodyTemplate
    ? bodyTemplate.split('{{key}}').join(encodedKey).split('{{page}}').join(pageText)
    : null;
  let urlPart = urlTemplate.split('{{key}}').join(encodedKey).split('{{page}}').join(pageText);

  if (!urlTemplate.includes('{{key}}') && method === 'GET') {
    urlPart += encodedKey;
  }

  const webViewJs = typeof options.webJs === 'string' ? options.webJs.trim() : '';

  return {
    url: resolveUrl(sourceUrl, urlPart),
    method,
    body,
    headers: { ...config.header, ...parseSourceHeaders(options.headers) },
    charset,
    webView: isWebViewEnabled(options.webView),
    webViewDelayMs: parseWebViewDelay(options.webViewDelayTime),
    webViewJs: webViewJs || undefined,
  };
}

export async function parseSearchResults(
  content: string,
  config: LegadoSearchConfig,
  baseUrl: string,
  runner: RuleScriptRunner,
  trace?: RuleTraceRecorder,
): Promise<SourceSearchBook[]> {
  return parseBookList(content, config.rules, baseUrl, runner, 'ruleSearch', trace);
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
  const listRule = rules.bookList;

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
      wordCount: await extract('wordCount', rules.wordCount ?? ''),
    });
  }

  return books;
}
