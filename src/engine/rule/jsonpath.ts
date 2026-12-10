/**
 * JSONPath 子集实现。
 *
 * 支持书源规则中常见的写法：
 *   $.data.list[*]
 *   $.data.list[0].name
 *   $['data']['list']
 *   $..name
 *   $.data.*
 *
 * 不支持过滤器表达式 `?()` 与脚本表达式，遇到未识别片段会跳过。
 */

type Token =
  | { type: 'key'; key: string }
  | { type: 'index'; index: number }
  | { type: 'wildcard' }
  | { type: 'recursive'; key: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  let index = expression.startsWith('$') ? 1 : 0;

  while (index < expression.length) {
    const char = expression[index];

    if (char === '.') {
      const rest = expression.slice(index);

      if (rest.startsWith('..')) {
        const match = /^\.\.([A-Za-z_$][\w$-]*)/.exec(rest);

        if (match?.[1]) {
          tokens.push({ type: 'recursive', key: match[1] });
          index += match[0].length;
          continue;
        }
      }

      const wildcard = /^\.\*/.exec(rest);

      if (wildcard) {
        tokens.push({ type: 'wildcard' });
        index += wildcard[0].length;
        continue;
      }

      const keyMatch = /^\.([A-Za-z_$][\w$-]*)/.exec(rest);

      if (keyMatch?.[1]) {
        tokens.push({ type: 'key', key: keyMatch[1] });
        index += keyMatch[0].length;
        continue;
      }

      index += 1;
      continue;
    }

    if (char === '[') {
      const end = expression.indexOf(']', index);

      if (end === -1) {
        break;
      }

      const inner = expression.slice(index + 1, end).trim();

      if (inner === '*') {
        tokens.push({ type: 'wildcard' });
      } else if (/^-?\d+$/.test(inner)) {
        tokens.push({ type: 'index', index: Number.parseInt(inner, 10) });
      } else {
        const key = inner.replace(/^['"]/, '').replace(/['"]$/, '');
        tokens.push({ type: 'key', key });
      }

      index = end + 1;
      continue;
    }

    const bare = /^([A-Za-z_$][\w$-]*)/.exec(expression.slice(index));

    if (bare?.[1]) {
      tokens.push({ type: 'key', key: bare[1] });
      index += bare[0].length;
      continue;
    }

    index += 1;
  }

  return tokens;
}

function collectRecursive(value: unknown, key: string, result: unknown[], depth = 0): void {
  if (depth > 100) {
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item) => collectRecursive(item, key, result, depth + 1));
    return;
  }

  if (!isRecord(value)) {
    return;
  }

  if (key in value) {
    result.push(value[key]);
  }

  Object.values(value).forEach((item) => collectRecursive(item, key, result, depth + 1));
}

function applyToken(values: unknown[], token: Token): unknown[] {
  const result: unknown[] = [];

  values.forEach((value) => {
    if (token.type === 'key') {
      if (isRecord(value) && token.key in value) {
        result.push(value[token.key]);
      }
      return;
    }

    if (token.type === 'index') {
      if (Array.isArray(value)) {
        const position = token.index < 0 ? value.length + token.index : token.index;
        const item = value[position];

        if (item !== undefined) {
          result.push(item);
        }
      }
      return;
    }

    if (token.type === 'wildcard') {
      if (Array.isArray(value)) {
        result.push(...value);
      } else if (isRecord(value)) {
        result.push(...Object.values(value));
      }
      return;
    }

    collectRecursive(value, token.key, result);
  });

  return result;
}

export function queryJsonPath(value: unknown, path: string): unknown[] {
  const expression = path.trim();

  if (!expression || expression === '$') {
    return [value];
  }

  const tokens = tokenize(expression);
  let current: unknown[] = [value];

  tokens.forEach((token) => {
    current = applyToken(current, token);
  });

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
