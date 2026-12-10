import { AppError } from '@/utils/errors';

import { resolveUrl } from '../network/url';
import { extractField, selectItems } from '../rule';

/**
 * Legado 搜索规则解析。
 *
 * searchUrl 既可以是相对路径，也可以携带请求配置：
 *   /search?q={{key}},{"method":"POST","body":"key={{key}}"}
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringRecord(value: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};

  Object.entries(value).forEach(([key, item]) => {
    if (typeof item === 'string') {
      result[key] = item;
    } else if (typeof item === 'number' || typeof item === 'boolean') {
      result[key] = String(item);
    }
  });

  return result;
}

function parseHeaders(value: unknown): Record<string, string> {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? toStringRecord(parsed) : {};
    } catch {
      return {};
    }
  }

  return isRecord(value) ? toStringRecord(value) : {};
}

export function readLegadoSearchConfig(rawConfig: string): LegadoSearchConfig {
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawConfig);
  } catch {
    throw new AppError('VALIDATION_FAILED', '书源原始配置不是合法 JSON');
  }

  if (!isRecord(parsed)) {
    throw new AppError('VALIDATION_FAILED', '书源原始配置格式不正确');
  }

  const rulesSource = isRecord(parsed.ruleSearch) ? parsed.ruleSearch : {};
  const rules: Record<string, string> = {};

  Object.entries(rulesSource).forEach(([key, value]) => {
    if (typeof value === 'string' && value.trim().length > 0) {
      rules[key] = value;
    }
  });

  return {
    searchUrl: typeof parsed.searchUrl === 'string' ? parsed.searchUrl : '',
    header: parseHeaders(parsed.header),
    charset:
      typeof parsed.charset === 'string' && parsed.charset.trim().length > 0
        ? parsed.charset.trim()
        : null,
    rules,
  };
}

export function buildSearchRequest(
  sourceUrl: string,
  config: LegadoSearchConfig,
  keyword: string,
): SearchRequest {
  const raw = config.searchUrl.trim();

  if (!raw) {
    throw new AppError('RULE_UNSUPPORTED', '书源没有配置搜索地址 searchUrl');
  }

  const optionIndex = raw.indexOf(',{');
  let urlTemplate = raw;
  let options: Record<string, unknown> = {};

  if (optionIndex !== -1) {
    urlTemplate = raw.slice(0, optionIndex);

    try {
      const parsed: unknown = JSON.parse(raw.slice(optionIndex + 1));

      if (isRecord(parsed)) {
        options = parsed;
      }
    } catch {
      options = {};
    }
  }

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
    headers: { ...config.header, ...parseHeaders(options.headers) },
  };
}

export function parseSearchResults(
  content: string,
  config: LegadoSearchConfig,
  baseUrl: string,
): SourceSearchBook[] {
  const listRule = config.rules.bookList;

  if (!listRule) {
    throw new AppError('RULE_UNSUPPORTED', '书源没有配置搜索列表规则 ruleSearch.bookList');
  }

  const items = selectItems(content, listRule);
  const books: SourceSearchBook[] = [];

  items.forEach((item) => {
    const name = extractField(item, config.rules.name ?? '');
    const bookUrlRaw = extractField(item, config.rules.bookUrl ?? '', baseUrl);
    const coverRaw = extractField(item, config.rules.coverUrl ?? '', baseUrl);

    if (!name) {
      return;
    }

    books.push({
      name,
      author: extractField(item, config.rules.author ?? ''),
      bookUrl: bookUrlRaw ? resolveUrl(baseUrl, bookUrlRaw) : null,
      coverUrl: coverRaw ? resolveUrl(baseUrl, coverRaw) : null,
      intro: extractField(item, config.rules.intro ?? ''),
      kind: extractField(item, config.rules.kind ?? ''),
      latestChapter: extractField(item, config.rules.lastChapter ?? ''),
      wordCount: extractField(item, config.rules.wordCount ?? ''),
    });
  });

  return books;
}
