/**
 * Java / Android 正则兼容层。
 *
 * Legado 书源规则使用 Java Pattern 语法，而 JS 引擎使用 ECMAScript 语法。
 * 两者的差异集中在：
 *   1. `\w` / `\W`：Android/ICU 下 `\w` 是 Unicode 单词字符（中文算单词字符），
 *      JS 默认只有 ASCII `[A-Za-z0-9_]`。
 *   2. 裸内联标志 `(?mi)`：Java 允许出现在模式中间，作用域从此处到所在组末尾；
 *      ECMAScript 只允许出现在模式最开头。运行环境支持 ES2025 修饰符组
 *      `(?i:...)` 时按作用域精确表达，不支持时退化为提升为整个模式的 flags。
 *   3. `\h` / `\R` / `\A` / `\z` / `\Z`：Java 水平空白、任意换行与绝对锚点。
 *   4. `[A&&B]` / `[A&&[^B]]`：Java 字符类交集/差集，ECMAScript 没有。
 *   5. `[\W国女]` 这类「补集 ∪ 字符」的类内补集。
 *   6. Java identity escape（`\!`、`\,` 等）在 `u` 模式下非法。
 *   7. `\Q...\E` 字面量块。
 *
 * 本模块只做「Java Pattern -> 等价 ECMAScript」的翻译与编译，不改变调用方
 * 的匹配/替换语义。
 */

/** legado/Android 里 `\w` 的 Unicode 单词字符：字母 + 标记 + 十进制数字 + 连接符。 */
export const JAVA_WORD_BODY = '\\p{L}\\p{M}\\p{Nd}\\p{Pc}';

/**
 * Java `\b` / `\B` 在 `Pattern.UNICODE_CHARACTER_CLASS` 下是 Unicode 单词边界，
 * 而 ECMAScript 的 `\b` 只看 `[A-Za-z0-9_]`。用零宽断言复刻：
 * 边界 = 恰好一侧是单词字符。
 */
const WORD_BOUNDARY = `(?:(?<=[${JAVA_WORD_BODY}])(?![${JAVA_WORD_BODY}])|(?<![${JAVA_WORD_BODY}])(?=[${JAVA_WORD_BODY}]))`;
const NON_WORD_BOUNDARY = `(?:(?<=[${JAVA_WORD_BODY}])(?=[${JAVA_WORD_BODY}])|(?<![${JAVA_WORD_BODY}])(?![${JAVA_WORD_BODY}]))`;

/** Java `\h` 的水平空白字符类内容。 */
const HORIZONTAL_WS_BODY = '\\t \\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000';
/** Java `\R` 的任意换行序列。 */
const ANY_LINE_BREAK = '(?:\\r\\n|[\\n\\r\\u2028\\u2029\\u0085])';
/** Java `\A`：输入开头（不受 `m` 标志影响）。 */
const ABSOLUTE_START = '(?<![\\s\\S])';
/** Java `\z`：输入结尾（不受 `m` 标志影响）。 */
const ABSOLUTE_END = '(?![\\s\\S])';
/** Java `\Z`：输入结尾或最后一个行终止符之前。 */
const END_BEFORE_FINAL_LINE_BREAK = `(?=(?:${ANY_LINE_BREAK})?(?![\\s\\S]))`;

const KEEP_ESCAPE_LETTERS = new Set([
  'd',
  'D',
  's',
  'S',
  'b',
  'B',
  'n',
  'r',
  't',
  'v',
  'f',
  '0',
  'x',
  'u',
  'c',
  'p',
  'P',
  'k',
  'K',
]);
const KEEP_OUTSIDE_LITERAL = new Set([
  '^',
  '$',
  '.',
  '*',
  '+',
  '?',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '|',
  '/',
  '\\',
]);
const KEEP_IN_CLASS_LITERAL = new Set([']', '\\', '^']);

interface InlineFlagConversion {
  source: string;
  added: string;
  removed: string;
}

/**
 * 引擎是否支持 ES2025 正则修饰符组 `(?i:...)`。
 * 旧版 V8 / Hermes 不支持时走提升为全局 flags 的降级路径。
 */
let modifierGroupSupport: boolean | null = null;

export function supportsRegexModifierGroups(): boolean {
  if (modifierGroupSupport === null) {
    try {
      new RegExp('(?i:a)');
      modifierGroupSupport = true;
    } catch {
      modifierGroupSupport = false;
    }
  }

  return modifierGroupSupport;
}

/** 把 Java `\Q...\E` 字面量块转义成 ECMAScript 源串。 */
function convertQuotedLiterals(src: string): string {
  if (!src.includes('\\Q')) {
    return src;
  }

  let out = '';
  let i = 0;

  while (i < src.length) {
    if (src[i] === '\\' && src[i + 1] === '\\') {
      out += '\\\\';
      i += 2;
      continue;
    }

    if (src[i] === '\\' && src[i + 1] === 'Q') {
      const end = src.indexOf('\\E', i + 2);
      const body = end < 0 ? src.slice(i + 2) : src.slice(i + 2, end);
      out += body.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
      i = end < 0 ? src.length : end + 2;
      continue;
    }

    out += src[i];
    i += 1;
  }

  return out;
}

/** 转换字符类内部的转义，保留 Java 语义。 */
function convertClassBody(body: string): string {
  let out = '';
  let i = 0;

  while (i < body.length) {
    const c = body[i];

    if (c !== '\\') {
      out += c;
      i += 1;
      continue;
    }

    const n = body[i + 1];

    if (n === undefined) {
      out += '\\\\';
      i += 1;
      continue;
    }

    if (n === 'w') {
      out += JAVA_WORD_BODY;
      i += 2;
      continue;
    }

    if (n === 'h') {
      out += HORIZONTAL_WS_BODY;
      i += 2;
      continue;
    }

    if (n === 'b') {
      out += '\\x08';
      i += 2;
      continue;
    }

    if (n === 'B') {
      out += 'B';
      i += 2;
      continue;
    }

    if (n === 'W' || n === 'D' || n === 'S') {
      out += '\\' + n;
      i += 2;
      continue;
    }

    if (KEEP_ESCAPE_LETTERS.has(n) || KEEP_IN_CLASS_LITERAL.has(n)) {
      out += '\\' + n;
      i += 2;
      continue;
    }

    // identity escape：丢掉反斜杠；`-` / `]` 用十六进制防止意外变成区间或结束字符类。
    if (n === '-') {
      out += '\\x2d';
      i += 2;
      continue;
    }

    if (n === ']') {
      out += '\\x5d';
      i += 2;
      continue;
    }

    out += n;
    i += 2;
  }

  return out;
}

interface ClassRewrite {
  text: string;
  group: boolean;
}

/** 按顶层 `&&` 切分字符类内容（跳过嵌套字符类与转义） */
function splitClassIntersections(body: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let i = 0;

  while (i < body.length) {
    const c = body[i];

    if (c === '\\') {
      i += 2;
      continue;
    }

    if (c === '[') {
      if (body[i - 1] === '&' && body[i - 2] === '&') {
        depth += 1;
      }

      i += 1;
      continue;
    }

    if (c === ']') {
      if (depth > 0) {
        depth -= 1;
      }

      i += 1;
      continue;
    }

    if (c === '&' && body[i + 1] === '&' && depth === 0) {
      parts.push(body.slice(start, i));
      i += 2;
      start = i;
      continue;
    }

    i += 1;
  }

  parts.push(body.slice(start));
  return parts;
}

/** 把一段字符类内容转成匹配单个字符的表达式 */
function classExpressionForBody(body: string): string {
  if (!body) {
    return '[\\s\\S]';
  }

  const rewritten = rewriteClassBody(body);

  return rewritten.group ? rewritten.text : '[' + rewritten.text + ']';
}

/** 收集字符类内容中全部 \W / \D / \S 补集；跳过转义序列，避免把 \\W 误判为补集 */
function splitComplementBranches(body: string): { complements: string[]; rest: string } {
  const complements: string[] = [];
  let rest = '';
  let index = 0;

  while (index < body.length) {
    const char = body[index];

    if (char === '\\') {
      const next = body[index + 1];

      if (next === 'W') {
        complements.push(`[^${JAVA_WORD_BODY}]`);
      } else if (next === 'D') {
        complements.push('[^0-9]');
      } else if (next === 'S') {
        complements.push('[^\\t\\n\\x0B\\f\\r ]');
      } else if (next !== undefined) {
        rest += char + next;
      } else {
        rest += '\\\\';
      }

      index += 2;
      continue;
    }

    rest += char ?? '';
    index += 1;
  }

  return { complements, rest };
}

/** 处理字符类内部内容（不含外层方括号）。group 为 true 时 text 已是可独立使用的分组表达式 */
function rewriteClassBody(body: string): ClassRewrite {
  // 负向类 [^...]：简单情况保持字符类写法；含交集或 \W / \D / \S 补集并集时
  // 用负向先行断言表达（[^\W国女] == (?:(?!(?:[^\w]|[国女]))[\s\S])）。
  if (body.startsWith('^')) {
    const inner = body.slice(1);

    if (splitClassIntersections(inner).length > 1 || /\\[WDS]/.test(inner)) {
      const positive = rewriteClassBody(inner);
      const expression = positive.group ? positive.text : '[' + positive.text + ']';
      return { text: `(?:(?!${expression})[\\s\\S])`, group: true };
    }

    return { text: '^' + convertClassBody(inner), group: false };
  }

  // Java 字符类交集/差集：[a-z&&[^aeiou]]、[a-z&&[d-f]]、[a-z&&d-f]。
  // 交集用正向先行断言，差集（[^...] 段）用负向先行断言。
  const parts = splitClassIntersections(body);

  if (parts.length > 1) {
    const base = classExpressionForBody(parts[0] ?? '');
    let prefix = '';

    for (let index = 1; index < parts.length; index += 1) {
      const part = parts[index] ?? '';
      const nested = part.startsWith('[') && part.endsWith(']') ? part.slice(1, -1) : null;

      if (nested !== null && nested.startsWith('^')) {
        const excluded = classExpressionForBody(nested.slice(1));
        prefix += `(?!(?:${excluded}))`;
      } else {
        const included = classExpressionForBody(nested !== null ? nested : part);
        prefix += `(?=(?:${included}))`;
      }
    }

    return { text: `(?:${prefix}${base})`, group: true };
  }

  // 补集并集：[\W国女] == (?:\W|[国女])，多个补集各自成为独立分支。
  const { complements, rest } = splitComplementBranches(body);

  if (complements.length > 0) {
    const branches = complements.slice();

    if (rest) {
      branches.push('[' + convertClassBody(rest) + ']');
    }

    return { text: '(?:' + branches.join('|') + ')', group: true };
  }

  return { text: convertClassBody(body), group: false };
}

/** 扫描字符类结束位置；未闭合返回 -1。支持 `[A&&[^B]]` 嵌套方括号 */
function scanClassEnd(src: string, start: number): number {
  let j = start + 1;
  let depth = 1;

  while (j < src.length && depth > 0) {
    const current = src[j];

    if (current === '\\') {
      j += 2;
      continue;
    }

    if (current === '[') {
      // Java nested class only appears after && (e.g. [A&&[^B]]).
      if (src[j - 1] === '&' && src[j - 2] === '&') {
        depth += 1;
      }

      j += 1;
      continue;
    }

    if (current === ']') {
      depth -= 1;
    }

    j += 1;
  }

  return depth === 0 ? j : -1;
}

/** 把 Java `\w` `\W` `\h` `\R` 以及字符类交集/差集替换为 ECMAScript 写法 */
function convertEscapes(src: string): string {
  let out = '';
  let i = 0;

  while (i < src.length) {
    const c = src[i];

    if (c === '\\') {
      const n = src[i + 1];

      if (n === undefined) {
        out += '\\\\';
        i += 1;
        continue;
      }

      if (n === 'w') {
        out += `[${JAVA_WORD_BODY}]`;
        i += 2;
        continue;
      }

      if (n === 'W') {
        out += `[^${JAVA_WORD_BODY}]`;
        i += 2;
        continue;
      }

      if (n === 'h') {
        out += `[${HORIZONTAL_WS_BODY}]`;
        i += 2;
        continue;
      }

      if (n === 'H') {
        out += `[^${HORIZONTAL_WS_BODY}]`;
        i += 2;
        continue;
      }

      if (n === 'R') {
        out += ANY_LINE_BREAK;
        i += 2;
        continue;
      }

      if (n === 'A') {
        out += ABSOLUTE_START;
        i += 2;
        continue;
      }

      if (n === 'z') {
        out += ABSOLUTE_END;
        i += 2;
        continue;
      }

      if (n === 'Z') {
        out += END_BEFORE_FINAL_LINE_BREAK;
        i += 2;
        continue;
      }

      if (n === 'G') {
        // Java 上一次匹配结束位置；ECMAScript 无对应概念，按不约束处理。
        i += 2;
        continue;
      }

      if (n === 'b') {
        out += WORD_BOUNDARY;
        i += 2;
        continue;
      }

      if (n === 'B') {
        out += NON_WORD_BOUNDARY;
        i += 2;
        continue;
      }

      if (KEEP_ESCAPE_LETTERS.has(n) || KEEP_OUTSIDE_LITERAL.has(n)) {
        out += '\\' + n;
        i += 2;
        continue;
      }

      // Java legacy identity escape：\! \% \– \~ \_ 等，直接输出该字符。
      out += n;
      i += 2;
      continue;
    }

    if (c === '[') {
      const end = scanClassEnd(src, i);

      if (end < 0) {
        out += c;
        i += 1;
        continue;
      }

      const inner = src.slice(i + 1, end - 1);
      const rewritten = rewriteClassBody(inner);
      out += rewritten.group ? rewritten.text : '[' + rewritten.text + ']';
      i = end;
      continue;
    }

    out += c;
    i += 1;
  }

  return out;
}

/**
 * 处理裸内联标志 `(?ims)` / `(?im-s)`。
 *
 * hoist 为 false（引擎支持修饰符组）时翻译成作用于剩余部分的 `(?spec:...)`；
 * hoist 为 true 时移除声明并把开关合并进全局 flags（旧引擎降级路径）。
 */
function convertInlineFlags(src: string, hoist: boolean): InlineFlagConversion {
  let i = 0;
  let changed = false;
  const added = new Set<string>();
  const removed = new Set<string>();

  function readGroupBody(stopAtClose: boolean): { text: string; closed: boolean } {
    let out = '';

    while (i < src.length) {
      const c = src[i];

      if (c === '\\') {
        out += c + (src[i + 1] ?? '');
        i += 2;
        continue;
      }

      if (c === '[') {
        const end = scanClassEnd(src, i);

        if (end < 0) {
          out += c;
          i += 1;
          continue;
        }

        out += src.slice(i, end);
        i = end;
        continue;
      }

      if (c === ')') {
        if (stopAtClose) {
          i += 1;
          return { text: out, closed: true };
        }

        out += c;
        i += 1;
        continue;
      }

      if (c === '(') {
        const flagMatch = /^\(\?([ims]*)(?:-([ims]+))?\)/.exec(src.slice(i));

        if (flagMatch && (flagMatch[1] || flagMatch[2])) {
          const on = flagMatch[1] ?? '';
          const off = flagMatch[2] ?? '';
          i += flagMatch[0].length;
          changed = true;

          if (hoist) {
            for (const flag of on) {
              added.add(flag);
              removed.delete(flag);
            }

            for (const flag of off) {
              removed.add(flag);
              added.delete(flag);
            }

            continue;
          }

          const spec = on + (off ? '-' + off : '');
          const rest = readGroupBody(stopAtClose);
          out += `(?${spec}:${rest.text})`;
          return { text: out, closed: rest.closed };
        }

        const groupMatch = /^\(\?(?:[:=!]|<[=!]|<[A-Za-z_$][A-Za-z0-9_$]*>)/.exec(src.slice(i));

        if (groupMatch) {
          out += groupMatch[0];
          i += groupMatch[0].length;
          const inner = readGroupBody(true);
          out += inner.text + ')';
          continue;
        }

        out += '(';
        i += 1;
        const inner = readGroupBody(true);
        out += inner.text + ')';
        continue;
      }

      out += c;
      i += 1;
    }

    return { text: out, closed: false };
  }

  const result = readGroupBody(false);

  return {
    source: changed ? result.text : src,
    added: Array.from(added).join(''),
    removed: Array.from(removed).join(''),
  };
}

/** 旧行为：仅把模式最开头的 `(?i)` / `(?m)` / `(?s)` 映射为 JS flags，其余原样编译 */
function compileLegacyRegex(pattern: string, flags: string): RegExp | null {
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

  try {
    return new RegExp(source, finalFlags);
  } catch {
    return null;
  }
}

/** 关闭某个 flag 时保留其余 flags 的顺序：'gim'.split('i').join('') === 'gm' */
function withoutFlag(flags: string, flag: string): string {
  return flags.split(flag).join('');
}

/**
 * 编译 Java 语义的正则。
 *
 * 返回值始终带 `u` 标志，保证 `\p{L}` 等 Unicode 属性转义生效。
 * 转换后的模式在当前引擎无法编译时回退到旧行为（仅处理开头内联标志）。
 *
 * @param pattern Java Pattern 源串
 * @param flags `g` / `i` / `m` / `s` 等 JS flags
 */
export function compileJavaRegex(pattern: string, flags = ''): RegExp {
  const rawPattern = String(pattern ?? '');
  const rawFlags = String(flags ?? '');
  const quoted = convertQuotedLiterals(rawPattern);
  const escaped = convertEscapes(quoted);
  const inline = convertInlineFlags(escaped, !supportsRegexModifierGroups());

  let finalFlags = rawFlags;

  for (const flag of inline.added) {
    if (!finalFlags.includes(flag)) {
      finalFlags += flag;
    }
  }

  for (const flag of inline.removed) {
    finalFlags = withoutFlag(finalFlags, flag);
  }

  finalFlags = Array.from(new Set(('u' + finalFlags).split(''))).join('');

  try {
    return new RegExp(inline.source, finalFlags);
  } catch (error) {
    const legacy = compileLegacyRegex(rawPattern, rawFlags);

    if (legacy) {
      return legacy;
    }

    throw error;
  }
}

/** 尝试按 Java 语义编译，失败返回 null（供净化规则、选择器伪类等容错路径使用） */
export function tryCompileJavaRegex(pattern: string, flags = ''): RegExp | null {
  try {
    return compileJavaRegex(pattern, flags);
  } catch {
    return null;
  }
}
