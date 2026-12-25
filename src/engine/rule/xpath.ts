import type { Node as ParserNode } from 'node-html-parser';

import {
  innerHtmlOf,
  isXmlDocument,
  matchesXmlName,
  outerHtmlOf,
  ownTextOf,
  xmlInstruction,
  xmlNamespaceUri,
  type HtmlNode,
} from './html';
import type { RuleVariables } from './ruleSyntax';
import { tryCompileJavaRegex } from './javaRegex';

/**
 * XPath 1.0 常用子集求值器。
 *
 * 书源里的 XPath 规则（`@xpath:` 或以 `/`、`//` 开头）直接作用于
 * node-html-parser 的节点树。支持位置路径、常用轴、谓词与 XPath 函数，
 * 以及 Legado/JsoupXpath 的轴扩展后缀（`::text`/`::ownText`/`::html`/
 * `::outerHtml`/`::allText`/`::textNodes`/`::node`）；字段节点上以 `/`
 * 绝对路径开头的规则按相对当前节点处理（对齐 Legado 的 JXNode.sel 语义）。
 * 语法错误或不支持的表达式返回空结果，不影响其它书源。
 */

type Axis =
  | 'child'
  | 'descendant'
  | 'descendant-or-self'
  | 'self'
  | 'parent'
  | 'ancestor'
  | 'ancestor-or-self'
  | 'attribute'
  | 'namespace'
  | 'following-sibling'
  | 'preceding-sibling'
  | 'following'
  | 'preceding';

type XNode =
  | { kind: 'document'; root: HtmlNode }
  | { kind: 'element'; node: HtmlNode }
  | { kind: 'text'; node: ParserNode }
  | { kind: 'comment'; node: ParserNode }
  | { kind: 'instruction'; node: ParserNode; target: string; data: string }
  | { kind: 'attribute'; owner: HtmlNode; name: string; value: string }
  | { kind: 'namespace'; owner: HtmlNode; prefix: string; uri: string };

type XValue =
  | { type: 'nodes'; nodes: XNode[] }
  | { type: 'string'; value: string }
  | { type: 'number'; value: number }
  | { type: 'boolean'; value: boolean };

/** 求值中遇到但未支持的 XPath 语义（仅记录，不改变结果），供调试与测试读取 */
const UNSUPPORTED_XPATH_RECORDS = new Set<string>();

export function getXPathUnsupportedRecords(): string[] {
  return [...UNSUPPORTED_XPATH_RECORDS];
}

export function resetXPathUnsupportedRecords(): void {
  UNSUPPORTED_XPATH_RECORDS.clear();
}

type NodeTest =
  | { type: 'any' }
  | { type: 'name'; name: string }
  | { type: 'node' }
  | { type: 'text' }
  | { type: 'comment' }
  | { type: 'processing-instruction'; target?: string };

interface PathStep {
  axis: Axis;
  test: NodeTest;
  predicates: XExpr[];
}

type BinaryOp =
  'or' | 'and' | '=' | '!=' | '<' | '<=' | '>' | '>=' | '+' | '-' | '*' | 'div' | 'mod' | '|';

type XExpr =
  | { type: 'binary'; op: BinaryOp; left: XExpr; right: XExpr }
  | { type: 'neg'; expr: XExpr }
  | { type: 'path'; absolute: boolean; base: XExpr | null; steps: PathStep[] }
  | { type: 'filter'; expr: XExpr; predicates: XExpr[] }
  | { type: 'call'; name: string; args: XExpr[] }
  | { type: 'literal'; value: string }
  | { type: 'number'; value: number }
  | { type: 'variable'; name: string };

interface XPathRuntime {
  root: HtmlNode;
  variables?: RuleVariables;
  rootNode: XNode;
  order: WeakMap<object, number>;
  allNodesCache?: XNode[];
  /** XML 模式：标签与属性名按大小写敏感匹配（HTML 模式保持小写本地名匹配） */
  xmlMode: boolean;
}

interface EvalEnv {
  runtime: XPathRuntime;
  context: XNode;
  position: number;
  size: number;
}

// ---------------------------------------------------------------------------
// DOM 适配
// ---------------------------------------------------------------------------

function isDocumentRootElement(node: HtmlNode): boolean {
  const raw = (node as unknown as { rawTagName?: string | null }).rawTagName;
  return raw === null || raw === undefined || raw === '';
}

function wrapHtmlNode(node: HtmlNode): XNode {
  if (isDocumentRootElement(node)) {
    return { kind: 'document', root: node };
  }

  return { kind: 'element', node };
}

function wrapParserNode(node: ParserNode): XNode | null {
  if (node.nodeType === 1) {
    return wrapHtmlNode(node as HtmlNode);
  }

  if (node.nodeType === 3) {
    return { kind: 'text', node };
  }

  if (node.nodeType === 8) {
    const instruction = xmlInstruction(node);
    if (instruction) return { kind: 'instruction', node, ...instruction };
    return { kind: 'comment', node };
  }

  return null;
}

function buildOrderMap(root: HtmlNode): WeakMap<object, number> {
  const order = new WeakMap<object, number>();
  let counter = 0;

  const visit = (node: ParserNode) => {
    order.set(node, counter);
    counter += 1;

    for (const child of node.childNodes ?? []) {
      visit(child);
    }
  };

  visit(root);

  return order;
}

const orderCaches = new WeakMap<HtmlNode, WeakMap<object, number>>();

function orderMapOf(document: HtmlNode): WeakMap<object, number> {
  const cached = orderCaches.get(document);

  if (cached) {
    return cached;
  }

  const order = buildOrderMap(document);
  orderCaches.set(document, order);

  return order;
}

function findTopRoot(node: HtmlNode): HtmlNode {
  let current = node;
  let parent = current.parentNode as HtmlNode | null;

  while (parent) {
    current = parent;
    parent = current.parentNode as HtmlNode | null;
  }

  return current;
}

function createRuntime(contextRoot: HtmlNode, variables?: RuleVariables): XPathRuntime {
  const document = isDocumentRootElement(contextRoot) ? contextRoot : findTopRoot(contextRoot);
  const rootNode: XNode = isDocumentRootElement(contextRoot)
    ? { kind: 'document', root: contextRoot }
    : { kind: 'element', node: contextRoot };

  return {
    root: contextRoot,
    variables,
    rootNode,
    order: orderMapOf(document),
    xmlMode: isXmlDocument(document),
  };
}

function orderOf(node: XNode, runtime: XPathRuntime): number {
  if (node.kind === 'attribute') {
    return (runtime.order.get(node.owner) ?? 0) + 0.5;
  }

  if (node.kind === 'namespace') {
    return (runtime.order.get(node.owner) ?? 0) + 0.75;
  }

  const target = node.kind === 'document' ? node.root : node.node;
  return runtime.order.get(target) ?? 0;
}

function nodeKey(node: XNode, runtime: XPathRuntime): string {
  const order = orderOf(node, runtime);

  if (node.kind === 'attribute') {
    const name = runtime.xmlMode ? node.name : node.name.toLowerCase();
    return `a:${order}:${name}`;
  }

  if (node.kind === 'namespace') {
    return `ns:${order}:${node.prefix}`;
  }

  return `${node.kind}:${order}`;
}

function sameNode(a: XNode, b: XNode, runtime: XPathRuntime): boolean {
  return nodeKey(a, runtime) === nodeKey(b, runtime);
}

function dedupeSort(nodes: XNode[], runtime: XPathRuntime): XNode[] {
  const map = new Map<string, XNode>();

  for (const node of nodes) {
    const key = nodeKey(node, runtime);

    if (!map.has(key)) {
      map.set(key, node);
    }
  }

  return [...map.values()].sort((a, b) => orderOf(a, runtime) - orderOf(b, runtime));
}

function childNodesOf(node: XNode): XNode[] {
  if (node.kind !== 'document' && node.kind !== 'element') {
    return [];
  }

  const source = node.kind === 'document' ? node.root : node.node;
  const result: XNode[] = [];

  for (const child of source.childNodes ?? []) {
    const wrapped = wrapParserNode(child);

    if (wrapped) {
      result.push(wrapped);
    }
  }

  return result;
}

function collectDescendants(node: XNode, out: XNode[]): void {
  for (const child of childNodesOf(node)) {
    out.push(child);
    collectDescendants(child, out);
  }
}

function parentOf(node: XNode): XNode | null {
  if (node.kind === 'attribute' || node.kind === 'namespace') {
    return wrapHtmlNode(node.owner);
  }

  if (node.kind === 'document') {
    return null;
  }

  const parent = node.node.parentNode;

  if (!parent) {
    return null;
  }

  return wrapParserNode(parent);
}

function ancestorsOf(node: XNode, includeSelf: boolean): XNode[] {
  const result: XNode[] = [];

  if (includeSelf) {
    result.push(node);
  }

  let current = parentOf(node);

  while (current) {
    result.push(current);
    current = parentOf(current);
  }

  return result;
}

function attributesOf(node: XNode): XNode[] {
  if (node.kind !== 'element') {
    return [];
  }

  const attributes = node.node.attributes ?? {};

  return Object.keys(attributes).map((name) => ({
    kind: 'attribute' as const,
    owner: node.node,
    name,
    value: String(attributes[name] ?? ''),
  }));
}

const XML_NAMESPACE_URI = 'http://www.w3.org/XML/1998/namespace';

/**
 * XPath namespace 轴近似：只在 XML 模式按元素及其祖先上的 `xmlns` / `xmlns:prefix` 属性
 * 收集在作用域内的命名空间节点（最近的声明生效，并补上始终存在的 `xml` 前缀）；
 * HTML 模式与非元素节点返回空。
 */
function namespaceNodesOf(node: XNode, runtime: XPathRuntime): XNode[] {
  if (!runtime.xmlMode || node.kind !== 'element') {
    return [];
  }

  const entries = new Map<string, string>();
  let current: XNode | null = node;

  while (current) {
    if (current.kind === 'element') {
      const attributes = current.node.attributes ?? {};

      for (const name of Object.keys(attributes)) {
        if (name === 'xmlns') {
          if (!entries.has('')) {
            entries.set('', String(attributes[name] ?? ''));
          }
        } else if (name.startsWith('xmlns:')) {
          const prefix = name.slice(6);

          if (!entries.has(prefix)) {
            entries.set(prefix, String(attributes[name] ?? ''));
          }
        }
      }
    }

    current = parentOf(current);
  }

  if (!entries.has('xml')) {
    entries.set('xml', XML_NAMESPACE_URI);
  }

  return [...entries.entries()]
    .filter(([, uri]) => uri)
    .map(([prefix, uri]) => ({
      kind: 'namespace' as const,
      owner: node.node,
      prefix,
      uri,
    }));
}

function siblingNodesOf(node: XNode, runtime: XPathRuntime, preceding: boolean): XNode[] {
  if (node.kind === 'document' || node.kind === 'attribute' || node.kind === 'namespace') {
    return [];
  }

  const parent = parentOf(node);

  if (!parent) {
    return [];
  }

  const siblings = childNodesOf(parent);
  const index = siblings.findIndex((item) => sameNode(item, node, runtime));

  if (index < 0) {
    return [];
  }

  return preceding ? siblings.slice(0, index).reverse() : siblings.slice(index + 1);
}

function allNodesOf(runtime: XPathRuntime): XNode[] {
  if (runtime.allNodesCache) {
    return runtime.allNodesCache;
  }

  const result: XNode[] = [];
  const walk = (node: XNode) => {
    result.push(node);

    for (const child of childNodesOf(node)) {
      walk(child);
    }
  };

  walk(runtime.rootNode);
  runtime.allNodesCache = result;

  return result;
}

function isDescendantOf(candidate: XNode, ancestor: XNode, runtime: XPathRuntime): boolean {
  const ancestorKey = nodeKey(ancestor, runtime);
  let current = parentOf(candidate);

  while (current) {
    if (nodeKey(current, runtime) === ancestorKey) {
      return true;
    }

    current = parentOf(current);
  }

  return false;
}

function followingAxis(node: XNode, runtime: XPathRuntime, preceding: boolean): XNode[] {
  const base =
    node.kind === 'attribute' || node.kind === 'namespace' ? wrapHtmlNode(node.owner) : node;
  const baseOrder = orderOf(base, runtime);
  const all = allNodesOf(runtime);
  const result: XNode[] = [];

  const iterate = preceding ? [...all].reverse() : all;

  for (const candidate of iterate) {
    const order = orderOf(candidate, runtime);

    if (preceding ? order >= baseOrder : order <= baseOrder) {
      continue;
    }

    if (isDescendantOf(candidate, base, runtime)) {
      continue;
    }

    if (preceding && isDescendantOf(base, candidate, runtime)) {
      continue;
    }

    result.push(candidate);
  }

  return result;
}

function axisNodes(node: XNode, axis: Axis, runtime: XPathRuntime): XNode[] {
  switch (axis) {
    case 'self':
      return [node];

    case 'child':
      return childNodesOf(node);

    case 'descendant': {
      const result: XNode[] = [];
      collectDescendants(node, result);
      return result;
    }

    case 'descendant-or-self': {
      const result: XNode[] = [node];
      collectDescendants(node, result);
      return result;
    }

    case 'parent': {
      const parent = parentOf(node);
      return parent ? [parent] : [];
    }

    case 'ancestor':
      return ancestorsOf(node, false);

    case 'ancestor-or-self':
      return ancestorsOf(node, true);

    case 'attribute':
      return attributesOf(node);

    case 'namespace':
      return namespaceNodesOf(node, runtime);

    case 'following-sibling':
      return siblingNodesOf(node, runtime, false);

    case 'preceding-sibling':
      return siblingNodesOf(node, runtime, true);

    case 'following':
      return followingAxis(node, runtime, false);

    case 'preceding':
      return followingAxis(node, runtime, true);

    default:
      return [];
  }
}

function stringValue(node: XNode): string {
  switch (node.kind) {
    case 'attribute':
      return node.value;

    case 'namespace':
      return node.uri;

    case 'instruction':
      return node.data;

    case 'text':
    case 'comment':
      return node.node.textContent ?? '';

    case 'element':
      return node.node.textContent ?? '';

    case 'document':
      return node.root.textContent ?? '';
  }
}

function outputString(node: XNode): string {
  return stringValue(node).trim();
}

function elementName(node: HtmlNode, preserveCase = false): string {
  const raw = node.rawTagName ?? '';
  return preserveCase ? raw : raw.toLowerCase();
}

function getAttributeValue(node: HtmlNode, name: string, caseSensitive = false): string | null {
  const attributes = node.attributes ?? {};
  const lower = name.toLowerCase();

  for (const key of Object.keys(attributes)) {
    if (caseSensitive ? key === name : key.toLowerCase() === lower) {
      return String(attributes[key] ?? '');
    }
  }

  return null;
}

function matchesNodeTest(node: XNode, test: NodeTest, axis: Axis, runtime: XPathRuntime): boolean {
  if (test.type === 'node') {
    return true;
  }

  if (test.type === 'text') {
    return node.kind === 'text';
  }

  if (test.type === 'comment') {
    return node.kind === 'comment';
  }

  if (test.type === 'processing-instruction') {
    return (
      node.kind === 'instruction' && (test.target === undefined || node.target === test.target)
    );
  }

  const attributeAxis = axis === 'attribute';
  const namespaceAxis = axis === 'namespace';

  if (test.type === 'any') {
    if (namespaceAxis) {
      return node.kind === 'namespace';
    }

    return attributeAxis ? node.kind === 'attribute' : node.kind === 'element';
  }

  if (runtime.xmlMode) {
    const wanted = test.name;

    if (namespaceAxis) {
      return node.kind === 'namespace' && node.prefix === wanted;
    }

    if (attributeAxis) {
      return (
        node.kind === 'attribute' &&
        matchesXmlName(runtime.root, node.owner, node.name, wanted, true)
      );
    }

    if (node.kind !== 'element') {
      return false;
    }

    const actual = elementName(node.node, true);

    return matchesXmlName(runtime.root, node.node, actual, wanted);
  }

  const wanted = test.name.toLowerCase();

  if (namespaceAxis) {
    return node.kind === 'namespace' && node.prefix.toLowerCase() === wanted;
  }

  if (attributeAxis) {
    return node.kind === 'attribute' && node.name.toLowerCase() === wanted;
  }

  if (node.kind !== 'element') {
    return false;
  }

  const actual = elementName(node.node);

  if (actual === wanted) {
    return true;
  }

  const colon = wanted.indexOf(':');
  return colon >= 0 && actual === wanted.slice(colon + 1);
}

// ---------------------------------------------------------------------------
// 词法
// ---------------------------------------------------------------------------

interface Token {
  type: 'name' | 'number' | 'string' | 'symbol' | 'eof';
  value: string;
}

const TWO_CHAR_SYMBOLS = new Set(['//', '..', '::', '!=', '<=', '>=']);
const ONE_CHAR_SYMBOLS = new Set([
  '/',
  '.',
  '@',
  '[',
  ']',
  '(',
  ')',
  ',',
  '|',
  '+',
  '-',
  '=',
  '<',
  '>',
  '*',
  '$',
]);

function isNameStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch) || ch.charCodeAt(0) > 0x7f;
}

function isNameChar(ch: string): boolean {
  return /[A-Za-z0-9_.-]/.test(ch) || ch.charCodeAt(0) > 0x7f;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < source.length) {
    const ch = source[index] ?? '';

    if (/\s/.test(ch)) {
      index += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      let value = '';
      index += 1;

      while (index < source.length && source[index] !== quote) {
        value += source[index];
        index += 1;
      }

      if (index < source.length) {
        index += 1;
      }

      tokens.push({ type: 'string', value });
      continue;
    }

    if (isNameStart(ch)) {
      let value = ch;
      index += 1;

      while (index < source.length) {
        const current = source[index] ?? '';

        if (isNameChar(current)) {
          value += current;
          index += 1;
          continue;
        }

        if (current === ':' && source[index + 1] !== ':' && source[index + 1] !== undefined) {
          value += current;
          index += 1;
          continue;
        }

        break;
      }

      tokens.push({ type: 'name', value });
      continue;
    }

    const numberMatch = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(source.slice(index));

    if (numberMatch) {
      tokens.push({ type: 'number', value: numberMatch[0] });
      index += numberMatch[0].length;
      continue;
    }

    const pair = source.slice(index, index + 2);

    if (TWO_CHAR_SYMBOLS.has(pair)) {
      tokens.push({ type: 'symbol', value: pair });
      index += 2;
      continue;
    }

    if (ONE_CHAR_SYMBOLS.has(ch)) {
      tokens.push({ type: 'symbol', value: ch });
      index += 1;
      continue;
    }

    throw new Error(`Unexpected character in XPath: ${ch}`);
  }

  tokens.push({ type: 'eof', value: '' });

  return tokens;
}

// ---------------------------------------------------------------------------
// 语法
// ---------------------------------------------------------------------------

const AXES = new Set<Axis>([
  'child',
  'descendant',
  'descendant-or-self',
  'self',
  'parent',
  'ancestor',
  'ancestor-or-self',
  'attribute',
  'namespace',
  'following-sibling',
  'preceding-sibling',
  'following',
  'preceding',
]);

const NODE_TYPE_TESTS = new Set(['node', 'text', 'comment', 'processing-instruction']);

class XPathParser {
  private readonly tokens: Token[];
  private index = 0;

  constructor(source: string) {
    this.tokens = tokenize(source);
  }

  parse(): XExpr {
    const expr = this.parseOr();

    if (this.peek().type !== 'eof') {
      throw new Error(`Unexpected token in XPath: ${this.peek().value}`);
    }

    return expr;
  }

  private peek(offset = 0): Token {
    return this.tokens[this.index + offset] ?? { type: 'eof', value: '' };
  }

  private next(): Token {
    const token = this.peek();
    this.index += 1;
    return token;
  }

  private isSymbol(value: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token.type === 'symbol' && token.value === value;
  }

  private isKeyword(value: string): boolean {
    const token = this.peek();
    return token.type === 'name' && token.value.toLowerCase() === value;
  }

  private matchSymbol(value: string): boolean {
    if (this.isSymbol(value)) {
      this.index += 1;
      return true;
    }

    return false;
  }

  private expectSymbol(value: string): void {
    if (!this.matchSymbol(value)) {
      throw new Error(`Expected ${value} in XPath near ${this.peek().value}`);
    }
  }

  private parseOr(): XExpr {
    let left = this.parseAnd();

    while (this.isKeyword('or')) {
      this.next();
      left = { type: 'binary', op: 'or', left, right: this.parseAnd() };
    }

    return left;
  }

  private parseAnd(): XExpr {
    let left = this.parseEquality();

    while (this.isKeyword('and')) {
      this.next();
      left = { type: 'binary', op: 'and', left, right: this.parseEquality() };
    }

    return left;
  }

  private parseEquality(): XExpr {
    let left = this.parseRelational();

    while (this.isSymbol('=') || this.isSymbol('!=')) {
      const op = this.next().value as BinaryOp;
      left = { type: 'binary', op, left, right: this.parseRelational() };
    }

    return left;
  }

  private parseRelational(): XExpr {
    let left = this.parseAdditive();

    while (this.isSymbol('<') || this.isSymbol('>') || this.isSymbol('<=') || this.isSymbol('>=')) {
      const op = this.next().value as BinaryOp;
      left = { type: 'binary', op, left, right: this.parseAdditive() };
    }

    return left;
  }

  private parseAdditive(): XExpr {
    let left = this.parseMultiplicative();

    while (this.isSymbol('+') || this.isSymbol('-')) {
      const op = this.next().value as BinaryOp;
      left = { type: 'binary', op, left, right: this.parseMultiplicative() };
    }

    return left;
  }

  private parseMultiplicative(): XExpr {
    let left = this.parseUnary();

    while (this.isSymbol('*') || this.isKeyword('div') || this.isKeyword('mod')) {
      const token = this.next();
      const op = (token.type === 'symbol' ? '*' : token.value.toLowerCase()) as BinaryOp;
      left = { type: 'binary', op, left, right: this.parseUnary() };
    }

    return left;
  }

  private parseUnary(): XExpr {
    if (this.matchSymbol('-')) {
      return { type: 'neg', expr: this.parseUnary() };
    }

    return this.parseUnion();
  }

  private parseUnion(): XExpr {
    let left = this.parsePathOrFilter();

    while (this.matchSymbol('|')) {
      left = { type: 'binary', op: '|', left, right: this.parsePathOrFilter() };
    }

    return left;
  }

  private startsFilterExpr(): boolean {
    const token = this.peek();

    if (token.type === 'symbol') {
      return token.value === '(' || token.value === '$';
    }

    if (token.type === 'string' || token.type === 'number') {
      return true;
    }

    if (token.type === 'name' && this.isSymbol('(', 1)) {
      return !NODE_TYPE_TESTS.has(token.value.toLowerCase());
    }

    return false;
  }

  private parsePathOrFilter(): XExpr {
    if (this.startsFilterExpr()) {
      const primary = this.parsePrimary();
      const predicates = this.parsePredicates();
      let expr: XExpr =
        predicates.length > 0 ? { type: 'filter', expr: primary, predicates } : primary;

      if (this.isSymbol('/') || this.isSymbol('//')) {
        const steps: PathStep[] = [];

        while (this.isSymbol('/') || this.isSymbol('//')) {
          if (this.matchSymbol('//')) {
            steps.push(descendantOrSelfStep());
          } else {
            this.next();
          }

          steps.push(this.parseStep());
        }

        expr = { type: 'path', absolute: false, base: expr, steps };
      }

      return expr;
    }

    return this.parseLocationPath();
  }

  private parseLocationPath(): XExpr {
    let absolute = false;
    const steps: PathStep[] = [];

    if (this.matchSymbol('//')) {
      absolute = true;
      steps.push(descendantOrSelfStep());

      if (this.canStartStep()) {
        steps.push(this.parseStep());
      }
    } else if (this.matchSymbol('/')) {
      absolute = true;

      if (this.canStartStep()) {
        steps.push(this.parseStep());
      }
    } else {
      steps.push(this.parseStep());
    }

    while (true) {
      if (this.matchSymbol('//')) {
        steps.push(descendantOrSelfStep());
        steps.push(this.parseStep());
        continue;
      }

      if (this.matchSymbol('/')) {
        steps.push(this.parseStep());
        continue;
      }

      break;
    }

    return { type: 'path', absolute, base: null, steps };
  }

  private canStartStep(): boolean {
    const token = this.peek();

    if (token.type === 'name') {
      return true;
    }

    return (
      token.type === 'symbol' &&
      (token.value === '.' || token.value === '..' || token.value === '@' || token.value === '*')
    );
  }

  private parseStep(): PathStep {
    if (this.matchSymbol('.')) {
      return { axis: 'self', test: { type: 'node' }, predicates: [] };
    }

    if (this.matchSymbol('..')) {
      return { axis: 'parent', test: { type: 'node' }, predicates: [] };
    }

    let axis: Axis = 'child';

    if (this.matchSymbol('@')) {
      axis = 'attribute';
    } else if (this.peek().type === 'name' && this.isSymbol('::', 1)) {
      const axisName = this.next().value.toLowerCase() as Axis;
      this.next();

      if (!AXES.has(axisName)) {
        throw new Error(`Unsupported XPath axis: ${axisName}`);
      }

      axis = axisName;
    }

    const test = this.parseNodeTest();
    const predicates = this.parsePredicates();

    return { axis, test, predicates };
  }

  private parseNodeTest(): NodeTest {
    if (this.matchSymbol('*')) {
      return { type: 'any' };
    }

    const token = this.peek();

    if (token.type !== 'name') {
      throw new Error(`Expected node test in XPath near ${token.value}`);
    }

    this.next();

    if (this.matchSymbol('(')) {
      const name = token.value.toLowerCase();

      if (name === 'processing-instruction') {
        const target = this.peek().type === 'string' ? this.next().value : undefined;
        this.expectSymbol(')');
        return { type: 'processing-instruction', target };
      }

      this.expectSymbol(')');

      if (name === 'node' || name === 'text' || name === 'comment') {
        return { type: name };
      }

      throw new Error(`Unsupported node test in XPath: ${token.value}`);
    }

    return { type: 'name', name: token.value };
  }

  private parsePredicates(): XExpr[] {
    const predicates: XExpr[] = [];

    while (this.matchSymbol('[')) {
      predicates.push(this.parseOr());
      this.expectSymbol(']');
    }

    return predicates;
  }

  private parsePrimary(): XExpr {
    const token = this.peek();

    if (token.type === 'string') {
      this.next();
      return { type: 'literal', value: token.value };
    }

    if (token.type === 'number') {
      this.next();
      return { type: 'number', value: Number.parseFloat(token.value) };
    }

    if (this.matchSymbol('(')) {
      const expr = this.parseOr();
      this.expectSymbol(')');
      return expr;
    }

    if (this.matchSymbol('$')) {
      const name = this.next();
      return { type: 'variable', name: name.value };
    }

    if (token.type === 'name' && this.isSymbol('(', 1)) {
      this.next();
      this.next();

      const args: XExpr[] = [];

      if (!this.isSymbol(')')) {
        args.push(this.parseOr());

        while (this.matchSymbol(',')) {
          args.push(this.parseOr());
        }
      }

      this.expectSymbol(')');

      return { type: 'call', name: token.value.toLowerCase(), args };
    }

    throw new Error(`Unexpected token in XPath expression: ${token.value}`);
  }
}

function descendantOrSelfStep(): PathStep {
  return { axis: 'descendant-or-self', test: { type: 'node' }, predicates: [] };
}

// ---------------------------------------------------------------------------
// 求值：类型转换与比较
// ---------------------------------------------------------------------------

function nodesValue(nodes: XNode[]): XValue {
  return { type: 'nodes', nodes };
}

function stringValueOf(value: XValue): string {
  switch (value.type) {
    case 'string':
      return value.value;

    case 'number':
      return Number.isNaN(value.value)
        ? 'NaN'
        : value.value === Infinity
          ? 'Infinity'
          : value.value === -Infinity
            ? '-Infinity'
            : Object.is(value.value, -0)
              ? '0'
              : String(value.value);

    case 'boolean':
      return value.value ? 'true' : 'false';

    case 'nodes':
      return value.nodes.length > 0 ? stringValue(value.nodes[0] as XNode) : '';
  }
}

function parseXPathNumber(text: string): number {
  const trimmed = text.trim();

  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) {
    return Number.NaN;
  }

  return Number.parseFloat(trimmed);
}

function numberOf(value: XValue): number {
  switch (value.type) {
    case 'number':
      return value.value;

    case 'boolean':
      return value.value ? 1 : 0;

    case 'string':
      return parseXPathNumber(value.value);

    case 'nodes':
      return parseXPathNumber(stringValueOf(value));
  }
}

function booleanOf(value: XValue): boolean {
  switch (value.type) {
    case 'boolean':
      return value.value;

    case 'number':
      return value.value !== 0 && !Number.isNaN(value.value);

    case 'string':
      return value.value.length > 0;

    case 'nodes':
      return value.nodes.length > 0;
  }
}

function compareEquality(left: XValue, right: XValue, notEqual: boolean): boolean {
  if (left.type === 'nodes' && right.type === 'nodes') {
    return left.nodes.some((a) =>
      right.nodes.some((b) => {
        const equal = stringValue(a) === stringValue(b);
        return notEqual ? !equal : equal;
      }),
    );
  }

  if (left.type === 'nodes' || right.type === 'nodes') {
    const nodeSet = left.type === 'nodes' ? left : right.type === 'nodes' ? right : null;

    if (!nodeSet) {
      return false;
    }

    const other = left.type === 'nodes' ? right : left;

    if (other.type === 'boolean') {
      const actual = booleanOf(nodeSet);
      return notEqual ? actual !== other.value : actual === other.value;
    }

    if (other.type === 'number') {
      return nodeSet.nodes.some((node) => {
        const actual = parseXPathNumber(stringValue(node));
        return notEqual ? actual !== other.value : actual === other.value;
      });
    }

    const expected = stringValueOf(other);

    return nodeSet.nodes.some((node) => {
      const actual = stringValue(node);
      return notEqual ? actual !== expected : actual === expected;
    });
  }

  if (left.type === 'boolean' || right.type === 'boolean') {
    const a = booleanOf(left);
    const b = booleanOf(right);
    return notEqual ? a !== b : a === b;
  }

  if (left.type === 'number' || right.type === 'number') {
    const a = numberOf(left);
    const b = numberOf(right);
    return notEqual ? a !== b : a === b;
  }

  const a = stringValueOf(left);
  const b = stringValueOf(right);
  return notEqual ? a !== b : a === b;
}

type RelationalOp = '<' | '<=' | '>' | '>=';

function compareRelationalNumbers(left: number, right: number, op: RelationalOp): boolean {
  switch (op) {
    case '<':
      return left < right;

    case '<=':
      return left <= right;

    case '>':
      return left > right;

    case '>=':
      return left >= right;
  }
}

function compareRelational(left: XValue, right: XValue, op: RelationalOp): boolean {
  if (left.type === 'nodes' && right.type === 'nodes') {
    return left.nodes.some((a) =>
      right.nodes.some((b) =>
        compareRelationalNumbers(
          parseXPathNumber(stringValue(a)),
          parseXPathNumber(stringValue(b)),
          op,
        ),
      ),
    );
  }

  if (left.type === 'nodes') {
    const rightNumber = numberOf(right);
    return left.nodes.some((node) =>
      compareRelationalNumbers(parseXPathNumber(stringValue(node)), rightNumber, op),
    );
  }

  if (right.type === 'nodes') {
    const leftNumber = numberOf(left);
    return right.nodes.some((node) =>
      compareRelationalNumbers(leftNumber, parseXPathNumber(stringValue(node)), op),
    );
  }

  return compareRelationalNumbers(numberOf(left), numberOf(right), op);
}

// ---------------------------------------------------------------------------
// 求值：函数
// ---------------------------------------------------------------------------

function contextString(env: EvalEnv): string {
  return stringValue(env.context);
}

function compileFunctionRegex(pattern: string): RegExp | null {
  return tryCompileJavaRegex(pattern);
}

function evaluateFunction(name: string, args: XExpr[], env: EvalEnv): XValue {
  const evalArg = (index: number): XValue | undefined => {
    const expr = args[index];
    return expr ? evaluateExpr(expr, env) : undefined;
  };

  const first = evalArg(0);

  switch (name) {
    case 'position':
      return { type: 'number', value: env.position };

    case 'last':
      return { type: 'number', value: env.size };

    case 'count':
      return { type: 'number', value: first?.type === 'nodes' ? first.nodes.length : 0 };

    case 'id': {
      const ids = new Set<string>();

      if (first?.type === 'nodes') {
        for (const node of first.nodes) {
          for (const part of stringValue(node).trim().split(/\s+/)) {
            if (part) {
              ids.add(part);
            }
          }
        }
      } else if (first) {
        for (const part of stringValueOf(first).trim().split(/\s+/)) {
          if (part) {
            ids.add(part);
          }
        }
      }

      const matches: XNode[] = [];

      for (const node of allNodesOf(env.runtime)) {
        if (node.kind !== 'element') {
          continue;
        }

        const id = getAttributeValue(node.node, 'id', env.runtime.xmlMode);

        if (id !== null && ids.has(id.trim())) {
          matches.push(node);
        }
      }

      return nodesValue(dedupeSort(matches, env.runtime));
    }

    case 'local-name':
    case 'name': {
      const target =
        first === undefined ? env.context : first.type === 'nodes' ? first.nodes[0] : undefined;

      if (!target) {
        return { type: 'string', value: '' };
      }

      if (target.kind === 'element') {
        const actual = elementName(target.node, env.runtime.xmlMode);
        const colon = actual.indexOf(':');
        return {
          type: 'string',
          value: name === 'name' ? actual : colon >= 0 ? actual.slice(colon + 1) : actual,
        };
      }

      if (target.kind === 'attribute') {
        const actual = env.runtime.xmlMode ? target.name : target.name.toLowerCase();
        return {
          type: 'string',
          value: name === 'name' ? actual : actual.slice(actual.indexOf(':') + 1),
        };
      }

      if (target.kind === 'instruction') return { type: 'string', value: target.target };

      // XPath 1.0：namespace 节点的 name() / local-name() 都返回前缀
      if (target.kind === 'namespace') {
        return { type: 'string', value: target.prefix };
      }

      return { type: 'string', value: '' };
    }

    case 'namespace-uri': {
      const target =
        first === undefined ? env.context : first.type === 'nodes' ? first.nodes[0] : undefined;

      if (target?.kind === 'namespace') {
        return { type: 'string', value: target.uri };
      }
      if (env.runtime.xmlMode && target?.kind === 'element') {
        return {
          type: 'string',
          value: xmlNamespaceUri(target.node, elementName(target.node, true)),
        };
      }
      if (env.runtime.xmlMode && target?.kind === 'attribute') {
        return { type: 'string', value: xmlNamespaceUri(target.owner, target.name, true) };
      }
      return { type: 'string', value: '' };
    }

    case 'lang': {
      const wanted = (first ? stringValueOf(first) : '').trim().toLowerCase();

      if (!wanted) {
        return { type: 'boolean', value: false };
      }

      let current: XNode | null =
        env.context.kind === 'attribute' || env.context.kind === 'namespace'
          ? wrapHtmlNode(env.context.owner)
          : env.context;

      if (current.kind === 'text' || current.kind === 'comment') {
        current = parentOf(current);
      }

      while (current) {
        if (current.kind === 'element') {
          const value = getAttributeValue(current.node, 'xml:lang', env.runtime.xmlMode);

          if (value !== null && value.trim().length > 0) {
            const actual = value.trim().toLowerCase();
            return {
              type: 'boolean',
              value: actual === wanted || actual.startsWith(`${wanted}-`),
            };
          }
        }

        current = parentOf(current);
      }

      return { type: 'boolean', value: false };
    }

    case 'string':
      return {
        type: 'string',
        value: first === undefined ? contextString(env) : stringValueOf(first),
      };

    case 'concat': {
      let output = '';

      for (let index = 0; index < args.length; index += 1) {
        const value = evalArg(index);
        output += value ? stringValueOf(value) : '';
      }

      return { type: 'string', value: output };
    }

    case 'starts-with': {
      const haystack = first ? stringValueOf(first) : '';
      const second = evalArg(1);
      const needle = second ? stringValueOf(second) : '';
      return { type: 'boolean', value: haystack.startsWith(needle) };
    }

    case 'ends-with': {
      const haystack = first ? stringValueOf(first) : '';
      const second = evalArg(1);
      const needle = second ? stringValueOf(second) : '';
      return { type: 'boolean', value: haystack.endsWith(needle) };
    }

    case 'contains': {
      const haystack = first ? stringValueOf(first) : '';
      const second = evalArg(1);
      const needle = second ? stringValueOf(second) : '';
      return { type: 'boolean', value: haystack.includes(needle) };
    }

    case 'substring-before': {
      const haystack = first ? stringValueOf(first) : '';
      const second = evalArg(1);
      const needle = second ? stringValueOf(second) : '';
      const index = haystack.indexOf(needle);
      return { type: 'string', value: index < 0 ? '' : haystack.slice(0, index) };
    }

    case 'substring-after': {
      const haystack = first ? stringValueOf(first) : '';
      const second = evalArg(1);
      const needle = second ? stringValueOf(second) : '';
      const index = haystack.indexOf(needle);
      return { type: 'string', value: index < 0 ? '' : haystack.slice(index + needle.length) };
    }

    case 'substring': {
      const source = Array.from(first ? stringValueOf(first) : '');
      const startArg = evalArg(1);
      const lengthArg = evalArg(2);
      const start = startArg ? Math.round(numberOf(startArg)) : 1;
      const length = lengthArg ? Math.round(numberOf(lengthArg)) : Infinity;

      if (Number.isNaN(start) || Number.isNaN(length)) {
        return { type: 'string', value: '' };
      }

      const end = start + length;
      return {
        type: 'string',
        value: source
          .filter((_, position) => {
            const cursor = position + 1;
            return cursor >= start && cursor < end;
          })
          .join(''),
      };
    }

    case 'string-length': {
      const text = first === undefined ? contextString(env) : stringValueOf(first);
      return { type: 'number', value: Array.from(text).length };
    }

    case 'normalize-space': {
      const text = first === undefined ? contextString(env) : stringValueOf(first);
      return { type: 'string', value: text.replace(/\s+/g, ' ').trim() };
    }

    case 'translate': {
      const source = Array.from(first ? stringValueOf(first) : '');
      const second = evalArg(1);
      const third = evalArg(2);
      const from = Array.from(second ? stringValueOf(second) : '');
      const to = Array.from(third ? stringValueOf(third) : '');
      let output = '';

      for (const ch of source) {
        const index = from.indexOf(ch);

        if (index < 0) {
          output += ch;
        } else if (index < to.length) {
          output += to[index];
        }
      }

      return { type: 'string', value: output };
    }

    case 'boolean':
      return { type: 'boolean', value: first ? booleanOf(first) : false };

    case 'not':
      return { type: 'boolean', value: first ? !booleanOf(first) : true };

    case 'true':
      return { type: 'boolean', value: true };

    case 'false':
      return { type: 'boolean', value: false };

    case 'number':
      return {
        type: 'number',
        value: first === undefined ? parseXPathNumber(contextString(env)) : numberOf(first),
      };

    case 'sum': {
      if (first?.type !== 'nodes') {
        return { type: 'number', value: Number.NaN };
      }

      let total = 0;

      for (const node of first.nodes) {
        total += parseXPathNumber(stringValue(node));
      }

      return { type: 'number', value: total };
    }

    case 'round': {
      const value = first ? numberOf(first) : Number.NaN;
      return { type: 'number', value: Number.isFinite(value) ? Math.round(value) : value };
    }

    case 'floor': {
      const value = first ? numberOf(first) : Number.NaN;
      return { type: 'number', value: Math.floor(value) };
    }

    case 'ceiling': {
      const value = first ? numberOf(first) : Number.NaN;
      return { type: 'number', value: Math.ceil(value) };
    }

    case 'lower-case':
      return {
        type: 'string',
        value: (first ? stringValueOf(first) : contextString(env)).toLowerCase(),
      };

    case 'upper-case':
      return {
        type: 'string',
        value: (first ? stringValueOf(first) : contextString(env)).toUpperCase(),
      };

    case 'matches': {
      const text = first ? stringValueOf(first) : '';
      const second = evalArg(1);
      const pattern = second ? stringValueOf(second) : '';
      const regex = compileFunctionRegex(pattern);
      return { type: 'boolean', value: regex ? regex.test(text) : false };
    }

    default:
      return { type: 'string', value: '' };
  }
}

// ---------------------------------------------------------------------------
// 求值：表达式与路径
// ---------------------------------------------------------------------------

function matchesPredicate(value: XValue, position: number): boolean {
  if (value.type === 'number') {
    return value.value === position;
  }

  return booleanOf(value);
}

function evaluateFilter(expr: Extract<XExpr, { type: 'filter' }>, env: EvalEnv): XValue {
  const value = evaluateExpr(expr.expr, env);

  if (value.type !== 'nodes') {
    return value;
  }

  let nodes = dedupeSort(value.nodes, env.runtime);

  for (const predicate of expr.predicates) {
    const size = nodes.length;
    nodes = nodes.filter((node, index) => {
      const result = evaluateExpr(predicate, {
        runtime: env.runtime,
        context: node,
        position: index + 1,
        size,
      });

      return matchesPredicate(result, index + 1);
    });
  }

  return nodesValue(nodes);
}

function evaluatePath(expr: Extract<XExpr, { type: 'path' }>, env: EvalEnv): XValue {
  let current: XNode[];

  if (expr.absolute) {
    current = [env.runtime.rootNode];
  } else if (expr.base) {
    const baseValue = evaluateExpr(expr.base, env);

    if (baseValue.type !== 'nodes') {
      return nodesValue([]);
    }

    current = baseValue.nodes;
  } else {
    current = [env.context];
  }

  for (const step of expr.steps) {
    const next: XNode[] = [];

    for (const contextNode of current) {
      let candidates = axisNodes(contextNode, step.axis, env.runtime).filter((node) =>
        matchesNodeTest(node, step.test, step.axis, env.runtime),
      );

      for (const predicate of step.predicates) {
        const size = candidates.length;
        candidates = candidates.filter((node, index) => {
          const result = evaluateExpr(predicate, {
            runtime: env.runtime,
            context: node,
            position: index + 1,
            size,
          });

          return matchesPredicate(result, index + 1);
        });
      }

      next.push(...candidates);
    }

    current = dedupeSort(next, env.runtime);

    if (current.length === 0) {
      break;
    }
  }

  return nodesValue(current);
}

function evaluateBinary(expr: Extract<XExpr, { type: 'binary' }>, env: EvalEnv): XValue {
  const { op } = expr;

  if (op === 'or') {
    return {
      type: 'boolean',
      value: booleanOf(evaluateExpr(expr.left, env)) || booleanOf(evaluateExpr(expr.right, env)),
    };
  }

  if (op === 'and') {
    return {
      type: 'boolean',
      value: booleanOf(evaluateExpr(expr.left, env)) && booleanOf(evaluateExpr(expr.right, env)),
    };
  }

  const left = evaluateExpr(expr.left, env);
  const right = evaluateExpr(expr.right, env);

  if (op === '|') {
    if (left.type !== 'nodes' || right.type !== 'nodes') {
      return nodesValue([]);
    }

    return nodesValue(dedupeSort([...left.nodes, ...right.nodes], env.runtime));
  }

  if (op === '=' || op === '!=') {
    return { type: 'boolean', value: compareEquality(left, right, op === '!=') };
  }

  if (op === '<' || op === '<=' || op === '>' || op === '>=') {
    return { type: 'boolean', value: compareRelational(left, right, op) };
  }

  const a = numberOf(left);
  const b = numberOf(right);

  switch (op) {
    case '+':
      return { type: 'number', value: a + b };

    case '-':
      return { type: 'number', value: a - b };

    case '*':
      return { type: 'number', value: a * b };

    case 'div':
      return { type: 'number', value: a / b };

    case 'mod':
      return { type: 'number', value: a % b };

    default:
      return { type: 'number', value: Number.NaN };
  }
}

function evaluateExpr(expr: XExpr, env: EvalEnv): XValue {
  switch (expr.type) {
    case 'literal':
      return { type: 'string', value: expr.value };

    case 'number':
      return { type: 'number', value: expr.value };

    case 'variable': {
      const variables = env.runtime.variables;
      const value =
        variables && Object.prototype.hasOwnProperty.call(variables, expr.name)
          ? variables[expr.name]
          : undefined;
      if (typeof value === 'number') return { type: 'number', value };
      if (typeof value === 'boolean') return { type: 'boolean', value };
      return { type: 'string', value: typeof value === 'string' ? value : '' };
    }

    case 'neg':
      return { type: 'number', value: -numberOf(evaluateExpr(expr.expr, env)) };

    case 'binary':
      return evaluateBinary(expr, env);

    case 'path':
      return evaluatePath(expr, env);

    case 'filter':
      return evaluateFilter(expr, env);

    case 'call':
      return evaluateFunction(expr.name, expr.args, env);
  }
}

// ---------------------------------------------------------------------------
// 公开接口
// ---------------------------------------------------------------------------

const AST_CACHE_LIMIT = 100;
const astCache = new Map<string, XExpr>();

function parseXPath(expression: string): XExpr | null {
  const source = expression.trim();

  if (!source) {
    return null;
  }

  const cached = astCache.get(source);

  if (cached) {
    return cached;
  }

  try {
    const ast = new XPathParser(source).parse();

    if (astCache.size >= AST_CACHE_LIMIT) {
      astCache.clear();
    }

    astCache.set(source, ast);
    return ast;
  } catch {
    return null;
  }
}

function evaluateXPath(
  root: HtmlNode,
  expression: string,
  variables?: RuleVariables,
): XValue | null {
  const ast = parseXPath(expression);

  if (!ast) {
    return null;
  }

  const runtime = createRuntime(root, variables);

  try {
    return evaluateExpr(ast, {
      runtime,
      context: runtime.rootNode,
      position: 1,
      size: 1,
    });
  } catch {
    return null;
  }
}

export type XPathAxisExtractor =
  'text' | 'ownText' | 'html' | 'outerHtml' | 'allText' | 'textNodes' | 'node';

/** Legado/JsoupXpath 的轴扩展提取器集合，只认这些名字，避免拆掉标准 XPath 轴 */
const XPATH_AXIS_EXTRACTORS = new Set<string>([
  'text',
  'ownText',
  'html',
  'outerHtml',
  'allText',
  'textNodes',
  'node',
]);

/** 标准 XPath 1.0 轴名：`::` 前是这些名字时属于轴限定（如 parent::node），不拆成提取器 */
const STANDARD_XPATH_AXES = new Set<string>([
  'ancestor',
  'ancestor-or-self',
  'attribute',
  'child',
  'descendant',
  'descendant-or-self',
  'following',
  'following-sibling',
  'namespace',
  'parent',
  'preceding',
  'preceding-sibling',
  'self',
]);

/**
 * 拆分 Legado/JsoupXpath 的 XPath 轴扩展后缀（`//div::text`、`::ownText`、`::html` 等）。
 * 只有末尾是 `::word`、word 属于已知提取器、且 `::` 前最后一段不是标准 XPath 轴名时才拆分，
 * 避免破坏 `parent::node`、`child::span` 等合法 XPath 语法。
 */
export function splitXPathAxis(xpath: string): {
  path: string;
  extractor: XPathAxisExtractor | null;
} {
  const trimmed = xpath.trim();
  const match = /::([A-Za-z]+)$/.exec(trimmed);

  if (!match) {
    return { path: trimmed, extractor: null };
  }

  const extractor = match[1] ?? '';

  if (!XPATH_AXIS_EXTRACTORS.has(extractor)) {
    return { path: trimmed, extractor: null };
  }

  const before = trimmed.slice(0, match.index).trimEnd();
  const lastSegment = before.slice(before.lastIndexOf('/') + 1).trim();

  if (STANDARD_XPATH_AXES.has(lastSegment)) {
    return { path: trimmed, extractor: null };
  }

  return { path: before.trim(), extractor: extractor as XPathAxisExtractor };
}

/**
 * 与 Legado `relativize_xpath` 一致：字段节点（非文档根）上以 `/` 开头的路径
 * 改成相对当前节点（`//a` → `.//a`、`/div/a` → `./div/a`）；文档根保持绝对语义。
 */
function relativizeXPath(root: HtmlNode, xpath: string): string {
  if (isDocumentRootElement(root) || !xpath.startsWith('/')) {
    return xpath;
  }

  return `.${xpath}`;
}

function applyXPathExtractor(node: XNode, extractor: XPathAxisExtractor): string {
  switch (extractor) {
    case 'ownText':
      return node.kind === 'element' ? ownTextOf(node.node) : '';

    case 'html':
      if (node.kind === 'element') {
        return innerHtmlOf(node.node);
      }

      return node.kind === 'document' ? innerHtmlOf(node.root) : '';

    case 'outerHtml':
      if (node.kind === 'element') {
        return outerHtmlOf(node.node);
      }

      if (node.kind === 'instruction') return node.node.toString();
      if (node.kind === 'comment') {
        return `<!--${stringValue(node)}-->`;
      }

      return node.kind === 'text' || node.kind === 'attribute' ? stringValue(node).trim() : '';

    case 'text':
    case 'textNodes':
    case 'allText':
    case 'node':
      return outputString(node);
  }
}

/** 执行 XPath 规则并返回每个结果的文本（支持 `::text` 等轴扩展提取器） */
export function xpathToStrings(
  root: HtmlNode,
  expression: string,
  variables?: RuleVariables,
): string[] {
  const axis = splitXPathAxis(expression);

  if (!axis.path) {
    return [];
  }

  const value = evaluateXPath(root, relativizeXPath(root, axis.path), variables);

  if (!value) {
    return [];
  }

  if (value.type === 'nodes') {
    if (axis.extractor) {
      const extractor = axis.extractor;

      return value.nodes
        .map((node) => applyXPathExtractor(node, extractor).trim())
        .filter((text) => text.length > 0);
    }

    return value.nodes.map(outputString).filter((text) => text.length > 0);
  }

  const text = stringValueOf(value).trim();
  return text ? [text] : [];
}

/**
 * 执行 XPath 列表规则并返回选中的元素节点。
 * 与 Legado 的节点选择一致，提取器后缀（`::text` 等）在这里被忽略，只按路径选节点。
 */
export function xpathToElements(
  root: HtmlNode,
  expression: string,
  variables?: RuleVariables,
): HtmlNode[] {
  const axis = splitXPathAxis(expression);

  if (!axis.path) {
    return [];
  }

  const value = evaluateXPath(root, relativizeXPath(root, axis.path), variables);

  if (!value || value.type !== 'nodes') {
    return [];
  }

  const elements: HtmlNode[] = [];

  for (const node of value.nodes) {
    if (node.kind === 'element') {
      elements.push(node.node);
    }
  }

  return elements;
}
