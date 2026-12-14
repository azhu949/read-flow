import { createEmptySessionState, runLegadoScript } from '@/engine/legado-js/interpreter';
import { fetchHttpSender } from '@/engine/legado-js/transport';
import type { LegadoSessionState } from '@/engine/legado-js/types';
import { requestText } from '@/engine/network/client';
import { resolveRuleUrl } from '@/engine/network/url';
import {
  evaluateContentAsync,
  extractFieldAsync,
  parseScriptRule,
  selectItemsAsync,
  type RuleScriptRunner,
} from '@/engine/rule/script';
import { decodeHtmlEntities, htmlToText } from '@/features/local-books/epub/html';
import { AppError } from '@/utils/errors';

import { getRssArticleSnapshot, rememberRssArticles } from './rssArticleCache';
import { parseRssHeader, type RssSource } from './rssSources';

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

interface RssRequestTemplate {
  urlTemplate: string;
  options: Record<string, unknown>;
}

function createRssRunner(source: RssSource): RuleScriptRunner {
  let state: LegadoSessionState = createEmptySessionState();

  return async (code, values) => {
    try {
      const result = await runLegadoScript({
        input: {
          lib: source.jsLib,
          code,
          values,
          sourceName: source.sourceName,
          sourceUrl: source.sourceUrl,
          loginUi: '',
        },
        state,
        send: fetchHttpSender,
        enabledCookieJar: false,
      });

      state = result.state;

      return result.value;
    } catch {
      // 与书源字段规则一致：脚本失败按空值处理，不让整个订阅列表打不开
      return '';
    }
  };
}

function splitUrlOptions(raw: string): RssRequestTemplate {
  const index = raw.indexOf(',{');

  if (index < 0) {
    return { urlTemplate: raw, options: {} };
  }

  try {
    const parsed: unknown = JSON.parse(raw.slice(index + 1));

    return {
      urlTemplate: raw.slice(0, index),
      options:
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {},
    };
  } catch {
    return { urlTemplate: raw, options: {} };
  }
}

/** 模板替换：{{page}} 与 {{key}} 都替换全部出现位置 */
function applyTemplate(template: string, values: { page: number; key: string }): string {
  return template
    .split('{{page}}')
    .join(String(values.page))
    .split('{{key}}')
    .join(encodeURIComponent(values.key));
}

async function resolveListTarget(
  source: RssSource,
  page: number,
  runner: RuleScriptRunner,
): Promise<string> {
  const raw = (source.sortUrl.trim() || source.sourceUrl).trim();
  const script = parseScriptRule(raw);

  if (!script) {
    return raw;
  }

  // Legado 的 sortUrl 常写成「脚本 + 后续规则」（例如 </js>$.url、@js:... 之后
  // 再跟 JSON 路径）。这里交给 evaluateContentAsync 处理 script.rest，
  // 直接取脚本返回值会把整个 JSON/对象文本当成 URL。
  const value = await evaluateContentAsync(raw, raw, {
    runner,
    baseUrl: source.sourceUrl,
    values: { page },
  });

  return value.trim();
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
): Promise<RssArticle[]> {
  let rule = source.ruleArticles.trim();
  const reverse = rule.startsWith('-');

  if (reverse) {
    rule = rule.slice(1);
  }

  const items = await selectItemsAsync(content, rule, { runner, baseUrl });
  const context = { runner, baseUrl };
  const articles: RssArticle[] = [];

  for (const item of items) {
    const title = cleanText((await extractFieldAsync(item, source.ruleTitle, context)) ?? '');

    if (!title) {
      continue;
    }

    const linkValue = await extractFieldAsync(item, source.ruleLink, context);
    const link = linkValue ? resolveRuleUrl(baseUrl, linkValue) : '';

    if (!link) {
      continue;
    }

    const pubDate = ((await extractFieldAsync(item, source.rulePubDate, context)) ?? '').trim();
    const description = (await extractFieldAsync(item, source.ruleDescription, context)) ?? '';
    const imageValue = await extractFieldAsync(item, source.ruleImage, context);

    articles.push({
      title,
      link,
      pubDate: pubDate || null,
      summary: description ? cleanText(description).slice(0, 600) : null,
      content: null,
      image: imageValue ? resolveRuleUrl(baseUrl, imageValue) : null,
    });
  }

  if (reverse) {
    articles.reverse();
  }

  return articles;
}

async function resolveNextPage(
  source: RssSource,
  content: string,
  baseUrl: string,
  page: number,
  runner: RuleScriptRunner,
): Promise<Pick<RssArticlesResult, 'nextPage' | 'nextUrl'>> {
  const rule = source.ruleNextPage.trim();

  if (!rule) {
    return { nextPage: null, nextUrl: null };
  }

  if (rule.toUpperCase() === 'PAGE') {
    return { nextPage: page + 1, nextUrl: null };
  }

  try {
    const extracted = await evaluateContentAsync(content, rule, { runner, baseUrl });
    const value = extracted.trim();

    // 规则没命中时 evaluateContentAsync 会返回原文，不能当成下一页地址
    if (!value || value === content || value.length > 2000) {
      return { nextPage: null, nextUrl: null };
    }

    return { nextPage: null, nextUrl: resolveRuleUrl(baseUrl, value) };
  } catch {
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
}

export async function fetchRssArticles(
  source: RssSource,
  options: FetchRssArticlesOptions = {},
): Promise<RssArticlesResult> {
  const page = Math.max(1, Math.round(options.page ?? 1));
  const runner = createRssRunner(source);

  let target = options.nextUrl?.trim() ?? '';
  const usingNextUrl = target.length > 0;

  if (!target) {
    target = await resolveListTarget(source, page, runner);
  }

  const { urlTemplate, options: requestOptions } = splitUrlOptions(target);
  let resolvedPath = applyTemplate(urlTemplate, { page, key: '' });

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

  const method =
    typeof requestOptions.method === 'string' && requestOptions.method.toUpperCase() === 'POST'
      ? 'POST'
      : 'GET';
  const body = typeof requestOptions.body === 'string' ? requestOptions.body : null;
  const headers = { ...source.header, ...parseRssHeader(requestOptions.headers) };
  const response = await requestText(requestUrl, { method, body, headers });
  const content = response.text;
  const baseUrl = response.url || requestUrl;

  if (!source.ruleArticles.trim()) {
    // 标准 feed 没有分页，一次返回全部条目
    const articles = dedupeByLink(parseFeedArticles(content, baseUrl));

    // 列表已经拿到正文/摘要，打开文章时不必再请求一次
    rememberRssArticles(source.id, articles);

    return {
      articles,
      nextPage: null,
      nextUrl: null,
    };
  }

  const articles = dedupeByLink(await parseRuleArticles(source, content, baseUrl, runner));

  rememberRssArticles(source.id, articles);

  // 空页通常意味着已经翻到底（或页码越界）：不再给出下一页，
  // 避免「加载更多」对没有数据的页码反复请求。
  if (articles.length === 0) {
    return { articles, nextPage: null, nextUrl: null };
  }

  const next = await resolveNextPage(source, content, baseUrl, page, runner);

  return { articles, ...next };
}

export interface RssBodyArticle {
  link: string;
  title?: string;
  summary?: string | null;
  content?: string | null;
}

/** 正文来源：feed 自带正文 / 规则抓取 / 摘要回退 / 空 */
export type RssBodyKind = 'content' | 'rule' | 'summary' | 'empty';

export interface RssBodyResult {
  text: string;
  kind: RssBodyKind;
}

export interface RssArticleBodyOptions {
  /** 跳过 ruleContent 抓取：翻页查找正文前已经对同一链接尝试过 */
  skipRuleContent?: boolean;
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
  const feedContent = article.content?.trim() ? article.content : (cached?.content ?? null);
  const summary = article.summary?.trim() ? article.summary : (cached?.summary ?? null);

  if (feedContent) {
    const text = cleanText(feedContent);

    if (text) {
      return { text, kind: 'content' };
    }
  }

  const rule = options.skipRuleContent ? '' : source.ruleContent.trim();

  if (rule && article.link) {
    try {
      const runner = createRssRunner(source);
      const response = await requestText(article.link, { headers: source.header });
      const extracted = await evaluateContentAsync(response.text, rule, {
        runner,
        baseUrl: response.url || article.link,
      });

      // 纯选择器未命中时 evaluateContentAsync 会返回原文，
      // 整页 HTML 不能当成正文（否则导航、页脚会被缓存成章节内容）。
      if (extracted.trim() && extracted.trim() !== response.text.trim()) {
        const text = cleanText(extracted);

        if (text) {
          return { text, kind: 'rule' };
        }
      }
    } catch {
      // 正文抓取失败时回退摘要，列表与阅读入口仍可用
    }
  }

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
): Promise<RssBodyResult> {
  const direct = await resolveRssArticleBody(source, { link });

  if (direct.kind === 'content' || direct.kind === 'rule') {
    return direct;
  }

  // 列表缓存已经确认这一条没有 feed 正文：再翻页也不会变出正文，
  // 直接返回摘要，避免摘要文章每次阅读都多发 1~3 次请求。
  const cached = getRssArticleSnapshot(source.id, link);

  if (direct.kind === 'summary' && cached && !cached.content) {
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
      });
    } catch {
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

/** 只需要正文文本时的兼容入口 */
export async function loadRssChapterBody(source: RssSource, link: string): Promise<string> {
  return (await resolveRssChapterBody(source, link)).text;
}

/** 列表摘要的通用截断，供页面展示使用 */
export function truncateRssSummary(value: string | null, limit = 120): string {
  if (!value) {
    return '';
  }

  const flat = value.replace(/\s+/g, ' ').trim();

  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}
