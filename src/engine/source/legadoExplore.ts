import type { LegadoScriptValues } from '@/engine/legado-js/types';
import { AppError, isScriptAbortError } from '@/utils/errors';
import { findUrlOptionsSeparator, readOptionJs, splitUrlOptions } from '../legado-js/urlOptions';
import { resolveUrl } from '../network/url';
import { parseScriptRule, scriptValueToText } from '../rule/script';
import { readLegadoSourceConfig, type LegadoBookSourceType } from './legadoConfig';
import { createJsonStringEscaper } from './legadoHeader';
import { replacePageRanges } from './pageRange';
import { resolveUrlRule, hasUrlScriptSegments } from './urlRule';
import { hasUrlTemplate, renderUrlTemplate } from './urlTemplate';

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

type ExploreAlignment = 'auto' | 'flex_start' | 'flex_end' | 'center';

/** 仅保留 FlexChildStyle 的六个布局字段，不将书源对象当作原生样式。 */
export type ExploreEntryStyle = {
  layout_flexGrow?: number;
  layout_flexShrink?: number;
  layout_alignSelf?: ExploreAlignment | 'baseline' | 'stretch';
  layout_flexBasisPercent?: number;
  layout_wrapBefore?: boolean;
  layout_justifySelf?: ExploreAlignment | 'right';
};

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
  /** 已校验的布局样式，兼容发现条目中的对象形 imageStyle */
  style: ExploreEntryStyle | null;
  /** viewName 求值后的展示文本；未求值或求值失败为 null，展示时回落 title */
  viewText?: string | null;
}

export type ExploreBarKind = 'category' | 'filter' | 'button';

/** 未声明 type 的条目会解析为 url，带 chars 时仍按筛选处理。 */
export function classifyExploreEntry(entry: ExploreEntry): ExploreBarKind | null {
  const type = entry.type?.toLowerCase();

  if (type === 'button') {
    return 'button';
  }

  if (type === 'text' || type === 'toggle' || type === 'select' || entry.chars.length > 0) {
    return 'filter';
  }

  return entry.url ? 'category' : entry.action ? 'button' : null;
}

/** 自由输入不从候选值推断默认值。 */
export function defaultExploreFilterValue(entry: ExploreEntry): string {
  if (entry.type?.toLowerCase() === 'text') {
    return entry.default ?? '';
  }

  return (entry.default ?? '').trim() || entry.chars[0] || '';
}

/** 未保存返回 undefined。只读自有字符串，避免将 constructor 等继承成员当作值。 */
export function readStoredExploreFilterValue(
  entry: ExploreEntry,
  infoMap: Record<string, string> | null | undefined,
): string | undefined {
  if (!infoMap || !Object.prototype.hasOwnProperty.call(infoMap, entry.title)) {
    return undefined;
  }

  const stored: unknown = infoMap[entry.title];

  if (typeof stored !== 'string') {
    return undefined;
  }

  // 空串是用户主动清空后的有效输入，不能再次套用默认值。
  return entry.type?.toLowerCase() === 'text' ? stored : stored.trim() || undefined;
}

/** 只返回需补写到书源会话 InfoMap 的默认值。 */
export function initialExploreFilterValues(
  entries: readonly ExploreEntry[],
  infoMap: Record<string, string> | null | undefined,
): Record<string, string> {
  // 无原型对象保证 __proto__ 也是普通自有键。
  const values = Object.create(null) as Record<string, string>;

  for (const entry of entries) {
    if (
      classifyExploreEntry(entry) !== 'filter' ||
      readStoredExploreFilterValue(entry, infoMap) !== undefined
    ) {
      continue;
    }

    const fallback = defaultExploreFilterValue(entry);

    if (fallback || (entry.type?.toLowerCase() === 'text' && entry.default === '')) {
      values[entry.title] = fallback;
    }
  }

  return values;
}

/** 发现条目展示名与动作模板求值的运行环境 */
export interface ExploreEvalContext {
  /** 脚本执行器（服务侧由 createRuleRunner 提供） */
  runner: (code: string, values: LegadoScriptValues) => Promise<unknown>;
  /** 当前发现页 InfoMap（筛选条读写后的会话值） */
  infoMap?: Record<string, string> | null;
  /** 书源地址，作为 baseUrl 绑定 */
  baseUrl?: string;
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

function isExploreAlignment(value: unknown): value is ExploreAlignment {
  return value === 'auto' || value === 'flex_start' || value === 'flex_end' || value === 'center';
}

/** 同名有效字段由 style 优先覆盖，imageStyle 仅作发现条目布局的补充。 */
function parseExploreEntryStyle(item: Record<string, unknown>): ExploreEntryStyle | null {
  const style = isRecord(item.style) ? item.style : null;
  const result: ExploreEntryStyle = {};

  for (const source of [item.imageStyle, style?.imageStyle, style]) {
    if (!isRecord(source)) {
      continue;
    }

    for (const key of ['layout_flexGrow', 'layout_flexShrink'] as const) {
      const weight = source[key];
      if (typeof weight === 'number' && Number.isFinite(weight) && weight >= 0) {
        result[key] = Math.min(weight, 100);
      }
    }

    const basis = source.layout_flexBasisPercent;
    // FlexChildStyle 以 0..1 表示比例，-1 为自动宽度。
    if (typeof basis === 'number' && (basis === -1 || (basis >= 0 && basis <= 1))) {
      result.layout_flexBasisPercent = basis;
    }

    if (typeof source.layout_wrapBefore === 'boolean') {
      result.layout_wrapBefore = source.layout_wrapBefore;
    }

    const align = source.layout_alignSelf;
    if (isExploreAlignment(align) || align === 'baseline' || align === 'stretch') {
      result.layout_alignSelf = align;
    }

    const justify = source.layout_justifySelf;
    if (isExploreAlignment(justify) || justify === 'right') {
      result.layout_justifySelf = justify;
    }
  }

  return Object.keys(result).length > 0 ? result : null;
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
    const defaultValue =
      type.toLowerCase() === 'text' && typeof item.default === 'string'
        ? item.default
        : readText(item.default).trim() || null;
    const viewName = readText(item.viewName).trim();

    entries.push({
      title,
      url: url || null,
      action: action || null,
      type,
      chars,
      default: defaultValue,
      viewName: viewName || null,
      style: parseExploreEntryStyle(item),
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

/** 规则文本摘要：压缩空白并截断，用于把异常规则原文带进校验错误 */
function summarizeExploreRule(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > 80 ? `${compact.slice(0, 80)}...` : compact;
}

/**
 * 发现页地址的 JSON 分类数组解析失败。
 *
 * 携带脚本片段求值后的完整文本，供书源调试日志定位是哪一段脚本结果破坏了 JSON 结构。
 */
export class ExploreUrlFormatError extends AppError {
  /** 脚本片段求值后的完整文本（没有命中脚本片段时为规则原文） */
  readonly resolvedText: string;

  constructor(message: string, resolvedText: string) {
    super('VALIDATION_FAILED', message);
    this.resolvedText = resolvedText;
  }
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

  if (script && !script.prefix && !script.rest) {
    // 整段脚本：脚本产出分类数组（或 JSON/文本），结果为空也不回退文本解析
    const result = await runner(script.code, { page: 1, baseUrl: sourceUrl });
    entries = parseExploreEntries(scriptValueToText(result));
  } else {
    // 内嵌脚本片段：`<js>...</js>` / `@js:` 就近替换自身，JSON 数组与 `分类::地址` 文本原样保留；
    // JSON 数组里的片段结果按字符串字面量边界转义，结果含引号或换行时不会破坏 JSON 结构
    const isJsonArray = raw.startsWith('[');
    const resolved = await resolveUrlRule(raw, {
      runner: (code, values) => runner(code, values),
      values: { page: 1, baseUrl: sourceUrl },
      mode: 'inline',
      transform: isJsonArray ? createJsonStringEscaper(raw) : undefined,
    });
    const text = resolved.matched ? resolved.text.trim() : raw;

    if (resolved.matched && isJsonArray && !text.startsWith('[')) {
      throw new ExploreUrlFormatError(
        `exploreUrl JSON 数组格式不正确：${summarizeExploreRule(text || raw)}`,
        text || raw,
      );
    }

    if (text.startsWith('[')) {
      const parsed = parseExploreJsonArray(text);

      if (parsed) {
        entries = parsed;
      } else if (text.includes('::')) {
        // [分类名]::地址 这类文本回退文本解析
        entries = parseExploreTextEntries(text);
      } else {
        throw new ExploreUrlFormatError(
          `exploreUrl JSON 数组格式不正确：${summarizeExploreRule(text)}`,
          text,
        );
      }
    } else {
      entries = parseExploreTextEntries(text);
    }
  }

  // 纯筛选项无需地址或动作：其值可由同一来源的分类 URL、动态标题或按钮读取。
  return entries
    .filter((entry) => entry.url || entry.action || classifyExploreEntry(entry) === 'filter')
    .map((entry) => ({
      ...entry,
      url: entry.url ? resolveUrl(sourceUrl, entry.url) : null,
    }));
}

function buildExploreValues(context: ExploreEvalContext): LegadoScriptValues {
  return {
    baseUrl: context.baseUrl ?? '',
    ...(context.infoMap ? { infoMap: context.infoMap } : {}),
  };
}

/**
 * 发现条目 viewName 求值（对齐 LT ExploreAdapter.evalUiJs）。
 *
 * - 空值返回 null，调用方按 title 展示
 * - 单引号包裹的短字面量（长度 3..19）直接取内部文本（LT 的 `'字面量'` 约定）
 * - `{{...}}` 模板按 infoMap/baseUrl 求值（第 73 条 URL 模板口径，结果不做网址编码）
 * - `<js>...</js>` 片段按第 93 条 resolveUrlRule 口径求值
 * - 其余按 JS 表达式执行并转成文本；执行失败或结果为空返回 null，脚本取消/超时仍向上抛出
 */
export async function resolveExploreViewName(
  viewName: string | null | undefined,
  context: ExploreEvalContext,
): Promise<string | null> {
  const raw = (viewName ?? '').trim();

  if (!raw) {
    return null;
  }

  if (raw.length >= 3 && raw.length <= 19 && raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1) || null;
  }

  const values = buildExploreValues(context);

  try {
    if (hasUrlTemplate(raw)) {
      const rendered = await renderUrlTemplate(raw, {
        runner: context.runner,
        infoMap: context.infoMap ?? null,
        baseUrl: context.baseUrl,
        formatResult: (text) => text,
        splitUrlOptions: false,
        missingRunner: 'keep',
      });
      const text = rendered.text.trim();

      return text || null;
    }

    if (hasUrlScriptSegments(raw)) {
      const resolved = await resolveUrlRule(raw, {
        runner: (code, current) => context.runner(code, current),
        values,
        mode: 'inline',
      });
      const text = resolved.matched ? resolved.text.trim() : raw;

      return text || null;
    }

    const result = await context.runner(raw, values);
    const text = scriptValueToText(result).trim();

    return text || null;
  } catch (error) {
    if (isScriptAbortError(error)) {
      throw error;
    }

    // 对齐 LT：viewName 脚本失败按无效处理，UI 回落 title 展示；取消/超时除外
    return null;
  }
}

/** 批量求值发现条目的 viewName，返回带 viewText 的新条目数组（原始 viewName 保留） */
export async function resolveExploreEntryViewNames(
  entries: readonly ExploreEntry[],
  context: ExploreEvalContext,
): Promise<ExploreEntry[]> {
  // 脚本共享同一个书源运行时状态，按条目串行执行避免并发读写 state 与瞬时放大网络请求
  const resolved: ExploreEntry[] = [];

  for (const entry of entries) {
    if (!entry.viewName) {
      resolved.push(entry);
      continue;
    }

    const viewText = await resolveExploreViewName(entry.viewName, context);

    resolved.push({ ...entry, viewText });
  }

  return resolved;
}

/** 模板求值结果写入待执行 JS 代码：按字符串字面量转义，避免引号、换行与行分隔符破坏或注入脚本 */
function escapeJsLiteralContent(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

interface JsStringRange {
  start: number;
  end: number;
}

/** 判断正则是否允许出现在上一个有效 token 之后，避免 /.../ 干扰字符串扫描 */
function isRegexAllowedAfter(token: string): boolean {
  if (!token) {
    return true;
  }

  if (/^[(,=:\[!&|?{};+\-*%~^<>]$/.test(token)) {
    return true;
  }

  return /^(?:return|typeof|case|in|of|do|else|void|delete|throw|new|yield|await)$/.test(token);
}

/**
 * 收集 JS 代码中字符串字面量内容区间（单引号、双引号与模板字面量的静态段）。
 * 用于判断 `{{...}}` 是否位于字符串内；模板字面量里的 `${...}` 属于代码位置，单独区分。
 * 无法确定的部分按代码位置保守处理。
 */
function collectJsStringContentRanges(source: string): JsStringRange[] {
  const ranges: JsStringRange[] = [];
  const length = source.length;
  const isIdentifierChar = (char: string): boolean => /[A-Za-z0-9_$]/.test(char);

  function scanTemplate(startIndex: number): number {
    let index = startIndex + 1;
    let contentStart = index;

    while (index < length) {
      const char = source[index] ?? '';

      if (char === '\\') {
        index += 2;
        continue;
      }

      if (char === '`') {
        ranges.push({ start: contentStart, end: index });
        return index + 1;
      }

      if (char === '$' && source[index + 1] === '{') {
        ranges.push({ start: contentStart, end: index });
        index = scanCode(index + 2, true);
        contentStart = index;
        continue;
      }

      index += 1;
    }

    ranges.push({ start: contentStart, end: length });
    return length;
  }

  function scanCode(startIndex: number, stopAtClosingBrace: boolean): number {
    let index = startIndex;
    let depth = 0;
    let lastToken = '';

    while (index < length) {
      const char = source[index] ?? '';
      const next = source[index + 1] ?? '';

      if (char === '/' && next === '/') {
        index += 2;
        while (index < length && source[index] !== '\n') {
          index += 1;
        }
        continue;
      }

      if (char === '/' && next === '*') {
        index += 2;
        while (index < length && !(source[index] === '*' && source[index + 1] === '/')) {
          index += 1;
        }
        index = Math.min(length, index + 2);
        continue;
      }

      if (char === '"' || char === "'") {
        const quote = char;
        const contentStart = index + 1;
        index += 1;

        while (index < length) {
          if (source[index] === '\\') {
            index += 2;
            continue;
          }

          if (source[index] === quote) {
            ranges.push({ start: contentStart, end: index });
            index += 1;
            break;
          }

          index += 1;
        }

        lastToken = 'string';
        continue;
      }

      if (char === '`') {
        index = scanTemplate(index);
        lastToken = 'string';
        continue;
      }

      if (char === '/' && isRegexAllowedAfter(lastToken)) {
        let inClass = false;
        index += 1;

        while (index < length) {
          const regexChar = source[index];

          if (regexChar === '\\') {
            index += 2;
            continue;
          }

          if (regexChar === '[') {
            inClass = true;
            index += 1;
            continue;
          }

          if (regexChar === ']') {
            inClass = false;
            index += 1;
            continue;
          }

          if (regexChar === '/' && !inClass) {
            index += 1;
            break;
          }

          if (regexChar === '\n' || regexChar === '\r') {
            break;
          }

          index += 1;
        }

        lastToken = 'regex';
        continue;
      }

      if (isIdentifierChar(char)) {
        let end = index + 1;

        while (end < length && isIdentifierChar(source[end] ?? '')) {
          end += 1;
        }

        lastToken = source.slice(index, end);
        index = end;
        continue;
      }

      if (char === '{') {
        depth += 1;
        lastToken = char;
        index += 1;
        continue;
      }

      if (char === '}') {
        if (stopAtClosingBrace && depth === 0) {
          return index + 1;
        }

        depth = Math.max(0, depth - 1);
        lastToken = char;
        index += 1;
        continue;
      }

      if (!/\s/.test(char)) {
        lastToken = char;
      }

      index += 1;
    }

    return length;
  }

  scanCode(0, false);
  return ranges;
}

function isOffsetInsideJsRanges(ranges: readonly JsStringRange[], offset: number): boolean {
  return ranges.some((range) => offset >= range.start && offset < range.end);
}

/**
 * 发现条目 action 的模板求值（以当前 infoMap 为环境，对齐第 73 条 URL 模板口径）。
 *
 * action 本身是 JS 代码，最终由书源运行时执行（runExploreAction / runSourceScript）。
 * 只有位于字符串字面量内的 `{{...}}` 才替换成转义后的字符串内容；出现在表达式位置的占位符
 * 一律保留原 action 不做替换，避免 infoMap 里的用户筛选值被当作 JS token 拼接执行。
 */
export async function resolveExploreAction(
  action: string | null | undefined,
  context: ExploreEvalContext,
): Promise<string> {
  const raw = (action ?? '').trim();

  if (!raw || !hasUrlTemplate(raw)) {
    return raw;
  }

  const stringRanges = collectJsStringContentRanges(raw);
  let hasUnsafePlaceholder = false;

  try {
    const rendered = await renderUrlTemplate(raw, {
      runner: context.runner,
      infoMap: context.infoMap ?? null,
      baseUrl: context.baseUrl,
      formatResult: (text, meta) => {
        if (!isOffsetInsideJsRanges(stringRanges, meta.offset)) {
          hasUnsafePlaceholder = true;
          return meta.raw;
        }

        return escapeJsLiteralContent(text);
      },
      splitUrlOptions: false,
      missingRunner: 'keep',
    });

    if (hasUnsafePlaceholder) {
      return raw;
    }

    const text = rendered.text.trim();

    return text || raw;
  } catch (error) {
    if (isScriptAbortError(error)) {
      throw error;
    }

    return raw;
  }
}
