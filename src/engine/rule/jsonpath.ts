import { isScriptAbortError } from '@/utils/errors';

import { tryCompileJavaRegex } from './javaRegex';

/**
 * JSONPath 子集实现，对齐 Legado（Jayway JsonPath）的常见写法。
 *
 * 支持思路：
 *   $.data.list[*]
 *   $.data.list[0].name
 *   $['data']['list']
 *   $['a', 'b'] / [0, 1]
 *   $.data[1:10:2] / [-1:-5:-1]
 *   $..name / $..* / $..[?(@.type == 'book')]
 *   $.data[?(@.type == 'book' && @.price < 10)]
 *   $.data[?(@.name =~ /^斗罗/)]
 *   /book/{$.id} / /book/{$.bookId||$.bid}
 *
 * 规则省略 `$` 时按 `$.` 补全；`.xxx` 视为 `$.xxx`；`.[?...]`、`.[*]` 这类
 * 「点 + 方括号」写法按 Legado 语义视为递归下降 `$..[...]`。
 * 未识别的片段会跳过，不抛异常。
 */

type Selector =
  { type: 'key'; key: string } | { type: 'index'; index: number } | { type: 'wildcard' };

type Step =
  | { type: 'selector'; selector: Selector }
  | { type: 'union'; steps: Step[] }
  | { type: 'slice'; start: number | null; end: number | null; step: number }
  | { type: 'filter'; predicate: string }
  | { type: 'scriptIndex'; expression: string };

type Segment = { type: 'child'; step: Step } | { type: 'recursive'; step: Step };

interface ParsedPath {
  segments: Segment[];
  /** 阻断性解析失败（路径不完整或括号未闭合），与合法的零步骤路径区分 */
  failed: boolean;
}

const MAX_RECURSIVE_DEPTH = 100;

const SYMBOL_COMPARISON_OPERATORS = ['==', '!=', '>=', '<=', '=~', '>', '<'];
const WORD_COMPARISON_OPERATORS = ['nin', 'in', 'contains'];

/** JSONPath 过滤器支持的函数调用名（对应 Jayway length/size/min/max 等） */
const JSONPATH_FUNCTIONS = new Set([
  'length',
  'size',
  'min',
  'max',
  'avg',
  'sum',
  'first',
  'last',
  'empty',
]);

/** 同步求值脚本索引，作用域包含当前数组和文档根。 */
export type JsonPathScriptRunner = (
  expression: string,
  scope: { current: unknown; root: unknown },
) => unknown;

/** JSONPath 错误分类：路径不存在（正常空结果）与表达式解析/求值错误 */
export type JsonPathErrorKind = 'pathNotFound' | 'expressionError';

export interface JsonPathErrorDetail {
  kind: JsonPathErrorKind;
  /** 原始 JSONPath 表达式 */
  path: string;
  /** 人类可读的原因说明 */
  message: string;
}

export type JsonPathErrorHandler = (error: JsonPathErrorDetail) => void;

/** 调试轨迹展示用的错误文案，区分路径不存在与表达式错误 */
export function formatJsonPathError(error: JsonPathErrorDetail): string {
  return error.kind === 'pathNotFound'
    ? `JSONPath 路径不存在：${error.path}`
    : `JSONPath 表达式错误：${error.message}（${error.path}）`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isQuoted(value: string): boolean {
  if (value.length < 2) {
    return false;
  }

  const first = value[0];

  return (first === '"' || first === "'") && value[value.length - 1] === first;
}

function unquote(value: string): string {
  const inner = value.slice(1, -1);
  let result = '';

  for (let index = 0; index < inner.length; index += 1) {
    const ch = inner[index] ?? '';

    if (ch !== '\\') {
      result += ch;
      continue;
    }

    const next = inner[index + 1];

    if (next === undefined) {
      result += '\\';
      break;
    }

    index += 1;

    switch (next) {
      case 'n':
        result += '\n';
        break;
      case 'r':
        result += '\r';
        break;
      case 't':
        result += '\t';
        break;
      case 'b':
        result += '\b';
        break;
      case 'f':
        result += '\f';
        break;
      case 'u': {
        const hex = inner.slice(index + 1, index + 5);

        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          result += String.fromCharCode(Number.parseInt(hex, 16));
          index += 4;
        } else {
          result += 'u';
        }
        break;
      }
      default:
        result += next;
        break;
    }
  }

  return result;
}

function splitTopLevel(source: string, delimiter: string): string[] {
  const parts: string[] = [];
  let quote: string | null = null;
  let escaped = false;
  let round = 0;
  let square = 0;
  let start = 0;

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index] ?? '';

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === '(') {
      round += 1;
      continue;
    }

    if (ch === ')') {
      round = Math.max(0, round - 1);
      continue;
    }

    if (ch === '[') {
      square += 1;
      continue;
    }

    if (ch === ']') {
      square = Math.max(0, square - 1);
      continue;
    }

    if (round === 0 && square === 0 && ch === delimiter) {
      parts.push(source.slice(start, index).trim());
      start = index + 1;
    }
  }

  parts.push(source.slice(start).trim());

  return parts;
}

function parseSelector(source: string): Selector {
  const value = source.trim();

  if (value === '*') {
    return { type: 'wildcard' };
  }

  if (/^-?\d+$/.test(value)) {
    return { type: 'index', index: Number.parseInt(value, 10) };
  }

  if (isQuoted(value)) {
    return { type: 'key', key: unquote(value) };
  }

  return { type: 'key', key: value };
}

function tryParseSlice(content: string): Step | null {
  const parts = splitTopLevel(content, ':');

  if (parts.length < 2 || parts.length > 3) {
    return null;
  }

  const parseBound = (value: string): number | null | undefined => {
    if (value === '') {
      return null;
    }

    if (!/^-?\d+$/.test(value)) {
      return undefined;
    }

    return Number.parseInt(value, 10);
  };

  const start = parseBound(parts[0] ?? '');
  const end = parseBound(parts[1] ?? '');
  const parsedStep = parts.length === 3 ? parseBound(parts[2] ?? '') : 1;

  if (start === undefined || end === undefined || parsedStep === undefined) {
    return null;
  }

  const step = parsedStep === null ? 1 : parsedStep;

  if (step === 0) {
    return null;
  }

  return { type: 'slice', start, end, step };
}

function isWrappedInParens(text: string): boolean {
  if (!text.startsWith('(') || !text.endsWith(')')) {
    return false;
  }

  let quote: string | null = null;
  let escaped = false;
  let depth = 0;

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index] ?? '';

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;

      if (depth === 0 && index < text.length - 1) {
        return false;
      }
    }
  }

  return depth === 0;
}

function parseBracketContent(content: string, report?: (message: string) => void): Step {
  if (!content) {
    return { type: 'selector', selector: { type: 'key', key: '' } };
  }

  if (content.startsWith('?(') && content.endsWith(')')) {
    const predicate = content.slice(2, -1).trim();
    reportFilterErrors(content, predicate, report);
    return { type: 'filter', predicate };
  }

  if (content.startsWith('?')) {
    report?.(`JSONPath 过滤器缺少右侧括号：${content}`);
  }

  if (content === '*') {
    return { type: 'selector', selector: { type: 'wildcard' } };
  }

  // Jayway 脚本索引：`[(@.length-1)]`，外层括号必须包住整个方括号内容
  if (isWrappedInParens(content)) {
    const expression = content.slice(1, -1).trim();

    if (expression) {
      return { type: 'scriptIndex', expression };
    }
  }

  const unionParts = splitTopLevel(content, ',');

  if (unionParts.length > 1) {
    return { type: 'union', steps: unionParts.map((part) => parseBracketContent(part, report)) };
  }

  if (!isQuoted(content)) {
    const slice = tryParseSlice(content);

    if (slice) {
      return slice;
    }

    if (content.includes(':') && !content.startsWith('?')) {
      report?.(`JSONPath 切片语法无效：${content}`);
    }
  }

  return { type: 'selector', selector: parseSelector(content) };
}

/** 过滤器静态检查：只上报错误，不改变原有求值结果 */
function reportFilterErrors(
  content: string,
  predicate: string,
  report?: (message: string) => void,
): void {
  if (!report) {
    return;
  }

  if (!predicate) {
    report('JSONPath 过滤器为空');
    return;
  }

  let quote: string | null = null;
  let escaped = false;
  let round = 0;
  let square = 0;

  for (let index = 0; index < predicate.length; index += 1) {
    const ch = predicate[index] ?? '';

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === '(') {
      round += 1;
    } else if (ch === ')') {
      round -= 1;
    } else if (ch === '[') {
      square += 1;
    } else if (ch === ']') {
      square -= 1;
    }
  }

  if (quote) {
    report(`JSONPath 过滤器引号未闭合：${content}`);
  } else if (round !== 0 || square !== 0) {
    report(`JSONPath 过滤器括号未平衡：${content}`);
  }

  const comparison = findComparison(predicate);

  if (comparison) {
    const left = predicate.slice(0, comparison.index).trim();
    const right = predicate.slice(comparison.index + comparison.operator.length).trim();

    if (!left || !right) {
      report(`JSONPath 过滤器比较表达式不完整：${predicate}`);
    } else if (isRegexLiteral(right) && !toRegExp(right)) {
      report(`JSONPath 正则表达式非法：${right}`);
    }
  }
}

function parseBracket(
  rule: string,
  open: number,
  report?: (message: string) => void,
): { step: Step; next: number } | null {
  let index = open + 1;
  let quote: string | null = null;
  let escaped = false;
  let depth = 1;

  while (index < rule.length) {
    const ch = rule[index] ?? '';

    if (escaped) {
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (quote) {
      if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;

      if (depth === 0) {
        const content = rule.slice(open + 1, index).trim();

        return { step: parseBracketContent(content, report), next: index + 1 };
      }
    }

    index += 1;
  }

  report?.(`JSONPath 方括号未闭合：${rule.slice(open)}`);
  return null;
}

function normalizeExpression(expression: string): string {
  const value = expression.trim();

  if (!value) {
    return '$';
  }

  if (value.startsWith('$') || value.startsWith('@')) {
    return value;
  }

  if (value.startsWith('[') || value.startsWith('..')) {
    return `$${value}`;
  }

  if (value.startsWith('.')) {
    const rest = value.slice(1);

    if (rest.startsWith('[')) {
      return `$..${rest}`;
    }

    return `$.${rest}`;
  }

  return `$.${value}`;
}

function readDotKey(rule: string, start: number): { key: string; next: number } {
  let end = start;

  while (end < rule.length && rule[end] !== '.' && rule[end] !== '[') {
    end += 1;
  }

  return { key: rule.slice(start, end).trim(), next: end };
}

function parsePath(expression: string, report?: (message: string) => void): ParsedPath {
  const rule = normalizeExpression(expression);

  // 递归下降或子路径不能以点结束。此前这类表达式会被截成已有前缀，
  // 误把根对象或前缀对象作为匹配结果返回。
  if (rule.endsWith('.')) {
    report?.(`JSONPath 路径不完整：${expression.trim()}`);
    return { segments: [], failed: true };
  }

  const segments: Segment[] = [];
  let failed = false;
  let index = rule.startsWith('$') || rule.startsWith('@') ? 1 : 0;

  while (index < rule.length) {
    const ch = rule[index] ?? '';

    if (ch === '.') {
      const next = rule[index + 1];

      if (next === '.') {
        index += 2;

        const current = rule[index];

        if (current === '[') {
          const parsed = parseBracket(rule, index, report);

          if (!parsed) {
            failed = true;
            break;
          }

          segments.push({ type: 'recursive', step: parsed.step });
          index = parsed.next;
        } else if (current === '*') {
          segments.push({
            type: 'recursive',
            step: { type: 'selector', selector: { type: 'wildcard' } },
          });
          index += 1;
        } else {
          const parsed = readDotKey(rule, index);

          if (parsed.key) {
            segments.push({
              type: 'recursive',
              step: { type: 'selector', selector: { type: 'key', key: parsed.key } },
            });
          }

          index = parsed.next;
        }

        continue;
      }

      if (next === '[') {
        index += 1;

        const parsed = parseBracket(rule, index, report);

        if (!parsed) {
          failed = true;
          break;
        }

        segments.push({ type: 'child', step: parsed.step });
        index = parsed.next;
        continue;
      }

      if (next === '*') {
        segments.push({
          type: 'child',
          step: { type: 'selector', selector: { type: 'wildcard' } },
        });
        index += 2;
        continue;
      }

      if (next === undefined) {
        break;
      }

      index += 1;

      const parsed = readDotKey(rule, index);

      if (parsed.key) {
        segments.push({
          type: 'child',
          step: { type: 'selector', selector: { type: 'key', key: parsed.key } },
        });
      }

      index = parsed.next;
      continue;
    }

    if (ch === '[') {
      const parsed = parseBracket(rule, index, report);

      if (!parsed) {
        failed = true;
        break;
      }

      segments.push({ type: 'child', step: parsed.step });
      index = parsed.next;
      continue;
    }

    if (ch === '*') {
      segments.push({
        type: 'child',
        step: { type: 'selector', selector: { type: 'wildcard' } },
      });
      index += 1;
      continue;
    }

    const parsed = readDotKey(rule, index);

    if (parsed.key) {
      segments.push({
        type: 'child',
        step: { type: 'selector', selector: { type: 'key', key: parsed.key } },
      });
    }

    index = parsed.next > index ? parsed.next : index + 1;
  }

  return { segments, failed };
}

function operandText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  if (value === null || value === undefined) {
    return '';
  }

  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

function templateValueText(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map((item) => templateValueText(item))
      .filter((text) => text.length > 0)
      .join('\n');
  }

  return operandText(value);
}

function isRegexLiteral(value: string): boolean {
  if (!value.startsWith('/') || value.length < 2) {
    return false;
  }

  const last = value.lastIndexOf('/');

  if (last === 0) {
    return false;
  }

  return /^[a-z]*$/i.test(value.slice(last + 1));
}

function toRegExp(literal: string): RegExp | null {
  if (!literal.startsWith('/')) {
    return null;
  }

  const last = literal.lastIndexOf('/');

  if (last <= 0) {
    return null;
  }

  const pattern = literal.slice(1, last);
  const flags = literal.slice(last + 1).replace(/[^imsu]/g, '');

  return tryCompileJavaRegex(pattern, flags);
}

function isTruthy(value: unknown): boolean {
  if (value === null || value === undefined) {
    return false;
  }

  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    return value !== 0 && !Number.isNaN(value);
  }

  if (typeof value === 'string') {
    return value.length > 0;
  }

  if (Array.isArray(value)) {
    return value.length > 0;
  }

  return Object.keys(value as Record<string, unknown>).length > 0;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (typeof left === 'number' && typeof right === 'number') {
    return left === right;
  }

  if (typeof left === 'boolean' && typeof right === 'boolean') {
    return left === right;
  }

  if (left === null || left === undefined || right === null || right === undefined) {
    return (left === null || left === undefined) && (right === null || right === undefined);
  }

  return operandText(left) === operandText(right);
}

function compareOrder(left: unknown, right: unknown): number | null {
  if (left === null || left === undefined || right === null || right === undefined) {
    return null;
  }

  if (typeof left === 'number' && typeof right === 'number') {
    if (left === right) {
      return 0;
    }

    return left < right ? -1 : 1;
  }

  const leftText = operandText(left);
  const rightText = operandText(right);

  if (leftText === rightText) {
    return 0;
  }

  const leftNumber = Number(leftText);
  const rightNumber = Number(rightText);

  if (
    leftText.trim() !== '' &&
    rightText.trim() !== '' &&
    Number.isFinite(leftNumber) &&
    Number.isFinite(rightNumber)
  ) {
    return leftNumber < rightNumber ? -1 : 1;
  }

  return leftText < rightText ? -1 : 1;
}

function matchesInSet(candidate: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) {
    return expected.some((item) => valuesEqual(candidate, item));
  }

  return valuesEqual(candidate, expected);
}

function matchesContains(target: unknown, needle: unknown): boolean {
  if (Array.isArray(target)) {
    return target.some((item) => valuesEqual(item, needle));
  }

  if (typeof target === 'string' && typeof needle === 'string') {
    return target.includes(needle);
  }

  return valuesEqual(target, needle);
}

function compareValues(left: unknown, right: unknown, operator: string): boolean {
  if (operator === 'in' || operator === 'nin') {
    const matched = Array.isArray(left)
      ? left.some((item) => matchesInSet(item, right))
      : matchesInSet(left, right);

    return operator === 'nin' ? !matched : matched;
  }

  if (operator === 'contains') {
    if (Array.isArray(left)) {
      return left.some((item) => matchesContains(item, right));
    }

    return matchesContains(left, right);
  }

  if (Array.isArray(left)) {
    return left.some((item) => compareValues(item, right, operator));
  }

  if (Array.isArray(right)) {
    return right.some((item) => compareValues(left, item, operator));
  }

  if (operator === '=~') {
    if (typeof right !== 'string') {
      return false;
    }

    const regex = toRegExp(right);

    return regex ? regex.test(operandText(left)) : false;
  }

  if (operator === '==' || operator === '!=') {
    const equal = valuesEqual(left, right);

    return operator === '==' ? equal : !equal;
  }

  const order = compareOrder(left, right);

  if (order === null) {
    return false;
  }

  if (operator === '>') {
    return order > 0;
  }

  if (operator === '>=') {
    return order >= 0;
  }

  if (operator === '<') {
    return order < 0;
  }

  if (operator === '<=') {
    return order <= 0;
  }

  return false;
}

function stripOuterParentheses(source: string): string {
  let value = source.trim();

  while (value.startsWith('(') && value.endsWith(')') && outerParenthesesEncloseAll(value)) {
    value = value.slice(1, -1).trim();
  }

  return value;
}

function outerParenthesesEncloseAll(source: string): boolean {
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index] ?? '';

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === '(') {
      depth += 1;
      continue;
    }

    if (ch === ')') {
      depth -= 1;

      if (depth === 0 && index !== source.length - 1) {
        return false;
      }
    }
  }

  return depth === 0;
}

function splitLogical(source: string, operator: string): string[] {
  const parts: string[] = [];
  let quote: string | null = null;
  let regex = false;
  let escaped = false;
  let round = 0;
  let square = 0;
  let start = 0;

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index] ?? '';

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === '/') {
      regex = !regex;
      continue;
    }

    if (regex) {
      continue;
    }

    if (ch === '(') {
      round += 1;
      continue;
    }

    if (ch === ')') {
      round = Math.max(0, round - 1);
      continue;
    }

    if (ch === '[') {
      square += 1;
      continue;
    }

    if (ch === ']') {
      square = Math.max(0, square - 1);
      continue;
    }

    if (round === 0 && square === 0 && source.startsWith(operator, index)) {
      parts.push(source.slice(start, index).trim());
      index += operator.length - 1;
      start = index + 1;
    }
  }

  if (parts.length === 0) {
    return [source.trim()];
  }

  parts.push(source.slice(start).trim());

  return parts;
}

function isIdentifierChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function matchesComparisonOperator(source: string, index: number): string | null {
  for (const operator of SYMBOL_COMPARISON_OPERATORS) {
    if (source.startsWith(operator, index)) {
      return operator;
    }
  }

  for (const operator of WORD_COMPARISON_OPERATORS) {
    if (!source.startsWith(operator, index)) {
      continue;
    }

    const previous = source[index - 1];

    // 词级运算符要求前一个字符不是标识符且不能是属性访问点，避免 @.contains / @.in 被误拆
    if (isIdentifierChar(previous) || previous === '.') {
      continue;
    }

    if (isIdentifierChar(source[index + operator.length])) {
      continue;
    }

    return operator;
  }

  return null;
}

function findComparison(source: string): { operator: string; index: number } | null {
  let quote: string | null = null;
  let regex = false;
  let escaped = false;
  let round = 0;
  let square = 0;

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index] ?? '';

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === '/') {
      regex = !regex;
      continue;
    }

    if (regex) {
      continue;
    }

    if (ch === '(') {
      round += 1;
      continue;
    }

    if (ch === ')') {
      round = Math.max(0, round - 1);
      continue;
    }

    if (ch === '[') {
      square += 1;
      continue;
    }

    if (ch === ']') {
      square = Math.max(0, square - 1);
      continue;
    }

    if (round === 0 && square === 0) {
      const operator = matchesComparisonOperator(source, index);

      if (operator) {
        return { operator, index };
      }
    }
  }

  return null;
}

function resolveRelativePath(path: string, base: unknown): unknown[] {
  const value = path.trim();

  if (!value || value === '$' || value === '@') {
    return [base];
  }

  const prefixed = value.startsWith('$') || value.startsWith('@') ? value : `$${value}`;
  const { segments, failed } = parsePath(prefixed);

  if (failed) {
    return [];
  }

  let current: unknown[] = [base];

  segments.forEach((segment) => {
    current =
      segment.type === 'child'
        ? applyStep(current, segment.step, base)
        : applyRecursive(current, segment.step, base);
  });

  return current;
}

function resolveOperand(source: string, candidate: unknown, root: unknown): unknown[] {
  const value = source.trim();

  if (!value) {
    return [];
  }

  if (value.startsWith('@')) {
    return resolveRelativePath(value.slice(1), candidate);
  }

  if (value.startsWith('$')) {
    return resolveRelativePath(value, root);
  }

  // 数组字面量：`[?(@.type in ['a', 'b'])]`
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();

    if (!inner) {
      return [];
    }

    const items = splitTopLevel(inner, ',').flatMap((part) =>
      resolveOperand(part, candidate, root),
    );
    return [items];
  }

  if (value === 'true') {
    return [true];
  }

  if (value === 'false') {
    return [false];
  }

  if (value === 'null') {
    return [null];
  }

  if (/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) {
    return [Number(value)];
  }

  if (isQuoted(value)) {
    return [unquote(value)];
  }

  if (isRegexLiteral(value)) {
    return [value];
  }

  return [];
}

function matchesPredicate(source: string, candidate: unknown, root: unknown): boolean {
  const predicate = stripOuterParentheses(source.trim());

  if (!predicate) {
    return false;
  }

  const orParts = splitLogical(predicate, '||');

  if (orParts.length > 1) {
    return orParts.some((part) => matchesPredicate(part, candidate, root));
  }

  const andParts = splitLogical(predicate, '&&');

  if (andParts.length > 1) {
    return andParts.every((part) => matchesPredicate(part, candidate, root));
  }

  if (predicate.startsWith('!') && !predicate.startsWith('!=')) {
    return !matchesPredicate(predicate.slice(1), candidate, root);
  }

  const comparison = findComparison(predicate);

  if (comparison) {
    const left = resolveOperand(predicate.slice(0, comparison.index), candidate, root);
    const right = resolveOperand(
      predicate.slice(comparison.index + comparison.operator.length),
      candidate,
      root,
    );

    if (left.length === 0 || right.length === 0) {
      return false;
    }

    if (comparison.operator === 'in' || comparison.operator === 'nin') {
      const expected = right.length === 1 ? right[0] : right;

      return left.some((leftValue) => compareValues(leftValue, expected, comparison.operator));
    }

    return left.some((leftValue) =>
      right.some((rightValue) => compareValues(leftValue, rightValue, comparison.operator)),
    );
  }

  return resolveOperand(predicate, candidate, root).some(isTruthy);
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function functionSize(value: unknown): number {
  if (Array.isArray(value)) {
    return value.length;
  }

  if (typeof value === 'string') {
    return value.length;
  }

  if (isRecordLike(value)) {
    return Object.keys(value).length;
  }

  return 0;
}

function functionNumbers(value: unknown): number[] {
  const items = Array.isArray(value) ? value : [value];
  const numbers: number[] = [];

  for (const item of items) {
    if (typeof item === 'number' && Number.isFinite(item)) {
      numbers.push(item);
      continue;
    }

    if (typeof item === 'string' && item.trim() !== '') {
      const parsed = Number(item);

      if (Number.isFinite(parsed)) {
        numbers.push(parsed);
      }
    }
  }

  return numbers;
}

function applyJsonPathFunction(name: string, value: unknown): unknown {
  switch (name) {
    case 'length':
    case 'size':
      return functionSize(value);

    case 'min':
    case 'max':
    case 'avg':
    case 'sum': {
      const numbers = functionNumbers(value);

      if (numbers.length === 0) {
        return null;
      }

      if (name === 'sum') {
        return numbers.reduce((total, item) => total + item, 0);
      }

      if (name === 'avg') {
        return numbers.reduce((total, item) => total + item, 0) / numbers.length;
      }

      if (name === 'min') {
        return Math.min(...numbers);
      }

      return Math.max(...numbers);
    }

    case 'first': {
      if (Array.isArray(value)) {
        return value.length > 0 ? value[0] : null;
      }

      return value ?? null;
    }

    case 'last': {
      if (Array.isArray(value)) {
        return value.length > 0 ? value[value.length - 1] : null;
      }

      return value ?? null;
    }

    case 'empty':
      return functionSize(value) === 0;

    default:
      return undefined;
  }
}

function functionCallName(key: string): string | null {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\(\)$/.exec(key.trim());

  if (!match) {
    return null;
  }

  const name = match[1] ?? '';
  return JSONPATH_FUNCTIONS.has(name) ? name : null;
}

function applySelector(value: unknown, selector: Selector): unknown[] {
  if (selector.type === 'key') {
    const functionName = functionCallName(selector.key);

    if (functionName) {
      return [applyJsonPathFunction(functionName, value)];
    }

    if (isRecord(value) && selector.key in value) {
      return [value[selector.key]];
    }

    return [];
  }

  if (selector.type === 'index') {
    if (!Array.isArray(value)) {
      return [];
    }

    const position = selector.index < 0 ? value.length + selector.index : selector.index;

    return position >= 0 && position < value.length ? [value[position]] : [];
  }

  if (Array.isArray(value)) {
    return value.slice();
  }

  if (isRecord(value)) {
    return Object.values(value);
  }

  return [];
}

function applySlice(
  value: unknown,
  slice: { start: number | null; end: number | null; step: number },
): unknown[] {
  if (!Array.isArray(value) || value.length === 0) {
    return [];
  }

  const length = value.length;
  const stride = slice.step;
  const result: unknown[] = [];

  if (stride > 0) {
    const start =
      slice.start === null
        ? 0
        : slice.start < 0
          ? Math.max(length + slice.start, 0)
          : Math.min(slice.start, length);
    const end =
      slice.end === null
        ? length
        : slice.end < 0
          ? Math.max(length + slice.end, 0)
          : Math.min(slice.end, length);

    for (let index = start; index < end; index += stride) {
      result.push(value[index]);
    }

    return result;
  }

  const start =
    slice.start === null
      ? length - 1
      : slice.start < 0
        ? Math.max(length + slice.start, -1)
        : Math.min(slice.start, length - 1);
  const end =
    slice.end === null
      ? -1
      : slice.end < 0
        ? Math.max(length + slice.end, -1)
        : Math.min(slice.end, length - 1);

  for (let index = start; index > end; index += stride) {
    if (index >= 0 && index < length) {
      result.push(value[index]);
    }
  }

  return result;
}

function applyFilter(value: unknown, predicate: string, root: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value.filter((candidate) => matchesPredicate(predicate, candidate, root));
  }

  if (isRecord(value)) {
    return Object.values(value).filter((candidate) => matchesPredicate(predicate, candidate, root));
  }

  return matchesPredicate(predicate, value, root) ? [value] : [];
}

function rewriteScriptExpression(expression: string): string {
  let output = '';
  let quote: string | null = null;
  let escaped = false;

  for (const ch of expression) {
    if (escaped) {
      output += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      output += ch;
      escaped = true;
      continue;
    }

    if (quote) {
      output += ch;

      if (ch === quote) {
        quote = null;
      }

      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      output += ch;
      continue;
    }

    if (ch === '@') {
      output += 'current';
      continue;
    }

    if (ch === '$') {
      output += 'root';
      continue;
    }

    output += ch;
  }

  return output;
}

/** 无宿主时也能直接计算数组长度偏移，不在规则层执行 JS。 */
export const lengthIndex: JsonPathScriptRunner = (expression, { current }) => {
  const match = /^current\.length\s*(?:([+-])\s*(\d+))?$/.exec(expression.trim());
  if (!match || !Array.isArray(current)) {
    return undefined;
  }

  const offset = Number(match[2] ?? 0);
  return current.length + (match[1] === '-' ? -offset : offset);
};

function applyScriptIndex(
  value: unknown,
  expression: string,
  root: unknown,
  scriptRunner?: JsonPathScriptRunner,
): unknown[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const result = (scriptRunner ?? lengthIndex)(rewriteScriptExpression(expression), {
    current: value,
    root,
  });
  const index =
    typeof result === 'number'
      ? result
      : typeof result === 'string' && /^\s*-?\d+\s*$/.test(result)
        ? Number(result)
        : Number.NaN;

  if (!Number.isInteger(index)) {
    return [];
  }

  return applySelector(value, { type: 'index', index });
}

function applyStepToValue(
  value: unknown,
  step: Step,
  root: unknown,
  scriptRunner?: JsonPathScriptRunner,
): unknown[] {
  if (step.type === 'selector') {
    return applySelector(value, step.selector);
  }

  if (step.type === 'union') {
    const result: unknown[] = [];

    step.steps.forEach((child) => {
      result.push(...applyStepToValue(value, child, root, scriptRunner));
    });

    return result;
  }

  if (step.type === 'slice') {
    return applySlice(value, step);
  }

  if (step.type === 'scriptIndex') {
    return applyScriptIndex(value, step.expression, root, scriptRunner);
  }

  return applyFilter(value, step.predicate, root);
}

function applyStep(
  values: unknown[],
  step: Step,
  root: unknown,
  scriptRunner?: JsonPathScriptRunner,
): unknown[] {
  const result: unknown[] = [];

  values.forEach((value) => {
    result.push(...applyStepToValue(value, step, root, scriptRunner));
  });

  return result;
}

function collectRecursive(
  value: unknown,
  step: Step,
  root: unknown,
  result: unknown[],
  depth: number,
  scriptRunner?: JsonPathScriptRunner,
): void {
  if (depth > MAX_RECURSIVE_DEPTH) {
    return;
  }

  if (step.type === 'filter') {
    if (matchesPredicate(step.predicate, value, root)) {
      result.push(value);
    }
  } else {
    result.push(...applyStepToValue(value, step, root, scriptRunner));
  }

  if (Array.isArray(value)) {
    value.forEach((item) => collectRecursive(item, step, root, result, depth + 1, scriptRunner));
    return;
  }

  if (isRecord(value)) {
    Object.values(value).forEach((item) =>
      collectRecursive(item, step, root, result, depth + 1, scriptRunner),
    );
  }
}

function applyRecursive(
  values: unknown[],
  step: Step,
  root: unknown,
  scriptRunner?: JsonPathScriptRunner,
): unknown[] {
  const result: unknown[] = [];

  values.forEach((value) => collectRecursive(value, step, root, result, 0, scriptRunner));

  return result;
}

function findNextTemplateStart(expression: string, from: number): number {
  for (
    let index = expression.indexOf('{', from);
    index !== -1;
    index = expression.indexOf('{', index + 1)
  ) {
    let cursor = index + 1;

    while (cursor < expression.length && /\s/.test(expression[cursor] ?? '')) {
      cursor += 1;
    }

    if (expression[cursor] === '$') {
      return index;
    }
  }

  return -1;
}

function findTemplateEnd(expression: string, open: number): number {
  let depth = 1;
  let quote: string | null = null;
  let escaped = false;

  for (let index = open + 1; index < expression.length; index += 1) {
    const ch = expression[index] ?? '';

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (quote) {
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
        return index;
      }
    }
  }

  return -1;
}

function resolveEmbeddedPath(root: unknown, inner: string, runner?: JsonPathScriptRunner): string {
  const path = inner.trim();

  if (!path) {
    return '';
  }

  const orParts = splitLogical(path, '||');

  if (orParts.length > 1) {
    for (const part of orParts) {
      const text = resolveEmbeddedPath(root, part, runner);

      if (text) {
        return text;
      }
    }

    return '';
  }

  const andParts = splitLogical(path, '&&');

  if (andParts.length > 1) {
    return andParts
      .map((part) => resolveEmbeddedPath(root, part, runner))
      .filter((text) => text.length > 0)
      .join('\n');
  }

  return queryJsonPath(root, path, undefined, runner)
    .map((item) => templateValueText(item))
    .filter((text) => text.length > 0)
    .join('\n');
}

function renderEmbeddedPaths(
  root: unknown,
  expression: string,
  runner?: JsonPathScriptRunner,
): string | null {
  let output = '';
  let cursor = 0;
  let found = false;

  while (cursor < expression.length) {
    const open = findNextTemplateStart(expression, cursor);

    if (open === -1) {
      break;
    }

    const close = findTemplateEnd(expression, open);

    if (close === -1) {
      return null;
    }

    found = true;
    output += expression.slice(cursor, open);
    output += resolveEmbeddedPath(root, expression.slice(open + 1, close), runner);
    cursor = close + 1;
  }

  if (!found) {
    return null;
  }

  output += expression.slice(cursor);

  return output;
}

/** 与 renderEmbeddedPaths 共用模板边界，允许空白、下标及带引号的属性名。 */
export function hasJsonPathTemplate(expression: string): boolean {
  const open = findNextTemplateStart(expression, 0);
  return open !== -1 && findTemplateEnd(expression, open) !== -1;
}

export function queryJsonPath(
  value: unknown,
  path: string,
  onError?: JsonPathErrorHandler,
  scriptRunner?: JsonPathScriptRunner,
): unknown[] {
  const expression = path.trim();

  if (!expression || expression === '$') {
    return [value];
  }

  const rendered = renderEmbeddedPaths(value, expression, scriptRunner);

  if (rendered !== null) {
    return [rendered];
  }

  const parseErrors: string[] = [];
  const { segments } = parsePath(expression, (message) => {
    if (!parseErrors.includes(message)) {
      parseErrors.push(message);
    }
  });

  parseErrors.forEach((message) => {
    onError?.({ kind: 'expressionError', path: expression, message });
  });

  if (segments.length === 0) {
    return parseErrors.length > 0 ? [] : [value];
  }

  let current: unknown[] = [value];

  try {
    segments.forEach((segment) => {
      current =
        segment.type === 'child'
          ? applyStep(current, segment.step, value, scriptRunner)
          : applyRecursive(current, segment.step, value, scriptRunner);
    });
  } catch (error) {
    if (
      isScriptAbortError(error) ||
      (error instanceof Error && /^LEGADO_\w+_PENDING$/.test(error.message))
    ) {
      throw error;
    }

    const message = error instanceof Error ? error.message : String(error);

    if (parseErrors.length === 0) {
      onError?.({ kind: 'expressionError', path: expression, message });
    }

    return [];
  }

  if (current.length === 0 && parseErrors.length === 0) {
    onError?.({ kind: 'pathNotFound', path: expression, message: '路径不存在' });
  }

  return current;
}

export function jsonValueToText(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  if (value === null || value === undefined) {
    return '';
  }

  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}
