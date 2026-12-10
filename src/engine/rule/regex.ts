import { AppError } from '@/utils/errors';

/**
 * 正则规则。
 *
 * 支持两种写法：
 *   @regex:pattern            取第一个捕获组（无捕获组时取整体）
 *   @regex:pattern##replace   用替换结果作为取值
 */

const MAX_RESULTS = 100;

function splitPattern(rule: string): { pattern: string; replacement: string | null } {
  const index = rule.indexOf('##');

  if (index === -1) {
    return { pattern: rule, replacement: null };
  }

  return {
    pattern: rule.slice(0, index),
    replacement: rule.slice(index + 2),
  };
}

export function extractByRegex(content: string, rule: string): string[] {
  const { pattern, replacement } = splitPattern(rule);
  let regex: RegExp;

  try {
    regex = new RegExp(pattern, 'gi');
  } catch {
    throw new AppError('VALIDATION_FAILED', `正则规则无效：${pattern}`);
  }

  if (replacement !== null) {
    const replaced = content.replace(regex, replacement).trim();
    return replaced.length > 0 ? [replaced] : [];
  }

  const results: string[] = [];
  let match: RegExpExecArray | null = regex.exec(content);

  while (match && results.length < MAX_RESULTS) {
    const value = match[1] ?? match[0];

    if (value && value.trim().length > 0) {
      results.push(value.trim());
    }

    if (match[0].length === 0) {
      regex.lastIndex += 1;
    }

    match = regex.exec(content);
  }

  return results;
}
