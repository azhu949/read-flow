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
 *   8. `\v` / `\V` / `\X` / `\e` / `\a`：Java 垂直空白、扩展字素簇、ESC、BEL。
 *   9. `\p{IsHan}` / `\p{javaXxx}` / POSIX 类名 / `\p{InXxx}`：映射到 JS Unicode 属性或 ASCII 集合。
 *  10. `\G`：模式开头时用 `y`（sticky）标志保留上一次匹配结束位置的约束。
 *  11. 原子组 `(?>...)` 与 possessive 量词 `a++`：降级为 `(?:...)` 与贪心量词（近似，会改变能否匹配，见下方已知限制）。
 *  12. `(?x)`（COMMENTS）：剥离空白与 `#` 行注释。
 *  13. 引擎能力探测：`\p{...}`、后行断言、`s` / `y` 标志由 REGEX_ENGINE_SUPPORT 在模块加载时探测一次，
 *      当前引擎不支持而翻译结果又用到时抛可读错误，不回退到会改变语义的旧编译。
 *
 * 本模块只做「Java Pattern -> 等价 ECMAScript」的翻译与编译，不改变调用方
 * 的匹配/替换语义。
 *
 * 已知限制（严格语义无法复刻时按「不报错且接近」优先）：
 *  - `\X` 用 `(?:\P{M}\p{M}*)` 近似，不覆盖 ZWJ emoji、区域指示符等扩展字素簇；
 *  - `\G` 出现在模式中间（非开头）时按无位置约束处理；
 *  - 旧引擎没有修饰符组时，内联 `i` 仍提升为全局，`s`/`m` 按作用域局部展开；
 *    全局 flags 已带 `s` 时 `(?-s)` 无法局部还原，全局已带 `m` 时 `(?-m)` 已按绝对锚点处理；
 *  - 原子组 / possessive 降级后会失去「不回退」约束，可匹配范围变为 Java 的超集，可能多匹配，
 *    匹配到的子串或分组内容也可能不同：例如 `(?>a|ab)c` 对 `abc`、`a++a` 对 `aaa` 在 Java 中
 *    都不匹配，降级后都会匹配；
 *  - `(?x)` 下字符类里的空白与 `#` 注释同样被剥离（与 Java 一致），不支持嵌套注释。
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

/** Java `\h` 的水平空白字符类内容（展开体后续会经过 stripClassComments，空白统一写十六进制转义）。 */
const HORIZONTAL_WS_BODY = '\\t\\x20\\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000';
/** Java `\R` 的任意换行序列。 */
const ANY_LINE_BREAK = '(?:\\r\\n|[\\n\\r\\u2028\\u2029\\u0085])';
/** Java `\A`：输入开头（不受 `m` 标志影响）。 */
const ABSOLUTE_START = '(?<![\\s\\S])';
/** Java `\z`：输入结尾（不受 `m` 标志影响）。 */
const ABSOLUTE_END = '(?![\\s\\S])';
/** Java `\Z`：输入结尾或最后一个行终止符之前。 */
const END_BEFORE_FINAL_LINE_BREAK = `(?=(?:${ANY_LINE_BREAK})?(?![\\s\\S]))`;
/** Java `\v` 的垂直空白：\n \x0B \f \r \x85 \u2028 \u2029（JS 的 `\v` 只有 U+000B）。 */
const VERTICAL_WS_BODY = '\\n\\x0b\\f\\r\\x85\\u2028\\u2029';
const VERTICAL_WS_CLASS = `[${VERTICAL_WS_BODY}]`;
const NON_VERTICAL_WS_CLASS = `[^${VERTICAL_WS_BODY}]`;
/** Java `\X` 扩展字素簇的近似：一个非标记字符加上其后连续的标记字符。JS 无扩展字素簇。 */
const GRAPHEME_CLUSTER = '(?:\\P{M}\\p{M}*)';
/** `(?m)` 开启时 `^` / `$` 在 JS 里的等价零宽断言（没有修饰符组可用的降级路径使用）。 */
const MULTILINE_START = '(?:(?<![\\s\\S])|(?<=[\\n\\r\\u2028\\u2029]))';
const MULTILINE_END = '(?:(?![\\s\\S])|(?=[\\n\\r\\u2028\\u2029]))';
/** `(?-s)` 作用域内的 `.`：Java 默认不匹配任何行终止符（JS 默认还会匹配 U+0085）。 */
const DOT_WITHOUT_DOTALL = '[^\\n\\r\\u0085\\u2028\\u2029]';
/** `\G` 位置约束的占位符，compileJavaRegex 里转成 y 标志后整体移除。 */
const G_ANCHOR_MARK = '\u0000G';
/** 永远不匹配的表达式：未知 Java 属性名等无法等价时的降级结果。 */
const NEVER_MATCH = '[^\\s\\S]';

interface JavaPropertyMapping {
  /** 正类：可放进字符类内部的写法 */
  pos: string;
  /** 反类：可放进字符类内部的写法；null 表示只能用补集表达式 `[^pos]` 表达 */
  neg: string | null;
}

/**
 * Java `Character` 类名到 ECMAScript Unicode 属性的映射；POSIX 类名按 Java 默认
 * （未开启 UNICODE_CHARACTER_CLASS）保持 US-ASCII 语义。
 * 两者 Java 专有，JS 不认识字面名字，必须在编译前换掉。
 * 只有 `\p{L}` 这类通用类别 / 脚本 / 二进制属性可以原样通过（见 resolveJavaProperty）。
 */
const JAVA_PROPERTY_ALIASES: Record<string, JavaPropertyMapping> = {
  javaLowerCase: { pos: '\\p{Lowercase}', neg: '\\P{Lowercase}' },
  javaUpperCase: { pos: '\\p{Uppercase}', neg: '\\P{Uppercase}' },
  javaTitleCase: { pos: '\\p{Lt}', neg: '\\P{Lt}' },
  javaDigit: { pos: '\\p{Nd}', neg: '\\P{Nd}' },
  javaLetter: { pos: '\\p{L}', neg: '\\P{L}' },
  javaLetterOrDigit: { pos: '\\p{L}\\p{Nd}', neg: null },
  javaAlphabetic: { pos: '\\p{Alphabetic}', neg: '\\P{Alphabetic}' },
  javaIdeographic: { pos: '\\p{Ideographic}', neg: '\\P{Ideographic}' },
  javaMirrored: { pos: '\\p{Bidi_Mirrored}', neg: '\\P{Bidi_Mirrored}' },
  javaSpaceChar: { pos: '\\p{Z}', neg: '\\P{Z}' },
  // Java isWhitespace：ASCII 控制空白 + Z 类里除 NBSP/窄 NBSP/全角空格以外的字符
  javaWhitespace: {
    pos: '\\t\\n\\x0b\\f\\r\\x1c-\\x1f\\x20\\u1680\\u2000-\\u2006\\u2008-\\u200a\\u2028\\u2029\\u205f',
    neg: null,
  },
  javaISOControl: { pos: '\\x00-\\x1f\\x7f-\\x9f', neg: null },
  javaUnicodeIdentifierStart: { pos: '\\p{L}\\p{Nl}', neg: null },
  javaUnicodeIdentifierPart: { pos: '\\p{L}\\p{M}\\p{Nd}\\p{Pc}', neg: null },
  javaIdentifierStart: { pos: '\\p{L}\\p{Nl}\\p{Sc}\\p{Pc}$_', neg: null },
  javaIdentifierPart: { pos: '\\p{L}\\p{M}\\p{Nd}\\p{Pc}\\p{Cf}\\p{Sc}$_', neg: null },
  Lower: { pos: 'a-z', neg: null },
  Upper: { pos: 'A-Z', neg: null },
  ASCII: { pos: '\\x00-\\x7f', neg: '\\u0080-\\u{10ffff}' },
  Alpha: { pos: 'A-Za-z', neg: null },
  Digit: { pos: '0-9', neg: null },
  Alnum: { pos: '0-9A-Za-z', neg: null },
  Punct: { pos: '\\x21-\\x2f\\x3a-\\x40\\x5b-\\x60\\x7b-\\x7e', neg: null },
  Graph: { pos: '\\x21-\\x7e', neg: null },
  Print: { pos: '\\x20-\\x7e', neg: null },
  Blank: { pos: '\\x20\\t', neg: null },
  Cntrl: { pos: '\\x00-\\x1f\\x7f', neg: null },
  Space: { pos: '\\x20\\t\\n\\x0b\\f\\r', neg: null },
  XDigit: { pos: '0-9a-fA-F', neg: null },
};

/** Java `\p{InXxx}` 块名的近似实现：JS 没有块属性，只收常见块，键名去掉连字符 */
const JAVA_BLOCK_BODIES: Record<string, string> = {
  BasicLatin: '\\x00-\\x7f',
  Latin1Supplement: '\\x80-\\xff',
  LatinExtendedA: '\\u0100-\\u017f',
  LatinExtendedB: '\\u0180-\\u024f',
  IPAExtensions: '\\u0250-\\u02af',
  GreekandCoptic: '\\u0370-\\u03ff',
  Cyrillic: '\\u0400-\\u04ff',
  Armenian: '\\u0530-\\u058f',
  Hebrew: '\\u0590-\\u05ff',
  Arabic: '\\u0600-\\u06ff',
  Devanagari: '\\u0900-\\u097f',
  Thai: '\\u0e00-\\u0e7f',
  Lao: '\\u0e80-\\u0eff',
  Tibetan: '\\u0f00-\\u0fff',
  Myanmar: '\\u1000-\\u109f',
  Georgian: '\\u10a0-\\u10ff',
  HangulJamo: '\\u1100-\\u11ff',
  Ethiopic: '\\u1200-\\u137f',
  Cherokee: '\\u13a0-\\u13ff',
  Runic: '\\u16a0-\\u16ff',
  Khmer: '\\u1780-\\u17ff',
  Mongolian: '\\u1800-\\u18af',
  GeneralPunctuation: '\\u2000-\\u206f',
  CurrencySymbols: '\\u20a0-\\u20cf',
  Arrows: '\\u2190-\\u21ff',
  MathematicalOperators: '\\u2200-\\u22ff',
  BoxDrawing: '\\u2500-\\u257f',
  GeometricShapes: '\\u25a0-\\u25ff',
  MiscellaneousSymbols: '\\u2600-\\u26ff',
  Dingbats: '\\u2700-\\u27bf',
  CJKSymbolsandPunctuation: '\\u3000-\\u303f',
  Hiragana: '\\u3040-\\u309f',
  Katakana: '\\u30a0-\\u30ff',
  Bopomofo: '\\u3100-\\u312f',
  HangulCompatibilityJamo: '\\u3130-\\u318f',
  Kanbun: '\\u3190-\\u319f',
  CJKUnifiedIdeographsExtensionA: '\\u3400-\\u4dbf',
  CJKUnifiedIdeographs: '\\u4e00-\\u9fff',
  YiSyllables: '\\ua000-\\ua48f',
  HangulSyllables: '\\uac00-\\ud7af',
  CJKCompatibilityIdeographs: '\\uf900-\\ufaff',
  HalfwidthandFullwidthForms: '\\uff00-\\uffef',
  Specials: '\\ufff0-\\uffff',
};

const propertyMappingCache = new Map<string, JavaPropertyMapping | null>();
const jsPropertyValidityCache = new Map<string, boolean>();

/** 探测当前引擎是否支持某个 JS Unicode 属性名（`\p{name}`），结果缓存 */
function isJsUnicodeProperty(name: string): boolean {
  const cached = jsPropertyValidityCache.get(name);

  if (cached !== undefined) {
    return cached;
  }

  let valid = false;

  try {
    new RegExp(`\\p{${name}}`, 'u');
    valid = true;
  } catch {
    valid = false;
  }

  jsPropertyValidityCache.set(name, valid);
  return valid;
}

function resolveJavaProperty(name: string): JavaPropertyMapping | null {
  const alias = Object.prototype.hasOwnProperty.call(JAVA_PROPERTY_ALIASES, name)
    ? (JAVA_PROPERTY_ALIASES[name] ?? null)
    : null;

  if (alias) {
    return alias;
  }

  // \p{IsHan} / \p{IsLatin} / \p{IsAlphabetic}：先按脚本名试，再按二进制属性试
  if (name.startsWith('Is')) {
    const rest = name.slice(2);

    if (rest) {
      if (isJsUnicodeProperty(`Script=${rest}`)) {
        return { pos: `\\p{Script=${rest}}`, neg: `\\P{Script=${rest}}` };
      }

      if (isJsUnicodeProperty(rest)) {
        return { pos: `\\p{${rest}}`, neg: `\\P{${rest}}` };
      }
    }

    return null;
  }

  // \p{InCJKUnifiedIdeographs} 这类块名
  if (name.startsWith('In')) {
    const blockKey = name.slice(2).replace(/-/g, '');
    const body = Object.prototype.hasOwnProperty.call(JAVA_BLOCK_BODIES, blockKey)
      ? (JAVA_BLOCK_BODIES[blockKey] ?? null)
      : null;

    return body ? { pos: body, neg: null } : null;
  }

  // 通用类别（L / Lu / Nd ...）、脚本名（Greek）、二进制属性（Alphabetic）直接交给 JS
  if (isJsUnicodeProperty(name)) {
    return { pos: `\\p{${name}}`, neg: `\\P{${name}}` };
  }

  return null;
}

/** 查 Java 属性名映射；未知属性返回 null（由调用方按「不报错且接近」降级） */
function lookupJavaProperty(rawName: string): JavaPropertyMapping | null {
  const name = rawName.trim();

  if (!name) {
    return null;
  }

  const cached = propertyMappingCache.get(name);

  if (cached !== undefined) {
    return cached;
  }

  const mapping = resolveJavaProperty(name);

  // 引擎不支持 \p{...} 时属性名探测必然全部失败，不能按未知属性静默退化成永不匹配；
  // 块名（\p{InXxx}）与 POSIX 类名已换成字符范围，不依赖 \p{...}，不在此列
  if (mapping === null && !REGEX_ENGINE_SUPPORT.unicodeProperty && !name.startsWith('In')) {
    throw new Error(
      `当前正则引擎不支持 Unicode 属性转义（\\p{...}），无法翻译 Java 正则属性：\\p{${name}}`,
    );
  }

  propertyMappingCache.set(name, mapping);
  return mapping;
}

/** `\p` / `\P` 属性转义：花括号写法 `\p{Name}` 或 Java 单字母写法 `\pL` */
interface JavaPropertyToken {
  /** 是否为反类 `\P` */
  negated: boolean;
  /** 属性名（花括号内容或单字母） */
  name: string;
  /** 转义在源串中的结束位置（不含结束字符） */
  end: number;
}

/**
 * 读取 `\p` / `\P` 属性转义：支持 `\p{Name}` 与 Java 单字母属性 `\pL`（仅取一个字符，
 * 合法集合由 lookupJavaProperty 判定）。不是属性转义或花括号未闭合时返回 null。
 */
function readJavaPropertyToken(src: string, index: number): JavaPropertyToken | null {
  if (src[index] !== '\\') {
    return null;
  }

  const prefix = src[index + 1];

  if (prefix !== 'p' && prefix !== 'P') {
    return null;
  }

  if (src[index + 2] === '{') {
    const property = /^\\[pP]\{([^{}]*)\}/.exec(src.slice(index));

    if (!property) {
      return null;
    }

    return {
      negated: prefix === 'P',
      name: property[1] ?? '',
      end: index + property[0].length,
    };
  }

  const single = src[index + 2];

  if (single === undefined) {
    return null;
  }

  return { negated: prefix === 'P', name: single, end: index + 3 };
}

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

/** 探测用：当前引擎能否用给定 flags 编译该模式 */
function regexCompiles(source: string, flags: string): boolean {
  try {
    new RegExp(source, flags);
    return true;
  } catch {
    return false;
  }
}

/**
 * 运行引擎的正则能力，模块加载时探测一次并缓存。
 * 翻译结果依赖这些语法；引擎缺失时由 compileJavaRegex / lookupJavaProperty 抛可读错误，
 * 不再静默回退到会改变语义的旧编译。
 */
const REGEX_ENGINE_SUPPORT = {
  /** `u` 标志下的 `\p{...}` / `\P{...}` Unicode 属性转义 */
  unicodeProperty: regexCompiles('\\p{L}', 'u'),
  /** 后行断言 `(?<=...)` / `(?<!...)` */
  lookbehind: regexCompiles('(?<=a)(?<!b)', ''),
  /** dotAll 标志 `s` */
  dotAll: regexCompiles('.', 's'),
  /** sticky 标志 `y` */
  sticky: regexCompiles('', 'y'),
};

/**
 * 把单个字符转成 u 模式安全的转义：<= 0xff 用 \xNN，其余 BMP 用 \uNNNN，补充平面用 \u{...}。
 */
function escapeRegexChar(char: string): string {
  const code = char.codePointAt(0) ?? 0;

  if (code <= 0xff) {
    return '\\x' + code.toString(16).padStart(2, '0');
  }

  if (code <= 0xffff) {
    return '\\u' + code.toString(16).padStart(4, '0');
  }

  return `\\u{${code.toString(16)}}`;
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
      // 空白与 `#` 在 (?x)（COMMENTS）模式下会被忽略 / 当成行注释，转成十六进制转义；
      // 非 COMMENTS 模式下仍匹配原字符。`#` 在 u 模式不能用反斜杠转义，统一走 \xNN / \uNNNN。
      out += body.replace(/[.*+?^${}()|[\]\\/#\s]/g, (ch) => {
        if (ch === '#' || /\s/.test(ch)) {
          const code = ch.charCodeAt(0);
          return code <= 0xff
            ? '\\x' + code.toString(16).padStart(2, '0')
            : '\\u' + code.toString(16).padStart(4, '0');
        }

        return '\\' + ch;
      });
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

    if (n === 'v') {
      out += VERTICAL_WS_BODY;
      i += 2;
      continue;
    }

    if (n === 'e') {
      out += '\\x1b';
      i += 2;
      continue;
    }

    if (n === 'a') {
      out += '\\x07';
      i += 2;
      continue;
    }

    if (n === 'X') {
      // 字符类里无法表达多字符的扩展字素簇，按不匹配处理（\X 几乎只在类外使用）
      i += 2;
      continue;
    }

    if (n === 'p' || n === 'P') {
      const token = readJavaPropertyToken(body, i);

      if (token) {
        const mapped = lookupJavaProperty(token.name);
        i = token.end;

        if (!mapped) {
          // 未知属性：正类 \p 是空集（不贡献字符），反类 \P 是全集（匹配任意字符）
          if (token.negated) {
            out += '\\s\\S';
          }

          continue;
        }

        if (!token.negated) {
          out += mapped.pos;
          continue;
        }

        // 反类没有直接写法时由 splitComplementBranches 提前改写成补集分支，这里兜底丢弃
        out += mapped.neg ?? '';
        continue;
      }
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

    // 空白与 `#` 在 (?x)（COMMENTS）作用域会被后面的 stripClassComments 当作可忽略字符或注释剥掉，
    // 先转成码点转义，否则 `[\ ]` 会退化成空字符类、`[\#a]` 会把 `#` 起的内容整段吃掉。
    if (/[\s#]/.test(n)) {
      out += escapeRegexChar(n);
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

/** 收集字符类内容中全部 \W / \D / \S / \H / \V 补集与无直接反类写法的 \P{...}；跳过转义序列 */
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
        index += 2;
        continue;
      }

      if (next === 'D') {
        complements.push('[^0-9]');
        index += 2;
        continue;
      }

      if (next === 'S') {
        complements.push('[^\\t\\n\\x0B\\f\\r\\x20]');
        index += 2;
        continue;
      }

      if (next === 'H') {
        complements.push(`[^${HORIZONTAL_WS_BODY}]`);
        index += 2;
        continue;
      }

      if (next === 'V') {
        complements.push(NON_VERTICAL_WS_CLASS);
        index += 2;
        continue;
      }

      if (next === 'p' || next === 'P') {
        const token = readJavaPropertyToken(body, index);

        if (token) {
          const mapped = lookupJavaProperty(token.name);

          if (mapped) {
            if (token.negated && mapped.neg === null) {
              complements.push(`[^${mapped.pos}]`);
            } else {
              rest += token.negated ? (mapped.neg ?? '') : mapped.pos;
            }
          } else if (token.negated) {
            // 未知属性的反类等价于全集
            complements.push('[\\s\\S]');
          }

          index = token.end;
          continue;
        }
      }

      if (next !== undefined) {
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

/** 字符类内容里是否含需要改写成补集分支的记号（\W \D \S \H \V，或没有反类写法的 \P{...}） */
function hasComplementToken(body: string): boolean {
  if (/\\[WDSVH]/.test(body)) {
    return true;
  }

  let index = 0;

  while (index < body.length) {
    if (body[index] === '\\') {
      const token = readJavaPropertyToken(body, index);

      if (token) {
        const mapped = lookupJavaProperty(token.name);

        if (token.negated && (!mapped || mapped.neg === null)) {
          return true;
        }

        index = token.end;
        continue;
      }

      index += 2;
      continue;
    }

    index += 1;
  }

  return false;
}

/** 处理字符类内部内容（不含外层方括号）。group 为 true 时 text 已是可独立使用的分组表达式 */
function rewriteClassBody(body: string): ClassRewrite {
  // 负向类 [^...]：简单情况保持字符类写法；含交集或 \W / \D / \S 补集并集时
  // 用负向先行断言表达（[^\W国女] == (?:(?!(?:[^\w]|[国女]))[\s\S])）。
  if (body.startsWith('^')) {
    const inner = body.slice(1);

    if (splitClassIntersections(inner).length > 1 || hasComplementToken(inner)) {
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
        // Java 上一次匹配的结束位置；占位后在 compileJavaRegex 里转成 y（sticky）标志
        out += G_ANCHOR_MARK;
        i += 2;
        continue;
      }

      if (n === 'v') {
        out += VERTICAL_WS_CLASS;
        i += 2;
        continue;
      }

      if (n === 'V') {
        out += NON_VERTICAL_WS_CLASS;
        i += 2;
        continue;
      }

      if (n === 'X') {
        out += GRAPHEME_CLUSTER;
        i += 2;
        continue;
      }

      if (n === 'e') {
        out += '\\x1b';
        i += 2;
        continue;
      }

      if (n === 'a') {
        out += '\\x07';
        i += 2;
        continue;
      }

      if (n === 'p' || n === 'P') {
        const token = readJavaPropertyToken(src, i);

        if (token) {
          const mapped = lookupJavaProperty(token.name);
          i = token.end;

          // 未知属性名：不留给回退路径变成字面 p，按不匹配近似
          if (!mapped) {
            out += token.negated ? '[\\s\\S]' : NEVER_MATCH;
            continue;
          }

          if (!token.negated) {
            out += `[${mapped.pos}]`;
            continue;
          }

          out += mapped.neg !== null ? `[${mapped.neg}]` : `[^${mapped.pos}]`;
          continue;
        }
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

      // 数字反向引用 \1~\9 在 Java 与 ECMAScript 中语义一致，保留反斜杠。
      // 不能进入下面的 identity escape（会被译成字面数字）；也不并入 KEEP_ESCAPE_LETTERS，
      // 因为该集合同时作用于字符类内，而 `u` 模式下字符类里的 \1 不合法。
      if (n >= '1' && n <= '9') {
        out += '\\' + n;
        i += 2;
        continue;
      }

      if (KEEP_ESCAPE_LETTERS.has(n) || KEEP_OUTSIDE_LITERAL.has(n)) {
        out += '\\' + n;
        i += 2;
        continue;
      }

      // Java legacy identity escape：\! \% \– \~ \_ 等，直接输出该字符。
      // 空白与 `#` 改写成十六进制，避免被后面的 (?x) 模式当成可忽略字符或注释开头。
      if (/[\s#]/.test(n)) {
        out += escapeRegexChar(n);
      } else {
        out += n;
      }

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

/** Java COMMENTS 模式（`(?x)`）下被忽略的空白字符（与 Java Pattern 的 ASCII.isSpace 一致） */
function isJavaPatternSpace(char: string): boolean {
  return (
    char === ' ' ||
    char === '\t' ||
    char === '\n' ||
    char === '\r' ||
    char === '\x0b' ||
    char === '\x0c'
  );
}

/** 跳过 `(?x)` 模式下 `#` 开头的行注释，返回下一行起点 */
function skipPatternLineComment(src: string, start: number): number {
  let j = start + 1;

  while (j < src.length && src[j] !== '\n' && src[j] !== '\r') {
    j += 1;
  }

  return j;
}

/** `(?x)` 作用域里的字符类：空白与 `#` 注释同样被 Java 剥掉，转义内容原样保留 */
function stripClassComments(raw: string): string {
  let out = '[';
  let j = 1;
  const end = Math.max(raw.length - 1, 1);

  while (j < end) {
    const c = raw[j] ?? '';

    if (c === '\\') {
      out += c + (raw[j + 1] ?? '');
      j += 2;
      continue;
    }

    if (isJavaPatternSpace(c)) {
      j += 1;
      continue;
    }

    if (c === '#') {
      j = skipPatternLineComment(raw, j);
      continue;
    }

    out += c;
    j += 1;
  }

  return out + ']';
}

/**
 * hoist 降级路径（引擎没有 ES2025 修饰符组）下，把 `(?s)` / `(?m)` 的作用域
 * 展开成等价写法：`s` 把 `.` 换成 `[\s\S]`，`m` 把 `^` / `$` 换成零宽断言。
 * `i` 无法在模式内局部表达，仍由调用方提升为全局 flags（限制见模块头注释）。
 */
function applyLocalFlags(text: string, on: string, off: string): string {
  const dotAll = on.includes('s');
  const noDotAll = off.includes('s');
  const multiline = on.includes('m');
  const noMultiline = off.includes('m');

  if (!dotAll && !noDotAll && !multiline && !noMultiline) {
    return text;
  }

  let out = '';
  let j = 0;

  while (j < text.length) {
    const c = text[j] ?? '';

    if (c === '\\') {
      out += c + (text[j + 1] ?? '');
      j += 2;
      continue;
    }

    if (c === '[') {
      const end = scanClassEnd(text, j);

      if (end >= 0) {
        out += text.slice(j, end);
        j = end;
        continue;
      }

      out += c;
      j += 1;
      continue;
    }

    if (c === '.') {
      out += dotAll ? '[\\s\\S]' : noDotAll ? DOT_WITHOUT_DOTALL : c;
      j += 1;
      continue;
    }

    if (c === '^') {
      out += multiline ? MULTILINE_START : noMultiline ? ABSOLUTE_START : c;
      j += 1;
      continue;
    }

    if (c === '$') {
      out += multiline ? MULTILINE_END : noMultiline ? ABSOLUTE_END : c;
      j += 1;
      continue;
    }

    out += c;
    j += 1;
  }

  return `(?:${out})`;
}

/**
 * 处理裸内联标志 `(?imsx)` / `(?im-s)`。
 *
 * - `x`（COMMENTS 模式）：Java 的 `(?x)` 会忽略空白与 `#` 行注释，这里在读取作用域时直接剥掉；
 * - hoist 为 false（引擎支持修饰符组）时翻译成作用于剩余部分的 `(?spec:...)`；
 * - hoist 为 true 时：`s` / `m` 在作用域内按等价写法展开（见 applyLocalFlags），
 *   只有 `i` 因无法局部表达而合并进全局 flags（旧引擎降级路径，限制见模块头注释）。
 */
function convertInlineFlags(src: string, hoist: boolean): InlineFlagConversion {
  let i = 0;
  let changed = false;
  const added = new Set<string>();
  const removed = new Set<string>();

  function readGroupBody(
    stopAtClose: boolean,
    commentsMode: boolean,
  ): { text: string; closed: boolean } {
    let out = '';

    while (i < src.length) {
      const c = src[i] ?? '';

      if (commentsMode) {
        if (isJavaPatternSpace(c)) {
          i += 1;
          continue;
        }

        if (c === '#') {
          i = skipPatternLineComment(src, i);
          continue;
        }
      }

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

        const raw = src.slice(i, end);
        out += commentsMode ? stripClassComments(raw) : raw;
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
        const flagMatch = /^\(\?([imsx]*)(?:-([imsx]+))?\)/.exec(src.slice(i));

        if (flagMatch && (flagMatch[1] || flagMatch[2])) {
          const on = flagMatch[1] ?? '';
          const off = flagMatch[2] ?? '';
          i += flagMatch[0].length;
          changed = true;

          let nextComments = commentsMode;

          if (on.includes('x')) {
            nextComments = true;
          }

          if (off.includes('x')) {
            nextComments = false;
          }

          const flagsOn = on.replace(/x/g, '');
          const flagsOff = off.replace(/x/g, '');
          const rest = readGroupBody(stopAtClose, nextComments);

          if (hoist) {
            if (flagsOn.includes('i')) {
              added.add('i');
              removed.delete('i');
            }

            if (flagsOff.includes('i')) {
              removed.add('i');
              added.delete('i');
            }

            out += applyLocalFlags(
              rest.text,
              flagsOn.replace(/i/g, ''),
              flagsOff.replace(/i/g, ''),
            );
            return { text: out, closed: rest.closed };
          }

          const spec = flagsOn + (flagsOff ? '-' + flagsOff : '');
          out += spec ? `(?${spec}:${rest.text})` : `(?:${rest.text})`;
          return { text: out, closed: rest.closed };
        }

        const groupMatch = /^\(\?(?:[:=!]|<[=!]|<[A-Za-z_$][A-Za-z0-9_$]*>)/.exec(src.slice(i));

        if (groupMatch) {
          out += groupMatch[0];
          i += groupMatch[0].length;
          const inner = readGroupBody(true, commentsMode);
          out += inner.text + ')';
          continue;
        }

        out += '(';
        i += 1;
        const inner = readGroupBody(true, commentsMode);
        out += inner.text + ')';
        continue;
      }

      out += c;
      i += 1;
    }

    return { text: out, closed: false };
  }

  const result = readGroupBody(false, false);

  return {
    source: changed ? result.text : src,
    added: Array.from(added).join(''),
    removed: Array.from(removed).join(''),
  };
}

/**
 * 原子组与 possessive 量词的降级：
 * - 原子组 `(?>...)` -> `(?:...)`；
 *   - possessive 量词 `a++` / `a*+` / `a?+` / `a{1,2}+` -> 对应贪心量词。
 *
 * 降级只去掉了「不回退」约束，并非等价改写：能匹配的文本不会比 Java 少，但可能比 Java 多。
 * Java 因禁止回溯而匹配失败的文本，降级后会匹配成功，例如 `(?>a|ab)c` 对 `abc`、`a++a` 对 `aaa`
 * 在 Java 中都不匹配，降级后都匹配；匹配到的子串与分组内容也可能不同。
 * 按模块头「不报错且接近」的原则保留降级而不抛错；懒惰量词 `a+?` 保持原样。
 */
function convertPossessiveAndAtomic(src: string): string {
  if (!src.includes('(?') && !src.includes('+')) {
    return src;
  }

  let out = '';
  let i = 0;

  while (i < src.length) {
    const c = src[i] ?? '';

    if (c === '\\') {
      out += c + (src[i + 1] ?? '');
      i += 2;
      continue;
    }

    if (c === '[') {
      const end = scanClassEnd(src, i);

      if (end >= 0) {
        out += src.slice(i, end);
        i = end;
        continue;
      }

      out += c;
      i += 1;
      continue;
    }

    if (c === '(' && src.startsWith('(?>', i)) {
      out += '(?:';
      i += 3;
      continue;
    }

    if (c === '+' || c === '*' || c === '?') {
      out += c;
      i += 1;

      if (src[i] === '+') {
        // possessive 量词：去掉第二个 +
        i += 1;
      } else if (src[i] === '?') {
        // 懒惰量词保留
        out += '?';
        i += 1;
      }

      continue;
    }

    if (c === '{') {
      const bound = /^\{\d+(?:,\d*)?\}\+?/.exec(src.slice(i));

      if (bound) {
        out += bound[0].endsWith('+') ? bound[0].slice(0, -1) : bound[0];
        i += bound[0].length;
        continue;
      }
    }

    out += c;
    i += 1;
  }

  return out;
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
 * 翻译结果用到了当前引擎不支持的语法时返回该语法的名称，否则返回 null。
 * 块名（\p{InXxx}）与 POSIX 类名已换成字符范围，不依赖 `\p{...}`，不会误报。
 */
function findUnsupportedRegexFeature(source: string, flags: string): string | null {
  if (!REGEX_ENGINE_SUPPORT.unicodeProperty && /\\[pP]\{/.test(source)) {
    return '「Unicode 属性转义」（\\p{...} / \\P{...}）';
  }

  if (!REGEX_ENGINE_SUPPORT.lookbehind && /\(\?<[=!]/.test(source)) {
    return '「后行断言」（(?<=...) / (?<!...)）';
  }

  if (!REGEX_ENGINE_SUPPORT.dotAll && flags.includes('s')) {
    return '「s」标志（dotAll）';
  }

  if (!REGEX_ENGINE_SUPPORT.sticky && flags.includes('y')) {
    return '「y」标志（sticky）';
  }

  return null;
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
  const simplified = convertPossessiveAndAtomic(escaped);
  const inline = convertInlineFlags(simplified, !supportsRegexModifierGroups());

  let source = inline.source;
  let sticky = false;

  if (source.includes(G_ANCHOR_MARK)) {
    // `\G` 出现在模式开头：用 y（sticky）标志保留「上一次匹配结束位置」的约束；
    // 出现在中间（如 `a\Gb`）时无法静态表达，按无位置约束近似。
    if (source.startsWith(G_ANCHOR_MARK) || /^(?:\(\?[imsx-]+\))*\\G/.test(rawPattern)) {
      sticky = true;
    }

    source = source.split(G_ANCHOR_MARK).join('');
  }

  let finalFlags = rawFlags;

  for (const flag of inline.added) {
    if (!finalFlags.includes(flag)) {
      finalFlags += flag;
    }
  }

  for (const flag of inline.removed) {
    finalFlags = withoutFlag(finalFlags, flag);
  }

  if (sticky) {
    finalFlags += 'y';
  }

  finalFlags = Array.from(new Set(('u' + finalFlags).split(''))).join('');

  try {
    return new RegExp(source, finalFlags);
  } catch (error) {
    const unsupported = findUnsupportedRegexFeature(source, finalFlags);

    if (unsupported) {
      throw new Error(`当前正则引擎不支持${unsupported}，无法翻译 Java 正则模式：${rawPattern}`);
    }

    // 旧行为回退会悄悄改变语义（`\p{IsHan}` 退化成字面 p、`(?x)` 当成普通组），
    // 含这些 Java 专有结构的模式无法编译时给可读错误，而不是静默不匹配。
    if (/\\[pP]\{|\\G|\(\?[a-z]*x/i.test(rawPattern)) {
      throw new Error(`Java 正则兼容层无法编译模式：${rawPattern}`);
    }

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
