/**
 * 书源规则编辑器的轻量词法着色。
 *
 * 不依赖完整语法解析器，只把规则里最常见的结构拆成带颜色的片段：
 * - 规则模式：@js: / <js> 脚本、{{ }} 模板、## 净化规则、引号字符串
 * - URL 模式：协议头、模板变量、,{...} 请求选项里的 JSON
 * - JSON 模式：请求头 JSON 的键、字符串、数字与布尔值
 * 任何输入都不会抛异常；未闭合的模板会标成 error 让输入框变红。
 */

export type RuleSyntaxMode = 'json' | 'url' | 'rule';

export type RuleTokenKind =
  'plain' | 'keyword' | 'template' | 'string' | 'number' | 'comment' | 'property' | 'error';

export interface RuleToken {
  text: string;
  kind: RuleTokenKind;
}

interface TokenSink {
  push: (text: string, kind: RuleTokenKind) => void;
}

function createSink(): { sink: TokenSink; tokens: RuleToken[] } {
  const tokens: RuleToken[] = [];
  const sink: TokenSink = {
    push(text, kind) {
      if (!text) {
        return;
      }

      const last = tokens[tokens.length - 1];

      if (last && last.kind === kind) {
        last.text += text;
        return;
      }

      tokens.push({ text, kind });
    },
  };

  return { sink, tokens };
}

const JS_KEYWORDS = new Set([
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'default',
  'delete',
  'do',
  'else',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'new',
  'null',
  'return',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'typeof',
  'case',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'else',
  'do',
  'yield',
  'await',
]);

const REGEX_PRECEDING_CHARS = '=(:,![&|?{};+-*%<>~^';

/** 扫描引号字符串，返回结束位置（不包含结束位置本身） */
function scanQuotedEnd(source: string, start: number, end: number): number {
  const quote = source[start] ?? '';
  let i = start + 1;

  while (i < end) {
    const ch = source[i] ?? '';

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

  return end;
}

function isRegexStart(source: string, index: number, start: number): boolean {
  let i = index - 1;

  while (i >= start && /\s/.test(source[i] ?? '')) {
    i -= 1;
  }

  if (i < start) {
    return true;
  }

  const prev = source[i] ?? '';

  // 后缀自增/自减后的斜杠是除法，不是正则字面量
  if (prev === '+' || prev === '-') {
    const beforePrev = i - 1 >= start ? (source[i - 1] ?? '') : '';

    if (beforePrev === prev) {
      return false;
    }
  }

  if (REGEX_PRECEDING_CHARS.includes(prev)) {
    return true;
  }

  if (!/[A-Za-z0-9_$]/.test(prev)) {
    return false;
  }

  let wordStart = i;

  while (wordStart >= start && /[A-Za-z0-9_$]/.test(source[wordStart] ?? '')) {
    wordStart -= 1;
  }

  return REGEX_PRECEDING_KEYWORDS.has(source.slice(wordStart + 1, i + 1));
}

function findRegexEnd(
  source: string,
  start: number,
  end: number,
): { end: number; closed: boolean } {
  let i = start + 1;
  let inClass = false;

  while (i < end) {
    const ch = source[i] ?? '';

    if (ch === '\\') {
      i += 2;
      continue;
    }

    if (ch === '\n' || ch === '\r') {
      return { end: i, closed: false };
    }

    if (ch === '[') {
      inClass = true;
    } else if (ch === ']') {
      inClass = false;
    } else if (ch === '/' && !inClass) {
      let j = i + 1;

      while (j < end && /[a-z]/i.test(source[j] ?? '')) {
        j += 1;
      }

      return { end: j, closed: true };
    }

    i += 1;
  }

  return { end, closed: false };
}

function scanJavaScript(source: string, start: number, end: number, sink: TokenSink): void {
  let i = start;

  while (i < end) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';

    if (ch === '/' && next === '/') {
      const newline = source.indexOf('\n', i + 2);
      const j = newline < 0 || newline > end ? end : newline;
      sink.push(source.slice(i, j), 'comment');
      i = j;
      continue;
    }

    if (ch === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2);
      const j = close < 0 || close + 2 > end ? end : close + 2;
      sink.push(source.slice(i, j), 'comment');
      i = j;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      const j = scanQuotedEnd(source, i, end);
      sink.push(source.slice(i, j), 'string');
      i = j;
      continue;
    }

    if (ch === '/' && isRegexStart(source, i, start)) {
      const result = findRegexEnd(source, i, end);
      sink.push(source.slice(i, result.end), 'string');
      i = Math.max(result.end, i + 1);
      continue;
    }

    if (/[0-9]/.test(ch)) {
      const prev = i > start ? (source[i - 1] ?? '') : '';

      if (!/[A-Za-z0-9_$]/.test(prev)) {
        let j = i + 1;

        while (j < end && /[0-9A-Za-z._]/.test(source[j] ?? '')) {
          j += 1;
        }

        sink.push(source.slice(i, j), 'number');
        i = j;
        continue;
      }
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;

      while (j < end && /[A-Za-z0-9_$]/.test(source[j] ?? '')) {
        j += 1;
      }

      const word = source.slice(i, j);
      sink.push(word, JS_KEYWORDS.has(word) ? 'keyword' : 'plain');
      i = j;
      continue;
    }

    sink.push(ch, 'plain');
    i += 1;
  }
}

function scanRuleText(source: string, start: number, end: number, sink: TokenSink): void {
  let i = start;

  while (i < end) {
    if (source.startsWith('@js:', i)) {
      sink.push('@js:', 'keyword');
      scanJavaScript(source, i + 4, end, sink);
      return;
    }

    if (source.startsWith('<js>', i)) {
      sink.push('<js>', 'keyword');
      const close = source.indexOf('</js>', i + 4);

      if (close < 0 || close + 5 > end) {
        scanJavaScript(source, i + 4, end, sink);
        return;
      }

      scanJavaScript(source, i + 4, close, sink);
      sink.push('</js>', 'keyword');
      i = close + 5;
      continue;
    }

    if (source.startsWith('{{', i)) {
      const close = source.indexOf('}}', i + 2);

      if (close < 0 || close + 2 > end) {
        sink.push(source.slice(i, end), 'error');
        return;
      }

      sink.push(source.slice(i, close + 2), 'template');
      i = close + 2;
      continue;
    }

    if (source.startsWith('##', i)) {
      sink.push('##', 'keyword');
      const close = source.indexOf('##', i + 2);

      if (close < 0 || close + 2 > end) {
        sink.push(source.slice(i + 2, end), 'string');
        return;
      }

      sink.push(source.slice(i + 2, close), 'string');
      sink.push('##', 'keyword');
      i = close + 2;
      continue;
    }

    if (source[i] === '@') {
      const match = /^@[A-Za-z]+:/.exec(source.slice(i, end));

      if (match) {
        sink.push(match[0], 'keyword');
        i += match[0].length;
        continue;
      }
    }

    const ch = source[i] ?? '';

    if (ch === '"' || ch === "'") {
      const j = scanQuotedEnd(source, i, end);
      sink.push(source.slice(i, j), 'string');
      i = j;
      continue;
    }

    let j = i + 1;

    while (j < end) {
      const next = source[j] ?? '';

      if (
        next === '@' ||
        next === '<' ||
        next === '{' ||
        next === '#' ||
        next === '"' ||
        next === "'"
      ) {
        break;
      }

      j += 1;
    }

    sink.push(source.slice(i, j), 'plain');
    i = j;
  }
}

function scanJson(source: string, start: number, end: number, sink: TokenSink): void {
  let i = start;

  while (i < end) {
    const ch = source[i] ?? '';

    if (ch === '"') {
      const j = scanQuotedEnd(source, i, end);
      let k = j;

      while (k < end && /\s/.test(source[k] ?? '')) {
        k += 1;
      }

      sink.push(source.slice(i, j), source[k] === ':' ? 'property' : 'string');
      i = j;
      continue;
    }

    if (ch === '-' || /[0-9]/.test(ch)) {
      let j = i + 1;

      while (j < end && /[0-9.eE+-]/.test(source[j] ?? '')) {
        j += 1;
      }

      sink.push(source.slice(i, j), 'number');
      i = j;
      continue;
    }

    if (/[A-Za-z]/.test(ch)) {
      let j = i + 1;

      while (j < end && /[A-Za-z]/.test(source[j] ?? '')) {
        j += 1;
      }

      const word = source.slice(i, j);
      const isLiteral = word === 'true' || word === 'false' || word === 'null';
      sink.push(word, isLiteral ? 'keyword' : 'plain');
      i = j;
      continue;
    }

    sink.push(ch, 'plain');
    i += 1;
  }
}

function scanUrlText(source: string, start: number, end: number, sink: TokenSink): void {
  let i = start;

  while (i < end) {
    if (source.startsWith('{{', i)) {
      const close = source.indexOf('}}', i + 2);

      if (close < 0 || close + 2 > end) {
        sink.push(source.slice(i, end), 'error');
        return;
      }

      sink.push(source.slice(i, close + 2), 'template');
      i = close + 2;
      continue;
    }

    if (source.startsWith('https://', i) || source.startsWith('http://', i)) {
      const scheme = source.startsWith('https://', i) ? 'https://' : 'http://';
      sink.push(scheme, 'keyword');
      i += scheme.length;
      continue;
    }

    const ch = source[i] ?? '';

    if (ch === '"' || ch === "'") {
      const j = scanQuotedEnd(source, i, end);
      sink.push(source.slice(i, j), 'string');
      i = j;
      continue;
    }

    let j = i + 1;

    while (j < end) {
      if (source[j] === '{' && source[j + 1] === '{') {
        break;
      }

      if (source.startsWith('http://', j) || source.startsWith('https://', j)) {
        break;
      }

      if (source[j] === '"' || source[j] === "'") {
        break;
      }

      j += 1;
    }

    sink.push(source.slice(i, j), 'plain');
    i = j;
  }
}

export function tokenizeRuleText(text: string, mode: RuleSyntaxMode): RuleToken[] {
  if (!text) {
    return [];
  }

  const { sink, tokens } = createSink();

  if (mode === 'json') {
    scanJson(text, 0, text.length, sink);
    return tokens;
  }

  if (mode === 'url') {
    const trimmed = text.trim();
    const hasScript = trimmed.startsWith('@js:') || trimmed.includes('<js>');

    if (hasScript) {
      scanRuleText(text, 0, text.length, sink);
      return tokens;
    }

    const optionIndex = text.indexOf(',{');

    if (optionIndex >= 0) {
      scanUrlText(text, 0, optionIndex, sink);
      sink.push(',', 'plain');
      scanJson(text, optionIndex + 1, text.length, sink);
      return tokens;
    }

    scanUrlText(text, 0, text.length, sink);
    return tokens;
  }

  scanRuleText(text, 0, text.length, sink);
  return tokens;
}

/**
 * 检查一段 JavaScript 的基本结构问题：字符串/注释/正则未闭合、括号不匹配。
 * 只做轻量检查，不解析语法，返回 null 表示未发现明显问题。
 */
export function findJavaScriptIssue(code: string): string | null {
  const stack: string[] = [];
  const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const length = code.length;
  let i = 0;

  while (i < length) {
    const ch = code[i] ?? '';
    const next = code[i + 1] ?? '';

    if (ch === '/' && next === '/') {
      const newline = code.indexOf('\n', i + 2);
      i = newline < 0 ? length : newline + 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      const close = code.indexOf('*/', i + 2);

      if (close < 0) {
        return '脚本块注释未闭合';
      }

      i = close + 2;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      const end = scanQuotedEnd(code, i, length);
      const closed = end > i && code[end - 1] === ch;

      if (!closed) {
        return '脚本字符串未闭合';
      }

      i = end;
      continue;
    }

    if (ch === '/' && isRegexStart(code, i, 0)) {
      const result = findRegexEnd(code, i, length);

      if (!result.closed) {
        return '脚本正则表达式未闭合';
      }

      i = result.end;
      continue;
    }

    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push(ch);
      i += 1;
      continue;
    }

    if (ch === ')' || ch === ']' || ch === '}') {
      const expected = pairs[ch] ?? '';
      const top = stack[stack.length - 1];

      if (top !== expected) {
        return '脚本括号不匹配';
      }

      stack.pop();
      i += 1;
      continue;
    }

    i += 1;
  }

  if (stack.length > 0) {
    const top = stack[stack.length - 1];
    const closer = top === '(' ? ')' : top === '[' ? ']' : '}';
    return `脚本括号未闭合，缺少 ${closer}`;
  }

  return null;
}
