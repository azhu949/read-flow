/**
 * Legado 规则语法辅助：`@put:{...}`、`@get:{key}` 与 `$1`~`$99` 正则分组引用。
 *
 * `@put` 与 `@get` 读写同一张规则变量表，变量表由规则求值上下文提供；
 * 分组引用只对 `:` 前缀正则列表产生的分组数组生效。
 */

import { parseLooseJson } from '../legado-js/urlOptions';
import type { JsonPathErrorHandler, JsonPathScriptRunner } from './jsonpath';

export type RuleVariables = Record<string, unknown>;

/** 只在规则顶层查找脚本和净化标记，跳过选择器引号、嵌套模板和正则字符类。 */
export function* topLevelRuleMarkers(rule: string): Generator<number> {
  let quote: string | null = null;
  let escaped = false;
  let square = 0;
  let round = 0;
  let brace = 0;
  let patternStart = -1;

  for (let index = 0; index < rule.length; index += 1) {
    const ch = rule[index] ?? '';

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

    if (patternStart < 0 && (ch === '"' || ch === "'")) {
      quote = ch;
      continue;
    }

    if (patternStart >= 0 && square > 0) {
      if (ch === ']') {
        square -= 1;
      }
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

    if (ch === '(') {
      round += 1;
      continue;
    }

    if (ch === ')') {
      round = Math.max(0, round - 1);
      continue;
    }

    if (ch === '{') {
      brace += 1;
      continue;
    }

    if (ch === '}') {
      brace = Math.max(0, brace - 1);
      continue;
    }

    if (square !== 0 || round !== 0 || brace !== 0) {
      continue;
    }

    if (rule.startsWith('##', index)) {
      yield index;
      if (patternStart < 0) {
        patternStart = index + 2;
      }
      index += 1;
    } else if (index !== patternStart && (ch === '@' || ch === '<')) {
      // 紧跟第一个 ## 的标记属于正则本身，例如 ##<js>.*?</js>##。
      yield index;
    }
  }
}

export function findCleanSeparator(rule: string): number {
  if (!rule.includes('##')) {
    return -1;
  }

  for (const index of topLevelRuleMarkers(rule)) {
    if (rule[index] === '#') {
      return index;
    }
  }

  return -1;
}

/** 字段取值行为选项（extractField / extractFieldAsync 可传） */
export interface RuleFieldOptions {
  /**
   * HTML 默认模式（选择器 / @CSS: / @@）多节点结果是否合并：
   * true（默认）对应 Legado getString 的多值 join('\n')；
   * false 只取首个非空节点，用于 isUrl 等取首值场景。
   */
  mergeHtmlValues?: boolean;
  /**
   * 字段结果是否做 HTML 实体反转义：默认 true（对应 Legado getString 的 unescape=true）。
   * 正文内容规则按 GAP #33 边界显式传 false；HTML 解析器已解码的来源由规则层跳过。
   */
  unescape?: boolean;
}

export interface RuleEvalOptions extends RuleFieldOptions {
  /** getElement 取 JSONPath 指向的值本身，列表入口则展开匹配到的数组。 */
  preserveJsonArray?: boolean;
  /** 规则变量表（@put 写入 / @get 读取） */
  variables?: RuleVariables;
  /** 正文规则：`@text`/默认 text 按块级标签保留段落换行（默认按 Element.text 折叠空白） */
  paragraphText?: boolean;
  /** JSONPath 错误回调（调试轨迹据此区分路径不存在与表达式错误） */
  jsonPathError?: JsonPathErrorHandler;
  /** 宿主提供的 JSONPath 同步脚本索引执行器，缺省时仅支持数组长度偏移。 */
  jsonPathRunner?: JsonPathScriptRunner;
}

/** 对应 Legado 的 PUT_PATTERN：大小写不敏感，只支持到第一个 `}` 的简单 JSON */
const PUT_RULE_PATTERN = /@put:(\{[^}]+?\})/gi;

/**
 * 扫描规则里的 `@get:{key}`、`{{@get:{key}}}` 与 `{{...}}` 片段。
 *
 * `{{@get:{key}}}` 必须排在通用 `{{...}}` 前优先匹配，否则惰性 `[\s\S]*?`
 * 会在内层 `}` 与外层第一个 `}` 处提前截断，把变量模板拆成残缺片段。
 */
export const EVAL_TOKEN_PATTERN =
  /\{\{\s*@get:\{[^{}]+?\}\s*\}\}|@get:\{[^{}]+?\}|\{\{[\s\S]*?\}\}/gi;

/** 从 `@get:{key}` 或 `{{@get:{key}}}` 取出变量名并去掉首尾空白；非 @get 片段返回 null */
export function getRuleVariableKey(token: string): string | null {
  const trimmed = token.trim();
  const inner =
    trimmed.startsWith('{{') && trimmed.endsWith('}}') ? trimmed.slice(2, -2).trim() : trimmed;
  const match = /^@get:\{([^{}]+?)\}$/i.exec(inner);
  const key = match?.[1]?.trim();

  return key ? key : null;
}

const REGEX_GROUP_PATTERN = /\$(\d{1,2})/g;

function toRuleText(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 读取规则变量；没有变量表或键不存在时返回空串（对应 Legado AnalyzeRule.get） */
export function readRuleVariable(variables: RuleVariables | undefined, key: string): string {
  if (!variables || !Object.prototype.hasOwnProperty.call(variables, key)) {
    return '';
  }

  return toRuleText(variables[key]);
}

/** 写入规则变量；忽略 `__proto__` 防止原型污染 */
export function writeRuleVariable(variables: RuleVariables, key: string, value: unknown): void {
  if (!key || key === '__proto__') {
    return;
  }

  variables[key] = value;
}

/**
 * 从规则文本中拆出 `@put:{...}`。
 *
 * 对应 Legado 的 splitPutRule：命中片段总是从规则文本里移除；JSON 按 Gson
 * 宽松语义解析（单引号、裸键、裸值、尾逗号），解析失败只丢弃该条变量规则。
 */
export function extractPutRules(rule: string): { rule: string; putMap: Record<string, string> } {
  const putMap: Record<string, string> = {};
  const cleaned = rule.replace(PUT_RULE_PATTERN, (_match, body: string) => {
    const parsed = parseLooseJson(body);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      Object.entries(parsed as Record<string, unknown>).forEach(([key, value]) => {
        if (value === null || value === undefined) {
          return;
        }

        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
          putMap[key] = String(value);
        }
      });
    }

    return '';
  });

  return { rule: cleaned.trim(), putMap };
}

/** 把 `$1`~`$99` 替换为正则分组列表里的对应项；`$0` 与越界引用保留原文 */
export function replaceGroupReferences(rule: string, groups: readonly string[]): string {
  if (!rule.includes('$')) {
    return rule;
  }

  return rule.replace(REGEX_GROUP_PATTERN, (match, digits: string) => {
    const index = Number.parseInt(digits, 10);

    if (index <= 0 || index >= groups.length) {
      return match;
    }

    return groups[index] ?? '';
  });
}

/** 规则文本里是否含 `$0` 或 `$1`~`$99` 分组引用标记（对齐 Legado 的 REGEX_PATTERN） */
export function hasGroupReference(rule: string): boolean {
  return /\$\d{1,2}/.test(rule);
}

/** `{{...}}` 内是规则而不是 JS 的判断（对应 Legado SourceRule.isRule） */
export function isRuleExpression(expression: string): boolean {
  return (
    expression.startsWith('@') ||
    expression.startsWith('$.') ||
    expression.startsWith('$[') ||
    expression.startsWith('//')
  );
}

/**
 * 规范化 `{{@规则}}` / `{{@@规则}}` 里的规则表达式。
 *
 * Legado 的模板规则会把前导 `@` 当作取值标记重复书写，求值前去掉多余的 `@`；
 * `@CSS:`/`@XPath:`/`@Json:`/`@regex:` 等显式模式前缀本身需要保留一个 `@`。
 */
export function normalizeTemplateRuleExpression(expression: string): string {
  const trimmed = expression.trim();

  if (!trimmed) {
    return '';
  }

  const modePrefix = /^@+((?:css|xpath|json|regex|js|webjs):[\s\S]*)$/i.exec(trimmed);

  if (modePrefix) {
    return `@${modePrefix[1] ?? ''}`;
  }

  return trimmed.replace(/^@+/, '');
}

/**
 * `@get` / `{{}}` 片段是否触发 Legado 的隐式 Regex 模式：
 * 片段位于规则开头，或片段之前的文本不包含 `##`（含 `##` 时保留原模式）。
 */
export function templateTriggersRegexMode(rule: string): boolean {
  const pattern = new RegExp(EVAL_TOKEN_PATTERN.source, 'i');
  const match = pattern.exec(rule);

  if (!match || match.index === undefined) {
    return false;
  }

  // `$.@get:{key}` 是 JSONPath 模板的一部分。它在求值后应继续按 JSON
  // 路径读取，而不是被当成隐式正则模板直接返回 `$.value`。
  const prefix = rule.slice(0, match.index).trimEnd();

  if (/(?:^|:)\s*\$(?:\.|\[)/.test(prefix)) {
    return false;
  }

  return match.index === 0 || !rule.slice(0, match.index).includes('##');
}

/** 规则正文是否含任一可求值片段：`@get:{...}` 或 `{{...}}` */
export function containsEvalDirective(rule: string): boolean {
  return /@get:\{/i.test(rule) || rule.includes('{{');
}

/** 同步规则引擎能处理的模板：`@get:{...}` 或规则型 `{{@...}}` / `{{$.}}` / `{{//}}` */
export function containsRuleTemplate(rule: string): boolean {
  if (/@get:\{/i.test(rule)) {
    return true;
  }

  if (!rule.includes('{{')) {
    return false;
  }

  const tokens = rule.match(EVAL_TOKEN_PATTERN) ?? [];

  return tokens.some(
    (token) => token.startsWith('{{') && isRuleExpression(token.slice(2, -2).trim()),
  );
}

export { toRuleText };
