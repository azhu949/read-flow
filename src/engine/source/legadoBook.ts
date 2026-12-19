import { decodeHtmlEntities, htmlToTextWithTagMarks } from '@/features/local-books/epub/html';
import { AppError } from '@/utils/errors';

import { resolveRuleUrl, resolveUrl } from '../network/url';
import { requestSourceContent } from '../legado-js/transport';
import { parseHtml } from '../rule/html';
import { applyReplaceRegex, parseReplaceRegexRule, parseRuleJson, type RuleItem } from '../rule';
import {
  evaluateContentAsync,
  extractFieldAsync,
  selectItemsAsync,
  tracedEvaluateContent,
  tracedEvaluateContentValues,
  tracedExtractField,
  tracedSelectItems,
  type RuleEvaluationContext,
} from '../rule/script';
import { protectSpecialContent } from '../rule/specialContent';
import type { LegadoSourceConfig } from './legadoConfig';
import { resolveSourceHeaders } from './legadoHeader';

/**
 * 详情、目录与正文规则解析。
 *
 * 详情规则可能带 init 预处理（脚本把响应转换成 JSON），
 * 目录与正文规则的字段也可能直接是脚本，因此这一层是异步的。
 */

export interface SourceBookDetail {
  name: string | null;
  author: string | null;
  intro: string | null;
  kind: string | null;
  lastChapter: string | null;
  coverUrl: string | null;
  wordCount: string | null;
  tocUrl: string | null;
}

export interface SourceChapter {
  name: string;
  url: string;
  /** 目录里的分卷标题，只用于分组展示，不对应正文 */
  isVolume?: boolean;
  /** 所属分卷，来自 updateTime 规则里的「卷名 | 时间」前缀 */
  volume?: string | null;
  /** 章节更新时间 */
  updateTime?: string | null;
}

/** Legado 规则脚本里的 book 字段，名称与 Legado Book 实体一致 */
export interface LegadoBookContext {
  bookUrl?: string | null;
  tocUrl?: string | null;
  name?: string | null;
  author?: string | null;
  kind?: string | null;
  coverUrl?: string | null;
  intro?: string | null;
  latestChapterTitle?: string | null;
  latestChapterTime?: number;
  lastCheckTime?: number;
  lastCheckCount?: number;
  totalChapterNum?: number;
  durChapterTitle?: string | null;
  durChapterIndex?: number;
  wordCount?: string | number | null;
  type?: number;
  order?: number;
}

/** Legado 规则脚本里的 chapter 字段，名称与 Legado BookChapter 实体一致 */
export interface LegadoChapterContext {
  url?: string | null;
  title?: string | null;
  isVolume?: boolean;
  baseUrl?: string | null;
  bookUrl?: string | null;
  index?: number;
  isVip?: boolean;
  isPay?: boolean;
  tag?: string | null;
}

function contextText(value: string | number | null | undefined, fallback: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  return typeof fallback === 'string' ? fallback : '';
}

function contextNumber(value: number | undefined, fallback: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  return typeof fallback === 'number' && Number.isFinite(fallback) ? fallback : 0;
}

function contextBoolean(value: boolean | undefined, fallback: unknown): boolean {
  if (typeof value === 'boolean') {
    return value;
  }

  return typeof fallback === 'boolean' ? fallback : false;
}

/**
 * 构造规则脚本里的 book 对象。
 *
 * 传入 base 时，未提供（null/undefined）的字段沿用 base 的已有值，
 * 便于详情解析出书名后再合并搜索阶段的书籍信息。
 */
export function createLegadoBookContext(
  input: LegadoBookContext,
  base: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...base,
    bookUrl: contextText(input.bookUrl, base.bookUrl),
    tocUrl: contextText(input.tocUrl, base.tocUrl),
    name: contextText(input.name, base.name),
    author: contextText(input.author, base.author),
    kind: contextText(input.kind, base.kind),
    coverUrl: contextText(input.coverUrl, base.coverUrl),
    intro: contextText(input.intro, base.intro),
    latestChapterTitle: contextText(input.latestChapterTitle, base.latestChapterTitle),
    latestChapterTime: contextNumber(input.latestChapterTime, base.latestChapterTime),
    lastCheckTime: contextNumber(input.lastCheckTime, base.lastCheckTime),
    lastCheckCount: contextNumber(input.lastCheckCount, base.lastCheckCount),
    totalChapterNum: contextNumber(input.totalChapterNum, base.totalChapterNum),
    durChapterTitle: contextText(input.durChapterTitle, base.durChapterTitle),
    durChapterIndex: contextNumber(input.durChapterIndex, base.durChapterIndex),
    wordCount: contextText(input.wordCount, base.wordCount),
    type: contextNumber(input.type, base.type),
    order: contextNumber(input.order, base.order),
  };
}

/** 构造规则脚本里的 chapter 对象，未提供的字段沿用 base 的已有值 */
export function createLegadoChapterContext(
  input: LegadoChapterContext,
  base: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...base,
    url: contextText(input.url, base.url),
    title: contextText(input.title, base.title),
    isVolume: contextBoolean(input.isVolume, base.isVolume),
    baseUrl: contextText(input.baseUrl, base.baseUrl),
    bookUrl: contextText(input.bookUrl, base.bookUrl),
    index: contextNumber(input.index, base.index),
    isVip: contextBoolean(input.isVip, base.isVip),
    isPay: contextBoolean(input.isPay, base.isPay),
    tag: contextText(input.tag, base.tag),
  };
}

/** 读取 JSON 条目里的文本字段，非 JSON 条目返回 null */
function readItemString(item: RuleItem, key: string): string | null {
  if (item.kind !== 'json') {
    return null;
  }

  const value = item.value;

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const raw = (value as Record<string, unknown>)[key];

  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

/**
 * 拆分目录条目的时间信息。
 *
 * 光遇聚合把「第一卷：冒险初程 | 2025-12-11 20:32:51」整体放在 updateTime 规则里，
 * 分卷与更新时间用竖线分隔；其他书源可能只有时间，或提供独立的卷名字段。
 */
function splitChapterMeta(
  raw: string | null,
  item: RuleItem,
): { volume: string | null; updateTime: string | null } {
  let volume =
    readItemString(item, 'volume_name') ??
    readItemString(item, 'volumeName') ??
    readItemString(item, 'volume');
  let updateTime = raw;

  if (raw) {
    const separator = raw.includes('|') ? '|' : raw.includes('｜') ? '｜' : '';

    if (separator) {
      const [left, right] = raw.split(separator);
      const volumeText = left?.trim() ?? '';
      const timeText = right?.trim() ?? '';

      if (volumeText && timeText) {
        volume = volume ?? volumeText;
        updateTime = timeText;
      }
    }
  }

  return { volume: volume ?? null, updateTime: updateTime?.trim() || null };
}

/** 目录条目是分卷标题：书源用 is_volume 或 source=卷 标记 */
function isVolumeItem(item: RuleItem): boolean {
  if (item.kind !== 'json') {
    return false;
  }

  const value = item.value;

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return record.is_volume === true || record.is_volume === 'true' || record.source === '卷';
}

/** 把整页内容包装成规则条目：JSON 响应按 JSON 处理，其余按 HTML */
export function createPageItem(content: string): RuleItem {
  const trimmed = content.trim();

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { kind: 'json', value: parseRuleJson(trimmed) };
    } catch {
      // 落到 HTML 分支
    }
  }

  return { kind: 'html', node: parseHtml(content) };
}

/** 调试时每个阶段最多记录前两条目的字段结果 */
const TRACE_ITEM_LIMIT = 2;

/** 规则分页（目录 / 正文）默认最多抓取页数（含首屏） */
const DEFAULT_SOURCE_MAX_PAGES = 100;

export interface ContentPageResponse {
  text: string;
  url: string;
}

export type ContentPageFetcher = (url: string) => Promise<ContentPageResponse>;

export interface ParseCatalogOptions {
  /** 自定义分页请求，默认用书源 header/charset 请求下一页 */
  fetchPage?: ContentPageFetcher;
  /** 首屏实际响应地址，用于解析相对分页地址；默认取 baseUrl */
  firstPageUrl?: string;
  /** 最多抓取页数（含首屏），默认 100 */
  maxPages?: number;
  /** 取消信号，传给默认分页请求 */
  signal?: AbortSignal;
}

export async function parseBookDetail(
  content: string,
  config: Pick<LegadoSourceConfig, 'ruleBookInfo'>,
  baseUrl: string,
  context: RuleEvaluationContext,
): Promise<SourceBookDetail> {
  const rules = config.ruleBookInfo;
  const initRule = rules.init;
  let pageContent = content;

  if (initRule) {
    pageContent = await tracedEvaluateContent(content, initRule, 'ruleBookInfo.init', {
      ...context,
      baseUrl,
    });
  }

  const item = createPageItem(pageContent);
  const itemContext: RuleEvaluationContext = { ...context, baseUrl };
  const field = (name: string, rule: string) =>
    tracedExtractField(item, rule, `ruleBookInfo.${name}`, itemContext);
  const updateBook = (patch: LegadoBookContext) => {
    itemContext.values = {
      ...(itemContext.values ?? {}),
      book: createLegadoBookContext(patch, itemContext.values?.book ?? {}),
    };
  };

  // 按 Legado BookInfo 的提取顺序逐项写入 book，后续字段的脚本能读到前面的结果
  const name = await field('name', rules.name ?? '');
  updateBook({ name });
  const author = await field('author', rules.author ?? '');
  updateBook({ author });
  const kind = await field('kind', rules.kind ?? '');
  updateBook({ kind });
  const wordCount = await field('wordCount', rules.wordCount ?? '');
  updateBook({ wordCount });
  const lastChapter = await field('lastChapter', rules.lastChapter ?? '');
  updateBook({ latestChapterTitle: lastChapter });
  const intro = await field('intro', rules.intro ?? '');
  updateBook({ intro });
  const coverRaw = await field('coverUrl', rules.coverUrl ?? '');
  const coverUrl = coverRaw ? resolveRuleUrl(baseUrl, coverRaw) : null;
  updateBook({ coverUrl });
  const tocRaw = await field('tocUrl', rules.tocUrl ?? '');
  const tocUrl = tocRaw ? resolveRuleUrl(baseUrl, tocRaw) : null;

  return {
    name,
    author,
    intro,
    kind,
    lastChapter,
    coverUrl,
    wordCount,
    tocUrl,
  };
}

interface CatalogPageTask {
  content: string;
  /** 请求地址：页面内相对地址按 pageUrl 解析 */
  baseUrl: string;
  /** 当前页最终响应地址，用于解析页面内相对地址与下一页地址 */
  pageUrl: string;
}

export async function parseCatalog(
  content: string,
  config: LegadoSourceConfig,
  baseUrl: string,
  context: RuleEvaluationContext,
  options: ParseCatalogOptions = {},
): Promise<SourceChapter[]> {
  const rules = config.ruleToc;
  const listRule = rules.chapterList;

  if (!listRule) {
    throw new AppError('RULE_UNSUPPORTED', '书源没有配置目录规则 ruleToc.chapterList');
  }

  const nextRule = rules.nextTocUrl ?? '';
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? DEFAULT_SOURCE_MAX_PAGES));
  const fetchPage: ContentPageFetcher =
    options.fetchPage ??
    (async (url: string) => {
      const headers = await resolveSourceHeaders(config.headerText, config.header, context.runner, {
        ...(context.values ?? {}),
        baseUrl: url,
      });

      return requestSourceContent(url, {
        headers,
        charset: config.charset ?? undefined,
        signal: options.signal,
        runScript: context.runner,
        scriptValues: { ...(context.values ?? {}), baseUrl: url },
      });
    });
  const firstPageUrl = (options.firstPageUrl ?? baseUrl).trim();
  const visited = new Set<string>();
  const queue: CatalogPageTask[] = [{ content, baseUrl, pageUrl: firstPageUrl || baseUrl }];
  const chapters: SourceChapter[] = [];
  const bookUrl =
    typeof context.values?.book?.bookUrl === 'string' ? context.values.book.bookUrl : '';
  let pageIndex = 0;
  let itemOffset = 0;

  if (firstPageUrl) {
    visited.add(firstPageUrl);
  }

  while (queue.length > 0 && pageIndex < maxPages) {
    const page = queue.shift();

    if (!page) {
      break;
    }

    const pageBaseUrl = page.pageUrl || page.baseUrl;
    const pageContext: RuleEvaluationContext = { ...context, baseUrl: pageBaseUrl };
    const items = context.trace
      ? await tracedSelectItems(page.content, listRule, 'ruleToc.chapterList', pageContext)
      : await selectItemsAsync(page.content, listRule, pageContext);
    const pageItemOffset = itemOffset;
    itemOffset += items.length;

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];

      if (!item) {
        continue;
      }

      const itemIndex = pageItemOffset + index;
      const itemContext: RuleEvaluationContext = {
        ...pageContext,
        baseUrl: pageBaseUrl,
        values: {
          ...(pageContext.values ?? {}),
          chapter: createLegadoChapterContext(
            { bookUrl, baseUrl: bookUrl || pageBaseUrl, index: itemIndex },
            pageContext.values?.chapter ?? {},
          ),
        },
      };
      const updateChapter = (patch: LegadoChapterContext) => {
        itemContext.values = {
          ...(itemContext.values ?? {}),
          chapter: createLegadoChapterContext(patch, itemContext.values?.chapter ?? {}),
        };
      };
      const shouldTrace = Boolean(context.trace) && index < TRACE_ITEM_LIMIT;
      const extract = (field: string, rule: string): Promise<string | null> =>
        shouldTrace
          ? tracedExtractField(item, rule, `ruleToc.${field}`, itemContext, itemIndex)
          : extractFieldAsync(item, rule, itemContext);

      const name = await extract('chapterName', rules.chapterName ?? '');

      if (!name) {
        continue;
      }

      updateChapter({ title: name });
      const isVolume = isVolumeItem(item);
      const urlRaw = isVolume ? '' : await extract('chapterUrl', rules.chapterUrl ?? '');

      if (!isVolume && !urlRaw) {
        continue;
      }

      const url = urlRaw ? resolveRuleUrl(pageBaseUrl, urlRaw) : '';
      const updateRaw = rules.updateTime ? await extract('updateTime', rules.updateTime) : null;
      const meta = splitChapterMeta(updateRaw, item);
      updateChapter({ url, isVolume, tag: meta.updateTime ?? '' });

      chapters.push({
        name,
        url,
        isVolume,
        volume: meta.volume,
        updateTime: meta.updateTime,
      });
    }

    pageIndex += 1;

    if (!nextRule.trim()) {
      continue;
    }

    let nextValues: string[] = [];
    const nextContext: RuleEvaluationContext = {
      ...context,
      baseUrl: pageBaseUrl,
    };

    try {
      // nextTocUrl 在原始页面上求值，不能先把页面拆成章节条目
      nextValues = await tracedEvaluateContentValues(
        page.content,
        nextRule,
        'ruleToc.nextTocUrl',
        nextContext,
      );
    } catch {
      // tracedEvaluateContentValues 已记录错误，页码规则失败时保留已取到的目录
      continue;
    }

    const baseForNext = pageBaseUrl;
    let truncated = false;

    for (const rawUrl of nextValues.flatMap((value) => parseNextPageUrls(value))) {
      const nextUrl = resolveRuleUrl(baseForNext, rawUrl);

      if (!nextUrl || visited.has(nextUrl)) {
        continue;
      }

      if (pageIndex + queue.length >= maxPages) {
        truncated = true;
        break;
      }

      visited.add(nextUrl);

      try {
        const response = await fetchPage(nextUrl);
        const pageUrl = (response.url || nextUrl).trim();

        if (pageUrl && pageUrl !== nextUrl) {
          if (visited.has(pageUrl)) {
            continue;
          }

          visited.add(pageUrl);
        }

        queue.push({ content: response.text, baseUrl: nextUrl, pageUrl: pageUrl || nextUrl });
      } catch (error) {
        if (error instanceof AppError && error.code === 'CANCELLED') {
          throw error;
        }

        context.trace?.({
          field: 'ruleToc.nextTocUrl',
          rule: nextRule,
          status: 'error',
          error: error instanceof Error ? error.message : '目录分页请求失败',
        });
      }
    }

    if (truncated) {
      context.trace?.({
        field: 'ruleToc.pagination',
        rule: nextRule,
        status: 'error',
        error: `目录分页已达上限 ${maxPages} 页，后续目录未抓取`,
      });
    }
  }

  // 分页目录可能重叠：从后往前按章节地址去重，后出现的数据覆盖先出现的旧数据
  const unique: SourceChapter[] = [];
  const seenUrls = new Set<string>();

  for (let index = chapters.length - 1; index >= 0; index -= 1) {
    const chapter = chapters[index];

    if (!chapter) {
      continue;
    }

    const key = !chapter.isVolume && chapter.url ? chapter.url : '';

    if (key) {
      if (seenUrls.has(key)) {
        continue;
      }

      seenUrls.add(key);
    }

    unique.push(chapter);
  }

  unique.reverse();
  return unique;
}

/**
 * 段评气泡占位符。
 *
 * 书源把段评气泡做成 `<img src="data:image/svg+xml;base64,<svg>,{...}">`，
 * 直接把标签剥掉会把气泡和评论数一起丢掉。这里先替换成
 * `{{DP|评论数|评论地址}}`，由阅读页渲染成可点的气泡。
 */
const BUBBLE_IMAGE = /<img\b[^>]*src="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+),[^>]*>/gi;

/**
 * 章节末尾的「本章说」入口。
 *
 * 书源把它写成外链图片并附带点击脚本：
 * `<img src="https://.../chapter_review_svg?...&img=1,{'type':'qtbzs','click':
 * "showCmt('/get_review?...','番茄','本章说')",'style':'FULL'}">`。
 * 识别出点击脚本的图片转成和段评一样的占位符，由阅读页显示成可点的「本章说」；
 * 普通正文配图保留给 extractContentImages 转成图片块。
 */
const REVIEW_IMAGE = /<img\b[^>]*src="(https?:\/\/[^"]*)"[^>]*>/gi;

const CONTENT_IMAGE_TAG = /<img\b[^>]*>/gi;

/** 透明占位图或无效地址，懒加载站点常把它放在 src 上，真实地址在 data-src 等属性里 */
const PLACEHOLDER_IMAGE =
  /^(?:about:blank|data:image\/(?:gif|png);base64,(?:R0lGODlhAQAB|iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB))/i;

function readImageAttribute(tag: string, name: string): string {
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
  const match = pattern.exec(tag);
  const value = match?.[1] ?? match?.[2] ?? match?.[3] ?? '';

  return decodeHtmlEntities(value.trim());
}

function resolveContentImageUrl(rawSrc: string, baseUrl: string): string | null {
  const src = rawSrc.trim();

  if (!src || PLACEHOLDER_IMAGE.test(src)) {
    return null;
  }

  if (/^data:image\//i.test(src)) {
    return src;
  }

  if (/^https?:\/\//i.test(src) || /^\/\//.test(src)) {
    const resolved = resolveUrl(baseUrl, src);
    return /^https?:\/\//i.test(resolved) ? resolved : null;
  }

  const resolved = resolveUrl(baseUrl, src);
  return /^https?:\/\//i.test(resolved) ? resolved : null;
}

/**
 * 把正文里的普通 `<img>` 换成图片块占位符，保留相对地址、协议相对地址与 data URL。
 * 地址已在此处拼成绝对地址并编码，避免正文转纯文本时被剥掉。
 */
function extractContentImages(html: string, baseUrl: string): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|head|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ');

  return cleaned.replace(CONTENT_IMAGE_TAG, (tag: string) => {
    const width = Number.parseFloat(readImageAttribute(tag, 'width'));
    const height = Number.parseFloat(readImageAttribute(tag, 'height'));

    // 1x1 追踪像素不参与正文排版
    if (
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width > 0 &&
      height > 0 &&
      width <= 2 &&
      height <= 2
    ) {
      return '';
    }

    const srcAttr = readImageAttribute(tag, 'src');
    const lazySrc =
      readImageAttribute(tag, 'data-src') ||
      readImageAttribute(tag, 'data-original') ||
      readImageAttribute(tag, 'data-lazy-src') ||
      readImageAttribute(tag, 'data-actualsrc');
    const rawSrc = srcAttr && !PLACEHOLDER_IMAGE.test(srcAttr) ? srcAttr : lazySrc || srcAttr;
    const resolved = resolveContentImageUrl(rawSrc, baseUrl);

    if (!resolved) {
      return '';
    }

    const alt = readImageAttribute(tag, 'alt');

    return `\n{{IMG|${encodeURIComponent(resolved)}|${encodeURIComponent(alt)}}}\n`;
  });
}

function extractBubbles(html: string, origin: string): string {
  const base = /^https?:\/\//i.test(origin) ? origin.replace(/\/+$/, '') : '';

  const resolve = (path: string): string =>
    base && path.startsWith('/') ? `${base}${path}` : path;

  const withBubbles = html

    .replace(BUBBLE_IMAGE, (tag: string, payload: string) => {
      const path = /showCmt\('([^']+)'/.exec(tag)?.[1] ?? '';

      if (!path) {
        return tag;
      }

      // 保留书源按「段评设置」生成的原始 SVG（样式、颜色、自定义模板都在其中），
      // 阅读页直接渲染，避免自行画一套样式。
      return `{{DP|${resolve(path)}|${payload}}}`;
    })
    .replace(REVIEW_IMAGE, (tag: string) => {
      const path = /showCmt\('([^']+)'/.exec(tag)?.[1] ?? '';

      if (!path) {
        // 普通正文配图，保留给 extractContentImages 处理
        return tag;
      }

      // 本章说是一张服务端生成的 SVG，取 src 里逗号前的图片地址
      const image = /src="(https?:[^",]+)/.exec(tag)?.[1] ?? '';

      return `{{MS|${resolve(path)}|${image}}}`;
    });

  return extractContentImages(withBubbles, origin);
}

/**
 * 应用书源级 `ruleContent.replaceRegex`。
 *
 * 兼容三种 Legado 写法：`##正则##替换`（`###` 结尾只替换首个匹配）、
 * `@js:` / `<js>` 脚本与 `{{ }}` 模板；执行前保护图片、段评占位符与分页标记。
 */
async function applySourceReplaceRegex(
  text: string,
  rule: string,
  context: RuleEvaluationContext,
): Promise<string> {
  const trimmed = rule.trim();

  if (!trimmed) {
    return text;
  }

  if (trimmed.startsWith('@js:') || trimmed.includes('<js>')) {
    const protectedContent = protectSpecialContent(text);
    const output = await evaluateContentAsync(protectedContent.text, trimmed, context);

    return protectedContent.restore(output);
  }

  if (trimmed.startsWith('##')) {
    const parsed = parseReplaceRegexRule(trimmed);

    if (!parsed) {
      return text;
    }

    const protectedContent = protectSpecialContent(text);

    return protectedContent.restore(applyReplaceRegex(protectedContent.text, parsed));
  }

  if (trimmed.includes('{{')) {
    const protectedContent = protectSpecialContent(text);
    const output = await evaluateContentAsync(protectedContent.text, trimmed, context);

    return protectedContent.restore(output);
  }

  return text;
}

export interface ParseContentOptions {
  /** 自定义分页请求，默认用书源 header/charset 请求下一页 */
  fetchPage?: ContentPageFetcher;
  /** 首屏实际响应地址，用于解析相对分页地址与停止条件；默认取 baseUrl */
  firstPageUrl?: string;
  /** 最多抓取页数（含首屏），默认 100 */
  maxPages?: number;
  /** 取消信号，传给默认分页请求 */
  signal?: AbortSignal;
}

function parseNextPageUrls(value: string | null): string[] {
  const trimmed = value?.trim() ?? '';

  if (!trimmed) {
    return [];
  }

  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);

      if (Array.isArray(parsed)) {
        return parsed
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
      }
    } catch {
      // 不是 JSON 数组时按文本拆分
    }
  }

  return trimmed
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** 规范化地址用于分页停止判断：去 hash、忽略协议与默认端口、去尾斜杠、查询参数排序 */
function normalizeStopUrl(value: string): string {
  let trimmed = value.trim();

  if (!trimmed) {
    return '';
  }

  const hashIndex = trimmed.indexOf('#');

  if (hashIndex >= 0) {
    trimmed = trimmed.slice(0, hashIndex);
  }

  const match = /^(?:https?:)?\/\/([^/?#]+)([^?#]*)(\?[^#]*)?$/i.exec(trimmed);

  if (!match) {
    return trimmed.replace(/\/+$/, '');
  }

  const authority = (match[1] ?? '').toLowerCase().replace(/:(?:80|443)$/, '');
  let path = match[2] ?? '';

  if (path.length > 1) {
    path = path.replace(/\/+$/, '');
  }

  if (!path) {
    path = '/';
  }

  const query = match[3] ?? '';
  const normalizedQuery = query
    ? `?${query
        .slice(1)
        .split('&')
        .filter((item) => item.length > 0)
        .sort()
        .join('&')}`
    : '';

  return `${authority}${path}${normalizedQuery}`;
}

function isSameStopUrl(candidate: string, stopUrl: string): boolean {
  if (!stopUrl) {
    return false;
  }

  return normalizeStopUrl(candidate) === stopUrl;
}

function renderContentPage(raw: string, baseUrl: string): string {
  // 先把段评气泡与正文图片替换成占位符，再由 htmlToText 去掉其余标签，
  // 否则图片会随 <img> 一起被剥掉。内联标签转成不可见标记，
  // 阅读页据此按高亮标签规则给指定内容着色。
  const marked = extractBubbles(raw, baseUrl);
  return marked.includes('<') ? htmlToTextWithTagMarks(marked) : marked;
}

interface ContentPageTask {
  content: string;
  /** 全章正文规则与图片/段评相对地址解析统一使用的内容 baseUrl */
  contentBaseUrl: string;
  /** 当前页最终响应地址，用于解析下一页地址 */
  pageUrl: string;
}

export async function parseContent(
  content: string,
  config: LegadoSourceConfig,
  baseUrl: string,
  context: RuleEvaluationContext,
  options: ParseContentOptions = {},
): Promise<string> {
  const rule = config.ruleContent.content;

  if (!rule) {
    throw new AppError('RULE_UNSUPPORTED', '书源没有配置正文规则 ruleContent.content');
  }

  const nextRule = config.ruleContent.nextContentUrl ?? '';
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? DEFAULT_SOURCE_MAX_PAGES));
  const fetchPage: ContentPageFetcher =
    options.fetchPage ??
    (async (url: string) => {
      const headers = await resolveSourceHeaders(config.headerText, config.header, context.runner, {
        ...(context.values ?? {}),
        baseUrl: url,
      });

      return requestSourceContent(url, {
        headers,
        charset: config.charset ?? undefined,
        signal: options.signal,
        runScript: context.runner,
        scriptValues: { ...(context.values ?? {}), baseUrl: url },
      });
    });
  const firstPageUrl = (options.firstPageUrl ?? baseUrl).trim();
  const stopRaw =
    typeof context.values?.nextChapterUrl === 'string' ? context.values.nextChapterUrl.trim() : '';
  // 停止地址统一解析一次并规范化，避免目录地址与分页地址在协议、尾斜杠、参数顺序上不同而误判
  const stopUrl = stopRaw ? normalizeStopUrl(resolveRuleUrl(firstPageUrl || baseUrl, stopRaw)) : '';
  const visited = new Set<string>();
  const queue: ContentPageTask[] = [
    { content, contentBaseUrl: baseUrl, pageUrl: firstPageUrl || baseUrl },
  ];

  if (firstPageUrl) {
    visited.add(firstPageUrl);
  }

  const pageTexts: string[] = [];
  let pageIndex = 0;

  while (queue.length > 0 && pageIndex < maxPages) {
    const page = queue.shift();

    if (!page) {
      break;
    }

    const pageContext: RuleEvaluationContext = { ...context, baseUrl: page.contentBaseUrl };
    let raw = '';

    try {
      raw = await tracedEvaluateContent(page.content, rule, 'ruleContent.content', pageContext);
    } catch (error) {
      // 取消请求不应被当成正文截断吞掉，与分页请求的取消处理保持一致
      if (error instanceof AppError && error.code === 'CANCELLED') {
        throw error;
      }

      // 首页没有可保留的正文，保持原有上抛语义
      if (pageIndex === 0) {
        throw error;
      }

      // tracedEvaluateContent 已记录 ruleContent.content 错误轨迹，续页失败时保留已收集正文
      context.trace?.({
        field: 'ruleContent.pagination',
        rule,
        status: 'error',
        error: `第 ${pageIndex + 1} 页正文规则执行失败，已保留已抓取正文：${
          error instanceof Error ? error.message : '未知错误'
        }`,
      });
      break;
    }

    if (!raw && pageIndex === 0) {
      throw new AppError('VALIDATION_FAILED', '没有解析到正文，请检查 ruleContent 配置');
    }

    if (raw) {
      pageTexts.push(renderContentPage(raw, page.contentBaseUrl));
    }

    pageIndex += 1;

    if (!nextRule.trim()) {
      continue;
    }

    if (!stopRaw) {
      context.trace?.({
        field: 'ruleContent.pagination',
        rule: nextRule,
        status: 'empty',
        output: '未提供 nextChapterUrl，按已访问地址去重与页数上限继续分页',
      });
    }

    let nextValues: string[] = [];
    const nextContext: RuleEvaluationContext = {
      ...context,
      baseUrl: page.pageUrl || page.contentBaseUrl,
    };

    try {
      nextValues = await tracedEvaluateContentValues(
        page.content,
        nextRule,
        'ruleContent.nextContentUrl',
        nextContext,
      );
    } catch {
      // tracedEvaluateContentValues 已记录错误，下一页规则失败时保留已取到的正文
      continue;
    }

    const baseForNext = page.pageUrl || page.contentBaseUrl;
    let truncated = false;

    for (const rawUrl of nextValues.flatMap((value) => parseNextPageUrls(value))) {
      const nextUrl = resolveRuleUrl(baseForNext, rawUrl);

      if (!nextUrl || visited.has(nextUrl) || isSameStopUrl(nextUrl, stopUrl)) {
        continue;
      }

      if (pageIndex + queue.length >= maxPages) {
        truncated = true;
        break;
      }

      visited.add(nextUrl);

      try {
        const response = await fetchPage(nextUrl);
        const pageUrl = (response.url || nextUrl).trim();

        if (pageUrl && pageUrl !== nextUrl) {
          if (visited.has(pageUrl)) {
            continue;
          }

          visited.add(pageUrl);
        }

        if (isSameStopUrl(pageUrl || nextUrl, stopUrl)) {
          continue;
        }

        queue.push({
          content: response.text,
          contentBaseUrl: page.contentBaseUrl,
          pageUrl: pageUrl || nextUrl,
        });
      } catch (error) {
        if (error instanceof AppError && error.code === 'CANCELLED') {
          throw error;
        }

        context.trace?.({
          field: 'ruleContent.nextContentUrl',
          rule: nextRule,
          status: 'error',
          error: error instanceof Error ? error.message : '正文分页请求失败',
        });
      }
    }

    if (truncated) {
      context.trace?.({
        field: 'ruleContent.pagination',
        rule: nextRule,
        status: 'error',
        error: `正文分页已达上限 ${maxPages} 页，后续内容未抓取`,
      });
    }
  }

  const text = pageTexts.join('\n');
  const replaceRegexRule = config.ruleContent.replaceRegex ?? '';
  let replacedText = text;

  if (replaceRegexRule.trim()) {
    const startedAt = Date.now();

    try {
      replacedText = await applySourceReplaceRegex(text, replaceRegexRule, context);
      context.trace?.({
        field: 'ruleContent.replaceRegex',
        rule: replaceRegexRule,
        status: replacedText !== text ? 'success' : 'empty',
        output: replacedText,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (error) {
      context.trace?.({
        field: 'ruleContent.replaceRegex',
        rule: replaceRegexRule,
        status: 'error',
        error: error instanceof Error ? error.message : '替换规则执行失败',
        elapsedMs: Date.now() - startedAt,
      });
      replacedText = text;
    }
  }

  // 纯文本与 HTML 两条路径都做同样的尾部清理：清理零宽字符、统一换行，
  // 逐行 trim 并丢弃空行；替换规则可能删掉整行或留下额外空白，这里一并收敛。
  const normalized = replacedText
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');

  if (!normalized) {
    throw new AppError('VALIDATION_FAILED', '正文内容为空');
  }

  return normalized;
}
