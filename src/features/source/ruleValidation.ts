import { parseSourceModules } from '@/engine/source/legadoModules';
import {
  findUrlOptionsSeparator,
  parseLooseJson,
  readOptionHeaders,
} from '@/engine/legado-js/urlOptions';
import {
  SOURCE_RULE_GROUPS,
  parseHeaderText,
  type SourceRuleGroupKey,
  type SourceRuleValues,
} from '@/services/sourceRules';
import { getErrorMessage } from '@/utils/errors';

import { findJavaScriptIssue } from './ruleSyntax';

/**
 * 书源规则编辑器的单字段独立校验。
 *
 * 每个字段单独检查、单独提示，不依赖保存时的整体校验；
 * 只拦截明确的语法错误，不做完整 JS / CSS 选择器 / XPath 解析。
 */

export type RuleEditorTabKey = 'base' | SourceRuleGroupKey;

export interface RuleFieldIssue {
  tab: RuleEditorTabKey;
  field: string;
  label: string;
  message: string;
}

export interface SourceRuleValidationOptions {
  /** 原始规则值：传入时只校验相较基线发生变化的字段 */
  originalValues?: SourceRuleValues;
}

export function ruleFieldKey(tab: RuleEditorTabKey, field: string): string {
  return `${tab}.${field}`;
}

const MAX_VARIABLE_COMMENT_LENGTH = 2000;

function validateCharset(value: string): string | null {
  const trimmed = value.trim();

  if (!trimmed) {
    return null;
  }

  if (trimmed.length <= 40 && /^[A-Za-z0-9._-]+$/.test(trimmed)) {
    return null;
  }

  return `字符集 ${trimmed} 格式不正确，请填写编码名称（如 utf-8、gbk），或留空自动识别`;
}

const JS_OPEN = '<js>';
const JS_CLOSE = '</js>';

/** 扫描引号字符串结束位置，不把字符串内部的标签或括号当作语法分隔 */
function skipQuoted(text: string, start: number): number {
  const quote = text[start] ?? '';
  let i = start + 1;

  while (i < text.length) {
    const ch = text[i] ?? '';

    if (ch === '\\') {
      i += 2;
      continue;
    }

    if (ch === quote) {
      return i + 1;
    }

    if (quote !== '`' && (ch === '\n' || ch === '\r')) {
      return i;
    }

    i += 1;
  }

  return text.length;
}

/** 把 JS 字符串与注释替换成等长空格，避免其中的字面量触发脚本块或模板误判 */
function maskJavaScriptLiterals(code: string): string {
  let result = '';
  let i = 0;

  while (i < code.length) {
    const ch = code[i] ?? '';
    const next = code[i + 1] ?? '';

    if (ch === '/' && next === '/') {
      const newline = code.indexOf('\n', i + 2);
      const end = newline < 0 ? code.length : newline;
      result += ' '.repeat(end - i);
      i = end;
      continue;
    }

    if (ch === '/' && next === '*') {
      const close = code.indexOf('*/', i + 2);
      const end = close < 0 ? code.length : close + 2;
      result += ' '.repeat(end - i);
      i = end;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      const end = skipQuoted(code, i);
      result += ' '.repeat(end - i);
      i = end;
      continue;
    }

    result += ch;
    i += 1;
  }

  return result;
}

function findJsOpen(text: string, from: number, skipComments: boolean): number {
  let i = from;

  while (i < text.length) {
    const ch = text[i] ?? '';
    const next = text[i + 1] ?? '';

    if (skipComments && ch === '/' && next === '/') {
      const newline = text.indexOf('\n', i + 2);
      i = newline < 0 ? text.length : newline;
      continue;
    }

    if (skipComments && ch === '/' && next === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close < 0 ? text.length : close + 2;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(text, i);
      continue;
    }

    if (text.startsWith(JS_OPEN, i)) {
      return i;
    }

    i += 1;
  }

  return -1;
}

function findJsClose(text: string, from: number): number {
  let i = from;

  while (i < text.length) {
    const ch = text[i] ?? '';
    const next = text[i + 1] ?? '';

    if (ch === '/' && next === '/') {
      const newline = text.indexOf('\n', i + 2);
      i = newline < 0 ? text.length : newline;
      continue;
    }

    if (ch === '/' && next === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close < 0 ? text.length : close + 2;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(text, i);
      continue;
    }

    if (text.startsWith(JS_CLOSE, i)) {
      return i;
    }

    i += 1;
  }

  return -1;
}

function validateScriptBlocks(text: string, skipComments = false): string | null {
  let cursor = 0;

  while (cursor < text.length) {
    const open = findJsOpen(text, cursor, skipComments);

    if (open < 0) {
      return null;
    }

    const close = findJsClose(text, open + JS_OPEN.length);

    if (close < 0) {
      return `<js> 脚本缺少 ${JS_CLOSE}`;
    }

    const issue = findJavaScriptIssue(text.slice(open + JS_OPEN.length, close));

    if (issue) {
      return issue;
    }

    cursor = close + JS_CLOSE.length;
  }

  return null;
}

function maskScriptSegments(text: string): string {
  if (text.startsWith('@js:')) {
    return `${text.slice(0, 4)}${' '.repeat(Math.max(0, text.length - 4))}`;
  }

  let result = '';
  let cursor = 0;

  while (cursor < text.length) {
    const open = findJsOpen(text, cursor, false);

    if (open < 0) {
      result += text.slice(cursor);
      break;
    }

    result += text.slice(cursor, open);
    const close = findJsClose(text, open + JS_OPEN.length);
    const end = close < 0 ? text.length : close + JS_CLOSE.length;
    result += ' '.repeat(end - open);
    cursor = end;
  }

  return result;
}

function findTemplateIssue(text: string): string | null {
  let cursor = 0;

  while (cursor < text.length) {
    const open = text.indexOf('{{', cursor);

    if (open < 0) {
      return null;
    }

    const close = text.indexOf('}}', open + 2);

    if (close < 0) {
      return '模板变量 {{ 未闭合';
    }

    cursor = close + 2;
  }

  return null;
}

function validateScriptAndTemplate(value: string): string | null {
  const trimmed = value.trim();

  if (trimmed.startsWith('@js:')) {
    const body = trimmed.slice(4);

    if (!body.trim()) {
      return '@js: 后缺少脚本';
    }

    if (maskJavaScriptLiterals(body).includes(JS_OPEN)) {
      const blockIssue = validateScriptBlocks(body, true);

      if (blockIssue) {
        return blockIssue;
      }
    } else {
      const issue = findJavaScriptIssue(body);

      if (issue) {
        return issue;
      }
    }
  } else if (findJsOpen(trimmed, 0, false) >= 0) {
    const blockIssue = validateScriptBlocks(trimmed);

    if (blockIssue) {
      return blockIssue;
    }
  }

  return findTemplateIssue(maskScriptSegments(trimmed));
}

function validateJsonPath(text: string): string | null {
  if (!text.startsWith('$')) {
    return null;
  }

  if (text.length > 1) {
    const second = text[1] ?? '';

    if (second !== '.' && second !== '[') {
      return 'JSONPath 在 $ 后应接 . 或 [';
    }
  }

  let inQuote: string | null = null;
  let depth = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? '';

    if (inQuote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }

      if (ch === inQuote) {
        inQuote = null;
      }

      continue;
    }

    if (ch === '\\') {
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }

    if (ch === '[') {
      depth += 1;
      continue;
    }

    if (ch === ']') {
      depth -= 1;

      if (depth < 0) {
        return 'JSONPath 方括号不匹配';
      }
    }
  }

  if (inQuote) {
    return 'JSONPath 引号未闭合';
  }

  if (depth > 0) {
    return 'JSONPath 方括号未闭合';
  }

  return null;
}

function validateRuleValue(value: string): string | null {
  const trimmed = value.trim();

  if (!trimmed) {
    return null;
  }

  const structureIssue = validateScriptAndTemplate(trimmed);

  if (structureIssue) {
    return structureIssue;
  }

  if (trimmed.startsWith('$')) {
    return validateJsonPath(trimmed);
  }

  return null;
}

function validateUrlField(value: string, allowOptions: boolean): string | null {
  const trimmed = value.trim();

  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith('@js:') || findJsOpen(trimmed, 0, false) >= 0) {
    return validateScriptAndTemplate(trimmed);
  }

  let urlPart = trimmed;

  if (allowOptions) {
    const optionIndex = findUrlOptionsSeparator(trimmed);

    if (optionIndex >= 0) {
      urlPart = trimmed.slice(0, optionIndex);
      const optionText = trimmed.slice(optionIndex + 1).trim();

      if (!urlPart.trim()) {
        return '请求地址不能为空';
      }

      const parsed = parseLooseJson(optionText);

      if (parsed === undefined) {
        return ',{...} 请求选项必须是合法 JSON';
      }

      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return '请求选项必须是 JSON 对象';
      }

      try {
        readOptionHeaders(parsed as Record<string, unknown>);
      } catch (error) {
        return getErrorMessage(error);
      }
    }
  }

  return findTemplateIssue(urlPart);
}

function validateHeaderText(text: string): string | null {
  try {
    parseHeaderText(text);
    return null;
  } catch (error) {
    return getErrorMessage(error);
  }
}

export function validateSourceRuleValues(
  values: SourceRuleValues,
  options: SourceRuleValidationOptions = {},
): RuleFieldIssue[] {
  const issues: RuleFieldIssue[] = [];
  const original = options.originalValues;

  const push = (tab: RuleEditorTabKey, field: string, label: string, message: string | null) => {
    if (message) {
      issues.push({ tab, field, label, message });
    }
  };

  const changed = (value: string, baseline: string | undefined): boolean =>
    original === undefined || value.trim() !== (baseline ?? '').trim();

  if (changed(values.searchUrl, original?.searchUrl)) {
    push('base', 'searchUrl', '搜索地址 searchUrl', validateUrlField(values.searchUrl, true));
  }

  if (changed(values.exploreUrl, original?.exploreUrl)) {
    push('base', 'exploreUrl', '发现地址 exploreUrl', validateUrlField(values.exploreUrl, false));
  }

  const checkModules = (raw: string, key: 'homepageModules' | 'relatedBooks') => {
    let error: string | null = null;
    parseSourceModules(raw, key, (message) => {
      error ??= message;
    });
    return error;
  };
  if (changed(values.homepageModules, original?.homepageModules)) {
    push(
      'base',
      'homepageModules',
      '首页模块 homepageModules',
      checkModules(values.homepageModules, 'homepageModules'),
    );
  }

  if (changed(values.charset, original?.charset)) {
    push('base', 'charset', '字符集 charset', validateCharset(values.charset));
  }

  if (changed(values.headerText, original?.headerText)) {
    push('base', 'headerText', '请求头 header', validateHeaderText(values.headerText));
  }

  if (changed(values.loginUrl, original?.loginUrl)) {
    push('base', 'loginUrl', '登录地址 loginUrl', validateUrlField(values.loginUrl, false));
  }

  if (changed(values.variableComment, original?.variableComment)) {
    const length = values.variableComment.trim().length;

    push(
      'base',
      'variableComment',
      '变量说明 variableComment',
      length > MAX_VARIABLE_COMMENT_LENGTH
        ? `变量说明不能超过 ${MAX_VARIABLE_COMMENT_LENGTH} 个字符`
        : null,
    );
  }

  SOURCE_RULE_GROUPS.forEach((group) => {
    const rules = values.rules[group.key] ?? {};
    const originalRules = original?.rules[group.key] ?? {};

    group.fields.forEach((field) => {
      const value = rules[field.key] ?? '';
      const originalValue = originalRules[field.key] ?? '';

      if (changed(value, originalValue)) {
        push(
          group.key,
          field.key,
          field.label,
          field.key === 'relatedBooks'
            ? checkModules(value, 'relatedBooks')
            : field.key === 'themeAware'
              ? !value.trim() || /^(true|false|0|1)$/i.test(value.trim())
                ? null
                : '请填写 true、false、1 或 0'
              : validateRuleValue(value),
        );
      }
    });
  });

  return issues;
}
