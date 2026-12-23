import { AppError } from '@/utils/errors';

import { migrateLegadoSourceConfig } from './legadoLegacy';
import { LOGIN_UI_V2_MARKER } from './loginUiV2';
import { parseJsSourceMeta, readJsSourceConfigRecord, type JsSourceMeta } from './jsSource';

/**
 * JS 单文件书源导入流水线（对齐 LegadoTeam JsSourceConfig.extract / JsSourceUpsert）：
 * - 校验 1MB 体积上限；
 * - 归一 config.exploreUrl / config.loginUi（数组转 JSON 串并校验 title/name）；
 * - 剥离规则对象与旧 mainJs，只保留书源配置字段；
 * - 写入时间戳（含 mainJs 顶层 config.lastUpdateTime 的原地替换）。
 */

export const JS_SOURCE_MAX_BYTES = 1024 * 1024;

/** 导入时从 config 中剥离的字段（对齐 JsSourceConfig.strippedKeys） */
export const JS_SOURCE_STRIPPED_KEYS = [
  'mainJs',
  'ruleSearch',
  'ruleExplore',
  'ruleBookInfo',
  'ruleToc',
  'ruleContent',
  'ruleReview',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function utf8ByteLength(text: string): number {
  let bytes = 0;

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);

    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index += 1;
    } else {
      bytes += 3;
    }
  }

  return bytes;
}

/** 把字符串、模板字符串、正则字面量与注释内容替换为空格，保留代码结构用于关键字扫描 */
function stripJsNonCode(source: string): string {
  const output: string[] = source.split('').map((char) => (char === '\n' ? '\n' : ' '));
  const blank = (index: number) => {
    output[index] = source[index] === '\n' ? '\n' : ' ';
  };

  let state: 'code' | 'single' | 'double' | 'template' | 'regex' | 'line' | 'block' = 'code';
  let canStartRegex = true;
  const templateBraces: number[] = [];
  let escaped = false;
  let inRegexClass = false;
  let index = 0;

  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (state === 'line') {
      if (char === '\n') {
        state = 'code';
      } else {
        blank(index);
      }

      index += 1;
      continue;
    }

    if (state === 'block') {
      if (char === '*' && next === '/') {
        blank(index);
        blank(index + 1);
        state = 'code';
        index += 2;
        continue;
      }

      blank(index);
      index += 1;
      continue;
    }

    if (state === 'single' || state === 'double' || state === 'template') {
      if (escaped) {
        escaped = false;
        blank(index);
        index += 1;
        continue;
      }

      if (char === '\\') {
        escaped = true;
        blank(index);
        index += 1;
        continue;
      }

      // 模板插值 ${...} 内部的代码继续按代码扫描，避免死循环藏在插值里
      if (state === 'template' && char === '$' && next === '{') {
        blank(index);
        blank(index + 1);
        templateBraces.push(0);
        state = 'code';
        canStartRegex = true;
        index += 2;
        continue;
      }

      if (
        (state === 'single' && char === "'") ||
        (state === 'double' && char === '"') ||
        (state === 'template' && char === '`')
      ) {
        blank(index);
        state = 'code';
        canStartRegex = false;
        index += 1;
        continue;
      }

      blank(index);
      index += 1;
      continue;
    }

    if (state === 'regex') {
      if (escaped) {
        escaped = false;
        blank(index);
        index += 1;
        continue;
      }

      if (char === '\\') {
        escaped = true;
        blank(index);
        index += 1;
        continue;
      }

      if (char === '[') {
        inRegexClass = true;
        blank(index);
        index += 1;
        continue;
      }

      if (char === ']') {
        inRegexClass = false;
        blank(index);
        index += 1;
        continue;
      }

      if (char === '\n' || char === '\r') {
        state = 'code';
        canStartRegex = true;
        index += 1;
        continue;
      }

      blank(index);

      if (char === '/' && !inRegexClass) {
        index += 1;

        while (index < source.length && /[a-z]/i.test(source[index] ?? '')) {
          blank(index);
          index += 1;
        }

        state = 'code';
        canStartRegex = false;
        continue;
      }

      index += 1;
      continue;
    }

    // state === 'code'
    if (char === "'" || char === '"' || char === '`') {
      blank(index);
      state = char === "'" ? 'single' : char === '"' ? 'double' : 'template';
      escaped = false;
      index += 1;
      continue;
    }

    if (char === '/' && next === '/') {
      state = 'line';
      blank(index);
      index += 1;
      continue;
    }

    if (char === '/' && next === '*') {
      state = 'block';
      blank(index);
      index += 1;
      continue;
    }

    if (char === '/' && canStartRegex) {
      blank(index);
      state = 'regex';
      inRegexClass = false;
      escaped = false;
      index += 1;
      continue;
    }

    if (templateBraces.length > 0) {
      if (char === '{') {
        templateBraces[templateBraces.length - 1] =
          (templateBraces[templateBraces.length - 1] ?? 0) + 1;
      } else if (char === '}') {
        const depth = templateBraces[templateBraces.length - 1] ?? 0;

        if (depth === 0) {
          templateBraces.pop();
          blank(index);
          state = 'template';
          index += 1;
          continue;
        }

        templateBraces[templateBraces.length - 1] = depth - 1;
      }
    }

    output[index] = char;

    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    if (isIdentifierStart(char)) {
      let wordEnd = index + 1;

      while (wordEnd < source.length && isIdentifierPart(source[wordEnd] ?? '')) {
        output[wordEnd] = source[wordEnd] ?? ' ';
        wordEnd += 1;
      }

      const word = source.slice(index, wordEnd);
      canStartRegex = REGEX_PREFIX_KEYWORDS.has(word);
      index = wordEnd;
      continue;
    }

    if (/[0-9]/.test(char)) {
      let numberEnd = index + 1;

      while (numberEnd < source.length && /[0-9A-Za-z_.]/.test(source[numberEnd] ?? '')) {
        output[numberEnd] = source[numberEnd] ?? ' ';
        numberEnd += 1;
      }

      canStartRegex = false;
      index = numberEnd;
      continue;
    }

    if (char === ')' || char === ']' || char === '.') {
      canStartRegex = false;
    } else {
      canStartRegex = true;
    }

    index += 1;
  }

  return output.join('');
}

function isTruthyLiteral(expression: string): boolean {
  const text = expression.replace(/\s+/g, '');
  return text === 'true' || text === '1' || text === '!0' || text === '!!1' || text === 'Infinity';
}

function findMatchingParen(code: string, open: number): number {
  let depth = 0;

  for (let index = open; index < code.length; index += 1) {
    const char = code[index];

    if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      depth -= 1;

      if (depth === 0) {
        return index;
      }
    }
  }

  return -1;
}

function findLoopBodyEnd(code: string, open: number): number {
  let depth = 0;

  for (let index = open; index < code.length; index += 1) {
    const char = code[index];

    if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;

      if (depth === 0) {
        return index;
      }
    }
  }

  return -1;
}

const LOOP_EXIT_KEYWORD = /\b(break|return|throw)\b/;

/** 单语句循环体的结束位置：顶层 `;`、所属块结束的 `}` 或文本末尾 */
function findStatementEnd(code: string, start: number): number {
  let depth = 0;

  for (let index = start; index < code.length; index += 1) {
    const char = code[index] ?? '';

    if (char === '(' || char === '[' || char === '{') {
      depth += 1;
    } else if (char === ')' || char === ']' || char === '}') {
      if (depth === 0) {
        return index;
      }

      depth -= 1;
    } else if (char === ';' && depth === 0) {
      return index;
    }
  }

  return code.length;
}

function skipSpaces(code: string, start: number): number {
  let cursor = start;

  while (cursor < code.length && /\s/.test(code[cursor] ?? '')) {
    cursor += 1;
  }

  return cursor;
}

/** 关键字是否作为属性名出现（如 obj.while(...)），这类不是循环语句 */
function isPropertyAccess(code: string, index: number): boolean {
  let cursor = index - 1;

  while (cursor >= 0 && /\s/.test(code[cursor] ?? '')) {
    cursor -= 1;
  }

  return cursor >= 0 && code[cursor] === '.';
}

/** 读取循环体范围与结束位置：块体 {...} 或单语句 */
function readLoopBody(
  code: string,
  bodyStart: number,
): { start: number; end: number; next: number } {
  if (code[bodyStart] === '{') {
    const bodyEnd = findLoopBodyEnd(code, bodyStart);

    if (bodyEnd > bodyStart) {
      return { start: bodyStart + 1, end: bodyEnd, next: bodyEnd + 1 };
    }

    return { start: bodyStart, end: bodyStart, next: code.length };
  }

  const statementEnd = findStatementEnd(code, bodyStart);
  const next = code[statementEnd] === ';' ? statementEnd + 1 : statementEnd;

  return { start: bodyStart, end: statementEnd, next };
}

function isAlwaysTrueCondition(keyword: string, conditionText: string): boolean {
  return keyword === 'while' ? isTruthyLiteral(conditionText) : splitForCondition(conditionText);
}

function findInfiniteLoopPosition(source: string): number | null {
  const code = stripJsNonCode(source);
  const loopPattern = /\b(while|for|do)\b/g;
  let match = loopPattern.exec(code);

  while (match) {
    const keyword = match[1] ?? '';

    if (isPropertyAccess(code, match.index)) {
      match = loopPattern.exec(code);
      continue;
    }

    const cursor = skipSpaces(code, match.index + keyword.length);

    if (keyword === 'do') {
      if (cursor < code.length) {
        const body = readLoopBody(code, cursor);
        const bodyText = code.slice(body.start, body.end);
        const whileStart = skipSpaces(code, body.next);

        if (whileStart < code.length && /^while\b/.test(code.slice(whileStart))) {
          const parenStart = skipSpaces(code, whileStart + 'while'.length);

          if (code[parenStart] === '(') {
            const close = findMatchingParen(code, parenStart);
            const conditionText = close > parenStart ? code.slice(parenStart + 1, close) : '';

            if (close > parenStart) {
              loopPattern.lastIndex = close + 1;

              if (isTruthyLiteral(conditionText) && !LOOP_EXIT_KEYWORD.test(bodyText)) {
                return match.index;
              }

              match = loopPattern.exec(code);
              continue;
            }
          }
        }
      }

      match = loopPattern.exec(code);
      continue;
    }

    if (code[cursor] === '(') {
      const close = findMatchingParen(code, cursor);
      const conditionText = close > cursor ? code.slice(cursor + 1, close) : '';

      if (close > cursor && isAlwaysTrueCondition(keyword, conditionText)) {
        const bodyStart = skipSpaces(code, close + 1);

        if (bodyStart >= code.length) {
          return match.index;
        }

        if (code[bodyStart] === ';') {
          return match.index;
        }

        const body = readLoopBody(code, bodyStart);
        const bodyText = code.slice(body.start, body.end);

        if (!LOOP_EXIT_KEYWORD.test(bodyText)) {
          return match.index;
        }
      }
    }

    match = loopPattern.exec(code);
  }

  return null;
}

function splitForCondition(content: string): boolean {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];

    if (char === '(' || char === '[' || char === '{') {
      depth += 1;
    } else if (char === ')' || char === ']' || char === '}') {
      depth = Math.max(0, depth - 1);
    } else if (char === ';' && depth === 0) {
      parts.push(content.slice(start, index));
      start = index + 1;
    }
  }

  parts.push(content.slice(start));

  if (parts.length !== 3) {
    return false;
  }

  const condition = (parts[1] ?? '').trim();
  return condition === '' || isTruthyLiteral(condition);
}

/** 校验 JS 单文件书源文本（死循环静态检查为尽力而为的启发式拦截），返回去掉 BOM 后的脚本文本 */
export function validateJsSourceText(text: string): string {
  const normalized = text.replace(/^\uFEFF/, '');

  if (!normalized.trim()) {
    throw new AppError('VALIDATION_FAILED', 'JS源脚本为空');
  }

  if (text.length > JS_SOURCE_MAX_BYTES || utf8ByteLength(text) > JS_SOURCE_MAX_BYTES) {
    throw new AppError('VALIDATION_FAILED', 'JS源脚本超过 1MB 上限');
  }

  if (findInfiniteLoopPosition(normalized) !== null) {
    throw new AppError(
      'VALIDATION_FAILED',
      'JS源脚本包含无法被超时中断的死循环（while/for/do-while 恒真且循环体内无 break/return/throw），请修正后再导入',
    );
  }

  return normalized;
}

function normalizeExploreUrlField(record: Record<string, unknown>): void {
  const value = record.exploreUrl;

  if (!Array.isArray(value)) {
    return;
  }

  if (value.length === 0) {
    delete record.exploreUrl;
    return;
  }

  value.forEach((item, index) => {
    const title = isRecord(item) ? item.title : undefined;
    const titleText = typeof title === 'string' ? title.trim() : '';

    if (!titleText) {
      throw new AppError('VALIDATION_FAILED', `exploreUrl 第 ${index + 1} 项缺少 title`);
    }
  });

  record.exploreUrl = JSON.stringify(value);
}

function normalizeLoginUiField(record: Record<string, unknown>): void {
  const value = record.loginUi;

  if (typeof value === 'string') {
    if (value.replace(/\s+/g, '') === '[]') {
      delete record.loginUi;
    }

    return;
  }

  if (!Array.isArray(value)) {
    return;
  }

  if (value.length === 0) {
    delete record.loginUi;
    return;
  }

  value.forEach((item, index) => {
    const name = isRecord(item) ? item.name : undefined;
    const nameText = typeof name === 'string' ? name.trim() : '';

    if (!nameText) {
      throw new AppError('VALIDATION_FAILED', `loginUi 第 ${index + 1} 项缺少 name`);
    }
  });

  record.loginUi = JSON.stringify(value);
}

/** 把 mainJs config 归一为可落 rawConfig 的书源对象 */
export function normalizeJsSourceConfigObject(
  plainConfig: Record<string, unknown>,
  mainJs: string,
  meta: JsSourceMeta,
): Record<string, unknown> {
  const record: Record<string, unknown> = { ...plainConfig };

  normalizeExploreUrlField(record);
  normalizeLoginUiField(record);

  // JS 源声明 loginUi 函数时书源字段写成 v2 标记（parseJsSourceMeta 已校验与 loginAction 成对）
  if (meta.functions.loginUi) {
    record.loginUi = LOGIN_UI_V2_MARKER;
  } else if (meta.config.loginUi) {
    record.loginUi = meta.config.loginUi;
  }

  JS_SOURCE_STRIPPED_KEYS.forEach((key) => {
    delete record[key];
  });

  delete record.maxBatchSize;

  record.bookSourceUrl = meta.config.bookSourceUrl;
  record.bookSourceName = meta.config.bookSourceName;
  record.bookSourceType = meta.config.bookSourceType;
  record.mainJs = mainJs;

  const migrated = migrateLegadoSourceConfig(record);

  // 迁移会把旧顶层规则字段（ruleSearchList/ruleBookName 等）重新生成为规则对象，这里再次剥离
  JS_SOURCE_STRIPPED_KEYS.forEach((key) => {
    if (key !== 'mainJs') {
      delete migrated[key];
    }
  });

  // 迁移会把规则对象里的字段统一转成字符串，maxBatchSize 需在迁移后回填为数字
  if (meta.config.maxBatchSize !== null) {
    // ruleContent 已被剥离，批量数量单独回填供批量下载调度使用
    migrated.ruleContent = { maxBatchSize: meta.config.maxBatchSize };
  } else {
    delete migrated.ruleContent;
  }

  migrated.bookSourceUrl = meta.config.bookSourceUrl;
  migrated.bookSourceName = meta.config.bookSourceName;
  migrated.bookSourceType = meta.config.bookSourceType;
  migrated.mainJs = mainJs;

  return migrated;
}

export interface ExtractedJsSource {
  /** 归一后的书源对象（可直接 JSON.stringify 作为 rawConfig） */
  source: Record<string, unknown>;
  rawConfig: string;
  meta: JsSourceMeta;
  /** 写入时间戳后的 mainJs 文本 */
  mainJs: string;
}

/** 把 mainJs 执行得到的 config 值编组为书源配置对象 */
export function buildJsSourceConfigRecord(
  value: unknown,
  mainJs: string,
  stamp?: number,
): ExtractedJsSource {
  const meta = parseJsSourceMeta(value);
  const plainConfig = readJsSourceConfigRecord(value);
  const source = normalizeJsSourceConfigObject(plainConfig, mainJs, meta);
  let nextMainJs = mainJs;

  if (stamp !== undefined) {
    source.lastUpdateTime = stamp;
    const stamped = stampJsSourceLastUpdateTime(nextMainJs, stamp);

    if (stamped !== null) {
      nextMainJs = stamped;
    }
  }

  source.mainJs = nextMainJs;

  return {
    source,
    rawConfig: JSON.stringify(source),
    meta,
    mainJs: nextMainJs,
  };
}

function isIdentifierStart(char: string): boolean {
  return /[A-Za-z_$]/.test(char);
}

function isIdentifierPart(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

function skipLineComment(text: string, index: number): number {
  const end = text.indexOf('\n', index + 2);
  return end < 0 ? text.length : end + 1;
}

function skipBlockComment(text: string, index: number): number {
  const end = text.indexOf('*/', index + 2);
  return end < 0 ? text.length : end + 2;
}

function skipStringLiteral(text: string, index: number): number {
  const quote = text[index];
  let cursor = index + 1;

  while (cursor < text.length) {
    const char = text[cursor];

    if (char === '\\') {
      cursor += 2;
      continue;
    }

    if (char === quote) {
      return cursor + 1;
    }

    cursor += 1;
  }

  return cursor;
}

function skipRegexLiteral(text: string, index: number): number {
  let cursor = index + 1;
  let inClass = false;

  while (cursor < text.length) {
    const char = text[cursor];

    if (char === '\\') {
      cursor += 2;
      continue;
    }

    if (char === '[') {
      inClass = true;
      cursor += 1;
      continue;
    }

    if (char === ']') {
      inClass = false;
      cursor += 1;
      continue;
    }

    if (char === '/' && !inClass) {
      cursor += 1;

      while (cursor < text.length && /[a-z]/i.test(text[cursor] ?? '')) {
        cursor += 1;
      }

      return cursor;
    }

    if (char === '\n' || char === '\r') {
      return cursor;
    }

    cursor += 1;
  }

  return cursor;
}

function skipWhitespaceAndComments(text: string, index: number): number {
  let cursor = index;

  while (cursor < text.length) {
    const char = text[cursor];

    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
      cursor += 1;
      continue;
    }

    if (char === '/' && text[cursor + 1] === '/') {
      cursor = skipLineComment(text, cursor);
      continue;
    }

    if (char === '/' && text[cursor + 1] === '*') {
      cursor = skipBlockComment(text, cursor);
      continue;
    }

    break;
  }

  return cursor;
}

const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
]);

function findMatchingBrace(text: string, openIndex: number): number {
  let depth = 0;
  let cursor = openIndex;

  while (cursor < text.length) {
    const char = text[cursor];

    if (char === '/' && text[cursor + 1] === '/') {
      cursor = skipLineComment(text, cursor);
      continue;
    }

    if (char === '/' && text[cursor + 1] === '*') {
      cursor = skipBlockComment(text, cursor);
      continue;
    }

    if (char === '"' || char === "'" || char === '`') {
      cursor = skipStringLiteral(text, cursor);
      continue;
    }

    if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;

      if (depth === 0) {
        return cursor;
      }
    }

    cursor += 1;
  }

  return -1;
}

const DATE_NOW_CALL_PATTERN = /^Date\s*\.\s*now\s*\(\s*\)/;
const NUMBER_LITERAL_PATTERN = /^-?(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/;

function readLastUpdateValueRange(
  text: string,
  start: number,
): { end: number; range: [number, number] } | null {
  const dateMatch = DATE_NOW_CALL_PATTERN.exec(text.slice(start));
  const numberMatch = NUMBER_LITERAL_PATTERN.exec(text.slice(start));
  const match = dateMatch ?? numberMatch;

  if (!match) {
    return null;
  }

  const end = start + match[0].length;
  return { end, range: [start, end] };
}

function collectLastUpdateRanges(
  text: string,
  start: number,
  end: number,
  ranges: [number, number][],
): void {
  let index = start;
  let depth = 0;
  let canStartRegex = true;
  let previousNonSpace = '';

  while (index < end) {
    const char = text[index];

    if (char === '/' && text[index + 1] === '/') {
      index = skipLineComment(text, index);
      continue;
    }

    if (char === '/' && text[index + 1] === '*') {
      index = skipBlockComment(text, index);
      continue;
    }

    if (char === '/' && canStartRegex) {
      index = skipRegexLiteral(text, index);
      canStartRegex = false;
      previousNonSpace = '/';
      continue;
    }

    if (char === '"' || char === "'" || char === '`') {
      const literalEnd = skipStringLiteral(text, index);
      const literal = text.slice(index, literalEnd);
      const quote = char;
      const content = quote === '`' ? '' : literal.slice(1, -1).trim();

      if (depth === 0 && content === 'lastUpdateTime' && previousNonSpace !== '.') {
        const colonIndex = skipWhitespaceAndComments(text, literalEnd);

        if (text[colonIndex] === ':') {
          const valueStart = skipWhitespaceAndComments(text, colonIndex + 1);
          const valueRange = readLastUpdateValueRange(text, valueStart);

          if (valueRange) {
            ranges.push(valueRange.range);
            index = valueRange.end;
            canStartRegex = false;
            previousNonSpace = '0';
            continue;
          }
        }
      }

      index = literalEnd;
      canStartRegex = false;
      previousNonSpace = quote;
      continue;
    }

    if (isIdentifierStart(char)) {
      let wordEnd = index + 1;

      while (wordEnd < end && isIdentifierPart(text[wordEnd] ?? '')) {
        wordEnd += 1;
      }

      const word = text.slice(index, wordEnd);

      if (depth === 0 && word === 'lastUpdateTime' && previousNonSpace !== '.') {
        const colonIndex = skipWhitespaceAndComments(text, wordEnd);

        if (text[colonIndex] === ':') {
          const valueStart = skipWhitespaceAndComments(text, colonIndex + 1);
          const valueRange = readLastUpdateValueRange(text, valueStart);

          if (valueRange) {
            ranges.push(valueRange.range);
            index = valueRange.end;
            canStartRegex = false;
            previousNonSpace = '0';
            continue;
          }
        }
      }

      canStartRegex = REGEX_PREFIX_KEYWORDS.has(word);
      previousNonSpace = word[word.length - 1] ?? '';
      index = wordEnd;
      continue;
    }

    if (char === '(' || char === '[' || char === '{') {
      depth += 1;
      canStartRegex = true;
      previousNonSpace = char;
      index += 1;
      continue;
    }

    if (char === ')' || char === ']' || char === '}') {
      depth = Math.max(0, depth - 1);
      canStartRegex = false;
      previousNonSpace = char;
      index += 1;
      continue;
    }

    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    canStartRegex = /[=(,:;!&|?+\-*%^~<>]/.test(char);
    previousNonSpace = char;
    index += 1;
  }
}

/** 找出顶层 config / source 对象字面量里 lastUpdateTime 可替换值的范围 */
function findTopLevelLastUpdateRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  let index = 0;
  let depth = 0;
  let canStartRegex = true;
  let previousNonSpace = '';

  while (index < text.length) {
    const char = text[index];

    if (char === '/' && text[index + 1] === '/') {
      index = skipLineComment(text, index);
      continue;
    }

    if (char === '/' && text[index + 1] === '*') {
      index = skipBlockComment(text, index);
      continue;
    }

    if (char === '/' && canStartRegex) {
      index = skipRegexLiteral(text, index);
      canStartRegex = false;
      previousNonSpace = '/';
      continue;
    }

    if (char === '"' || char === "'" || char === '`') {
      index = skipStringLiteral(text, index);
      canStartRegex = false;
      previousNonSpace = char;
      continue;
    }

    if (isIdentifierStart(char)) {
      let wordEnd = index + 1;

      while (wordEnd < text.length && isIdentifierPart(text[wordEnd] ?? '')) {
        wordEnd += 1;
      }

      const word = text.slice(index, wordEnd);

      if (depth === 0 && (word === 'config' || word === 'source') && previousNonSpace !== '.') {
        const assignIndex = skipWhitespaceAndComments(text, wordEnd);

        if (
          text[assignIndex] === '=' &&
          text[assignIndex + 1] !== '=' &&
          text[assignIndex + 1] !== '>'
        ) {
          const openIndex = skipWhitespaceAndComments(text, assignIndex + 1);

          if (text[openIndex] === '{') {
            const closeIndex = findMatchingBrace(text, openIndex);

            if (closeIndex > openIndex) {
              collectLastUpdateRanges(text, openIndex + 1, closeIndex, ranges);
              index = closeIndex + 1;
              canStartRegex = false;
              previousNonSpace = '}';
              continue;
            }
          }
        }
      }

      canStartRegex = REGEX_PREFIX_KEYWORDS.has(word);
      previousNonSpace = word[word.length - 1] ?? '';
      index = wordEnd;
      continue;
    }

    if (char === '(' || char === '[' || char === '{') {
      depth += 1;
      canStartRegex = true;
      previousNonSpace = char;
      index += 1;
      continue;
    }

    if (char === ')' || char === ']' || char === '}') {
      depth = Math.max(0, depth - 1);
      canStartRegex = false;
      previousNonSpace = char;
      index += 1;
      continue;
    }

    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    canStartRegex = /[=(,:;!&|?+\-*%^~<>]/.test(char);
    previousNonSpace = char;
    index += 1;
  }

  return ranges;
}

/**
 * 替换 mainJs 顶层 config / source 对象字面量里的 lastUpdateTime 值。
 * 只处理数字字面量与 Date.now() 调用（对齐 JsSourceConfig.stampLastUpdateTime），
 * 没有可替换项时返回 null。
 */
export function stampJsSourceLastUpdateTime(text: string, stamp: number): string | null {
  const ranges = findTopLevelLastUpdateRanges(text);

  if (ranges.length === 0) {
    return null;
  }

  const sorted = [...ranges].sort((a, b) => b[0] - a[0]);
  let next = text;

  for (const [rangeStart, rangeEnd] of sorted) {
    next = `${next.slice(0, rangeStart)}${stamp}${next.slice(rangeEnd)}`;
  }

  return next;
}
