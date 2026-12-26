import { splitUrlOptions as splitLegadoUrlOptions } from '@/engine/legado-js/urlOptions';
import type { LegadoRssArticleState } from '@/engine/legado-js/types';
import { getOrigin, resolveRuleUrl } from '@/engine/network/url';
import { isMediaManifestText, splitMediaUrlLine } from '@/engine/source/legadoMediaSource';
import { hasUrlScriptSegments, resolveUrlRule } from '@/engine/source/urlRule';
import {
  evaluateContentAsync,
  extractFieldAsync,
  parseScriptRule,
  selectItemsAsync,
  type RuleScriptRunner,
} from '@/engine/rule/script';
import { decodeHtmlEntities, htmlToText } from '@/features/local-books/epub/html';
import { mediaUrlFromHtml, rssMediaLine } from '@/features/reader/utils/videoSource';
import { AppError, InvalidRequestHeaderError } from '@/utils/errors';

import { getRssArticleSnapshot, rememberRssArticles } from './rssArticleCache';
import {
  createRssRunner,
  requestRssContent,
  runRssPageScript,
  prepareRssWebRequest,
} from './rssRuntime';
import {
  loadRssArticleVariables,
  loadRssSourceVariables,
  saveRssArticleVariables,
  type RssArticleVariableEntry,
} from './rssSession';
import type { RssSource } from './rssSources';

/**
 * RSS 订阅抓取与解析。
 *
 * 两种源共用一套入口：
 * - ruleArticles 为空：按标准 RSS 2.0 / Atom 解析，自动取标题、链接、
 *   时间、摘要、正文与图片；
 * - ruleArticles 非空：与书源相同的选择器 / 脚本规则，条目内再用
 *   ruleTitle、ruleLink、ruleContent 等字段规则提取。
 *
 * 源可以带 sortUrl、请求头与 jsLib，规则里的脚本交给书源 JS 内核执行。
 */

export interface RssArticle {
  title: string;
  link: string;
  /** 发布时间原文，保留站点格式 */
  pubDate: string | null;
  /** 纯文本摘要，用于列表 */
  summary: string | null;
  /** feed 自带的正文 HTML，阅读时优先使用 */
  content: string | null;
  image: string | null;
  /** 所属订阅源的类型：0 网页、1 图片、2 视频（与 Legado RssSource.type 对齐） */
  type?: number;
  /** 所属分类名称，对应 Legado 的 RssArticle.sort */
  sort?: string;
  /** 源地址，对应 Legado 的 RssArticle.origin */
  origin?: string;
  /** 文章级变量，对应 Legado 的 RssArticle.variable（列表规则写入、正文规则读取） */
  variables?: Record<string, unknown>;
}

/** 分类列表项：脚本或 JSON 解析出的「名称::地址」 */
export interface RssSort {
  name: string;
  url: string;
}

export interface RssArticlesResult {
  articles: RssArticle[];
  /** ruleNextPage 为 PAGE 时的下一页页码 */
  nextPage: number | null;
  /** ruleNextPage 提取到的下一页地址 */
  nextUrl: string | null;
}

/** 转书与章节回查 feed 的最大页数，两处共用 */
export const RSS_BOOK_MAX_PAGES = 3;

function createRssArticleState(
  fields: Partial<Omit<LegadoRssArticleState, 'variables'>> & {
    variables?: Record<string, unknown>;
  },
): LegadoRssArticleState {
  return {
    origin: fields.origin ?? '',
    sort: fields.sort ?? '',
    title: fields.title ?? '',
    order: fields.order ?? '',
    link: fields.link ?? '',
    pubDate: fields.pubDate ?? '',
    description: fields.description ?? '',
    content: fields.content ?? '',
    image: fields.image ?? '',
    group: fields.group ?? '',
    read: fields.read ?? false,
    type: fields.type ?? '',
    durPos: fields.durPos ?? '',
    variables: { ...(fields.variables ?? {}) },
  };
}

/**
 * 模板替换：{{page}}、{{key}} 与变量名 {{变量}}。
 *
 * 变量表来自源会话（source.getVariable 读到的键值表）；未命中的占位符原样保留，
 * 避免把普通 URL 里的花括号改坏。
 */
function applyTemplate(
  template: string,
  values: { page: number; key: string; variables: Record<string, unknown> },
): string {
  const replaced = template
    .split('{{page}}')
    .join(String(values.page))
    .split('{{key}}')
    .join(encodeURIComponent(values.key))
    .split('{{searchKey}}')
    .join(encodeURIComponent(values.key));

  if (!replaced.includes('{{')) {
    return replaced;
  }

  return replaced.replace(/\{\{([^{}]+)\}\}/g, (match, expression: string) => {
    const name = expression.trim();

    if (!name || !Object.prototype.hasOwnProperty.call(values.variables, name)) {
      return match;
    }

    const value = values.variables[name];

    return value === null || value === undefined ? '' : String(value);
  });
}

/** Legado 的 JSON 分类表 {"分类名":"分类地址"} */
function parseSortJson(raw: string): RssSort[] | null {
  const trimmed = raw.trim();

  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }

    const sorts = Object.entries(parsed as Record<string, unknown>).flatMap(
      ([name, url]): RssSort[] =>
        typeof url === 'string' && url.trim() ? [{ name: name.trim(), url: url.trim() }] : [],
    );

    return sorts.length > 0 ? sorts : null;
  } catch {
    return null;
  }
}

/** 网页和路由参数均不可信。它们只能选择同源分类，不得提供脚本、请求选项或会话变量。 */
export function readRssWebSorts(source: RssSource, raw: string): RssSort[] {
  const text = raw.trim();
  if (!text) return [];
  const sorts = text.startsWith('{') ? parseSortJson(text) : [{ name: '', url: text }];
  const origin = getOrigin(splitLegadoUrlOptions(source.sourceUrl).url).toLowerCase();
  if (text.length > 16384 || !sorts || !origin) {
    throw new AppError('VALIDATION_FAILED', '网页提供的订阅分类格式不正确');
  }
  return sorts.map(({ name, url }) => {
    const target = resolveRuleUrl(source.sourceUrl, url);
    if (
      /[\\\x00-\x1f\x7f{}<>]/.test(url.replaceAll('{{page}}', '')) ||
      hasUrlScriptSegments(url) ||
      getOrigin(target).toLowerCase() !== origin
    ) {
      throw new AppError('VALIDATION_FAILED', '网页只能打开当前订阅源下的普通分类地址');
    }
    return { name, url: target };
  });
}

/**
 * 解析订阅源的分类列表。
 *
 * 对齐 Legado 的 sortUrls：
 * - sortUrl 为空：使用 sourceUrl 作为唯一分类；
 * - sortUrl 是 JSON 对象：按「名称 -> 地址」映射；
 * - sortUrl 是脚本（@js: / <js>）：执行脚本，结果按 && 或换行拆分，
 *   每段是「名称::地址」；结果只有一段且不含 :: 时当作单个匿名地址（兼容旧版）；
 * - 其他情况：sortUrl 本身作为匿名分类地址。
 */
async function resolveRssSortsWithRunner(
  source: RssSource,
  runner: RuleScriptRunner,
): Promise<RssSort[]> {
  const fallback: RssSort[] = [{ name: '', url: source.sourceUrl }];
  const raw = source.sortUrl.trim();

  if (!raw) {
    return fallback;
  }

  const jsonSorts = parseSortJson(raw);

  if (jsonSorts) {
    return jsonSorts;
  }

  if (!parseScriptRule(raw)) {
    const entries = raw
      .split(/(?:&&|\n)+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (entries.length && entries.every((item) => /^[^:/\n]+::/.test(item))) {
      return entries.map((item) => {
        const split = item.indexOf('::');
        return { name: item.slice(0, split).trim(), url: item.slice(split + 2).trim() };
      });
    }
    return [{ name: '', url: raw }];
  }

  let value = '';

  try {
    // Legado 的 sortUrl 常写成「脚本 + 后续规则」（例如 </js>$.url），
    // 交给 evaluateContentAsync 处理 script.rest，避免把整个对象文本当成地址。
    value = (
      await evaluateContentAsync(raw, raw, {
        runner,
        baseUrl: source.sourceUrl,
        values: {},
      })
    ).trim();
  } catch (error) {
    if (error instanceof InvalidRequestHeaderError) {
      throw error;
    }
    return fallback;
  }

  if (!value) {
    return fallback;
  }

  const scriptJson = parseSortJson(value);

  if (scriptJson) {
    // 脚本产物同样是页面数据：分类地址携带脚本片段时丢弃，不再二次当规则求值
    const safeSorts = scriptJson.filter((sort) => !hasUrlScriptSegments(sort.url));

    return safeSorts.length > 0 ? safeSorts : fallback;
  }

  const segments = value
    .split(/(?:&&|\n)+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  if (segments.length === 0) {
    return fallback;
  }

  // 兼容返回单个地址的脚本：没有 :: 且只有一段时当成匿名分类地址
  const singleSegment = segments.length === 1 ? (segments[0] ?? '') : '';

  if (singleSegment && !singleSegment.includes('::')) {
    return hasUrlScriptSegments(singleSegment) ? fallback : [{ name: '', url: singleSegment }];
  }

  const sorts: RssSort[] = [];

  segments.forEach((segment) => {
    const index = segment.indexOf('::');

    if (index < 0) {
      return;
    }

    const name = segment.slice(0, index).trim();
    const url = segment.slice(index + 2).trim();

    if (url && !hasUrlScriptSegments(url)) {
      sorts.push({ name, url });
    }
  });

  return sorts.length > 0 ? sorts : fallback;
}

/** 解析订阅源的分类列表；脚本类 sortUrl 会使用源会话执行脚本 */
export async function resolveRssSorts(source: RssSource): Promise<RssSort[]> {
  const runner = await createRssRunner(source);

  try {
    return await resolveRssSortsWithRunner(source, runner);
  } finally {
    await runner.flush().catch(() => undefined);
  }
}

/**
 * 部分源把整段 HTML 转义后再放进 content/description
 * （例如 &lt;p&gt;正文&lt;/p&gt;）。直接走 htmlToText 会把这些标签当普通文字保留，
 * 检测到转义标签时先解一层实体，再按 HTML 去标签。
 */
function decodeEscapedMarkup(value: string): string {
  return /&lt;\/?[a-zA-Z][a-zA-Z0-9]*\/?(?:\s|&gt;)/.test(value)
    ? decodeHtmlEntities(value)
    : value;
}

function cleanText(value: string): string {
  return htmlToText(decodeEscapedMarkup(value));
}

/** 供转书等调用方复用同一套「HTML 转纯文本」规则 */
export function cleanRssArticleHtml(value: string): string {
  return cleanText(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function unwrapCdata(raw: string): string {
  const trimmed = raw.trim();
  const match = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(trimmed);

  return match?.[1] ?? trimmed;
}

function readXmlRaw(block: string, names: readonly string[]): string {
  for (const name of names) {
    const tag = escapeRegExp(name);
    const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, 'i');
    const match = pattern.exec(block);

    if (match) {
      return unwrapCdata(match[1] ?? '');
    }
  }

  return '';
}

function readXmlText(block: string, names: readonly string[]): string {
  const raw = readXmlRaw(block, names);

  return raw ? cleanText(raw) : '';
}

function collectXmlBlocks(xml: string, tag: string): string[] {
  const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi');
  const blocks: string[] = [];
  let match: RegExpExecArray | null = pattern.exec(xml);

  while (match) {
    blocks.push(match[1] ?? '');
    match = pattern.exec(xml);
  }

  return blocks;
}

/** Atom 的 href 常带 &amp; 等实体，取 URL 后必须解码再交给网络层 */
function decodeUrl(value: string | undefined): string {
  return value ? decodeHtmlEntities(value).trim() : '';
}

/** 这些 rel 指向 feed 自身或附件，不能当文章地址 */
const ATOM_NON_ARTICLE_REL = /rel\s*=\s*["'](?:self|enclosure|replies|edit|hub|license)["']/i;

function readAtomLink(block: string): string {
  const tagPattern = /<link\b[^>]*>/gi;
  const tags: string[] = [];
  let match: RegExpExecArray | null = tagPattern.exec(block);

  while (match) {
    tags.push(match[0]);
    match = tagPattern.exec(block);
  }

  const alternate = tags.find((tag) => /rel\s*=\s*["']alternate["']/i.test(tag));
  // 没有 alternate 时跳过 self / enclosure 等，避免把 feed 自身地址当文章
  const fallback = tags.find((tag) => !ATOM_NON_ARTICLE_REL.test(tag));
  const target = alternate ?? fallback;
  const href = target ? /href\s*=\s*["']([^"']+)["']/i.exec(target)?.[1] : '';

  if (href) {
    return decodeUrl(href);
  }

  // 再退到 Atom 的 <id>，但只接受真正的 http(s) 地址（tag:/urn: 不是可抓取链接）
  const id = decodeUrl(readXmlRaw(block, ['id']).trim());

  return /^https?:\/\//i.test(id) ? id : '';
}

function readFeedImage(block: string, html: string): string {
  const thumbnail = /<media:thumbnail\b[^>]*\burl\s*=\s*["']([^"']+)["']/i.exec(block);

  if (thumbnail?.[1]) {
    return decodeUrl(thumbnail[1]);
  }

  const enclosurePattern = /<enclosure\b[^>]*>/gi;
  let match: RegExpExecArray | null = enclosurePattern.exec(block);

  while (match) {
    const tag = match[0];

    if (/type\s*=\s*["'][^"']*image\//i.test(tag)) {
      const url = /url\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];

      if (url) {
        return decodeUrl(url);
      }
    }

    match = enclosurePattern.exec(block);
  }

  const img = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(html);

  return decodeUrl(img?.[1]);
}

/**
 * 标准 RSS 2.0 与 Atom 解析。
 *
 * RSS 用 item/title/link/description/content:encoded/pubDate，
 * Atom 用 entry/title/link@href/summary/content/published。
 */
export function parseFeedArticles(xml: string, baseUrl: string): RssArticle[] {
  const rssItems = collectXmlBlocks(xml, 'item');
  const isAtom = rssItems.length === 0;
  const blocks = isAtom ? collectXmlBlocks(xml, 'entry') : rssItems;

  return blocks
    .flatMap((block): RssArticle[] => {
      const title = readXmlText(block, ['title']);

      if (!title) {
        return [];
      }

      const link = isAtom ? readAtomLink(block) : readXmlText(block, ['link']);
      const pubDate = readXmlText(block, ['pubDate', 'dc:date', 'published', 'updated']);
      const description = readXmlRaw(block, ['description', 'summary']);
      const content = readXmlRaw(block, ['content:encoded', 'content']);
      const image = readFeedImage(block, decodeEscapedMarkup(content || description));

      return [
        {
          title,
          link: link ? resolveRuleUrl(baseUrl, link) : '',
          pubDate: pubDate || null,
          summary: description ? cleanText(description).slice(0, 600) : null,
          content: content || null,
          image: image ? resolveRuleUrl(baseUrl, image) : null,
        },
      ];
    })
    .filter((article) => article.title.length > 0 && article.link.length > 0);
}

async function parseRuleArticles(
  source: RssSource,
  content: string,
  baseUrl: string,
  runner: RuleScriptRunner,
  sortName: string,
  page: number,
  searchKey = '',
): Promise<RssArticle[]> {
  let rule = source.ruleArticles.trim();
  const reverse = rule.startsWith('-');

  if (reverse) {
    rule = rule.slice(1);
  }

  // 列表规则阶段也有 rssArticle 上下文：这里写入的变量会作为每条文章的初始变量
  const listState = createRssArticleState({
    origin: source.sourceUrl,
    sort: sortName,
    type: String(source.type),
  });
  const items = await selectItemsAsync(content, rule, {
    runner,
    baseUrl,
    values: { rssArticle: listState, page, key: searchKey, searchKey },
  });
  const sharedVariables = { ...listState.variables };
  const articles: RssArticle[] = [];
  const variableEntries: RssArticleVariableEntry[] = [];

  for (const item of items) {
    // 同一篇文章的标题、链接、时间等字段规则共享一个 rssArticle 上下文与变量表
    const articleState = createRssArticleState({
      origin: source.sourceUrl,
      sort: sortName,
      type: String(source.type),
      variables: sharedVariables,
    });
    const context = {
      runner,
      baseUrl,
      values: { rssArticle: articleState, page, key: searchKey, searchKey },
    };
    const title = cleanText((await extractFieldAsync(item, source.ruleTitle, context)) ?? '');

    if (!title) {
      continue;
    }

    articleState.title = title;

    const linkValue = await extractFieldAsync(item, source.ruleLink, context, {
      mergeHtmlValues: false,
    });
    const link = linkValue ? resolveRuleUrl(baseUrl, linkValue) : '';

    if (!link) {
      continue;
    }

    articleState.link = link;

    const pubDate = ((await extractFieldAsync(item, source.rulePubDate, context)) ?? '').trim();
    const description = (await extractFieldAsync(item, source.ruleDescription, context)) ?? '';
    const imageValue = await extractFieldAsync(item, source.ruleImage, context, {
      mergeHtmlValues: false,
    });
    const image = imageValue ? resolveRuleUrl(baseUrl, imageValue) : null;

    articleState.pubDate = pubDate;
    articleState.description = description;
    articleState.image = image ?? '';

    const variables = { ...articleState.variables };
    const hasVariables = Object.keys(variables).length > 0;

    articles.push({
      title,
      link,
      pubDate: pubDate || null,
      summary: description ? cleanText(description).slice(0, 600) : null,
      content: null,
      image,
      type: source.type,
      sort: sortName,
      origin: source.sourceUrl,
      variables: hasVariables ? variables : undefined,
    });

    if (hasVariables) {
      variableEntries.push({ origin: source.sourceUrl, link, variables });
    }
  }

  if (reverse) {
    articles.reverse();
  }

  if (variableEntries.length > 0) {
    try {
      await saveRssArticleVariables(variableEntries);
    } catch {
      // 文章变量写盘失败不影响列表展示，正文规则会拿到空变量
    }
  }

  return articles;
}

async function resolveNextPage(
  source: RssSource,
  content: string,
  baseUrl: string,
  page: number,
  runner: RuleScriptRunner,
  searchKey = '',
): Promise<Pick<RssArticlesResult, 'nextPage' | 'nextUrl'>> {
  const rule = source.ruleNextPage.trim();

  if (!rule) {
    return { nextPage: null, nextUrl: null };
  }

  if (rule.toUpperCase() === 'PAGE') {
    return { nextPage: page + 1, nextUrl: null };
  }

  try {
    const extracted = await evaluateContentAsync(content, rule, {
      runner,
      baseUrl,
      values: { page, key: searchKey, searchKey },
    });
    const value = extracted.trim();

    // evaluateContentAsync 在规则未命中时返回空串，不能当成下一页地址
    if (!value || value.length > 2000) {
      return { nextPage: null, nextUrl: null };
    }

    // 页面内容提取出的下一页地址只是数据：携带脚本片段的链接不得再当规则求值
    if (hasUrlScriptSegments(value)) {
      return { nextPage: null, nextUrl: null };
    }

    return { nextPage: null, nextUrl: resolveRuleUrl(baseUrl, value) };
  } catch (error) {
    if (error instanceof InvalidRequestHeaderError) {
      throw error;
    }
    return { nextPage: null, nextUrl: null };
  }
}

/** 同一页里可能出现重复条目，按链接去重后再交给列表/转书使用 */
function dedupeByLink(articles: readonly RssArticle[]): RssArticle[] {
  const seen = new Set<string>();

  return articles.filter((article) => {
    if (!article.link || seen.has(article.link)) {
      return false;
    }

    seen.add(article.link);

    return true;
  });
}

export interface FetchRssArticlesOptions {
  page?: number;
  /** 上一页解析出的下一页地址 */
  nextUrl?: string | null;
  /** 选中的分类名称，记录到文章的 sort 字段 */
  sortName?: string;
  /** 选中的分类地址（由 resolveRssSorts 得到）；不传时使用第一个分类 */
  sortUrl?: string;
  /** RSS 订阅内搜索关键字；有值时使用 source.searchUrl 作为列表入口 */
  searchKey?: string;
  /** 取消当前列表请求、登录检查或脚本 */
  signal?: AbortSignal;
}

export async function fetchRssArticles(
  source: RssSource,
  options: FetchRssArticlesOptions = {},
): Promise<RssArticlesResult> {
  const page = Math.max(1, Math.round(options.page ?? 1));
  const searchKey = options.searchKey?.trim() ?? '';
  const runner = await createRssRunner(source, options.signal);

  try {
    let target = options.nextUrl?.trim() ?? '';
    const usingNextUrl = target.length > 0;
    let sortName = options.sortName ?? '';

    if (!target) {
      const explicitSortUrl = options.sortUrl?.trim() ?? '';

      if (searchKey) {
        target = source.searchUrl.trim();

        if (!target) {
          throw new AppError('RULE_UNSUPPORTED', '订阅源未配置搜索地址');
        }

        sortName = '搜索';
      } else if (explicitSortUrl) {
        target = explicitSortUrl;
      } else {
        const sorts = await resolveRssSortsWithRunner(source, runner);
        const first = sorts[0] ?? { name: '', url: source.sourceUrl };

        target = first.url;
        sortName = options.sortName ?? first.name;
      }
    }

    // URL 片段脚本与模板只来自书源配置地址；nextUrl 是上一页内容提取出的数据，
    // 不按规则求值（否则页面可注入 <js>/@js: 触发脚本执行），也不替换变量模板，
    // 但仍拆出 ,{...} 选项供请求头、请求体与编码使用，地址部分保持原样。
    let urlTemplate = target;
    let requestOptions: Record<string, unknown> = {};

    if (usingNextUrl) {
      if (hasUrlScriptSegments(target)) {
        return { articles: [], nextPage: null, nextUrl: null };
      }

      // 纯文本拆分：只做分隔符扫描与 JSON 解析，不执行脚本，也不求值模板
      const split = splitLegadoUrlOptions(target, { skipTemplates: true });

      urlTemplate = split.url;
      requestOptions = split.options;
    } else {
      // URL 片段脚本（`<js>...</js>` / `@result`）先求值，再拆 `,{...}` 选项与替换模板变量
      const resolvedTarget = await resolveUrlRule(target, {
        runner,
        values: {
          page,
          key: searchKey,
          searchKey,
          baseUrl: source.sourceUrl,
        },
      });
      const split = splitLegadoUrlOptions(resolvedTarget.text, {
        skipTemplates: true,
      });

      urlTemplate = split.url;
      requestOptions = split.options;
    }

    let resolvedPath = urlTemplate;

    if (!usingNextUrl) {
      const templateValues = { page, key: searchKey, variables: runner.getVariables() };

      resolvedPath = applyTemplate(urlTemplate, templateValues);

      // 搜索与分类地址的 POST 请求体同样支持 {{page}}、{{key}} 与会话变量占位符。
      if (typeof requestOptions.body === 'string' && requestOptions.body.includes('{{')) {
        requestOptions = {
          ...requestOptions,
          body: applyTemplate(requestOptions.body, templateValues),
        };
      }
    }

    // ruleNextPage 写 PAGE 但地址里没有 {{page}} 时，按常见 page 参数继续翻页。
    // 地址已自带 page=1 时必须替换而不是追加，否则会拼成 ?page=1&page=2，
    // 服务端取哪个参数不确定，常见结果是永远返回第 1 页。
    if (!usingNextUrl && page > 1 && !urlTemplate.includes('{{page}}')) {
      if (/([?&])page=\d+/i.test(resolvedPath)) {
        resolvedPath = resolvedPath.replace(/([?&])page=\d+/gi, `$1page=${page}`);
      } else {
        resolvedPath += `${resolvedPath.includes('?') ? '&' : '?'}page=${page}`;
      }
    }

    const requestUrl = resolveRuleUrl(source.sourceUrl, resolvedPath);

    if (!requestUrl) {
      throw new AppError('RULE_UNSUPPORTED', '订阅源地址为空或无法解析请求地址');
    }

    const response = await requestRssContent(
      runner,
      requestUrl,
      { page, key: searchKey, searchKey, baseUrl: source.sourceUrl },
      requestOptions,
      !usingNextUrl,
      options.signal,
    );
    const content = response.text;
    const baseUrl = response.url || requestUrl;

    if (!source.ruleArticles.trim()) {
      // 标准 feed 没有分页，一次返回全部条目
      const articles = dedupeByLink(parseFeedArticles(content, baseUrl)).map((article) => ({
        ...article,
        type: source.type,
        sort: sortName,
        origin: source.sourceUrl,
      }));

      // 列表已经拿到正文/摘要，打开文章时不必再请求一次
      rememberRssArticles(source.id, articles);

      return {
        articles,
        nextPage: null,
        nextUrl: null,
      };
    }

    const articles = dedupeByLink(
      await parseRuleArticles(source, content, baseUrl, runner, sortName, page, searchKey),
    );

    rememberRssArticles(source.id, articles);

    // 空页通常意味着已经翻到底（或页码越界）：不再给出下一页，
    // 避免「加载更多」对没有数据的页码反复请求。
    if (articles.length === 0) {
      return { articles, nextPage: null, nextUrl: null };
    }

    const next = await resolveNextPage(source, content, baseUrl, page, runner, searchKey);

    return { articles, ...next };
  } finally {
    await runner.flush().catch(() => undefined);
  }
}

export interface RssBodyArticle {
  link: string;
  title?: string;
  pubDate?: string | null;
  summary?: string | null;
  content?: string | null;
  image?: string | null;
  sort?: string | null;
  type?: number | null;
}

/** 章节阅读与文章详情页能提供的文章元数据 */
export type RssChapterMeta = Omit<RssBodyArticle, 'link' | 'content'>;

/** 正文来源：feed 自带正文 / 规则抓取 / 摘要回退 / 空 */
export type RssBodyKind = 'content' | 'rule' | 'summary' | 'empty';

export interface RssBodyResult {
  text: string;
  /** 阅读页可用的规则 HTML；章节缓存与收藏仍只保存纯文本。 */
  html?: string;
  /** 视频源专用。原始清单或带请求选项的一行地址，不进入文字快照。 */
  media?: string;
  kind: RssBodyKind;
}

function parseBodyMarkup(source: RssSource, raw: string, kind: 'content' | 'rule'): RssBodyResult {
  const html = decodeEscapedMarkup(raw);
  const text = htmlToText(html);
  const body: RssBodyResult = { text, html, kind };
  if (source.type !== 2) return body;
  if (isMediaManifestText(html)) return { ...body, media: html.trim() };

  // 保留纯地址的选项值和空格。网页链接的可见文字即使形似地址，也不代表视频。
  const lines = /<[a-z][^>]*>/i.test(html)
    ? /<a\b/i.test(html)
      ? ''
      : text
    : decodeHtmlEntities(html);
  for (const line of lines.split(/[\r\n]+/)) {
    const media = rssMediaLine(line);
    if (media) return { ...body, media };
  }
  const media = mediaUrlFromHtml(html);
  return media ? { ...body, media } : body;
}

export interface RssArticleBodyOptions {
  /** 跳过 ruleContent 抓取：翻页查找正文前已经对同一链接尝试过 */
  skipRuleContent?: boolean;
  signal?: AbortSignal;
  refresh?: boolean;
}

/** 正文规则执行后若文章变量有变化，写回文章级变量存储 */
async function persistArticleVariables(
  origin: string,
  link: string,
  previous: Record<string, unknown>,
  current: Record<string, unknown>,
): Promise<void> {
  if (!origin || !link) {
    return;
  }

  let changed = false;

  try {
    changed = JSON.stringify(previous) !== JSON.stringify(current);
  } catch {
    changed = true;
  }

  if (!changed) {
    return;
  }

  try {
    if (Object.keys(current).length > 0) {
      await saveRssArticleVariables([{ origin, link, variables: { ...current } }]);
    } else {
      await saveRssArticleVariables([{ origin, link, variables: {} }], { removeEmpty: true });
    }
  } catch {
    // 文章变量写盘失败不影响正文展示
  }
}

/**
 * 读取文章正文，并标明来源。
 *
 * 优先级：feed 自带正文 → 列表短时缓存 → 源 ruleContent 抓文章页 → feed 摘要。
 * 摘要只是列表信息，调用方不得把 kind === 'summary' 的结果写入章节缓存。
 */
export async function resolveRssArticleBody(
  source: RssSource,
  article: RssBodyArticle,
  options: RssArticleBodyOptions = {},
): Promise<RssBodyResult> {
  const cached = article.link ? getRssArticleSnapshot(source.id, article.link) : null;
  const title = article.title?.trim() ? article.title : (cached?.title ?? '');
  const pubDate = article.pubDate ?? cached?.pubDate ?? '';
  const image = article.image ?? cached?.image ?? '';
  const sort = article.sort ?? cached?.sort ?? '';
  const feedContent = article.content?.trim()
    ? article.content
    : options.refresh
      ? null
      : (cached?.content ?? null);
  const summary = article.summary?.trim() ? article.summary : (cached?.summary ?? null);

  const rule = options.skipRuleContent ? '' : source.ruleContent.trim();
  const feedBody = feedContent ? parseBodyMarkup(source, feedContent, 'content') : null;
  // 有的订阅把说明放在 feed，播放地址要执行正文规则才能拿到。
  if (feedBody?.media || (feedBody?.text && (source.type !== 2 || !rule))) return feedBody;

  if (rule && article.link) {
    try {
      const runner = await createRssRunner(source, options.signal);

      try {
        // 列表解析保存的文章变量与源会话变量都带进正文规则
        const loadedVariables = await loadRssArticleVariables(source.sourceUrl, article.link);
        const articleState = createRssArticleState({
          origin: source.sourceUrl,
          sort,
          title,
          link: article.link,
          pubDate,
          description: summary ?? '',
          content: feedContent ?? '',
          image,
          type: String(source.type),
          variables: loadedVariables,
        });
        const parts: string[] = [];
        const visited = new Set<string>();
        let url = article.link;
        // 正文分页有独立规则，循环和异常分页不能丢掉已取到的正文。
        while (url && !visited.has(url) && visited.size < 20) {
          visited.add(url);
          try {
            const values = { rssArticle: articleState, baseUrl: url };
            const response = await requestRssContent(
              runner,
              url,
              values,
              undefined,
              false,
              options.signal,
            );
            const baseUrl = response.url || url;
            const context = { runner, baseUrl, values };
            const part = await evaluateContentAsync(response.text, rule, context);
            if (!part.trim()) break;
            parts.push(part);
            if (!source.nextContentUrl) break;
            const next = (
              await evaluateContentAsync(response.text, source.nextContentUrl, context)
            ).trim();
            if (!next || next.length > 2000 || hasUrlScriptSegments(next)) break;
            url = resolveRuleUrl(baseUrl, next);
          } catch (error) {
            if (options.signal?.aborted || error instanceof InvalidRequestHeaderError) throw error;
            if (!parts.length) throw error;
            break;
          }
        }
        const extracted = parts.join('\n');

        await persistArticleVariables(
          source.sourceUrl,
          article.link,
          loadedVariables,
          articleState.variables,
        );

        // 纯选择器未命中时 evaluateContentAsync 返回空串，不会把整页 HTML 当成正文
        if (extracted.trim()) {
          const body = parseBodyMarkup(source, extracted, 'rule');
          if (
            body.text ||
            body.media ||
            /<(?:img|video|audio|iframe|canvas)\b/i.test(body.html ?? '')
          )
            return body;
        }
      } finally {
        await runner.flush().catch(() => undefined);
      }
    } catch (error) {
      if (options.signal?.aborted || error instanceof InvalidRequestHeaderError) throw error;
      // 正文抓取失败时回退摘要，列表与阅读入口仍可用
    }
  }

  if (feedBody?.text) return feedBody;
  if (summary) {
    const text = cleanText(summary);

    if (text) {
      return { text, kind: 'summary' };
    }
  }

  return { text: '', kind: 'empty' };
}

/** 只需要正文文本时的兼容入口 */
export async function loadRssArticleBody(
  source: RssSource,
  article: RssBodyArticle,
): Promise<string> {
  return (await resolveRssArticleBody(source, article)).text;
}

/**
 * RSS 书籍章节正文，并标明是否只是摘要。
 *
 * 有 ruleContent 时按规则抓文章页；没有正文规则时正文在 feed 条目里，
 * 按转书时的分页上限重新拉取并匹配链接。摘要回退只用于显示，不落缓存。
 */
export async function resolveRssChapterBody(
  source: RssSource,
  link: string,
  meta: RssChapterMeta = {},
  options: Pick<RssArticleBodyOptions, 'signal' | 'refresh'> = {},
): Promise<RssBodyResult> {
  const direct = await resolveRssArticleBody(source, { ...meta, link }, options);

  if (direct.kind === 'content' || direct.kind === 'rule') {
    return direct;
  }

  // 列表缓存已经确认这一条没有 feed 正文：再翻页也不会变出正文，
  // 直接返回摘要，避免摘要文章每次阅读都多发 1~3 次请求。
  const cached = getRssArticleSnapshot(source.id, link);

  if (
    !options.refresh &&
    cached &&
    !cached.content &&
    (direct.kind === 'summary' || !source.ruleContent)
  ) {
    return direct;
  }

  let page = 1;
  let nextUrl: string | null = null;
  let mode: 'page' | 'url' = 'page';

  for (let index = 0; index < RSS_BOOK_MAX_PAGES; index += 1) {
    let result: RssArticlesResult;

    try {
      result = await fetchRssArticles(source, {
        page,
        nextUrl: mode === 'url' ? nextUrl : null,
        signal: options.signal,
      });
    } catch (error) {
      if (options.signal?.aborted || error instanceof InvalidRequestHeaderError) throw error;
      // 列表拉取失败时保持空正文，阅读页会提示刷新
      break;
    }

    const article = result.articles.find((item) => item.link === link);

    if (article) {
      // 同一链接的 ruleContent 在上面的 direct 阶段已经请求过（成功或失败），
      // 这里只读 feed 正文/摘要，避免每章额外再抓一次正文页。
      const resolved = await resolveRssArticleBody(source, article, { skipRuleContent: true });

      if (resolved.kind !== 'empty') {
        return resolved;
      }
    }

    if (result.nextUrl) {
      nextUrl = result.nextUrl;
      mode = 'url';
    } else if (result.nextPage !== null) {
      page = result.nextPage;
      mode = 'page';
    } else {
      break;
    }
  }

  return direct;
}

/** 先选出唯一播放资源，再按它的实际地址读取会话。文章头不能直接转交给媒体站点。 */
export async function resolveRssVideo(
  source: RssSource,
  link: string,
  meta: RssChapterMeta,
  signal: AbortSignal,
  refresh = false,
): Promise<{ content: string; headers: Record<string, string> }> {
  if (source.type !== 2) throw new AppError('VALIDATION_FAILED', '当前订阅源不是视频源');
  const body =
    source.singleUrl || (source.ruleArticles && !source.ruleContent)
      ? null
      : source.ruleArticles
        ? await resolveRssArticleBody(source, { ...meta, link }, { signal, refresh })
        : await resolveRssChapterBody(source, link, meta, { signal, refresh });
  if (signal.aborted) throw new AppError('CANCELLED', '已取消播放');
  const line = body?.media ?? rssMediaLine(link);
  if (!line)
    throw new AppError('VALIDATION_FAILED', '未获取到有效的视频地址，请检查订阅源或打开原文');
  if (isMediaManifestText(line)) return { content: line, headers: {} };
  if (/^file:\/\//i.test(line))
    return { content: splitMediaUrlLine(line).head.trim(), headers: {} };
  const request = await prepareRssWebRequest(source, line, signal);
  // 只传纯地址和已经合并的头，播放器不再用原始选项覆盖合并后的 Cookie。
  return { content: request.uri, headers: request.headers };
}

/** 只需要正文文本时的兼容入口 */
export async function loadRssChapterBody(
  source: RssSource,
  link: string,
  meta: RssChapterMeta = {},
): Promise<string> {
  return (await resolveRssChapterBody(source, link, meta)).text;
}

export type RssWebPage =
  | { kind: 'start'; html: string; url: string }
  | { kind: 'web'; request: Awaited<ReturnType<typeof prepareRssWebRequest>> };

export type RssStartPage = RssWebPage | { kind: 'video'; url: string };

/** 只有配置了起始页或单网址的源才绕过列表。空的脚本结果仍然进入分类页。 */
export async function resolveRssStartPage(source: RssSource): Promise<RssStartPage | null> {
  if (source.singleUrl) {
    const [sort] = await resolveRssSorts(source);
    const resolved = sort?.url || source.sourceUrl;
    const variables = resolved.includes('{{') ? await loadRssSourceVariables(source.id) : {};
    const link = applyTemplate(resolved, { page: 1, key: '', variables });
    if (source.type === 2) {
      const { head, tail } = splitMediaUrlLine(link);
      const url = rssMediaLine(resolveRuleUrl(source.sourceUrl, head) + tail);
      if (!url) throw new AppError('VALIDATION_FAILED', '单网址视频地址无效');
      return { kind: 'video', url };
    }
    return { kind: 'web', request: await prepareRssWebRequest(source, link) };
  }
  const raw = source.startHtml.trim();
  if (!raw) return null;
  const value = /^(?:@js:|<js>)/i.test(raw)
    ? await runRssPageScript(source, raw, source.sourceUrl)
    : raw;
  const html = String(value ?? '').trim();
  return html ? { kind: 'start', html, url: source.sourceUrl } : null;
}

/** 列表摘要的通用截断，供页面展示使用 */
export function truncateRssSummary(value: string | null, limit = 120): string {
  if (!value) {
    return '';
  }

  const flat = value.replace(/\s+/g, ' ').trim();

  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}
