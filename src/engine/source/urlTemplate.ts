import { AppError } from '@/utils/errors';

import { encodeQueryValue, escapeEncode } from '../network/charset';
import type { LegadoScriptValues } from '../legado-js/types';
import { findTemplateEnd, findUrlOptionsSeparator, isEscapeCharset } from '../legado-js/urlOptions';
import { scriptValueToText, type RuleScriptRunner } from '../rule/script';

/**
 * 请求地址的 `{{...}}` 模板求值（对齐 Legado AnalyzeUrl.replaceKeyPageJs）。
 *
 * 规则地址里的模板表达式按 `page / url / baseUrl / book / chapter / infoMap`
 * 绑定求值；`{{page}}` 整数字面量直接替换页码（GAP #23），不依赖脚本执行器。
 * 求值只作用于地址部分：`,{...}` 选项 JSON 与 `<js>` / `@js:` 脚本段内的 `{{`
 * 保持原样；正文 `{{IMG}}` / `{{DP}}` / `{{MS}}` 占位也原样保留。
 */

/** 正文渲染占位符，出现在地址里时不当作模板表达式求值 */
const CONTENT_PLACEHOLDER_EXPRESSIONS = new Set(['IMG', 'DP', 'MS']);

/** URL 规则里的脚本片段：<js>...</js> 与 @js:（吞掉后续整段），段内不吃 {{...}} 模板 */
const URL_SCRIPT_SEGMENT_PATTERN = /<js>[\w\W]*?<\/js>|@js:[\w\W]*/gi;

const QUOTED_SEGMENT_PATTERN = /(['"`])(?:\\.|(?!\1)[\s\S])*\1/g;
const KEY_IDENTIFIER_PATTERN = /\bkey\b/;

export interface UrlTemplateFormatMeta {
  /** 占位符在模板中的起始偏移 */
  offset: number;
  /** 占位符原文（含两侧花括号） */
  raw: string;
  /** 花括号内的表达式 */
  expression: string;
}

export interface UrlTemplateOptions {
  /** 页码：`{{page}}` 整数字面量直接替换，其余表达式通过脚本执行器求值 */
  page?: number;
  /** 当前请求地址（地址模板渲染前的原值） */
  url?: string;
  baseUrl?: string;
  /** 搜索关键词 */
  key?: string;
  /** key 表达式的替换文本（搜索地址使用已按字符集编码的关键词） */
  keyText?: string;
  book?: Record<string, unknown>;
  chapter?: Record<string, unknown>;
  infoMap?: Record<string, string> | null;
  runner?: RuleScriptRunner;
  /** 表达式求值结果格式化（搜索地址按 URL 规则编码；不传按 charset 编码） */
  formatResult?: (text: string, meta: UrlTemplateFormatMeta) => string;
  /** 模板结果编码使用的字符集（GBK 等；escape 按 escapeEncode 编码） */
  charset?: string | null;
  /** 缺少脚本执行器时：keep 保留表达式原文（默认）；throw 抛 RULE_UNSUPPORTED */
  missingRunner?: 'keep' | 'throw';
  /** missingRunner='throw' 时的错误消息 */
  missingRunnerMessage?: string;
  /** 是否按尾部 `,{...}` 拆分选项 JSON（默认 true）；POST body 等非地址模板传 false 渲染全文 */
  splitUrlOptions?: boolean;
}

export interface UrlTemplateResult {
  text: string;
  usesKey: boolean;
}

/** 模板表达式是否读取 `key`，忽略字符串字面量里的 key */
export function expressionReferencesKey(expression: string): boolean {
  return KEY_IDENTIFIER_PATTERN.test(expression.replace(QUOTED_SEGMENT_PATTERN, ''));
}

/** 脚本 thrifty 值转地址文本：整数按整数字面量输出，对齐 Legado Double %.0f 分支 */
export function templateValueToText(value: unknown): string {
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

/** URL 表达式结果中可直接保留的 ASCII 字符：保留地址结构字符，编码空格、中文、&、#、+ 等会破坏查询串的字符 */
const URL_PRESERVED_ASCII = "-._~!$'()*,;=:@/?[]%";

/** 编码 URL 模板表达式结果中不能直接出现在地址里的字符，仅保留不会破坏查询值语义的 URL 字符 */
export function encodeUrlTemplateResult(text: string, charset: string | null = null): string {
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

interface SkipRange {
  start: number;
  end: number;
}

/** 地址里 `<js>` / `@js:` 脚本段范围，模板扫描时整体跳过 */
function collectScriptSkipRanges(text: string): SkipRange[] {
  const ranges: SkipRange[] = [];
  const pattern = new RegExp(URL_SCRIPT_SEGMENT_PATTERN.source, 'gi');
  let match = pattern.exec(text);

  while (match) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
    match = pattern.exec(text);
  }

  return ranges;
}

function findSkipRange(ranges: SkipRange[], position: number): SkipRange | null {
  return ranges.find((range) => position >= range.start && position < range.end) ?? null;
}

function buildTemplateValues(options: UrlTemplateOptions): LegadoScriptValues {
  const values: LegadoScriptValues = {};

  if (options.page !== undefined) {
    values.page = options.page;
  }

  if (options.url !== undefined) {
    values.url = options.url;
  }

  if (options.baseUrl !== undefined) {
    values.baseUrl = options.baseUrl;
  }

  if (options.key !== undefined) {
    values.key = options.key;
  }

  if (options.book) {
    values.book = options.book;
  }

  if (options.chapter) {
    values.chapter = options.chapter;
  }

  if (options.infoMap) {
    values.infoMap = options.infoMap;
  }

  return values;
}

function formatTemplateExpressionResult(
  text: string,
  options: UrlTemplateOptions,
  meta: UrlTemplateFormatMeta,
): string {
  if (options.formatResult) {
    return options.formatResult(text, meta);
  }

  return isEscapeCharset(options.charset)
    ? escapeEncode(text)
    : encodeUrlTemplateResult(text, options.charset ?? null);
}

async function evaluateTemplateExpression(
  raw: string,
  expression: string,
  options: UrlTemplateOptions,
  meta: UrlTemplateFormatMeta,
): Promise<{ text: string; usesKey: boolean }> {
  const value = expression.trim();

  if (!value) {
    return { text: '', usesKey: false };
  }

  // 正文占位符与未闭合的语法保持原文，不能被地址模板吞掉
  if (CONTENT_PLACEHOLDER_EXPRESSIONS.has(value)) {
    return { text: raw, usesKey: false };
  }

  const usesKey = expressionReferencesKey(value);

  if (value === 'key') {
    if (options.keyText !== undefined) {
      return { text: options.keyText, usesKey: true };
    }

    if (options.key !== undefined) {
      const text = formatTemplateExpressionResult(options.key, options, meta);
      return { text, usesKey: true };
    }

    return { text: raw, usesKey: false };
  }

  if (value === 'page') {
    if (typeof options.page === 'number' && Number.isFinite(options.page)) {
      return { text: String(Math.floor(options.page)), usesKey };
    }

    // 调用方未提供页码时保留字面量（Legado replaceKeyPageJs 只在 page 非空时替换）
    return { text: raw, usesKey: false };
  }

  if (!options.runner) {
    if (options.missingRunner === 'throw') {
      throw new AppError(
        'RULE_UNSUPPORTED',
        options.missingRunnerMessage ?? '地址模板包含脚本表达式，但没有提供脚本执行器',
      );
    }

    return { text: raw, usesKey };
  }

  const result = await options.runner(value, buildTemplateValues(options));
  const text = templateValueToText(result);

  return {
    text: formatTemplateExpressionResult(text, options, meta),
    usesKey,
  };
}

async function renderTemplateText(
  template: string,
  options: UrlTemplateOptions,
): Promise<{ text: string; usesKey: boolean }> {
  let output = '';
  let cursor = 0;
  let search = 0;
  let usesKey = false;
  const skipRanges = collectScriptSkipRanges(template);

  while (search < template.length) {
    const open = template.indexOf('{{', search);

    if (open < 0) {
      break;
    }

    const skip = findSkipRange(skipRanges, open);

    if (skip) {
      search = skip.end;
      continue;
    }

    const close = findTemplateEnd(template, open);

    if (close < 0) {
      break;
    }

    output += template.slice(cursor, open);

    const raw = template.slice(open, close + 2);
    const expression = template.slice(open + 2, close);
    // findTemplateEnd 返回的是 `}}` 的第一个 `}`，表达式区间是 open+2 .. close
    const result = await evaluateTemplateExpression(raw, expression, options, {
      offset: open,
      raw,
      expression,
    });

    output += result.text;
    usesKey = usesKey || result.usesKey;
    cursor = close + 2;
    search = cursor;
  }

  output += template.slice(cursor);

  return { text: output, usesKey };
}

/**
 * 求值地址里的 `{{...}}` 模板表达式。
 *
 * 只渲染 `,{...}` 选项 JSON 之前的地址部分；脚本段与正文占位符保持原样。
 */
export async function renderUrlTemplate(
  template: string,
  options: UrlTemplateOptions = {},
): Promise<UrlTemplateResult> {
  if (!template.includes('{{')) {
    return { text: template, usesKey: false };
  }

  const optionIndex =
    options.splitUrlOptions === false ? -1 : findUrlOptionsSeparator(template, true);
  const head = optionIndex >= 0 ? template.slice(0, optionIndex) : template;
  const tail = optionIndex >= 0 ? template.slice(optionIndex) : '';
  const rendered = await renderTemplateText(head, options);

  return { text: `${rendered.text}${tail}`, usesKey: rendered.usesKey };
}

/** 地址是否包含需要模板求值的内容（排除 `,{...}` 选项 JSON 与脚本段里的 `{{`） */
export function hasUrlTemplate(template: string): boolean {
  if (!template.includes('{{')) {
    return false;
  }

  const optionIndex = findUrlOptionsSeparator(template, true);
  const head = optionIndex >= 0 ? template.slice(0, optionIndex) : template;
  const skipRanges = collectScriptSkipRanges(head);
  let search = 0;

  while (search < head.length) {
    const open = head.indexOf('{{', search);

    if (open < 0) {
      return false;
    }

    const skip = findSkipRange(skipRanges, open);

    if (skip) {
      search = skip.end;
      continue;
    }

    return true;
  }

  return false;
}
