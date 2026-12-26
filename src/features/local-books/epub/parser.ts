import { base64EncodeBytes } from '@/engine/legado-js/encoding';
import { AppError } from '@/utils/errors';

import { parseEpubChapterContent } from './content';
import { extractHtmlTitle, htmlToText } from './html';
import {
  findOpfPath,
  mergeToc,
  parseNavToc,
  parseNcxToc,
  parseOpf,
  resolveZipPath,
  type EpubManifestItem,
  type EpubPackage,
  type EpubToc,
  type EpubTocEntry,
} from './opf';
import { serializeEpubContent } from './storage';
import { openEpubArchive, type EpubArchive } from './zip';

/**
 * EPUB 解析入口。
 *
 * 阅读顺序以 OPF 的 spine 为准，章节标题优先取 nav / NCX 目录，
 * 其次取正文中的 h1~h3 或 title 标签。
 *
 * 章节正文按结构化块保存（标题、段落、图片、表格、列表等），
 * 阅读器渲染时无需再解析 HTML；解析失败或没有结构时回退为纯文本。
 */

export interface EpubChapter {
  tocLevel: number;
  tocHeadings?: string[];
  title: string;
  content: string;
}

export interface ParsedEpubCover {
  bytes: Uint8Array;
  mediaType: string;
  extension: string;
}

export interface ParsedEpubBook {
  title: string;
  author: string | null;
  chapters: EpubChapter[];
  characterCount: number;
  cover: ParsedEpubCover | null;
}

/** 封面体积上限，超过则忽略，避免把超清图写进书库 */
const MAX_COVER_BYTES = 5 * 1024 * 1024;

/** 全书正文图片 data URL 总预算，约 4.5MB 原图，防止图册类书籍导入时内存暴涨 */
const BOOK_IMAGE_CHARS = 6_000_000;

function isHtmlItem(item: EpubManifestItem): boolean {
  return /x?html/i.test(item.mediaType) || /\.x?html?$/i.test(item.href);
}

function isNavigationItem(item: EpubManifestItem): boolean {
  return item.properties.split(/\s+/).includes('nav');
}

function imageMimeType(path: string): string | null {
  const lower = path.toLowerCase();

  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    return 'image/jpeg';
  }

  if (lower.endsWith('.png')) {
    return 'image/png';
  }

  if (lower.endsWith('.gif')) {
    return 'image/gif';
  }

  if (lower.endsWith('.webp')) {
    return 'image/webp';
  }

  if (lower.endsWith('.svg')) {
    return 'image/svg+xml';
  }

  return null;
}

function imageExtension(path: string, mediaType: string): string {
  const lower = path.toLowerCase();

  if (lower.endsWith('.png') || mediaType === 'image/png') {
    return 'png';
  }

  if (lower.endsWith('.gif') || mediaType === 'image/gif') {
    return 'gif';
  }

  if (lower.endsWith('.webp') || mediaType === 'image/webp') {
    return 'webp';
  }

  if (lower.endsWith('.svg') || mediaType === 'image/svg+xml') {
    return 'svg';
  }

  return 'jpg';
}

function findCover(archive: EpubArchive, pkg: EpubPackage): ParsedEpubCover | null {
  const coverItem =
    pkg.manifest.find((item) => item.properties.split(/\s+/).includes('cover-image')) ??
    (pkg.coverId ? pkg.manifestById.get(pkg.coverId) : undefined);

  if (!coverItem) {
    return null;
  }

  const path = resolveZipPath(pkg.baseDir, coverItem.href);
  const bytes = archive.readBytes(path);

  if (!bytes || bytes.length > MAX_COVER_BYTES) {
    return null;
  }

  return {
    bytes,
    mediaType: coverItem.mediaType,
    extension: imageExtension(coverItem.href, coverItem.mediaType),
  };
}

function buildToc(archive: EpubArchive, pkg: EpubPackage): EpubToc {
  const toc: EpubToc = new Map();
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
  const imageBudget = { remaining: BOOK_IMAGE_CHARS };
  let characterCount = 0;
  let previousPath: EpubTocEntry[] = [];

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

    const entry = toc.get(path);
    const title = entry?.title ?? extractHtmlTitle(html) ?? `第 ${chapters.length + 1} 章`;
    const structured = parseEpubChapterContent(html, {
      chapterPath: path,
      title,
      loadStylesheet: (cssPath) => archive.readText(cssPath),
      resolveImage: (imagePath) => {
        const mime = imageMimeType(imagePath);

        if (!mime) {
          return null;
        }

        const image = archive.readBytes(imagePath);

        return image ? `data:${mime};base64,${base64EncodeBytes(image)}` : null;
      },
      imageBudget,
    });

    // 有结构化块时不再解析一遍 HTML 纯文本，避免重复解析同一章
    const hasBlocks = structured.blocks.length > 0;
    const fallbackText = hasBlocks ? null : htmlToText(html);
    const plain = hasBlocks ? structured.plainText : (fallbackText ?? '');

    if (plain.length === 0 && !hasBlocks) {
      return;
    }

    // 只在进入新分支时补齐没有对应正文的父标题，保留 spine 顺序和原有章节编号。
    const parents: EpubTocEntry[] = [];
    for (let parent = entry?.parent; parent; parent = parent.parent) parents.push(parent);
    parents.reverse();
    let shared = 0;
    while (shared < parents.length && previousPath[shared] === parents[shared]) shared++;
    const tocHeadings = parents.slice(shared).map((parent) => parent.title);
    previousPath = entry ? [...parents, entry] : [];
    chapters.push({
      title,
      tocLevel: parents.length,
      ...(tocHeadings.length ? { tocHeadings } : {}),
      content: hasBlocks ? serializeEpubContent(structured) : (fallbackText ?? ''),
    });

    characterCount += plain.replace(/\s/g, '').length;
  });

  if (chapters.length === 0) {
    throw new AppError('VALIDATION_FAILED', 'EPUB 中没有可读取的正文内容');
  }

  return {
    title: pkg.title ?? fallbackTitle,
    author: pkg.author,
    chapters,
    characterCount,
    cover: findCover(archive, pkg),
  };
}
