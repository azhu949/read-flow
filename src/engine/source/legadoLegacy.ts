/**
 * Legado 旧版书源配置迁移。
 *
 * 旧版 Legado 导出的书源使用 ruleSearchUrl / ruleFindUrl / ruleSearchList /
 * ruleBookContent 等旧字段名，URL 里还可能带有 @Header:{}、|charset=、@body、
 * searchKey/searchPage 与 {1,2} 页码花括号；Gson 反序列化会把写在字符串字段里的
 * 对象/数组/布尔/数字还原成字符串。这里在读取配置前统一迁移，让旧书源与新书源
 * 走同一套解析逻辑。
 *
 * 参考：
 * - Legado ImportOldData.kt（fromOldBookSource / toNewRule / toNewUrl）
 * - hadc188/reader src/model/book_source.rs 的 migrate_legacy_book_source_value
 */
import { findTemplateEnd, findUrlOptionsSeparator, parseLooseJson } from '../legado-js/urlOptions';

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(target: UnknownRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

/** Gson 反序列化时声明为 String 的字段：对象/数组转紧凑 JSON，布尔/数字转字符串 */
const GSON_STRING_FIELDS = [
  'bookSourceName',
  'bookSourceGroup',
  'bookSourceUrl',
  'bookSourceComment',
  'bookUrlPattern',
  'jsLib',
  'concurrentRate',
  'header',
  'loginUrl',
  'loginUi',
  'loginCheckJs',
  'coverDecodeJs',
  'exploreUrl',
  'homepageModules',
  'exploreScreen',
  'searchUrl',
  'variableComment',
  'ruleSearchUrl',
  'ruleFindUrl',
  'httpUserAgent',
  'mainJs',
] as const;

/** 旧版书源规则对象字段 → 新版字段 */
const LEGACY_RULE_FIELDS: readonly {
  target: string;
  fields: readonly (readonly [string, string])[];
}[] = [
  {
    target: 'ruleSearch',
    fields: [
      ['ruleSearchList', 'bookList'],
      ['ruleSearchName', 'name'],
      ['ruleSearchAuthor', 'author'],
      ['ruleSearchIntro', 'intro'],
      ['ruleSearchIntroduce', 'intro'],
      ['ruleSearchKind', 'kind'],
      ['ruleSearchLastChapter', 'lastChapter'],
      ['ruleSearchUpdateTime', 'updateTime'],
      ['ruleSearchNoteUrl', 'bookUrl'],
      ['ruleSearchBookUrl', 'bookUrl'],
      ['ruleSearchCoverUrl', 'coverUrl'],
      ['ruleSearchWordCount', 'wordCount'],
    ],
  },
  {
    target: 'ruleExplore',
    fields: [
      ['ruleFindList', 'bookList'],
      ['ruleFindName', 'name'],
      ['ruleFindAuthor', 'author'],
      ['ruleFindIntro', 'intro'],
      ['ruleFindIntroduce', 'intro'],
      ['ruleFindKind', 'kind'],
      ['ruleFindLastChapter', 'lastChapter'],
      ['ruleFindUpdateTime', 'updateTime'],
      ['ruleFindNoteUrl', 'bookUrl'],
      ['ruleFindBookUrl', 'bookUrl'],
      ['ruleFindCoverUrl', 'coverUrl'],
      ['ruleFindWordCount', 'wordCount'],
    ],
  },
  {
    target: 'ruleBookInfo',
    fields: [
      ['ruleBookInfoInit', 'init'],
      ['ruleBookName', 'name'],
      ['ruleBookAuthor', 'author'],
      ['ruleIntroduce', 'intro'],
      ['ruleBookIntro', 'intro'],
      ['ruleBookKind', 'kind'],
      ['ruleBookLastChapter', 'lastChapter'],
      ['ruleBookUpdateTime', 'updateTime'],
      ['ruleCoverUrl', 'coverUrl'],
      ['ruleBookCoverUrl', 'coverUrl'],
      ['ruleBookWordCount', 'wordCount'],
      ['ruleChapterUrl', 'tocUrl'],
      ['ruleBookTocUrl', 'tocUrl'],
    ],
  },
  {
    target: 'ruleToc',
    fields: [
      ['ruleChapterList', 'chapterList'],
      ['ruleChapterName', 'chapterName'],
      ['ruleContentUrl', 'chapterUrl'],
      ['ruleChapterUrl', 'chapterUrl'],
      ['ruleChapterUpdateTime', 'updateTime'],
      ['ruleChapterUrlNext', 'nextTocUrl'],
      ['ruleTocUrlNext', 'nextTocUrl'],
    ],
  },
  {
    target: 'ruleContent',
    fields: [
      ['ruleBookContent', 'content'],
      ['ruleBookContentReplace', 'replaceRegex'],
      ['ruleContentUrlNext', 'nextContentUrl'],
      ['ruleContentTitle', 'title'],
    ],
  },
  // ruleReview 没有旧字段改名，这里只做 Gson 标量规范化
  { target: 'ruleReview', fields: [] },
];

/** Gson 的 Long 字段：数字串按整数还原（lastUpdateTime / respondTime） */
function normalizeGsonLong(value: unknown): unknown {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : value;
  }

  if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isSafeInteger(parsed) ? parsed : value;
  }

  return value;
}

/** 复刻 Gson nextString()：对象/数组转紧凑 JSON，布尔/数字转字符串 */
function normalizeGsonString(value: unknown): unknown {
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }

  if (typeof value === 'object' && value !== null) {
    return JSON.stringify(value);
  }

  return value;
}

function normalizeRuleScalars(fields: UnknownRecord, group: string): void {
  Object.keys(fields).forEach((key) => {
    // MD3 导出使用布尔类型。编辑其他字段时需按原类型保留该开关。
    if (group === 'ruleContent' && key === 'themeAware' && typeof fields[key] === 'boolean') return;
    fields[key] = normalizeGsonString(fields[key]);
  });
}

const SCRIPT_RULE_MARKER = /@js:|<js>/i;

/** 旧版规则分隔符：单个 # / | / & 转换为 ## / || / &&（对齐 ImportOldData.toNewRule） */
function convertLegacyRuleSyntax(rule: string): string {
  let next = rule;
  let reverse = false;
  let allInOne = false;

  if (next.startsWith('-')) {
    reverse = true;
    next = next.slice(1);
  }

  if (next.startsWith('+')) {
    allInOne = true;
    next = next.slice(1);
  }

  const skipConversion =
    /^@CSS:/i.test(next) ||
    /^@XPath:/i.test(next) ||
    next.startsWith('//') ||
    next.startsWith('##') ||
    next.startsWith(':') ||
    SCRIPT_RULE_MARKER.test(next);

  if (!skipConversion) {
    if (next.includes('#') && !next.includes('##')) {
      next = next.split('#').join('##');
    }

    if (next.includes('|') && !next.includes('||')) {
      if (next.includes('##')) {
        const parts = next.split('##');
        const head = parts[0] ?? '';
        next = [head.includes('|') ? head.split('|').join('||') : head, ...parts.slice(1)].join(
          '##',
        );
      } else {
        next = next.split('|').join('||');
      }
    }

    if (
      next.includes('&') &&
      !next.includes('&&') &&
      !next.includes('http') &&
      !next.startsWith('/')
    ) {
      next = next.split('&').join('&&');
    }
  }

  if (allInOne) {
    next = `+${next}`;
  }

  if (reverse) {
    next = `-${next}`;
  }

  return next;
}

function convertLegacyRuleValue(field: string, value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }

  const next = convertLegacyRuleSyntax(value);

  // 旧版正文规则以 $ 开头（非 JSONPath 的 $.）时去掉前导 $
  if (field === 'ruleBookContent' && next.startsWith('$') && !next.startsWith('$.')) {
    return next.slice(1);
  }

  return next;
}

const LEGACY_PAGE_RANGE_PATTERN = /\{(\s*\d+(?:\s*,\s*\d+)+)\s*\}/g;
const LEGACY_SEARCH_PAGE_OFFSET_PATTERN = /searchPage([-+]1)/g;
const LEGACY_HEADER_PATTERN = /@Header:/i;
const LEGACY_BODY_PATTERN = /@body(?=[\s:=])/i;
const URL_SCRIPT_MARKER = /@js:|<js>/i;
const TEMPLATE_PLACEHOLDER_PATTERN = /\u0000(\d+)\u0000/g;

/** 旧版搜索变量：searchPage±1 → {{page±1}}、searchPage → {{page}}、searchKey → {{key}} */
function convertLegacySearchTokens(text: string): string {
  return text
    .replace(LEGACY_SEARCH_PAGE_OFFSET_PATTERN, '{{page$1}}')
    .split('searchPage')
    .join('{{page}}')
    .split('searchKey')
    .join('{{key}}');
}

/**
 * 转换旧版 URL 片段：先保护 {{...}} 模板（模板内 searchKey/searchPage 改为 key/page），
 * 再把 {1,2} 页码花括号转成 <1,2>，最后转换 searchKey/searchPage。
 */
function convertLegacyUrlTokens(text: string): string {
  const templates: string[] = [];
  let output = '';
  let cursor = 0;

  while (cursor < text.length) {
    const open = text.indexOf('{{', cursor);

    if (open < 0) {
      break;
    }

    const close = findTemplateEnd(text, open);

    if (close < 0) {
      break;
    }

    output += text.slice(cursor, open);
    const inner = text.slice(open + 2, close);
    templates.push(inner.split('searchKey').join('key').split('searchPage').join('page'));
    output += `\u0000${templates.length - 1}\u0000`;
    cursor = close + 2;
  }

  output += text.slice(cursor);
  output = output.replace(LEGACY_PAGE_RANGE_PATTERN, '<$1>');
  output = convertLegacySearchTokens(output);

  return output.replace(
    TEMPLATE_PLACEHOLDER_PATTERN,
    (_match, index: string) => `{{${templates[Number(index)] ?? ''}}}`,
  );
}

/** 提取旧版 @Header:{...}（允许大括号嵌套与引号内大括号） */
function extractLegacyHeader(input: string): { start: number; end: number; text: string } | null {
  const match = LEGACY_HEADER_PATTERN.exec(input);

  if (!match) {
    return null;
  }

  const start = match.index;
  let open = start + match[0].length;

  while (open < input.length && /\s/.test(input[open] ?? '')) {
    open += 1;
  }

  if (input[open] !== '{') {
    return null;
  }

  let depth = 0;
  let quote: string | null = null;

  for (let index = open; index < input.length; index += 1) {
    const ch = input[index] ?? '';

    if (quote) {
      if (ch === '\\') {
        index += 1;
        continue;
      }

      if (ch === quote) {
        quote = null;
      }

      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === '{') {
      depth += 1;
      continue;
    }

    if (ch === '}') {
      depth -= 1;

      if (depth === 0) {
        return { start, end: index + 1, text: input.slice(open, index + 1) };
      }
    }
  }

  return null;
}

/**
 * 转换旧版 URL 规则：
 * - @Header:{...} → headers 选项
 * - |charset=xxx → charset 选项
 * - @body:... → POST + body 选项
 * - searchKey/searchPage → {{key}}/{{page}}（含 ±1 与 {{}} 模板内变量名）
 * - {1,2} 页码花括号 → <1,2>
 */
export function convertLegacyUrlRule(raw: string): string {
  const trimmed = raw.trim();

  if (!trimmed || URL_SCRIPT_MARKER.test(trimmed)) {
    return raw;
  }

  // 已经是新版 `,{...}` 选项的地址不转换，避免破坏现代规则里的 JS/JSON
  if (findUrlOptionsSeparator(trimmed, true) >= 0) {
    return raw;
  }

  let url = trimmed;
  const option: UnknownRecord = {};

  const header = extractLegacyHeader(url);

  if (header) {
    url = url.slice(0, header.start) + url.slice(header.end);
    const parsedHeader = parseLooseJson(header.text);
    option.headers = isRecord(parsedHeader) ? parsedHeader : header.text;
  }

  const charsetIndex = url.indexOf('|charset=');

  if (charsetIndex >= 0) {
    const charset = url.slice(charsetIndex + '|charset='.length).trim();
    url = url.slice(0, charsetIndex);

    if (charset) {
      option.charset = charset;
    }
  }

  const bodyMatch = LEGACY_BODY_PATTERN.exec(url);

  if (bodyMatch) {
    const bodyStart = bodyMatch.index + '@body'.length;
    const body = url
      .slice(bodyStart)
      .replace(/^[:=\s]+/, '')
      .trim();
    url = url.slice(0, bodyMatch.index);
    option.method = 'POST';
    option.body = convertLegacyUrlTokens(body);
  }

  url = convertLegacyUrlTokens(url);

  return Object.keys(option).length > 0 ? `${url},${JSON.stringify(option)}` : url;
}

/** 按换行与条目边界处的 && 拆分发现页文本（与 legadoExplore 的拆分规则一致） */
function splitLegacyExploreEntries(text: string): string[] {
  const lines: string[] = [];

  text.split(/\r?\n/).forEach((line) => {
    let start = 0;
    let cursor = line.indexOf('&&');

    while (cursor >= 0) {
      const rest = line.slice(cursor + 2);
      const nextEntry = rest.indexOf('&&');
      const nextField = rest.indexOf('::');
      const isEntryBoundary = nextField >= 0 && (nextEntry < 0 || nextField < nextEntry);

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

/** 转换旧版发现地址（ruleFindUrl）：多条目文本逐条转换，保留「分类名::地址」结构 */
export function convertLegacyExploreUrl(raw: string): string {
  const trimmed = raw.trim();

  if (!trimmed || URL_SCRIPT_MARKER.test(trimmed)) {
    return raw;
  }

  return splitLegacyExploreEntries(trimmed)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const separator = line.indexOf('::');

      if (separator < 0) {
        return convertLegacyUrlRule(line);
      }

      return `${line.slice(0, separator)}::${convertLegacyUrlRule(line.slice(separator + 2).trim())}`;
    })
    .join('\n');
}

function migrateRuleObject(
  config: UnknownRecord,
  target: string,
  legacyFields: readonly (readonly [string, string])[],
): void {
  const current = config[target];
  const ruleObject: UnknownRecord = isRecord(current) ? { ...current } : {};
  let changed = false;

  legacyFields.forEach(([oldKey, newKey]) => {
    if (hasOwn(ruleObject, newKey) || !hasOwn(config, oldKey)) {
      return;
    }

    const value = config[oldKey];
    delete config[oldKey];

    if (typeof value === 'string' && value.trim() === '') {
      return;
    }

    ruleObject[newKey] = convertLegacyRuleValue(oldKey, value);
    changed = true;
  });

  if (isRecord(current) || changed) {
    normalizeRuleScalars(ruleObject, target);
    config[target] = ruleObject;
  }
}

function moveIfAbsent(config: UnknownRecord, oldKey: string, newKey: string): void {
  if (hasOwn(config, newKey) || !hasOwn(config, oldKey)) {
    return;
  }

  config[newKey] = config[oldKey];
  delete config[oldKey];
}

/**
 * 迁移旧版书源配置，返回迁移后的新对象（不修改入参，幂等）。
 *
 * 迁移项：
 * - 顶层旧字段：ruleBookUrlPattern / serialNumber / enable / ruleSearchUrl / ruleFindUrl
 * - 旧规则对象字段：ruleSearchList、ruleBookContent 等迁入新规则对象
 * - 旧 URL 语法：@Header:{}、|charset=、@body、searchKey/searchPage、{1,2}
 * - Gson nextString() 语义：字符串字段写成对象/数组/布尔/数字时还原成字符串
 * - bookSourceType 旧字符串值 AUDIO → 1
 * - httpUserAgent → header
 */
export function migrateLegadoSourceConfig(input: UnknownRecord): UnknownRecord {
  const config: UnknownRecord = { ...input };

  moveIfAbsent(config, 'ruleBookUrlPattern', 'bookUrlPattern');
  moveIfAbsent(config, 'serialNumber', 'customOrder');
  moveIfAbsent(config, 'enable', 'enabled');

  if (!hasOwn(config, 'searchUrl') && hasOwn(config, 'ruleSearchUrl')) {
    const raw = config.ruleSearchUrl;
    delete config.ruleSearchUrl;
    config.searchUrl = typeof raw === 'string' ? convertLegacyUrlRule(raw) : raw;
  }

  if (!hasOwn(config, 'exploreUrl') && hasOwn(config, 'ruleFindUrl')) {
    const raw = config.ruleFindUrl;
    delete config.ruleFindUrl;
    config.exploreUrl = typeof raw === 'string' ? convertLegacyExploreUrl(raw) : raw;
  }

  if (typeof config.bookSourceType === 'string') {
    const value = config.bookSourceType.trim();

    if (value.toUpperCase() === 'AUDIO') {
      config.bookSourceType = 1;
    } else if (!/^\d+$/.test(value)) {
      config.bookSourceType = 0;
    }
  }

  if (
    !hasOwn(config, 'header') &&
    typeof config.httpUserAgent === 'string' &&
    config.httpUserAgent.trim()
  ) {
    config.header = JSON.stringify({ 'User-Agent': config.httpUserAgent });
  }

  GSON_STRING_FIELDS.forEach((field) => {
    if (hasOwn(config, field)) {
      config[field] = normalizeGsonString(config[field]);
    }
  });

  // lastUpdateTime / respondTime 是书源实体上的 Long 字段，数字串按 Gson 语义还原为数字
  ['lastUpdateTime', 'respondTime'].forEach((field) => {
    if (hasOwn(config, field)) {
      config[field] = normalizeGsonLong(config[field]);
    }
  });

  LEGACY_RULE_FIELDS.forEach(({ target, fields }) => {
    migrateRuleObject(config, target, fields);
  });

  return config;
}
