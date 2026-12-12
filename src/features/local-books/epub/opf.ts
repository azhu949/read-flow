import { decodeInlineHtml } from './html';
import type { EpubArchive } from './zip';

/**
 * EPUB 包描述文件（container.xml + OPF）与目录（nav / NCX）解析。
 *
 * 只用正则处理 XML：EPUB 的这几个文件结构固定，
 * 引入完整 XML 解析器对包体积与性能都不划算。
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

/** 把目录条目合并进映射，已存在的路径不覆盖 */
export function mergeToc(target: Map<string, string>, source: Map<string, string>): void {
  source.forEach((title, path) => {
    if (!target.has(path)) {
      target.set(path, title);
    }
  });
}

/** EPUB3 nav 文档中的 toc 列表 */
export function parseNavToc(html: string, navPath: string): Map<string, string> {
  const result = new Map<string, string>();
  const navMatch =
    /<nav\b[^>]*(?:epub:type\s*=\s*["']toc["']|role\s*=\s*["']doc-toc["'])[^>]*>([\s\S]*?)<\/nav\s*>/i.exec(
      html,
    );
  const body = navMatch?.[1] ?? html;
  const anchorPattern = /<a\b[^>]*>([\s\S]*?)<\/a\s*>/gi;
  const baseDir = dirname(navPath);
  let anchorMatch: RegExpExecArray | null = anchorPattern.exec(body);

  while (anchorMatch) {
    const tag = anchorMatch[0];
    const hrefMatch = /href\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(tag);
    const href = hrefMatch?.[1] ?? hrefMatch?.[2];
    const title = decodeInlineHtml(anchorMatch[1] ?? '');

    if (href && title.length > 0) {
      const path = resolveZipPath(baseDir, href);
      result.set(path, title);
    }

    anchorMatch = anchorPattern.exec(body);
  }

  return result;
}

/** EPUB2 NCX 目录 */
export function parseNcxToc(xml: string, ncxPath: string): Map<string, string> {
  const result = new Map<string, string>();
  const baseDir = dirname(ncxPath);
  const segments = xml.split(/<navPoint\b/i).slice(1);

  segments.forEach((segment) => {
    const textMatch = /<text\b[^>]*>([\s\S]*?)<\/text\s*>/i.exec(segment);
    const contentMatch = /<content\b[^>]*>/i.exec(segment);
    const src = contentMatch ? readAttribute(contentMatch[0], 'src') : null;
    const title = textMatch?.[1] ? decodeInlineHtml(textMatch[1]) : '';

    if (src && title.length > 0) {
      const path = resolveZipPath(baseDir, src);

      if (!result.has(path)) {
        result.set(path, title);
      }
    }
  });

  return result;
}
