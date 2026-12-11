import { AppError } from '@/utils/errors';

import { resolveRuleUrl, resolveUrl } from '../network/url';
import {
  parseScriptRule,
  scriptValueToText,
  selectItemsAsync,
  extractFieldAsync,
  type RuleScriptRunner,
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
  runner?: RuleScriptRunner,
): Promise<string> {
  const script = parseScriptRule(raw);

  if (!script) {
    return raw;
  }

  if (!runner) {
    throw new AppError('RULE_UNSUPPORTED', '书源搜索地址是脚本，但没有提供脚本执行器');
  }

  const result = await runner(script.code, { key: keyword, page: 1 });
  const text = scriptValueToText(result).trim();

  return text;
}

export async function buildSearchRequest(
  sourceUrl: string,
  config: LegadoSearchConfig,
  keyword: string,
  runner?: RuleScriptRunner,
): Promise<SearchRequest> {
  const raw = config.searchUrl.trim();

  if (!raw) {
    throw new AppError('RULE_UNSUPPORTED', '书源没有配置搜索地址 searchUrl');
  }

  const resolved = await resolveSearchUrl(raw, keyword, runner);
  const { urlTemplate, options } = splitTemplate(resolved);
  const encodedKey = encodeURIComponent(keyword);
  const method =
    typeof options.method === 'string' && options.method.toUpperCase() === 'POST' ? 'POST' : 'GET';
  const bodyTemplate = typeof options.body === 'string' ? options.body : null;
  const body = bodyTemplate ? bodyTemplate.split('{{key}}').join(encodedKey) : null;
  let urlPart = urlTemplate.split('{{key}}').join(encodedKey).split('{{page}}').join('1');

  if (!urlTemplate.includes('{{key}}') && method === 'GET') {
    urlPart += encodedKey;
  }

  return {
    url: resolveUrl(sourceUrl, urlPart),
    method,
    body,
    headers: { ...config.header, ...parseSourceHeaders(options.headers) },
  };
}

export async function parseSearchResults(
  content: string,
  config: LegadoSearchConfig,
  baseUrl: string,
  runner: RuleScriptRunner,
): Promise<SourceSearchBook[]> {
  return parseBookList(content, config.rules, baseUrl, runner, 'ruleSearch');
}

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
): Promise<SourceSearchBook[]> {
  const listRule = rules.bookList;

  if (!listRule) {
    throw new AppError('RULE_UNSUPPORTED', `书源没有配置书籍列表规则 ${scope}.bookList`);
  }

  const items = await selectItemsAsync(content, listRule, { runner, baseUrl });
  const context = { runner, baseUrl };
  const books: SourceSearchBook[] = [];

  for (const item of items) {
    const name = await extractFieldAsync(item, rules.name ?? '', context);
    const bookUrlRaw = await extractFieldAsync(item, rules.bookUrl ?? '', context);
    const coverRaw = await extractFieldAsync(item, rules.coverUrl ?? '', context);

    if (!name) {
      continue;
    }

    books.push({
      name,
      author: await extractFieldAsync(item, rules.author ?? '', context),
      bookUrl: bookUrlRaw ? resolveRuleUrl(baseUrl, bookUrlRaw) : null,
      coverUrl: coverRaw ? resolveRuleUrl(baseUrl, coverRaw) : null,
      intro: await extractFieldAsync(item, rules.intro ?? '', context),
      kind: await extractFieldAsync(item, rules.kind ?? '', context),
      latestChapter: await extractFieldAsync(item, rules.lastChapter ?? '', context),
      wordCount: await extractFieldAsync(item, rules.wordCount ?? '', context),
    });
  }

  return books;
}
