import type { RuleItem } from './index';
import {
  attributeOf,
  innerHtmlOf,
  outerHtmlOf,
  ownTextOf,
  selectNodes,
  textOf,
  type HtmlNode,
} from './html';

/** Java List 的方法不参与 for...in、JSON 序列化或数组展开。 */
export function decorateList<T>(items: T[]): T[] {
  Object.defineProperties(items, {
    get: { value: (index: number) => items[index] },
    size: { value: () => items.length },
    isEmpty: { value: () => items.length === 0 },
    toArray: { value: () => items.slice() },
  });
  return items;
}

// 仅标记桥接生成的分组行，普通 JSON 二维数组仍按 JSON 规则取值。
const captureRows = new WeakSet<string[]>();

export function isCaptureRow(value: unknown): value is string[] {
  return Array.isArray(value) && captureRows.has(value);
}

export function contentNodeOf(content: unknown): HtmlNode | null {
  if (!content || typeof content !== 'object') {
    return null;
  }
  const node = (content as { __legadoNode?: HtmlNode }).__legadoNode;
  return node && typeof node === 'object' ? node : null;
}

export function wrapElement(node: HtmlNode, asMarkup = false) {
  return {
    __legadoNode: node,
    text: () => textOf(node),
    ownText: () => ownTextOf(node),
    attr: (name: unknown) => attributeOf(node, String(name ?? '')) ?? '',
    select: (selector: unknown) =>
      wrapElements(selectNodes(node, String(selector ?? '')), asMarkup),
    outerHtml: () => outerHtmlOf(node),
    html: () => innerHtmlOf(node),
    tagName: () => (node.rawTagName ?? '').toLowerCase(),
    children: () => wrapElements(node.children, asMarkup),
    toString: () => (asMarkup ? outerHtmlOf(node) : textOf(node)),
    valueOf: () => (asMarkup ? outerHtmlOf(node) : textOf(node)),
    toJSON: () => outerHtmlOf(node),
  };
}

function wrapElements(nodes: HtmlNode[], asMarkup = false): ReturnType<typeof wrapElement>[] {
  const list = decorateList(nodes.map((node) => wrapElement(node, asMarkup)));
  const first = () => list[0];
  Object.defineProperties(list, {
    first: { value: () => first() ?? null },
    last: { value: () => list[list.length - 1] ?? null },
    text: {
      value: () =>
        list
          .map((element) => element.text())
          .filter(Boolean)
          .join(' '),
    },
    eachText: { value: () => list.map((element) => element.text()) },
    ownText: { value: () => first()?.ownText() ?? '' },
    attr: { value: (name: unknown) => first()?.attr(name) ?? '' },
    html: { value: () => first()?.html() ?? '' },
    outerHtml: { value: () => first()?.outerHtml() ?? '' },
    tagName: { value: () => first()?.tagName() ?? '' },
    children: { value: () => first()?.children() ?? wrapElements([]) },
    select: {
      value: (selector: unknown) =>
        wrapElements(
          list.flatMap((element) => selectNodes(element.__legadoNode, String(selector ?? ''))),
          asMarkup,
        ),
    },
  });
  return list;
}

function wrapItem(item: RuleItem, asMarkup: boolean): unknown {
  if (item.kind === 'html') {
    return wrapElement(item.node, asMarkup);
  }
  if (item.kind === 'regex') {
    const row = decorateList(item.groups.slice());
    captureRows.add(row);
    return row;
  }
  return item.value;
}

/** HTML getElement 支持集合下标，同时保留作为显式内容时首节点自身的属性。 */
export function wrapRuleElement(items: RuleItem[]): unknown {
  const first = items[0];
  if (!first) {
    return null;
  }
  if (first.kind !== 'html') {
    return wrapItem(first, false);
  }
  const elements = wrapElements(items.flatMap((item) => (item.kind === 'html' ? [item.node] : [])));
  Object.defineProperty(elements, '__legadoNode', { get: () => elements[0]?.__legadoNode });
  return elements;
}

export function wrapRuleItems(items: RuleItem[], asMarkup = false): unknown[] {
  if (items.every((item) => item.kind === 'html')) {
    return wrapElements(
      items.map((item) => item.node),
      asMarkup,
    );
  }
  return decorateList(items.map((item) => wrapItem(item, asMarkup)));
}

/** 在序列化前识别元素和捕获行，保留脚本筛选、重排后的条目类型及顺序。 */
export function scriptResultItems(result: unknown): RuleItem[] | null {
  if (Array.isArray(result) && !isCaptureRow(result)) {
    return Array.from(result, scriptResultItem);
  }
  if (result && typeof result === 'object') {
    return [scriptResultItem(result)];
  }
  return null;
}

function scriptResultItem(value: unknown): RuleItem {
  const node = contentNodeOf(value);
  if (node) {
    return { kind: 'html', node };
  }
  if (isCaptureRow(value)) {
    return { kind: 'regex', groups: value };
  }
  return { kind: 'json', value };
}
