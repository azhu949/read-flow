import { parse, type HTMLElement } from 'node-html-parser';

/**
 * HTML 解析与查询封装。
 *
 * 书源规则里的 CSS 选择器直接交给 node-html-parser 处理，
 * 非法选择器统一返回空结果，避免一条坏规则中断整次搜索。
 */

export type HtmlNode = HTMLElement;

export function parseHtml(html: string): HtmlNode {
  return parse(html, { comment: false });
}

export function selectNodes(root: HtmlNode, selector: string): HtmlNode[] {
  const value = selector.trim();

  if (!value) {
    return [];
  }

  try {
    return root.querySelectorAll(value);
  } catch {
    return [];
  }
}

export function textOf(node: HtmlNode): string {
  return node.textContent.replace(/\s+/g, ' ').trim();
}

export function htmlOf(node: HtmlNode): string {
  return node.innerHTML.trim();
}

export function attributeOf(node: HtmlNode, name: string): string | null {
  const value = node.getAttribute(name);
  return typeof value === 'string' ? value.trim() : null;
}
