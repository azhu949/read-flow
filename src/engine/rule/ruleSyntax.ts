/**
 * Legado 规则语法辅助：`@put:{...}`、`@get:{key}` 与 `$1`~`$99` 正则分组引用。
 *
 * `@put` 与 `@get` 读写同一张规则变量表，变量表由规则求值上下文提供；
 * 分组引用只对 `:` 前缀正则列表产生的分组数组生效。
 */

import { parseLooseJson } from '../legado-js/urlOptions';

export type RuleVariables = Record<string, unknown>;

export interface RuleEvalOptions {
  /** 规则变量表（@put 写入 / @get 读取） */
  variables?: RuleVariables;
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

/** `{{...}}` 内是规则而不是 JS 的判断（对应 Legado SourceRule.isRule） */
export function isRuleExpression(expression: string): boolean {
  return (
    expression.startsWith('@') ||
    expression.startsWith('$.') ||
    expression.startsWith('$[') ||
    expression.startsWith('//')
  );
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
