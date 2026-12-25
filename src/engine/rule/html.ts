import { HTMLElement, parse, type Node as ParserNode } from 'node-html-parser';

import { AppError } from '@/utils/errors';

import { tryCompileJavaRegex } from './javaRegex';

/**
 * HTML 解析与查询封装。
 *
 * 书源规则里的 CSS 选择器交给 node-html-parser 处理，另外补齐
 * Jsoup 常用伪类与扩展选择器（`:eq()`、`:lt()`、`:gt()`、`:containsOwn()`、
 * `:containsWholeText()`、`:containsData()`、`:matchText`、`:matches()`、
 * `[attr~=regex]`、`[attr!=v]`、`[^attrPrefix]`、`*|ns` 等）。
 * 语法错误与 Jsoup 一致向上抛 `VALIDATION_FAILED`，不再静默返回空。
 */

export type HtmlNode = HTMLElement;

export interface ParseHtmlOptions {
  /** 强制 XML 解析模式；省略时按内容前导 `<?xml` 自动检测 */
  xml?: boolean;
}

const XML_DECLARATION = /^\s*<\?xml(?=\s|\?>)[\s\S]*?\?>/i;

/** 记录按 XML 模式解析的文档根，供 XPath / CSS 按大小写敏感与命名空间语义求值 */
const XML_DOCUMENTS = new WeakSet<HtmlNode>();
const XML_INSTRUCTIONS = new WeakMap<ParserNode, { target: string; data: string }>();

export function xmlInstruction(node: ParserNode) {
  return XML_INSTRUCTIONS.get(node);
}

/** 用注释暂存处理指令的位置，使其不进入元素正文，并能原样序列化。 */
function parseXml(html: string): HtmlNode {
  let marker = 'readflow-pi:';
  while (html.includes(marker)) marker += ':';
  const instructions = new Map<string, { target: string; data: string; raw: string }>();
  const body = html
    .replace(XML_DECLARATION, '')
    .replace(
      /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?([^\s?]+)([\s\S]*?)\?>/g,
      (raw, cdata: string | undefined, target: string | undefined, data: string) => {
        if (cdata !== undefined) {
          return cdata.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }
        if (!target) return raw;
        const id = marker + instructions.size;
        instructions.set(id, { target, data: data.trimStart(), raw });
        return `<!--${id}-->`;
      },
    );
  const root = parse(body, {
    comment: true,
    lowerCaseTagName: false,
    voidTag: { tags: [] },
    blockTextElements: {},
  });
  if (instructions.size) {
    const visit = (node: ParserNode) => {
      const instruction = node.nodeType === 8 && instructions.get(node.rawText);
      if (instruction) {
        XML_INSTRUCTIONS.set(node, instruction);
        node.rawText = '';
        node.toString = () => instruction.raw;
      }
      node.childNodes.forEach(visit);
    };
    visit(root);
  }
  XML_DOCUMENTS.add(root);
  return root;
}

/** 文档查询采用根元素声明，子树查询采用上下文元素作用域。默认命名空间不作用于无前缀属性。 */
export function xmlNamespaceUri(node: HtmlNode, name: string, attribute = false): string {
  const colon = name.indexOf(':');
  if (attribute && colon < 0) return '';
  const prefix = colon < 0 ? '' : name.slice(0, colon);
  if (prefix === 'xml') return 'http://www.w3.org/XML/1998/namespace';
  const key = prefix ? 'xmlns:' + prefix : 'xmlns';
  let current: HtmlNode | null = node.rawTagName ? node : node.children[0];
  while (current) {
    const uri = current.attributes[key];
    if (uri !== undefined) return uri;
    current = current.parentNode;
  }
  return '';
}

export function matchesXmlName(
  root: HtmlNode,
  node: HtmlNode,
  actual: string,
  wanted: string,
  attribute = false,
): boolean {
  const colon = wanted.indexOf(':');
  if (colon < 0) return actual === wanted;
  if (actual.slice(actual.indexOf(':') + 1) !== wanted.slice(colon + 1)) return false;
  const uri = xmlNamespaceUri(root, wanted);
  // 兼容无声明的旧书源片段，仍要求前缀完全一致。
  return uri ? xmlNamespaceUri(node, actual, attribute) === uri : actual === wanted;
}

export function parseHtml(html: string, options?: ParseHtmlOptions): HtmlNode {
  const xml = options?.xml ?? XML_DECLARATION.test(html);

  if (xml) return parseXml(html);

  // 注释节点保留下来供空规则回退 element.data() 使用，textOf 会跳过注释与脚本样式内容。
  // node-html-parser 9.0.17 已把非 void 标签的 `<a/>`、`<div/>` 按自闭合空元素解析
  // （已用临时样本核对：`<div><a/>text<span>s</span></div>`、`<div>before<div/>after</div>`、
  // `<ul><li/><li>b</li></ul>` 等与 Jsoup TagSet.Html().onNewTag { tag.set(Tag.SelfClose) } 一致，
  // 属性值、注释、script/style 文本保持原样），因此无需额外预处理；CSS 与 XPath 继续共用这一份 DOM。
  return parse(html, { comment: true });
}

/** 节点所属文档是否按 XML 模式解析 */
export function isXmlDocument(node: HtmlNode): boolean {
  let current: HtmlNode | null = node;

  while (current?.parentNode) {
    current = current.parentNode as HtmlNode;
  }

  return current ? XML_DOCUMENTS.has(current) : false;
}

/** XPath 片段尾部模式：`</td>` 结尾补 `<tr>`，`</tr>`/`</tbody>` 结尾补 `<table>` */
const XPATH_CELL_FRAGMENT = /<\/td>\s*$/i;
const XPATH_ROW_FRAGMENT = /<\/(?:tr|tbody)>\s*$/i;

/**
 * XPath 字符串片段的表格包裹（对齐 LT AnalyzeByXPath.strToJXDocument 与 JS analyze-xpath parseDoc）：
 * `</td>` 结尾的片段前置 `<tr>`，`</tr>` / `</tbody>` 结尾的片段前置 `<table>`；
 * 两条判断依次执行，因此 `</td>` 结尾的片段会同时补上 `<tr>` 与 `<table>`。
 * 只处理字符串输入，已解析节点不经过这里。
 */
export function wrapXPathHtmlFragment(html: string): string {
  let wrapped = html;

  if (XPATH_CELL_FRAGMENT.test(wrapped)) {
    wrapped = `<tr>${wrapped}</tr>`;
  }

  if (XPATH_ROW_FRAGMENT.test(wrapped)) {
    wrapped = `<table>${wrapped}</table>`;
  }

  return wrapped;
}

/** 解析字符串内容的 XPath 文档：先套用表格片段包裹，再走统一 parseHtml（`<?xml` 自动识别） */
export function parseXPathHtml(html: string): HtmlNode {
  return parseHtml(wrapXPathHtmlFragment(html));
}

const SPECIAL_PSEUDOS = new Set([
  'eq',
  'lt',
  'gt',
  'contains',
  'containsown',
  'containswholetext',
  'containswholeowntext',
  'containsdata',
  'matches',
  'matchesregex',
  'matchesown',
  'matcheswholetext',
  'matcheswholeowntext',
  'matchtext',
]);

const NO_ARG_SPECIAL_PSEUDOS = new Set(['matchtext']);

const PSEUDO_TEXT_TAG = '__pseudotext';

interface PseudoFilter {
  name: string;
  arg: string;
  /** 属性选择器的属性名 */
  key?: string;
}

interface SelectorGroup {
  combinator: ' ' | '>' | '+' | '~' | null;
  part: string;
}

/** 预解析后的选择器分组：基础选择器与伪类过滤器只解析一次，供 :has / :not 逐节点复用 */
interface CompiledSelectorGroup {
  combinator: SelectorGroup['combinator'];
  base: string;
  filters: PseudoFilter[];
}

type CompiledSelectorPart = CompiledSelectorGroup[];
type SelectorParseCache = Map<string, CompiledSelectorPart>;

function getCompiledSelectorPart(part: string, cache: SelectorParseCache): CompiledSelectorPart {
  const cached = cache.get(part);

  if (cached) {
    return cached;
  }

  const compiled = parseSelectorGroups(part).map((group) => {
    const { base, filters } = extractStageFilters(group.part);

    return { combinator: group.combinator, base, filters };
  });

  cache.set(part, compiled);
  return compiled;
}

function selectorError(error: unknown): AppError {
  const message = error instanceof Error ? error.message : String(error);
  return new AppError('VALIDATION_FAILED', `非法 CSS 选择器：${message}`);
}

function isElementNode(node: HtmlNode): boolean {
  return Boolean(node.rawTagName);
}

function splitXmlSelectorTag(selector: string): { query: string; tag: string | null } {
  const match = /^([A-Za-z_][A-Za-z0-9_-]*)/.exec(selector);

  if (!match) {
    return { query: selector, tag: null };
  }

  const tag = match[1] ?? '';
  return { query: `${tag.toLowerCase()}${selector.slice(tag.length)}`, tag };
}

function querySelectorStrict(root: HtmlNode, selector: string, xml = false): HtmlNode[] {
  const prepared = xml ? splitXmlSelectorTag(selector) : { query: selector, tag: null };

  try {
    const nodes = root.querySelectorAll(prepared.query);
    return prepared.tag ? nodes.filter((node) => node.rawTagName === prepared.tag) : nodes;
  } catch (error) {
    throw selectorError(error);
  }
}

function matchesStrict(node: HtmlNode, selector: string, xml = false): boolean {
  const value = selector.trim();

  if (!value) {
    return true;
  }

  const prepared = xml ? splitXmlSelectorTag(value) : { query: value, tag: null };

  if (prepared.tag && node.rawTagName !== prepared.tag) {
    return false;
  }

  try {
    return node.matches(prepared.query);
  } catch (error) {
    throw selectorError(error);
  }
}

function findBracketEnd(source: string, start: number): number {
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;

  for (let index = start; index < source.length; index += 1) {
    const ch = source[index] ?? '';

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;

      if (depth === 0) {
        return index;
      }
    }
  }

  return -1;
}

function findAttributeOperator(inner: string): { operator: string; index: number } | null {
  let quote: string | null = null;
  let escaped = false;

  for (let index = 0; index < inner.length; index += 1) {
    const ch = inner[index] ?? '';

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    const pair = inner.slice(index, index + 2);

    if (pair === '!=' || pair === '~=') {
      return { operator: pair, index };
    }
  }

  return null;
}

/** 识别 Jsoup 扩展属性选择器：`[attr!=v]`、`[attr~=regex]`、`[^attrPrefix]` */
function parseExtendedAttribute(inner: string): PseudoFilter | null {
  const value = inner.trim();

  if (!value) {
    return null;
  }

  const found = findAttributeOperator(value);

  if (found) {
    const key = value.slice(0, found.index).trim();
    const rawValue = value.slice(found.index + 2).trim();

    if (!key || !rawValue) {
      throw new AppError('VALIDATION_FAILED', '非法 CSS 属性选择器');
    }

    return {
      name: found.operator === '!=' ? 'attrnot' : 'attrregex',
      arg: rawValue,
      key,
    };
  }

  if (value.startsWith('^') && !value.includes('=')) {
    const prefix = value.slice(1).trim();

    if (!prefix) {
      throw new AppError('VALIDATION_FAILED', '非法 CSS 属性选择器');
    }

    return { name: 'attrprefix', arg: prefix };
  }

  return null;
}

function isNameStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}

function isNameChar(ch: string): boolean {
  return /[A-Za-z0-9_-]/.test(ch);
}

/** 识别 Jsoup 命名空间标签：`*|tag`、`ns|tag` */
function readNamespaceToken(source: string, index: number): { token: string; end: number } | null {
  const ch = source[index] ?? '';

  if (!(isNameStart(ch) || ch === '*')) {
    return null;
  }

  if (index > 0) {
    const previous = source[index - 1] ?? '';

    if (
      isNameChar(previous) ||
      previous === '.' ||
      previous === '#' ||
      previous === '*' ||
      previous === '|' ||
      previous === ':'
    ) {
      return null;
    }
  }

  let cursor = index + 1;

  if (ch !== '*') {
    while (cursor < source.length && isNameChar(source[cursor] ?? '')) {
      cursor += 1;
    }
  }

  if (source[cursor] !== '|' || source[cursor + 1] === '|') {
    return null;
  }

  if (!isNameStart(source[cursor + 1] ?? '')) {
    return null;
  }

  cursor += 2;

  while (cursor < source.length && isNameChar(source[cursor] ?? '')) {
    cursor += 1;
  }

  return { token: source.slice(index, cursor), end: cursor };
}

/** 读取 `openIndex` 处 `(` 起头的完整参数内容（引号、转义、方括号内的括号不计深度）；未闭合返回 null */
function readBalancedParen(
  source: string,
  openIndex: number,
): { content: string; end: number } | null {
  if (source[openIndex] !== '(') {
    return null;
  }

  let depth = 1;
  let quote: string | null = null;
  let escaped = false;
  let square = 0;
  let content = '';

  for (let cursor = openIndex + 1; cursor < source.length; cursor += 1) {
    const ch = source[cursor] ?? '';

    if (escaped) {
      content += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      content += ch;
      escaped = true;
      continue;
    }

    if (quote) {
      content += ch;

      if (ch === quote) {
        quote = null;
      }

      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      content += ch;
      continue;
    }

    if (ch === '[') {
      square += 1;
      content += ch;
      continue;
    }

    if (ch === ']') {
      square = Math.max(0, square - 1);
      content += ch;
      continue;
    }

    if (square === 0 && ch === '(') {
      depth += 1;
      content += ch;
      continue;
    }

    if (square === 0 && ch === ')') {
      depth -= 1;

      if (depth === 0) {
        return { content, end: cursor };
      }

      content += ch;
      continue;
    }

    content += ch;
  }

  return null;
}

/**
 * 选择器是否含 Jsoup 扩展（特殊伪类、扩展属性选择器、命名空间标签）。
 *
 * `:has(...)` / `:not(...)` 的参数递归检查：参数里的 `:eq`、`:containsOwn`、`:matches`、
 * `:matchText` 等特殊伪类只有走元素级谓词求值才能表达，不能下放给 css-select。
 */
function hasSpecialPseudo(selector: string): boolean {
  let quote: string | null = null;
  let escaped = false;
  let square = 0;

  for (let index = 0; index < selector.length; index += 1) {
    const ch = selector[index] ?? '';

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      }

      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (square === 0 && ch === '[') {
      const end = findBracketEnd(selector, index);

      if (end < 0) {
        return false;
      }

      if (parseExtendedAttribute(selector.slice(index + 1, end))) {
        return true;
      }

      index = end;
      continue;
    }

    if (ch === '[') {
      square += 1;
      continue;
    }

    if (ch === ']') {
      square = Math.max(0, square - 1);
      continue;
    }

    if (square > 0) {
      continue;
    }

    if (ch === '(') {
      const arg = readBalancedParen(selector, index);

      if (!arg) {
        return false;
      }

      if (hasSpecialPseudo(arg.content)) {
        return true;
      }

      index = arg.end;
      continue;
    }

    if (ch === ')') {
      continue;
    }

    if (ch === ':') {
      const header = /^([a-zA-Z-]+)(\()?/.exec(selector.slice(index + 1));
      const name = header?.[1]?.toLowerCase() ?? '';

      if (header?.[1] && (name === 'has' || name === 'not')) {
        if (header[2] === '(') {
          const arg = readBalancedParen(selector, index + 1 + header[1].length);

          if (!arg) {
            return false;
          }

          if (hasSpecialPseudo(arg.content)) {
            return true;
          }

          index = arg.end;
          continue;
        }

        index += header[1].length;
        continue;
      }

      if (
        name &&
        SPECIAL_PSEUDOS.has(name) &&
        (header?.[2] === '(' || NO_ARG_SPECIAL_PSEUDOS.has(name))
      ) {
        return true;
      }

      if (header?.[1]) {
        index += header[1].length;
      }

      continue;
    }

    if (ch === '|' || ch === '*' || isNameStart(ch)) {
      if (readNamespaceToken(selector, index)) {
        return true;
      }
    }
  }

  return false;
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

    if (square === 0 && round === 0 && ch === '[') {
      const end = findBracketEnd(part, index);

      if (end < 0) {
        throw new AppError('VALIDATION_FAILED', '非法 CSS 选择器：属性选择器缺少 ]');
      }

      const filter = parseExtendedAttribute(part.slice(index + 1, end));

      if (filter) {
        filters.push(filter);
      } else {
        base += part.slice(index, end + 1);
      }

      index = end;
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
      const header = /^([a-zA-Z-]+)(\()?/.exec(part.slice(index + 1));
      const name = header?.[1]?.toLowerCase() ?? '';

      // `:has(...)` / `:not(...)` 参数含特殊伪类时提取为元素级谓词，避免下放 css-select 报语法错误
      if (header && (name === 'has' || name === 'not') && header[2] === '(') {
        const arg = readBalancedParen(part, index + 1 + (header[1]?.length ?? 0));

        if (!arg) {
          throw new AppError('VALIDATION_FAILED', `非法 CSS 选择器：:${header[1]} 缺少 )`);
        }

        if (hasSpecialPseudo(arg.content)) {
          filters.push({ name, arg: arg.content.trim() });
          index = arg.end;
          continue;
        }
      }

      if (
        header &&
        SPECIAL_PSEUDOS.has(name) &&
        (header[2] === '(' || NO_ARG_SPECIAL_PSEUDOS.has(name))
      ) {
        if (header[2] !== '(') {
          filters.push({ name, arg: '' });
          index += header[1]?.length ?? 0;
          continue;
        }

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

        throw new AppError('VALIDATION_FAILED', `非法 CSS 选择器：:${header[1]} 缺少 )`);
      }

      base += ch;

      if (header?.[1]) {
        base += header[1];
        index += header[1].length;
      }

      continue;
    }

    if (square === 0 && round === 0) {
      const namespace = readNamespaceToken(part, index);

      if (namespace) {
        filters.push({ name: 'tag', arg: namespace.token });
        index = namespace.end - 1;
        continue;
      }
    }

    base += ch;
  }

  return { base: base.trim(), filters };
}

function parsePseudoIndex(value: string): number {
  const trimmed = value.trim();

  if (!/^[+-]?\d+$/.test(trimmed)) {
    throw new AppError('VALIDATION_FAILED', `非法 CSS 选择器伪类参数：${value}`);
  }

  return Number.parseInt(trimmed, 10);
}

function compilePseudoRegex(pattern: string): RegExp {
  const regex = tryCompileJavaRegex(pattern);

  if (!regex) {
    throw new AppError('VALIDATION_FAILED', `非法 CSS 伪类正则：${pattern}`);
  }

  return regex;
}

function matchWhole(regex: RegExp, value: string): boolean {
  const anchored = new RegExp(`^(?:${regex.source})$`, regex.flags);
  return anchored.test(value);
}

function elementSiblingIndex(node: HtmlNode): number {
  const parent = node.parentNode;

  if (!parent) {
    return 0;
  }

  const index = parent.children.indexOf(node);
  return index >= 0 ? index : 0;
}

function resolveSiblingBound(node: HtmlNode, raw: number): number {
  if (raw >= 0) {
    return raw;
  }

  const total = node.parentNode ? node.parentNode.children.length : 1;
  return total + raw;
}

/** 未规范化整段文本（对应 Jsoup Element.wholeText）：只累加文本节点，`<br>` 记为换行 */
function wholeTextOf(node: HtmlNode): string {
  let output = '';

  const walk = (current: HtmlNode) => {
    if ((current.rawTagName ?? '').toLowerCase() === 'br') {
      output += '\n';
      return;
    }

    current.childNodes.forEach((child) => {
      if (child.nodeType === 3) {
        output += child.textContent ?? '';
        return;
      }

      if (child.nodeType === 1) {
        walk(child as HtmlNode);
      }
    });
  };

  walk(node);
  return output;
}

/** 未规范化的自身文本（对应 Jsoup Element.wholeOwnText） */
function wholeOwnTextOf(node: HtmlNode): string {
  let output = '';

  node.childNodes.forEach((child) => {
    if (child.nodeType === 3) {
      output += child.textContent ?? '';
      return;
    }

    if (child.nodeType === 1 && ((child as HtmlNode).rawTagName ?? '').toLowerCase() === 'br') {
      output += '\n';
    }
  });

  return output;
}

/** 对应 Jsoup AttributeKeyPair 的值归一：带引号时只转小写，否则 trim 后转小写 */
function normalizeAttributeValue(value: string): string {
  const trimmed = value.trim();

  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];

    if ((first === '"' || first === "'") && first === last) {
      return trimmed.slice(1, -1).toLowerCase();
    }
  }

  return trimmed.toLowerCase();
}

/** 把元素的直接文本子节点替换成 `__pseudotext` 伪元素，对应 Jsoup :matchText */
function wrapDirectTextNodes(node: HtmlNode): HtmlNode[] {
  const wrapped: HtmlNode[] = [];

  for (const child of node.childNodes) {
    if (!child || child.nodeType !== 3) {
      continue;
    }

    const pseudo = new HTMLElement(PSEUDO_TEXT_TAG, {});
    // 伪元素只作为本次选择的返回值，不写回原树：同一解析的后续字段仍应看到原始 HTML
    pseudo.parentNode = node;

    // 克隆文本节点，原文本节点留在原树，避免 :matchText 永久改写共享 DOM
    const cloned = child.clone();
    cloned.parentNode = pseudo;
    pseudo.childNodes.push(cloned);
    wrapped.push(pseudo);
  }

  return wrapped;
}

function applyPseudoFilters(
  nodes: HtmlNode[],
  filters: PseudoFilter[],
  root: HtmlNode,
  xml = false,
  cache?: SelectorParseCache,
): HtmlNode[] {
  let result = nodes;
  const parseCache = cache ?? new Map<string, CompiledSelectorPart>();

  for (const filter of filters) {
    switch (filter.name) {
      case 'eq': {
        const bound = parsePseudoIndex(filter.arg);
        result = result.filter(
          (node) => elementSiblingIndex(node) === resolveSiblingBound(node, bound),
        );
        break;
      }
      case 'lt': {
        const bound = parsePseudoIndex(filter.arg);
        result = result.filter(
          (node) => node !== root && elementSiblingIndex(node) < resolveSiblingBound(node, bound),
        );
        break;
      }
      case 'gt': {
        const bound = parsePseudoIndex(filter.arg);
        result = result.filter(
          (node) => elementSiblingIndex(node) > resolveSiblingBound(node, bound),
        );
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
      case 'containswholetext': {
        result = result.filter((node) => wholeTextOf(node).includes(filter.arg));
        break;
      }
      case 'containswholeowntext': {
        result = result.filter((node) => wholeOwnTextOf(node).includes(filter.arg));
        break;
      }
      case 'containsdata': {
        const needle = filter.arg.toLowerCase();
        result = result.filter((node) => dataOf(node).toLowerCase().includes(needle));
        break;
      }
      case 'matches':
      case 'matchesregex': {
        const regex = compilePseudoRegex(filter.arg);
        result = result.filter((node) => regex.test(textOf(node)));
        break;
      }
      case 'matchesown': {
        const regex = compilePseudoRegex(filter.arg);
        result = result.filter((node) => regex.test(ownTextOf(node)));
        break;
      }
      case 'matcheswholetext': {
        const regex = compilePseudoRegex(filter.arg);
        result = result.filter((node) => matchWhole(regex, textOf(node)));
        break;
      }
      case 'matcheswholeowntext': {
        const regex = compilePseudoRegex(filter.arg);
        result = result.filter((node) => matchWhole(regex, ownTextOf(node)));
        break;
      }
      case 'matchtext': {
        const pseudoNodes: HtmlNode[] = [];

        for (const node of result) {
          if ((node.rawTagName ?? '').toLowerCase() === PSEUDO_TEXT_TAG) {
            pseudoNodes.push(node);
            continue;
          }

          pseudoNodes.push(...wrapDirectTextNodes(node));
        }

        result = pseudoNodes;
        break;
      }
      case 'has': {
        const selector = filter.arg;

        if (result.length === 0) {
          break;
        }

        const parts = splitSelectorList(selector);
        result = result.filter((node) => matchesHasSelector(node, parts, xml, parseCache));
        break;
      }
      case 'not': {
        const selector = filter.arg;

        if (result.length === 0) {
          break;
        }

        const parts = splitSelectorList(selector);
        result = result.filter(
          (node) => !matchesElementSelector(node, parts, root, xml, parseCache),
        );
        break;
      }
      case 'attrprefix': {
        const prefix = filter.arg.toLowerCase();
        result = result.filter((node) =>
          Object.keys(node.attributes).some((key) => key.toLowerCase().startsWith(prefix)),
        );
        break;
      }
      case 'attrnot': {
        const key = filter.key ?? '';
        const expected = normalizeAttributeValue(filter.arg);
        result = result.filter((node) => expected !== (node.getAttribute(key) ?? '').toLowerCase());
        break;
      }
      case 'attrregex': {
        const key = filter.key ?? '';
        const regex = compilePseudoRegex(filter.arg);
        result = result.filter(
          (node) => node.hasAttribute(key) && regex.test(node.getAttribute(key) ?? ''),
        );
        break;
      }
      case 'tag': {
        const token = xml ? filter.arg : filter.arg.toLowerCase();
        result = result.filter((node) => {
          const rawTag = node.rawTagName ?? '';
          const tag = xml ? rawTag : rawTag.toLowerCase();

          if (token.startsWith('*|')) {
            const plain = token.slice(2);
            return tag === plain || tag.endsWith(`:${plain}`);
          }

          const wanted = token.replace(/\|/g, ':');
          return xml ? matchesXmlName(root, node, tag, wanted) : tag === wanted;
        });
        break;
      }
      default:
        break;
    }
  }

  return result;
}

/**
 * 元素级选择器匹配（用于 `:has(...)` / `:not(...)` 参数内的 Jsoup 专有伪类）。
 * 支持逗号分隔列表、后代/子元素/兄弟组合与复合选择器（含特殊伪类）；
 * 求值范围以内层同名选择器为准，与 Jsoup 的结构求值器一致。
 */
function matchesElementSelector(
  node: HtmlNode,
  parts: string[],
  selectionRoot: HtmlNode,
  xml: boolean,
  parseCache: SelectorParseCache,
): boolean {
  for (const part of parts) {
    const groups = getCompiledSelectorPart(part, parseCache);

    if (
      groups.length > 0 &&
      matchesGroupChain(node, groups, selectionRoot, xml, false, parseCache)
    ) {
      return true;
    }
  }

  return false;
}

/** 前序遍历 `node` 子树测试每个元素，命中即提前返回（等价 querySelectorAll('*').some） */
function hasDescendantMatch(
  node: HtmlNode,
  groups: CompiledSelectorPart,
  xml: boolean,
  parseCache: SelectorParseCache,
): boolean {
  const stack: HtmlNode[] = [];

  for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
    const child = node.childNodes[index];

    if (child && child.nodeType === 1) {
      stack.push(child as HtmlNode);
    }
  }

  while (stack.length > 0) {
    const candidate = stack.pop() as HtmlNode;

    if (matchesGroupChain(candidate, groups, node, xml, true, parseCache)) {
      return true;
    }

    for (let index = candidate.childNodes.length - 1; index >= 0; index -= 1) {
      const child = candidate.childNodes[index];

      if (child && child.nodeType === 1) {
        stack.push(child as HtmlNode);
      }
    }
  }

  return false;
}

/** `:has(arg)`：只支持后代与子元素（`>` 前缀）关系，参数内的特殊伪类同样走元素级谓词 */
function matchesHasSelector(
  node: HtmlNode,
  parts: string[],
  xml: boolean,
  parseCache: SelectorParseCache,
): boolean {
  for (const part of parts) {
    const groups = getCompiledSelectorPart(part, parseCache);
    const first = groups[0];

    if (!first || first.combinator === '+' || first.combinator === '~') {
      continue;
    }

    // 单段 `> sel` 的候选必为直接子元素；多段选择器（如 `> div span`）的末段可能在深层
    if (groups.length === 1 && first.combinator === '>') {
      if (
        node.children.some((child) => matchesCompoundSelector(child, first, node, xml, parseCache))
      ) {
        return true;
      }

      continue;
    }

    if (hasDescendantMatch(node, groups, xml, parseCache)) {
      return true;
    }
  }

  return false;
}

/**
 * 从最后一个分组向前回溯求值：分组之间按组合符找前一组的元素；
 * `anchor` 为 true（`:has` 场景）时把回溯限制在 boundary 子树内，且第一组带 `>` 前缀
 * 要求落在 boundary 的直接子元素上；`anchor` 为 false（`:not`）时不限制祖先链边界，
 * 允许选区根之上的祖先参与匹配。
 */
function matchesGroupChain(
  candidate: HtmlNode,
  groups: CompiledSelectorPart,
  boundary: HtmlNode,
  xml: boolean,
  anchor: boolean,
  parseCache: SelectorParseCache,
): boolean {
  const limit: HtmlNode | null = anchor ? boundary : null;
  const matchAt = (index: number, current: HtmlNode): boolean => {
    const group = groups[index];

    if (!group || (anchor && current === boundary)) {
      return false;
    }

    if (!matchesCompoundSelector(current, group, boundary, xml, parseCache)) {
      return false;
    }

    if (index === 0) {
      if (!anchor) {
        return true;
      }

      return group.combinator !== '>' || current.parentNode === boundary;
    }

    switch (group.combinator) {
      case '>': {
        const parent = current.parentNode as HtmlNode | null;

        if (parent === null || !isElementNode(parent) || parent === limit) {
          return false;
        }

        return matchAt(index - 1, parent);
      }

      case '+': {
        const previous = current.previousElementSibling as HtmlNode | null;

        if (previous === null || previous === limit) {
          return false;
        }

        return matchAt(index - 1, previous);
      }

      case '~': {
        let previous = current.previousElementSibling as HtmlNode | null;

        while (previous) {
          if (previous === limit) {
            break;
          }

          if (matchAt(index - 1, previous)) {
            return true;
          }

          previous = previous.previousElementSibling as HtmlNode | null;
        }

        return false;
      }

      default: {
        let parent = current.parentNode as HtmlNode | null;

        while (parent && isElementNode(parent)) {
          if (parent === limit) {
            break;
          }

          if (matchAt(index - 1, parent)) {
            return true;
          }

          parent = parent.parentNode as HtmlNode | null;
        }

        return false;
      }
    }
  };

  return matchAt(groups.length - 1, candidate);
}

/** 单个元素是否匹配复合选择器（基础部分走 css-select，特殊伪类走同一套谓词过滤器） */
function matchesCompoundSelector(
  node: HtmlNode,
  group: CompiledSelectorGroup,
  selectionRoot: HtmlNode,
  xml: boolean,
  parseCache: SelectorParseCache,
): boolean {
  if (group.base && !matchesStrict(node, group.base, xml)) {
    return false;
  }

  if (group.filters.length === 0) {
    return true;
  }

  return applyPseudoFilters([node], group.filters, selectionRoot, xml, parseCache).length > 0;
}

function selectSingleWithPseudo(root: HtmlNode, selector: string, xml = false): HtmlNode[] {
  const groups = parseSelectorGroups(selector);

  if (groups.length === 0) {
    return [];
  }

  const parseCache: SelectorParseCache = new Map();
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
          append(parent.children.filter((child) => matchesStrict(child, base, xml)));
          continue;
        }

        let sibling = parent.nextElementSibling;

        while (sibling) {
          if (matchesStrict(sibling, base, xml)) {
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
        const includeSelf = combinator === null && isElementNode(parent);

        if (!base) {
          if (includeSelf) {
            append([parent]);
          }

          append(parent.querySelectorAll('*'));
          continue;
        }

        if (includeSelf && matchesStrict(parent, base, xml)) {
          append([parent]);
        }

        append(querySelectorStrict(parent, base, xml));
      }
    }

    current = applyPseudoFilters(candidates, filters, root, xml, parseCache);

    if (current.length === 0) {
      return [];
    }
  }

  return current;
}

function selectWithPseudo(root: HtmlNode, selector: string, xml = false): HtmlNode[] {
  const seen = new Set<HtmlNode>();
  const results: HtmlNode[] = [];

  for (const item of splitSelectorList(selector)) {
    for (const node of selectSingleWithPseudo(root, item, xml)) {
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

  const xml = isXmlDocument(root);

  if (!xml && !hasSpecialPseudo(value)) {
    const descendants = querySelectorStrict(root, value);

    if (isElementNode(root) && matchesStrict(root, value)) {
      return [root, ...descendants];
    }

    return descendants;
  }

  return selectWithPseudo(root, value, xml);
}

/**
 * 规则解析路径的容错入口：非法选择器按空结果降级，避免一条坏规则中断整次搜索或详情解析。
 * JS 脚本桥仍直接使用 selectNodes，保持 Jsoup 的抛错语义。
 */
export function selectNodesLenient(root: HtmlNode, selector: string): HtmlNode[] {
  try {
    return selectNodes(root, selector);
  } catch (error) {
    if (error instanceof AppError && error.code === 'VALIDATION_FAILED') {
      return [];
    }

    throw error;
  }
}

/** Jsoup 判定为块级元素的标签（用于 Element.text() 在块边界补空格） */
const BLOCK_TAGS = new Set([
  'html',
  'head',
  'body',
  'frameset',
  'script',
  'noscript',
  'style',
  'meta',
  'link',
  'title',
  'frame',
  'noframes',
  'section',
  'nav',
  'aside',
  'hgroup',
  'header',
  'footer',
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'pre',
  'div',
  'blockquote',
  'hr',
  'address',
  'figure',
  'figcaption',
  'form',
  'fieldset',
  'ins',
  'del',
  's',
  'dl',
  'dt',
  'dd',
  'li',
  'table',
  'caption',
  'thead',
  'tfoot',
  'tbody',
  'colgroup',
  'col',
  'tr',
  'th',
  'td',
  'video',
  'audio',
  'canvas',
  'details',
  'menu',
  'plaintext',
  'template',
  'article',
  'main',
  'svg',
  'math',
  'center',
]);

/** Element.text()/ownText() 保留原始空白的父标签 */
const PRESERVE_WHITESPACE_TAGS = new Set(['pre', 'plaintext', 'title', 'textarea']);

function isActuallyWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\f' || ch === '\r' || ch === '\u00a0';
}

function isInvisibleChar(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;

  return (
    code === 0x200b || (code >= 0x200c && code <= 0x200f) || code === 0xfeff || code === 0x2060
  );
}

/** 节点自身或其祖先（最多 5 层）是否保留原始空白，对应 Jsoup Element.preserveWhitespace */
function preservesWhitespace(node: HtmlNode): boolean {
  let current: HtmlNode | null = node;
  let depth = 0;

  while (current && depth < 6) {
    if (PRESERVE_WHITESPACE_TAGS.has((current.rawTagName ?? '').toLowerCase())) {
      return true;
    }

    current = current.parentNode;
    depth += 1;
  }

  return false;
}

/** 判断累积文本的最后一个字符是否为空白 */
function lastCharIsWhitespace(acc: string[]): boolean {
  if (acc.length === 0) {
    return false;
  }

  const last = acc[acc.length - 1] ?? '';
  return last.length > 0 && isActuallyWhitespace(last[last.length - 1] ?? '');
}

/** 对应 Jsoup StringUtil.appendNormalisedWhitespace */
function appendNormalisedWhitespace(acc: string[], text: string, stripLeading: boolean): void {
  for (let offset = 0; offset < text.length; offset += 1) {
    const ch = text[offset] ?? '';

    if (isActuallyWhitespace(ch)) {
      if (
        (offset === 0 && stripLeading) ||
        (offset > 0 && isActuallyWhitespace(text[offset - 1] ?? '')) ||
        lastCharIsWhitespace(acc)
      ) {
        continue;
      }

      acc.push(' ');
    } else if (!isInvisibleChar(ch)) {
      acc.push(ch);
    }
  }
}

/** 元素文本（对应 Jsoup Element.text()）：跳过注释与 script/style 内容，折叠空白并在块边界补空格 */
export function textOf(node: HtmlNode): string {
  const rootTag = (node.rawTagName ?? '').toLowerCase();

  if (rootTag === 'script' || rootTag === 'style') {
    return '';
  }

  const acc: string[] = [];

  const walk = (current: HtmlNode) => {
    const preserveWhitespace = preservesWhitespace(current);

    current.childNodes.forEach((child) => {
      if (child.nodeType === 3) {
        const text = child.textContent ?? '';

        if (preserveWhitespace) {
          acc.push(text);
        } else {
          appendNormalisedWhitespace(acc, text, lastCharIsWhitespace(acc));
        }

        return;
      }

      if (child.nodeType !== 1) {
        return;
      }

      const element = child as HtmlNode;
      const tag = (element.rawTagName ?? '').toLowerCase();

      if (acc.length > 0 && (BLOCK_TAGS.has(tag) || tag === 'br') && !lastCharIsWhitespace(acc)) {
        acc.push(' ');
      }

      if (tag !== 'script' && tag !== 'style') {
        walk(element);
      }

      if (acc.length > 0 && BLOCK_TAGS.has(tag) && !lastCharIsWhitespace(acc)) {
        acc.push(' ');
      }
    });
  };

  walk(node);

  return acc.join('').trim();
}

/** 正文块级文本跳过的标签（对应 Rust collect_block_text） */
const PARAGRAPH_SKIP_TAGS = new Set(['script', 'style', 'noscript', 'iframe', 'template', 'svg']);

/** 正文块级文本视为分段的标签 */
const PARAGRAPH_BLOCK_TAGS = new Set([
  'p',
  'div',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'aside',
  'nav',
  'blockquote',
  'pre',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
  'dl',
  'dt',
  'dd',
  'figure',
  'figcaption',
  'form',
  'fieldset',
  'address',
  'hr',
  'center',
]);

/**
 * 正文专用文本（对应 Rust extract_block_text）：块级标签与 `<br>` 保留换行，
 * 每行折叠空白并过滤空行。其余字段仍使用 Element.text() 语义的 textOf。
 */
export function blockTextOf(node: HtmlNode): string {
  const rootTag = (node.rawTagName ?? '').toLowerCase();

  if (rootTag === 'script' || rootTag === 'style') {
    return '';
  }

  const parts: string[] = [];

  const walk = (current: HtmlNode) => {
    current.childNodes.forEach((child) => {
      if (child.nodeType === 3) {
        parts.push(child.textContent ?? '');
        return;
      }

      if (child.nodeType !== 1) {
        return;
      }

      const element = child as HtmlNode;
      const tag = (element.rawTagName ?? '').toLowerCase();

      if (PARAGRAPH_SKIP_TAGS.has(tag)) {
        return;
      }

      if (tag === 'br') {
        parts.push('\n');
        return;
      }

      const block = PARAGRAPH_BLOCK_TAGS.has(tag);

      if (block) {
        parts.push('\n');
      }

      walk(element);

      if (block) {
        parts.push('\n');
      }
    });
  };

  walk(node);

  return parts
    .join('')
    .split('\n')
    .map((line) => line.split(/\s+/).filter(Boolean).join(' '))
    .filter((line) => line.length > 0)
    .join('\n');
}

/** 节点自身的直接文本（不含子元素文本），对应 Jsoup ownText() */
export function ownTextOf(node: HtmlNode): string {
  const tag = (node.rawTagName ?? '').toLowerCase();

  if (tag === 'script' || tag === 'style') {
    return '';
  }

  const preserveWhitespace = preservesWhitespace(node);
  const acc: string[] = [];

  node.childNodes.forEach((child) => {
    if (child.nodeType === 3) {
      const text = child.textContent ?? '';

      if (preserveWhitespace) {
        acc.push(text);
      } else {
        appendNormalisedWhitespace(acc, text, lastCharIsWhitespace(acc));
      }

      return;
    }

    if (child.nodeType === 1) {
      const childTag = ((child as HtmlNode).rawTagName ?? '').toLowerCase();

      if (childTag === 'br' && acc.length > 0 && !lastCharIsWhitespace(acc)) {
        acc.push(' ');
      }
    }
  });

  return acc.join('').trim();
}

/** 首个有效文本字符：跳过 script/style、注释、空白与不可见字符，用于低成本判断条目文本是否以 { 或 [ 开头 */
export function firstTextCharOf(node: HtmlNode): string {
  const rootTag = (node.rawTagName ?? '').toLowerCase();

  if (rootTag === 'script' || rootTag === 'style') {
    return '';
  }

  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      const text = child.textContent ?? '';

      for (const ch of text) {
        if (/\s/.test(ch) || isInvisibleChar(ch)) {
          continue;
        }

        return ch;
      }

      continue;
    }

    if (child.nodeType !== 1) {
      continue;
    }

    const element = child as HtmlNode;
    const tag = (element.rawTagName ?? '').toLowerCase();

    if (tag === 'script' || tag === 'style') {
      continue;
    }

    const next = firstTextCharOf(element);

    if (next) {
      return next;
    }
  }

  return '';
}

/** 节点的直接文本节点，每个非空文本一行，对应 Legado 的 textNodes 输出 */
export function textNodesOf(node: HtmlNode): string {
  return node.childNodes
    .filter((child) => child.nodeType === 3)
    .map((child) => (child.textContent ?? '').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

/** 元素 HTML：先删除 script/style 再取完整 HTML，对应 Legado 的 html 提取 */
export function htmlOf(node: HtmlNode): string {
  const tag = (node.rawTagName ?? '').toLowerCase();

  // Legado 的 elements.select("script").remove() 会移除元素自身，选中脚本或样式节点时结果为空
  if (tag === 'script' || tag === 'style') {
    return '';
  }

  const html = node.outerHTML.trim();

  if (!/<\s*(?:script|style)\b/i.test(html)) {
    return html;
  }

  // clone 后再删除，避免修改原始 DOM 影响后续规则
  const clone = node.clone() as HtmlNode;
  clone.querySelectorAll('script, style').forEach((child) => child.remove());

  return clone.outerHTML.trim();
}

/** 元素的完整 HTML（保留 script/style），对应 Legado 的 all 输出 */
export function outerHtmlOf(node: HtmlNode): string {
  return node.outerHTML.trim();
}

/** 元素内部 HTML，对应 Jsoup Element.html()，供脚本桥使用 */
export function innerHtmlOf(node: HtmlNode): string {
  return node.innerHTML.trim();
}

/**
 * 元素数据（对应 Jsoup Element.data()）：收集元素自身的 script/style 内容与后代注释文本。
 * 空选择器规则（`@@` / `@CSS:`）按 Legado 回退到这份数据。
 */
export function dataOf(node: HtmlNode): string {
  const rootTag = (node.rawTagName ?? '').toLowerCase();

  if (rootTag === 'script' || rootTag === 'style') {
    return node.textContent;
  }

  const parts: string[] = [];

  const visit = (current: HtmlNode) => {
    const tag = (current.rawTagName ?? '').toLowerCase();

    if (tag === 'script' || tag === 'style') {
      parts.push(current.textContent);
      return;
    }

    current.childNodes.forEach((child) => {
      if (child.nodeType === 8) {
        parts.push(child.textContent ?? '');
      } else if (child.nodeType === 1) {
        visit(child as HtmlNode);
      }
    });
  };

  visit(node);
  return parts.join('');
}

export function attributeOf(node: HtmlNode, name: string): string | null {
  const value = node.getAttribute(name);
  // 对齐 Legado AnalyzeByJSoup：属性返回原文，不额外 trim（是否需要去空白由消费方决定）
  return typeof value === 'string' ? value : null;
}
