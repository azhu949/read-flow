import { parseHtml, textOf, type HtmlNode } from '@/engine/rule/html';
import { decodeInlineHtml } from './html';
import type { EpubArchive } from './zip';

/**
 * EPUB 包描述文件（container.xml + OPF）与目录（nav / NCX）解析。
 *
 * 包描述文件按标签取值。嵌套目录复用现有 HTML/XML 解析器，保留无链接父节点。
 */

export interface EpubManifestItem {
  id: string;
  href: string;
  mediaType: string;
  properties: string;
}

export interface EpubPackage {
  title: string | null;
  author: string | null;
  manifest: EpubManifestItem[];
  manifestById: Map<string, EpubManifestItem>;
  /** spine 中的 idref 顺序，即正文阅读顺序 */
  spine: string[];
  /** EPUB2 的 NCX 目录 id */
  tocId: string | null;
  /** EPUB2 的封面图片 id（meta name="cover"） */
  coverId: string | null;
  /** OPF 所在目录，带尾部斜杠 */
  baseDir: string;
}

function readAttribute(tag: string, name: string): string | null {
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = pattern.exec(tag);

  if (!match) {
    return null;
  }

  return match[1] ?? match[2] ?? null;
}

function readElementText(xml: string, tag: string): string | null {
  const pattern = new RegExp(
    `<(?:[\\w.-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${tag}\\s*>`,
    'i',
  );
  const match = pattern.exec(xml);

  if (!match?.[1]) {
    return null;
  }

  return decodeInlineHtml(match[1]) || null;
}

export function dirname(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index + 1);
}

function normalizeZipPath(path: string): string {
  const parts: string[] = [];

  path.split('/').forEach((segment) => {
    if (segment.length === 0 || segment === '.') {
      return;
    }

    if (segment === '..') {
      parts.pop();
      return;
    }

    parts.push(segment);
  });

  return parts.join('/');
}

/** 把 OPF/NCX/nav 中的相对 href 解析为 ZIP 内绝对路径 */
export function resolveZipPath(baseDir: string, href: string): string {
  const withoutFragment = href.split('#')[0] ?? '';
  let decoded = withoutFragment;

  try {
    decoded = decodeURIComponent(withoutFragment);
  } catch {
    // 保留原始 href，交给路径归一化处理
  }

  const combined = decoded.startsWith('/') ? decoded.slice(1) : `${baseDir}${decoded}`;

  return normalizeZipPath(combined);
}

/** 从 META-INF/container.xml 找到 OPF 路径 */
export function findOpfPath(archive: EpubArchive): string | null {
  const container = archive.readText('META-INF/container.xml');

  if (!container) {
    return null;
  }

  const rootfile = /<rootfile\b[^>]*>/i.exec(container);

  if (!rootfile) {
    return null;
  }

  const fullPath = readAttribute(rootfile[0], 'full-path');

  return fullPath ? normalizeZipPath(fullPath) : null;
}

export function parseOpf(xml: string, opfPath: string): EpubPackage {
  const manifest: EpubManifestItem[] = [];
  const manifestById = new Map<string, EpubManifestItem>();
  const itemPattern = /<item\b[^>]*>/gi;
  let itemMatch: RegExpExecArray | null = itemPattern.exec(xml);

  while (itemMatch) {
    const tag = itemMatch[0];
    const id = readAttribute(tag, 'id');
    const href = readAttribute(tag, 'href');

    if (id && href) {
      const item: EpubManifestItem = {
        id,
        href,
        mediaType: readAttribute(tag, 'media-type') ?? '',
        properties: readAttribute(tag, 'properties') ?? '',
      };

      manifest.push(item);
      manifestById.set(id, item);
    }

    itemMatch = itemPattern.exec(xml);
  }

  const spine: string[] = [];
  const spineMatch = /<spine\b([^>]*)>([\s\S]*?)<\/spine\s*>/i.exec(xml);
  const spineBody = spineMatch?.[2] ?? '';
  const itemrefPattern = /<itemref\b[^>]*>/gi;
  let itemrefMatch: RegExpExecArray | null = itemrefPattern.exec(spineBody);

  while (itemrefMatch) {
    const idref = readAttribute(itemrefMatch[0], 'idref');

    if (idref) {
      spine.push(idref);
    }

    itemrefMatch = itemrefPattern.exec(spineBody);
  }

  const coverMeta = /<meta\b[^>]*name\s*=\s*["']cover["'][^>]*>/i.exec(xml);

  return {
    title: readElementText(xml, 'title'),
    author: readElementText(xml, 'creator'),
    manifest,
    manifestById,
    spine,
    tocId: spineMatch ? readAttribute(spineMatch[1] ?? '', 'toc') : null,
    coverId: coverMeta ? readAttribute(coverMeta[0], 'content') : null,
    baseDir: dirname(opfPath),
  };
}

export interface EpubTocEntry {
  title: string;
  parent?: EpubTocEntry;
}

export type EpubToc = Map<string, EpubTocEntry>;

export function mergeToc(target: EpubToc, source: EpubToc): void {
  source.forEach((entry, path) => {
    if (!target.has(path)) target.set(path, entry);
  });
}

function tag(node: HtmlNode): string {
  return (node.rawTagName ?? '').toLowerCase().split(':').pop() ?? '';
}

function readToc(root: HtmlNode, baseDir: string, ncx: boolean): EpubToc {
  const result: EpubToc = new Map();
  const visit = (node: HtmlNode, parent?: EpubTocEntry, depth = 0): void => {
    if (depth > 96) return;
    let container = parent;
    const name = tag(node);
    if (name === (ncx ? 'navpoint' : 'li')) {
      const label = node.children.find((child) =>
        ncx ? tag(child) === 'navlabel' : ['a', 'span'].includes(tag(child)),
      );
      const title = label ? textOf(label).trim() : '';
      const link = ncx ? node.children.find((child) => tag(child) === 'content') : label;
      const href = link?.getAttribute(ncx ? 'src' : 'href');
      if (title) {
        container = { title, parent };
        if (href && !href.startsWith('#')) {
          const path = resolveZipPath(baseDir, href);
          // 阅读器按文件分章，多个 fragment 共用首个目录入口。
          if (!result.has(path)) result.set(path, container);
        }
      }
    }
    for (const child of node.children) visit(child, container, depth + 1);
  };
  visit(root);
  return result;
}

export function parseNavToc(html: string, navPath: string): EpubToc {
  const root = parseHtml(html);
  const navs = root.querySelectorAll('nav');
  const toc = navs.find(
    (node) =>
      node.getAttribute('epub:type')?.split(/\s+/).includes('toc') ||
      node.getAttribute('role') === 'doc-toc',
  );
  const section = toc ?? navs[0] ?? root;
  const result = readToc(section, dirname(navPath), false);
  if (!result.size) {
    // 兼容只有锚点、没有列表的旧式目录。
    for (const a of section.querySelectorAll('a')) {
      const href = a.getAttribute('href');
      const title = textOf(a).trim();
      if (href && title) {
        const path = resolveZipPath(dirname(navPath), href);
        if (!result.has(path)) result.set(path, { title });
      }
    }
  }
  return result;
}

export function parseNcxToc(xml: string, ncxPath: string): EpubToc {
  return readToc(parseHtml(xml, { xml: true }), dirname(ncxPath), true);
}
