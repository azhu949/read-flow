import type { LegadoScriptValues } from '@/engine/legado-js/types';
import { AppError } from '@/utils/errors';
import { resolveUrl } from '../network/url';
import { parseScriptRule, scriptValueToText } from '../rule/script';
import { readLegadoSourceConfig } from './legadoConfig';

/**
 * 发现页配置。
 *
 * exploreUrl 支持三种形态：脚本（@js: / <js>）、JSON 分类数组、
 * 以换行或 && 分隔的「分类名::地址」文本；每个条目的书籍列表由 ruleExplore 解析。
 */

export interface LegadoExploreConfig {
  exploreUrl: string;
  header: Record<string, string>;
  /** 书源 header 原文，可能是 JSON 字符串或 @js: / <js> 脚本 */
  headerText: string;
  charset: string | null;
  rules: Record<string, string>;
}

export interface ExploreEntry {
  title: string;
  url: string | null;
  action: string | null;
  type: string | null;
}

export function readLegadoExploreConfig(rawConfig: string): LegadoExploreConfig {
  const config = readLegadoSourceConfig(rawConfig);

  return {
    exploreUrl: config.exploreUrl,
    header: config.header,
    headerText: config.headerText,
    charset: config.charset,
    rules: config.ruleExplore,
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

    entries.push({
      title,
      url: url || null,
      action: action || null,
      type,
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
    const result = await runner(script.code, { page: 1 });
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
