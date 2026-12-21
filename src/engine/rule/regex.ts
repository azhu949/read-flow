import { AppError } from '@/utils/errors';

/**
 * 正则规则。
 *
 * `@regex:` 是 ReadFlow 的正则提取前缀，语义与 Legado 的 `:` 正则模式对齐：
 *   @regex:pattern            取第一个捕获组（无捕获组时取整体），支持 `&&` 分段串联
 *   @regex:pattern##replace   用替换结果替换整段文本作为取值
 *
 * `@regex:` 沿用历史语义默认忽略大小写；`:` 前缀列表规则同 Java Pattern 默认区分大小写。
 * 两者都可在模式开头用 `(?i)`/`(?m)`/`(?s)` 打开对应标志。
 */

const MAX_RESULTS = 100;

/**
 * 列表规则（`:` 与 `@regex:` 前缀）的条数硬上限。
 *
 * 字段规则用 100 条上限，列表规则不能沿用：目录动辄数千章，截到 100 会直接丢章节。
 * 但宽松正则在错误页或整页 HTML 上可能产出数万条，随后逐条跑字段规则会撑爆内存，
 * 所以给一个与真实目录规模同量级的防护值。
 */
export const MAX_LIST_ITEMS = 5000;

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

  if (replacement !== null) {
    let regex: RegExp;

    try {
      regex = compileJavaPattern(pattern, 'gi');
    } catch {
      throw new AppError('VALIDATION_FAILED', `正则规则无效：${pattern}`);
    }

    const replaced = content.replace(regex, replacement).trim();
    return replaced.length > 0 ? [replaced] : [];
  }

  const results: string[] = [];

  for (const groups of iterateRegexGroups(content, pattern, 'gi')) {
    const value = (groups[1] || groups[0] || '').trim();

    if (value.length > 0) {
      results.push(value);
    }

    if (results.length >= MAX_RESULTS) {
      break;
    }
  }

  return results;
}

/** 解析 Java 风格的内联标志前缀 `(?m) (?s) (?i)` 并映射到 JS 正则标志 */
export function compileJavaPattern(pattern: string, flags: string): RegExp {
  let source = pattern;
  let finalFlags = flags;
  const leading = /^(?:\(\?[ims]+\))+/.exec(source);

  if (leading) {
    for (const match of leading[0].matchAll(/\(\?([ims]+)\)/g)) {
      for (const flag of match[1] ?? '') {
        if (!finalFlags.includes(flag)) {
          finalFlags += flag;
        }
      }
    }

    source = source.slice(leading[0].length);
  }

  return new RegExp(source, finalFlags);
}

/**
 * `:` 前缀正则列表规则，对应 Legado 的 AnalyzeByRegex.getElements。
 *
 * 多个正则用 `&&` 串联时按顺序过滤：前一段把所有匹配的整段拼接后再交给下一段；
 * 最后一段返回每条匹配的分组数组（索引 0 是整段匹配），供字段规则用 `$1`~`$99` 引用。
 */
function* iterateRegexGroups(content: string, rule: string, flags = 'g'): Generator<string[]> {
  const patterns = rule
    .split('&&')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (patterns.length === 0) {
    return;
  }

  let source = content;

  for (let index = 0; index < patterns.length; index += 1) {
    const pattern = patterns[index] ?? '';
    let regex: RegExp;

    try {
      regex = compileJavaPattern(pattern, flags);
    } catch {
      throw new AppError('VALIDATION_FAILED', `正则规则无效：${pattern}`);
    }

    const isLast = index === patterns.length - 1;

    if (!isLast) {
      // 中间段只拼接整段匹配文本，不再保留每条匹配的完整分组数组
      let matched = false;
      let joined = '';
      let match: RegExpExecArray | null = regex.exec(source);

      while (match) {
        matched = true;
        joined += match[0];

        if (match[0].length === 0) {
          regex.lastIndex += 1;
        }

        match = regex.exec(source);
      }

      if (!matched) {
        return;
      }

      source = joined;
      continue;
    }

    let match: RegExpExecArray | null = regex.exec(source);

    while (match) {
      const groups: string[] = [];

      for (let group = 0; group < match.length; group += 1) {
        groups.push(match[group] ?? '');
      }

      yield groups;

      if (match[0].length === 0) {
        regex.lastIndex += 1;
      }

      match = regex.exec(source);
    }
  }
}

export function extractRegexGroups(content: string, rule: string, maxMatches?: number): string[][] {
  const limit =
    maxMatches === undefined || !Number.isFinite(maxMatches)
      ? null
      : Math.max(0, Math.floor(maxMatches));
  const matches: string[][] = [];

  if (limit === 0) {
    return matches;
  }

  for (const groups of iterateRegexGroups(content, rule)) {
    matches.push(groups);

    if (limit !== null && matches.length >= limit) {
      break;
    }
  }

  return matches;
}
