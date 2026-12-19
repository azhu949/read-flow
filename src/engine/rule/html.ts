import { parse, type HTMLElement } from 'node-html-parser';

/**
 * HTML 解析与查询封装。
 *
 * 书源规则里的 CSS 选择器交给 node-html-parser 处理，另外补齐
 * Jsoup 常用伪类（`:eq()`、`:lt()`、`:gt()`、`:containsOwn()`、`:matches()` 等）。
 * 非法选择器统一返回空结果，避免一条坏规则中断整次搜索。
 */

export type HtmlNode = HTMLElement;

export function parseHtml(html: string): HtmlNode {
  return parse(html, { comment: false });
}

const SPECIAL_PSEUDOS = new Set([
  'eq',
  'lt',
  'gt',
  'contains',
  'containsown',
  'matches',
  'matchesregex',
  'matchesown',
  'matcheswholetext',
  'matcheswholeowntext',
]);

interface PseudoFilter {
  name: string;
  arg: string;
}

interface SelectorGroup {
  combinator: ' ' | '>' | '+' | '~' | null;
  part: string;
}

function hasSpecialPseudo(selector: string): boolean {
  let index = 0;

  while (index < selector.length) {
    const colon = selector.indexOf(':', index);

    if (colon < 0) {
      return false;
    }

    const rest = selector.slice(colon + 1);
    const header = /^([a-zA-Z]+)\(/.exec(rest);

    if (header?.[1] && SPECIAL_PSEUDOS.has(header[1].toLowerCase())) {
      return true;
    }

    index = colon + 1;
  }

  return false;
}

function querySelectorSafe(root: HtmlNode, selector: string): HtmlNode[] {
  try {
    return root.querySelectorAll(selector);
  } catch {
    return [];
  }
}

function matchesSafe(node: HtmlNode, selector: string): boolean {
  const value = selector.trim();

  if (!value) {
    return true;
  }

  try {
    return node.matches(value);
  } catch {
    return false;
  }
}

function splitSelectorList(selector: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  let escaped = false;
  let square = 0;
  let round = 0;

  for (const ch of selector) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }

    if (quote) {
      current += ch;
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === '[') {
      square += 1;
    } else if (ch === ']') {
      square = Math.max(0, square - 1);
    } else if (ch === '(') {
      round += 1;
    } else if (ch === ')') {
      round = Math.max(0, round - 1);
    }

    if (ch === ',' && square === 0 && round === 0) {
      parts.push(current);
      current = '';
      continue;
    }

    current += ch;
  }

  parts.push(current);

  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

function parseSelectorGroups(selector: string): SelectorGroup[] {
  const groups: SelectorGroup[] = [];
  let buffer = '';
  let pending: SelectorGroup['combinator'] = null;
  let quote: string | null = null;
  let escaped = false;
  let square = 0;
  let round = 0;

  const flush = () => {
    const part = buffer.trim();

    if (part) {
      groups.push({ combinator: pending, part });
    }

    buffer = '';
    pending = null;
  };

  for (let index = 0; index < selector.length; index += 1) {
    const ch = selector[index] ?? '';

    if (escaped) {
      buffer += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      buffer += ch;
      escaped = true;
      continue;
    }

    if (quote) {
      buffer += ch;
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      buffer += ch;
      continue;
    }

    if (ch === '[') {
      square += 1;
      buffer += ch;
      continue;
    }

    if (ch === ']') {
      square = Math.max(0, square - 1);
      buffer += ch;
      continue;
    }

    if (ch === '(') {
      round += 1;
      buffer += ch;
      continue;
    }

    if (ch === ')') {
      round = Math.max(0, round - 1);
      buffer += ch;
      continue;
    }

    if (square === 0 && round === 0) {
      if (ch === '>' || ch === '+' || ch === '~') {
        flush();
        pending = ch;
        continue;
      }

      if (/\s/.test(ch)) {
        if (buffer.trim()) {
          flush();
          pending = ' ';
        } else if (groups.length > 0 && pending === null) {
          pending = ' ';
        }

        continue;
      }
    }

    buffer += ch;
  }

  flush();

  return groups;
}

function unquoteArg(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];

    if ((first === '"' || first === "'") && first === last) {
      return value.slice(1, -1);
    }
  }

  return value;
}

function extractStageFilters(part: string): { base: string; filters: PseudoFilter[] } {
  const filters: PseudoFilter[] = [];
  let base = '';
  let quote: string | null = null;
  let escaped = false;
  let square = 0;
  let round = 0;

  for (let index = 0; index < part.length; index += 1) {
    const ch = part[index] ?? '';

    if (escaped) {
      base += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      base += ch;
      escaped = true;
      continue;
    }

    if (quote) {
      base += ch;
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      base += ch;
      continue;
    }

    if (ch === '[') {
      square += 1;
      base += ch;
      continue;
    }

    if (ch === ']') {
      square = Math.max(0, square - 1);
      base += ch;
      continue;
    }

    if (ch === '(') {
      round += 1;
      base += ch;
      continue;
    }

    if (ch === ')') {
      round = Math.max(0, round - 1);
      base += ch;
      continue;
    }

    if (square === 0 && round === 0 && ch === ':') {
      const header = /^([a-zA-Z]+)\(/.exec(part.slice(index + 1));
      const name = header?.[1]?.toLowerCase() ?? '';

      if (header && SPECIAL_PSEUDOS.has(name)) {
        let cursor = index + 1 + (header[0]?.length ?? 0);
        let depth = 1;
        let arg = '';
        let innerQuote: string | null = null;
        let innerEscaped = false;
        let innerSquare = 0;

        for (; cursor < part.length; cursor += 1) {
          const c = part[cursor] ?? '';

          if (innerEscaped) {
            arg += c;
            innerEscaped = false;
            continue;
          }

          if (c === '\\') {
            arg += c;
            innerEscaped = true;
            continue;
          }

          if (innerQuote) {
            arg += c;
            if (c === innerQuote) {
              innerQuote = null;
            }
            continue;
          }

          if (c === '"' || c === "'") {
            innerQuote = c;
            arg += c;
            continue;
          }

          if (c === '[') {
            innerSquare += 1;
            arg += c;
            continue;
          }

          if (c === ']') {
            innerSquare = Math.max(0, innerSquare - 1);
            arg += c;
            continue;
          }

          if (innerSquare === 0 && c === '(') {
            depth += 1;
            arg += c;
            continue;
          }

          if (innerSquare === 0 && c === ')') {
            depth -= 1;

            if (depth === 0) {
              break;
            }

            arg += c;
            continue;
          }

          arg += c;
        }

        if (depth === 0) {
          filters.push({ name, arg: unquoteArg(arg.trim()) });
          index = cursor;
          continue;
        }
      }
    }

    base += ch;
  }

  return { base: base.trim(), filters };
}

function toBound(value: string, total: number): number | null {
  const parsed = Number.parseInt(value.trim(), 10);

  if (Number.isNaN(parsed)) {
    return null;
  }

  return parsed < 0 ? total + parsed : parsed;
}

function compilePseudoRegex(pattern: string): RegExp | null {
  let source = pattern;
  let flags = '';
  const leading = /^(?:\(\?[ims]+\))+/.exec(source);

  if (leading) {
    for (const match of leading[0].matchAll(/\(\?([ims]+)\)/g)) {
      for (const flag of match[1] ?? '') {
        if (!flags.includes(flag)) {
          flags += flag;
        }
      }
    }

    source = source.slice(leading[0].length);
  }

  try {
    return new RegExp(source, flags);
  } catch {
    return null;
  }
}

function matchWhole(regex: RegExp, value: string): boolean {
  const anchored = new RegExp(`^(?:${regex.source})$`, regex.flags);
  return anchored.test(value);
}

function applyPseudoFilters(nodes: HtmlNode[], filters: PseudoFilter[]): HtmlNode[] {
  let result = nodes;

  for (const filter of filters) {
    switch (filter.name) {
      case 'eq': {
        const bound = toBound(filter.arg, result.length);
        const node = bound === null ? undefined : result[bound];
        result = node ? [node] : [];
        break;
      }
      case 'lt': {
        const bound = toBound(filter.arg, result.length);
        result = bound === null ? [] : result.slice(0, Math.max(0, bound));
        break;
      }
      case 'gt': {
        const bound = toBound(filter.arg, result.length);
        result = bound === null ? [] : result.slice(bound + 1);
        break;
      }
      case 'contains': {
        const needle = filter.arg.toLowerCase();
        result = result.filter((node) => textOf(node).toLowerCase().includes(needle));
        break;
      }
      case 'containsown': {
        const needle = filter.arg.toLowerCase();
        result = result.filter((node) => ownTextOf(node).toLowerCase().includes(needle));
        break;
      }
      case 'matches':
      case 'matchesregex': {
        const regex = compilePseudoRegex(filter.arg);
        result = regex ? result.filter((node) => regex.test(textOf(node))) : [];
        break;
      }
      case 'matchesown': {
        const regex = compilePseudoRegex(filter.arg);
        result = regex ? result.filter((node) => regex.test(ownTextOf(node))) : [];
        break;
      }
      case 'matcheswholetext': {
        const regex = compilePseudoRegex(filter.arg);
        result = regex ? result.filter((node) => matchWhole(regex, textOf(node))) : [];
        break;
      }
      case 'matcheswholeowntext': {
        const regex = compilePseudoRegex(filter.arg);
        result = regex ? result.filter((node) => matchWhole(regex, ownTextOf(node))) : [];
        break;
      }
      default:
        break;
    }
  }

  return result;
}

function selectSingleWithPseudo(root: HtmlNode, selector: string): HtmlNode[] {
  const groups = parseSelectorGroups(selector);

  if (groups.length === 0) {
    return [];
  }

  let current: HtmlNode[] = [root];

  for (const group of groups) {
    const { base, filters } = extractStageFilters(group.part);
    const combinator = group.combinator;
    const seen = new Set<HtmlNode>();
    const candidates: HtmlNode[] = [];

    const append = (nodes: HtmlNode[]) => {
      for (const node of nodes) {
        if (!seen.has(node)) {
          seen.add(node);
          candidates.push(node);
        }
      }
    };

    if (combinator === '>' || combinator === '+' || combinator === '~') {
      for (const parent of current) {
        if (combinator === '>') {
          append(parent.children.filter((child) => matchesSafe(child, base)));
          continue;
        }

        let sibling = parent.nextElementSibling;

        while (sibling) {
          if (matchesSafe(sibling, base)) {
            append([sibling]);

            if (combinator === '+') {
              break;
            }
          } else if (combinator === '+') {
            break;
          }

          sibling = sibling.nextElementSibling;
        }
      }
    } else {
      for (const parent of current) {
        append(base ? querySelectorSafe(parent, base) : parent.querySelectorAll('*'));
      }
    }

    current = applyPseudoFilters(candidates, filters);

    if (current.length === 0) {
      return [];
    }
  }

  return current;
}

function selectWithPseudo(root: HtmlNode, selector: string): HtmlNode[] {
  const seen = new Set<HtmlNode>();
  const results: HtmlNode[] = [];

  for (const item of splitSelectorList(selector)) {
    for (const node of selectSingleWithPseudo(root, item)) {
      if (!seen.has(node)) {
        seen.add(node);
        results.push(node);
      }
    }
  }

  return results;
}

export function selectNodes(root: HtmlNode, selector: string): HtmlNode[] {
  const value = selector.trim();

  if (!value) {
    return [];
  }

  if (!hasSpecialPseudo(value)) {
    return querySelectorSafe(root, value);
  }

  return selectWithPseudo(root, value);
}

export function textOf(node: HtmlNode): string {
  return node.textContent.replace(/\s+/g, ' ').trim();
}

/** 节点自身的直接文本（不含子元素文本），对应 Jsoup ownText() */
export function ownTextOf(node: HtmlNode): string {
  return node.childNodes
    .filter((child) => child.nodeType === 3)
    .map((child) => child.textContent ?? '')
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 节点的直接文本节点，每个非空文本一行，对应 Legado 的 textNodes 输出 */
export function textNodesOf(node: HtmlNode): string {
  return node.childNodes
    .filter((child) => child.nodeType === 3)
    .map((child) => (child.textContent ?? '').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

/** 元素的内部 HTML（保留 script/style），对应 Jsoup/Legado 的 html 输出 */
export function htmlOf(node: HtmlNode): string {
  return node.innerHTML.trim();
}

/** 元素的完整 HTML（保留 script/style），对应 Legado 的 all 输出 */
export function outerHtmlOf(node: HtmlNode): string {
  return node.outerHTML.trim();
}

export function attributeOf(node: HtmlNode, name: string): string | null {
  const value = node.getAttribute(name);
  return typeof value === 'string' ? value.trim() : null;
}
