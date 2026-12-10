import { AppError } from '@/utils/errors';

import { extractHtmlTitle, htmlToText } from './html';
import {
  findOpfPath,
  mergeToc,
  parseNavToc,
  parseNcxToc,
  parseOpf,
  resolveZipPath,
  type EpubManifestItem,
} from './opf';
import { openEpubArchive, type EpubArchive } from './zip';

/**
 * EPUB 解析入口。
 *
 * 阅读顺序以 OPF 的 spine 为准，章节标题优先取 nav / NCX 目录，
 * 其次取正文中的 h1~h3 或 title 标签。
 */

export interface EpubChapter {
  title: string;
  content: string;
}

export interface ParsedEpubBook {
  title: string;
  author: string | null;
  chapters: EpubChapter[];
  characterCount: number;
}

function isHtmlItem(item: EpubManifestItem): boolean {
  return /x?html/i.test(item.mediaType) || /\.x?html?$/i.test(item.href);
}

function isNavigationItem(item: EpubManifestItem): boolean {
  return item.properties.split(/\s+/).includes('nav');
}

function buildToc(archive: EpubArchive, pkg: ReturnType<typeof parseOpf>): Map<string, string> {
  const toc = new Map<string, string>();
  const navItem = pkg.manifest.find(isNavigationItem);

  if (navItem) {
    const navPath = resolveZipPath(pkg.baseDir, navItem.href);
    const navHtml = archive.readText(navPath);

    if (navHtml) {
      mergeToc(toc, parseNavToc(navHtml, navPath));
    }
  }

  const ncxItem =
    (pkg.tocId ? pkg.manifestById.get(pkg.tocId) : undefined) ??
    pkg.manifest.find((item) => item.mediaType === 'application/x-dtbncx+xml');

  if (ncxItem) {
    const ncxPath = resolveZipPath(pkg.baseDir, ncxItem.href);
    const ncxXml = archive.readText(ncxPath);

    if (ncxXml) {
      mergeToc(toc, parseNcxToc(ncxXml, ncxPath));
    }
  }

  return toc;
}

export function parseEpub(bytes: Uint8Array, fallbackTitle: string): ParsedEpubBook {
  let archive: EpubArchive;

  try {
    archive = openEpubArchive(bytes);
  } catch {
    throw new AppError('VALIDATION_FAILED', '无法解压 EPUB 文件，请确认文件完整');
  }

  const opfPath = findOpfPath(archive);

  if (!opfPath) {
    throw new AppError('VALIDATION_FAILED', '不是有效的 EPUB 文件：缺少 META-INF/container.xml');
  }

  const opfText = archive.readText(opfPath);

  if (!opfText) {
    throw new AppError('VALIDATION_FAILED', 'EPUB 的包描述文件无法读取');
  }

  const pkg = parseOpf(opfText, opfPath);
  const toc = buildToc(archive, pkg);
  const spineIds =
    pkg.spine.length > 0
      ? pkg.spine
      : pkg.manifest.filter((item) => isHtmlItem(item) && !isNavigationItem(item)).map((i) => i.id);
  const chapters: EpubChapter[] = [];
  const visited = new Set<string>();

  spineIds.forEach((idref) => {
    const item = pkg.manifestById.get(idref);

    if (!item || !isHtmlItem(item) || isNavigationItem(item)) {
      return;
    }

    const path = resolveZipPath(pkg.baseDir, item.href);

    if (visited.has(path)) {
      return;
    }

    visited.add(path);

    const html = archive.readText(path);

    if (!html) {
      return;
    }

    const content = htmlToText(html);

    if (content.length === 0) {
      return;
    }

    const title = toc.get(path) ?? extractHtmlTitle(html) ?? `第 ${chapters.length + 1} 章`;

    chapters.push({ title, content });
  });

  if (chapters.length === 0) {
    throw new AppError('VALIDATION_FAILED', 'EPUB 中没有可读取的正文内容');
  }

  const characterCount = chapters.reduce(
    (total, chapter) => total + chapter.content.replace(/\s/g, '').length,
    0,
  );

  return {
    title: pkg.title ?? fallbackTitle,
    author: pkg.author,
    chapters,
    characterCount,
  };
}
