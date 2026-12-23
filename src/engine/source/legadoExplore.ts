import type { LegadoScriptValues } from '@/engine/legado-js/types';
import { AppError } from '@/utils/errors';
import { findUrlOptionsSeparator, readOptionJs, splitUrlOptions } from '../legado-js/urlOptions';
import { resolveUrl } from '../network/url';
import { parseScriptRule, scriptValueToText } from '../rule/script';
import { readLegadoSourceConfig, type LegadoBookSourceType } from './legadoConfig';
import { replacePageRanges } from './pageRange';

/**
 * 发现页配置。
 *
 * exploreUrl 支持三种形态：脚本（@js: / <js>）、JSON 分类数组、
 * 以换行或 && 分隔的「分类名::地址」文本；每个条目的书籍列表由 ruleExplore 解析。
 */

export interface LegadoExploreConfig {
  exploreUrl: string;
  /** 书源类型 bookSourceType：发现页书籍结果携带对应的类型位掩码 */
  bookSourceType: LegadoBookSourceType;
  header: Record<string, string>;
  /** 书源 header 原文，可能是 JSON 字符串或 @js: / <js> 脚本 */
  headerText: string;
  charset: string | null;
  rules: Record<string, string>;
  /** 发现页 bookList 为空时回退使用的搜索规则（ruleSearch） */
  searchRules: Record<string, string>;
  /** 发现页页码参数名（ruleExplore.pageParam），留空时按 page */
  pageParam: string;
}

export interface ExploreEntry {
  title: string;
  url: string | null;
  action: string | null;
  type: string | null;
  /** 筛选型条目的候选值（ExploreKind.chars） */
  chars: string[];
  /** 筛选型条目的默认值（ExploreKind.default） */
  default: string | null;
  /** 展示名模板或脚本（ExploreKind.viewName） */
  viewName: string | null;
  /** 布局样式（ExploreKind.style），原样保留供后续 UI 消费 */
  style: Record<string, unknown> | null;
}

export function readLegadoExploreConfig(rawConfig: string): LegadoExploreConfig {
  const config = readLegadoSourceConfig(rawConfig);

  return {
    exploreUrl: config.exploreUrl,
    bookSourceType: config.bookSourceType,
    header: config.header,
    headerText: config.headerText,
    charset: config.charset,
    rules: config.ruleExplore,
    searchRules: config.ruleSearch,
    pageParam: (config.ruleExplore.pageParam ?? '').trim(),
  };
}

/** 发现页解析规则选择：ruleExplore.bookList 为空时回退 ruleSearch */
export function resolveExploreBookRules(
  config: Pick<LegadoExploreConfig, 'rules' | 'searchRules'>,
): { rules: Record<string, string>; scope: 'ruleExplore' | 'ruleSearch' } {
  const hasExploreList = Boolean((config.rules.bookList ?? '').trim());

  return {
    rules: hasExploreList ? config.rules : config.searchRules,
    scope: hasExploreList ? 'ruleExplore' : 'ruleSearch',
  };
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

function parseExploreEntryList(items: unknown[]): ExploreEntry[] {
  const entries: ExploreEntry[] = [];

  items.forEach((item) => {
    if (!isRecord(item)) {
      return;
    }

    const title = readText(item.title ?? item.name).trim();

    if (!title) {
      return;
    }

    const url = readText(item.url).trim();
    const action = readText(item.action).trim();
    const type = readText(item.type).trim() || 'url';
    const chars = Array.isArray(item.chars)
      ? item.chars
          .map((value) =>
            typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
              ? String(value)
              : null,
          )
          .filter((value): value is string => value !== null)
      : [];
    const defaultValue = readText(item.default).trim();
    const viewName = readText(item.viewName).trim();

    entries.push({
      title,
      url: url || null,
      action: action || null,
      type,
      chars,
      default: defaultValue || null,
      viewName: viewName || null,
      style: isRecord(item.style) ? item.style : null,
    });
  });

  return entries;
}

/** 按换行与条目边界处的 && 拆分，URL 查询串里的 && 不当作分隔符 */
function splitExploreTextLines(text: string): string[] {
  const lines: string[] = [];

  text.split(/\r?\n/).forEach((line) => {
    let start = 0;
    let cursor = line.indexOf('&&');

    while (cursor >= 0) {
      const rest = line.slice(cursor + 2);
      const nextEntrySeparator = rest.indexOf('&&');
      const nextFieldSeparator = rest.indexOf('::');
      // 只有后一段在下一个 && 之前出现 ::，当前 && 才是条目分隔符
      const isEntryBoundary =
        nextFieldSeparator >= 0 &&
        (nextEntrySeparator < 0 || nextFieldSeparator < nextEntrySeparator);

      if (isEntryBoundary) {
        lines.push(line.slice(start, cursor));
        start = cursor + 2;
      }

      cursor = line.indexOf('&&', cursor + 2);
    }

    lines.push(line.slice(start));
  });

  return lines;
}

/** 解析「分类名::地址」文本，多项用换行或 && 分隔 */
export function parseExploreTextEntries(text: string): ExploreEntry[] {
  const entries: ExploreEntry[] = [];

  splitExploreTextLines(text).forEach((line) => {
    const trimmed = line.trim();

    if (!trimmed) {
      return;
    }

    const separator = trimmed.indexOf('::');
    const title = (separator >= 0 ? trimmed.slice(0, separator) : trimmed).trim();

    if (!title) {
      return;
    }

    const url = separator >= 0 ? trimmed.slice(separator + 2).trim() : '';

    entries.push({
      title,
      url: url || null,
      action: null,
      type: 'url',
      chars: [],
      default: null,
      viewName: null,
      style: null,
    });
  });

  return entries;
}

function stripJsonComments(text: string): string {
  let output = '';
  let i = 0;

  while (i < text.length) {
    const ch = text[i] ?? '';
    const next = text[i + 1] ?? '';

    if (ch === '"' || ch === "'") {
      const quote = ch;
      output += ch;
      i += 1;

      while (i < text.length) {
        const current = text[i] ?? '';
        output += current;

        if (current === '\\') {
          if (i + 1 < text.length) {
            output += text[i + 1] ?? '';
            i += 2;
            continue;
          }

          i += 1;
          continue;
        }

        i += 1;

        if (current === quote) {
          break;
        }
      }

      continue;
    }

    if (ch === '/' && next === '/') {
      const newline = text.indexOf('\n', i + 2);

      if (newline < 0) {
        break;
      }

      i = newline;
      continue;
    }

    if (ch === '/' && next === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close < 0 ? text.length : close + 2;
      output += ' ';
      continue;
    }

    output += ch;
    i += 1;
  }

  return output;
}

function convertSingleQuotedStrings(text: string): string {
  let output = '';
  let i = 0;

  while (i < text.length) {
    const ch = text[i] ?? '';

    if (ch === '"') {
      output += ch;
      i += 1;

      while (i < text.length) {
        const current = text[i] ?? '';
        output += current;

        if (current === '\\') {
          if (i + 1 < text.length) {
            output += text[i + 1] ?? '';
            i += 2;
            continue;
          }

          i += 1;
          continue;
        }

        i += 1;

        if (current === '"') {
          break;
        }
      }

      continue;
    }

    if (ch !== "'") {
      output += ch;
      i += 1;
      continue;
    }

    output += '"';
    i += 1;

    while (i < text.length) {
      const current = text[i] ?? '';

      if (current === '\\') {
        const next = text[i + 1] ?? '';
        output += next === "'" ? "'" : `\\${next}`;
        i += 2;
        continue;
      }

      if (current === '"') {
        output += '\\"';
        i += 1;
        continue;
      }

      if (current === "'") {
        output += '"';
        i += 1;
        break;
      }

      output += current;
      i += 1;
    }
  }

  return output;
}

function removeTrailingCommas(text: string): string {
  let output = '';
  let i = 0;

  while (i < text.length) {
    const ch = text[i] ?? '';

    if (ch === '"') {
      output += ch;
      i += 1;

      while (i < text.length) {
        const current = text[i] ?? '';
        output += current;

        if (current === '\\') {
          if (i + 1 < text.length) {
            output += text[i + 1] ?? '';
            i += 2;
            continue;
          }

          i += 1;
          continue;
        }

        i += 1;

        if (current === '"') {
          break;
        }
      }

      continue;
    }

    if (ch === ',') {
      let lookahead = i + 1;

      while (lookahead < text.length && /\s/.test(text[lookahead] ?? '')) {
        lookahead += 1;
      }

      const nextChar = text[lookahead] ?? '';

      if (nextChar === '}' || nextChar === ']') {
        i += 1;
        continue;
      }
    }

    output += ch;
    i += 1;
  }

  return output;
}

function quoteBareKeys(text: string): string {
  let output = '';
  let i = 0;
  let lastSignificant = '';
  const identifierPattern = /[A-Za-z0-9_$]/;

  while (i < text.length) {
    const ch = text[i] ?? '';

    if (ch === '"') {
      output += ch;
      i += 1;

      while (i < text.length) {
        const current = text[i] ?? '';
        output += current;

        if (current === '\\') {
          if (i + 1 < text.length) {
            output += text[i + 1] ?? '';
            i += 2;
            continue;
          }

          i += 1;
          continue;
        }

        i += 1;

        if (current === '"') {
          break;
        }
      }

      lastSignificant = '"';
      continue;
    }

    if (/\s/.test(ch)) {
      output += ch;
      i += 1;
      continue;
    }

    if ((lastSignificant === '{' || lastSignificant === ',') && /[A-Za-z_$]/.test(ch)) {
      let end = i + 1;

      while (end < text.length && identifierPattern.test(text[end] ?? '')) {
        end += 1;
      }

      const identifier = text.slice(i, end);
      let lookahead = end;

      while (lookahead < text.length && /\s/.test(text[lookahead] ?? '')) {
        lookahead += 1;
      }

      if (text[lookahead] === ':') {
        output += `"${identifier}"`;
        lastSignificant = '"';
        i = end;
        continue;
      }
    }

    output += ch;
    lastSignificant = ch;
    i += 1;
  }

  return output;
}

function normalizeLooseJson(text: string): string {
  return quoteBareKeys(removeTrailingCommas(convertSingleQuotedStrings(stripJsonComments(text))));
}

function parseExploreJsonArray(text: string): ExploreEntry[] | null {
  const parse = (value: string): unknown => {
    try {
      return JSON.parse(value);
    } catch {
      return undefined;
    }
  };

  let parsed = parse(text);

  if (parsed === undefined) {
    parsed = parse(normalizeLooseJson(text));
  }

  return Array.isArray(parsed) ? parseExploreEntryList(parsed) : null;
}

/** 把脚本返回值、JSON 数组或文本解析成发现页条目 */
export function parseExploreEntries(value: unknown): ExploreEntry[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();

    if (!trimmed) {
      return [];
    }

    if (trimmed.startsWith('[')) {
      const parsed = parseExploreJsonArray(trimmed);

      if (parsed) {
        return parsed;
      }
    }

    return parseExploreTextEntries(trimmed);
  }

  return Array.isArray(value) ? parseExploreEntryList(value) : [];
}

const EXPLORE_PAGE_TEMPLATE = /\{\{\s*page\s*\}\}/gi;

/**
 * URL 是否可以自动追加或替换 pageParam。
 *
 * 与 Legado fork 的 supportsParamPagination 一致：地址包含 `{{}}` 模板、
 * 旧版 `<...>` 页码语法、JS 规则段或 `,{...}` URL 选项时，页码由地址自身处理，
 * 不能再改写查询参数。
 */
export function supportsExplorePageParam(url: string): boolean {
  if (!url) {
    return false;
  }

  if (url.includes('{{') || url.includes('<')) {
    return false;
  }

  if (url.includes(',{') || /,\s+\{/.test(url)) {
    return false;
  }

  if (/@js:|<js>/i.test(url)) {
    return false;
  }

  return true;
}

/** 替换或追加 URL 查询参数，保留 fragment 与其它查询参数 */
function setQueryParam(url: string, key: string, value: string): string {
  const hashIndex = url.indexOf('#');
  const fragment = hashIndex >= 0 ? url.slice(hashIndex) : '';
  const withoutFragment = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const queryIndex = withoutFragment.indexOf('?');
  const base = queryIndex >= 0 ? withoutFragment.slice(0, queryIndex) : withoutFragment;
  const query = queryIndex >= 0 ? withoutFragment.slice(queryIndex + 1) : '';
  const encodedValue = encodeURIComponent(value);
  let replaced = false;
  const params = query
    .split('&')
    .filter((part) => part.length > 0)
    .map((part) => {
      const equal = part.indexOf('=');
      const rawKey = equal >= 0 ? part.slice(0, equal) : part;
      let decodedKey = rawKey;

      try {
        decodedKey = decodeURIComponent(rawKey);
      } catch {
        // 非法的百分号编码保持原样比较
      }

      if (decodedKey !== key) {
        return part;
      }

      replaced = true;
      return `${rawKey}=${encodedValue}`;
    });

  if (!replaced) {
    params.push(`${encodeURIComponent(key)}=${encodedValue}`);
  }

  const nextQuery = params.join('&');

  return `${base}${nextQuery ? `?${nextQuery}` : ''}${fragment}`;
}

/**
 * 生成发现页第 page 页的请求地址。
 *
 * `{{page}}` 模板与 `<1,2,3>` 页码区间始终按页码替换；没有模板时，第 2 页起按 pageParam（留空用 page）
 * 替换或追加查询参数；地址自带选项 JSON、脚本段或 `<...>` 语法时不改写查询参数。
 */
export function applyExplorePageUrl(entryUrl: string, page: number, pageParam: string): string {
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const allowPageParam = supportsExplorePageParam(entryUrl);
  const rendered = entryUrl.replace(EXPLORE_PAGE_TEMPLATE, String(safePage));
  const paged = replaceExplorePageRanges(rendered, safePage);

  if (safePage <= 1 || !allowPageParam) {
    return paged;
  }

  return setQueryParam(paged, pageParam.trim() || 'page', String(safePage));
}

/**
 * 分类地址能否随页码变化。
 *
 * 第 1 页与第 2 页渲染出的地址不同即视为可翻页；地址不变时，
 * 只有 URL 选项 js 引用 page 变量才可能在发送前改写请求地址。
 */
export function canExplorePagePaginate(entryUrl: string, pageParam: string): boolean {
  if (!entryUrl.trim()) {
    return false;
  }

  if (applyExplorePageUrl(entryUrl, 1, pageParam) !== applyExplorePageUrl(entryUrl, 2, pageParam)) {
    return true;
  }

  // 地址里的模板表达式引用 page 时页码由模板自身决定，不应再追加 pageParam
  if (/\{\{[^}]*\bpage\b[^}]*\}\}/i.test(entryUrl)) {
    return true;
  }

  const { options } = splitUrlOptions(entryUrl);
  const js = readOptionJs(options);

  return Boolean(js && /\bpage\b/.test(js));
}

/** 替换地址里的 <1,2> 页码区间；跳过脚本地址与 ,{...} 选项 JSON */
function replaceExplorePageRanges(url: string, page: number): string {
  if (/@js:|<js>/i.test(url)) {
    return url;
  }

  const separator = findUrlOptionsSeparator(url, true);

  if (separator < 0) {
    return replacePageRanges(url, page);
  }

  return `${replacePageRanges(url.slice(0, separator), page)}${url.slice(separator)}`;
}

export async function resolveExploreUrl(
  exploreUrl: string,
  sourceUrl: string,
  runner: (code: string, values: LegadoScriptValues) => Promise<unknown>,
): Promise<ExploreEntry[]> {
  const raw = exploreUrl.trim();

  if (!raw) {
    return [];
  }

  const script = parseScriptRule(raw);
  let entries: ExploreEntry[];

  if (script) {
    const result = await runner(script.code, { page: 1, baseUrl: sourceUrl });
    entries = parseExploreEntries(scriptValueToText(result));
  } else if (raw.startsWith('[')) {
    const parsed = parseExploreJsonArray(raw);

    if (parsed) {
      entries = parsed;
    } else if (raw.includes('::')) {
      // [分类名]::地址 这类文本回退文本解析
      entries = parseExploreTextEntries(raw);
    } else {
      throw new AppError('VALIDATION_FAILED', 'exploreUrl JSON 数组格式不正确');
    }
  } else {
    entries = parseExploreTextEntries(raw);
  }

  return entries
    .filter((entry) => entry.url || entry.action)
    .map((entry) => ({
      ...entry,
      url: entry.url ? resolveUrl(sourceUrl, entry.url) : null,
    }));
}
