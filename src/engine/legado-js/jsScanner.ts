export interface JsStringRange {
  start: number;
  end: number;
}

/** 判断正则是否允许出现在上一个有效 token 之后，避免 /.../ 干扰字符串扫描 */
function isRegexAllowedAfter(token: string): boolean {
  if (!token) {
    return true;
  }

  if (/^[(,=:\[!&|?{};+\-*/%~^<>]$/.test(token)) {
    return true;
  }

  return /^(?:return|typeof|case|in|of|do|else|void|instanceof|delete|throw|new|yield|await)$/.test(
    token,
  );
}

/**
 * 收集 JS 代码中字符串字面量内容区间（单引号、双引号与模板字面量的静态段）。
 * 用于判断 `{{...}}` 是否位于字符串内；模板字面量里的 `${...}` 属于代码位置，单独区分。
 * 无法确定的部分按代码位置保守处理。
 */
export function collectJsStringContentRanges(source: string): JsStringRange[] {
  const ranges: JsStringRange[] = [];
  scanJavaScript(source, 0, undefined, ranges);
  return ranges;
}

/** 查找脚本之外的规则分隔符，未命中时返回源码长度。 */
export function findScriptEnd(source: string, start: number, delimiter: '##' | '</js>'): number {
  if (delimiter === '##' && !source.includes(delimiter, start)) {
    return source.length;
  }

  return scanJavaScript(source, start, delimiter);
}

/** 脚本分段与发现页模板共用词法扫描，插值内递归扫描代码，但不在插值内结束脚本。 */
function scanJavaScript(
  source: string,
  start: number,
  delimiter?: string,
  ranges?: JsStringRange[],
): number {
  const length = source.length;
  const isIdentifierChar = (char: string): boolean => /[A-Za-z0-9_$]/.test(char);

  function scanTemplate(startIndex: number): number {
    let index = startIndex + 1;
    let contentStart = index;

    while (index < length) {
      const char = source[index] ?? '';

      if (char === '\\') {
        index += 2;
        continue;
      }

      if (char === '`') {
        ranges?.push({ start: contentStart, end: index });
        return index + 1;
      }

      if (char === '$' && source[index + 1] === '{') {
        ranges?.push({ start: contentStart, end: index });
        index = scanCode(index + 2, true);
        contentStart = index;
        continue;
      }

      index += 1;
    }

    ranges?.push({ start: contentStart, end: length });
    return length;
  }

  function scanCode(startIndex: number, stopAtClosingBrace: boolean): number {
    let index = startIndex;
    let depth = 0;
    let lastToken = '';
    const controlParens: boolean[] = [];

    while (index < length) {
      const char = source[index] ?? '';
      const next = source[index + 1] ?? '';

      if (
        delimiter &&
        !stopAtClosingBrace &&
        depth === 0 &&
        char === delimiter[0] &&
        source.slice(index, index + delimiter.length).toLowerCase() === delimiter
      ) {
        return index;
      }

      if (char === '/' && next === '/') {
        index += 2;
        while (index < length && !/[\r\n\u2028\u2029]/.test(source[index] ?? '')) {
          index += 1;
        }
        continue;
      }

      if (char === '/' && next === '*') {
        index += 2;
        while (index < length && !(source[index] === '*' && source[index + 1] === '/')) {
          index += 1;
        }
        index = Math.min(length, index + 2);
        continue;
      }

      if (char === '"' || char === "'") {
        const quote = char;
        const contentStart = index + 1;
        index += 1;

        while (index < length) {
          if (source[index] === '\\') {
            index += 2;
            continue;
          }

          if (source[index] === quote) {
            ranges?.push({ start: contentStart, end: index });
            index += 1;
            break;
          }

          index += 1;
        }

        lastToken = 'string';
        continue;
      }

      if (char === '`') {
        index = scanTemplate(index);
        lastToken = 'string';
        continue;
      }

      if (char === '/' && isRegexAllowedAfter(lastToken)) {
        let inClass = false;
        index += 1;

        while (index < length) {
          const regexChar = source[index];

          if (regexChar === '\\') {
            index += 2;
            continue;
          }

          if (regexChar === '[') {
            inClass = true;
            index += 1;
            continue;
          }

          if (regexChar === ']') {
            inClass = false;
            index += 1;
            continue;
          }

          if (regexChar === '/' && !inClass) {
            index += 1;
            break;
          }

          if (regexChar === '\n' || regexChar === '\r') {
            break;
          }

          index += 1;
        }

        lastToken = 'regex';
        continue;
      }

      if (isIdentifierChar(char)) {
        let end = index + 1;

        while (end < length && isIdentifierChar(source[end] ?? '')) {
          end += 1;
        }

        lastToken = lastToken === '.' ? 'property' : source.slice(index, end);
        index = end;
        continue;
      }

      // if (cond) /regex/ 可以开始一条语句，普通调用或分组后的 / 则是除法。
      if (char === '(') {
        controlParens.push(/^(?:if|while|for|with)$/.test(lastToken));
      } else if (char === ')') {
        lastToken = controlParens.pop() ? '' : ')';
        index += 1;
        continue;
      } else if ((char === '+' || char === '-') && next === char) {
        lastToken = char + char;
        index += 2;
        continue;
      }

      if (char === '{') {
        depth += 1;
        lastToken = char;
        index += 1;
        continue;
      }

      if (char === '}') {
        if (stopAtClosingBrace && depth === 0) {
          return index + 1;
        }

        depth = Math.max(0, depth - 1);
        lastToken = char;
        index += 1;
        continue;
      }

      if (!/\s/.test(char)) {
        lastToken = char;
      }

      index += 1;
    }

    return length;
  }

  return scanCode(start, false);
}
