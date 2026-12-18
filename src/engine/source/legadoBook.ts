import { decodeHtmlEntities, htmlToTextWithTagMarks } from '@/features/local-books/epub/html';
import { AppError } from '@/utils/errors';

import { resolveRuleUrl, resolveUrl } from '../network/url';
import { parseHtml } from '../rule/html';
import { applyReplaceRegex, parseReplaceRegexRule, parseRuleJson, type RuleItem } from '../rule';
import {
  evaluateContentAsync,
  extractFieldAsync,
  selectItemsAsync,
  tracedEvaluateContent,
  tracedExtractField,
  tracedSelectItems,
  type RuleEvaluationContext,
} from '../rule/script';
import { protectSpecialContent } from '../rule/specialContent';
import type { LegadoSourceConfig } from './legadoConfig';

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

export async function parseBookDetail(
  content: string,
  config: LegadoSourceConfig,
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
  const itemContext = { ...context, baseUrl };
  const field = (name: string, rule: string) =>
    tracedExtractField(item, rule, `ruleBookInfo.${name}`, itemContext);
  const coverRaw = await field('coverUrl', rules.coverUrl ?? '');
  const tocRaw = await field('tocUrl', rules.tocUrl ?? '');

  return {
    name: await field('name', rules.name ?? ''),
    author: await field('author', rules.author ?? ''),
    intro: await field('intro', rules.intro ?? ''),
    kind: await field('kind', rules.kind ?? ''),
    lastChapter: await field('lastChapter', rules.lastChapter ?? ''),
    coverUrl: coverRaw ? resolveRuleUrl(baseUrl, coverRaw) : null,
    wordCount: await field('wordCount', rules.wordCount ?? ''),
    tocUrl: tocRaw ? resolveRuleUrl(baseUrl, tocRaw) : null,
  };
}

export async function parseCatalog(
  content: string,
  config: LegadoSourceConfig,
  baseUrl: string,
  context: RuleEvaluationContext,
): Promise<SourceChapter[]> {
  const rules = config.ruleToc;
  const listRule = rules.chapterList;

  if (!listRule) {
    throw new AppError('RULE_UNSUPPORTED', '书源没有配置目录规则 ruleToc.chapterList');
  }

  const itemContext = { ...context, baseUrl };
  const items = context.trace
    ? await tracedSelectItems(content, listRule, 'ruleToc.chapterList', itemContext)
    : await selectItemsAsync(content, listRule, itemContext);
  const chapters: SourceChapter[] = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];

    if (!item) {
      continue;
    }

    const shouldTrace = Boolean(context.trace) && index < TRACE_ITEM_LIMIT;
    const extract = (field: string, rule: string): Promise<string | null> =>
      shouldTrace
        ? tracedExtractField(item, rule, `ruleToc.${field}`, itemContext, index)
        : extractFieldAsync(item, rule, itemContext);

    const name = await extract('chapterName', rules.chapterName ?? '');

    if (!name) {
      continue;
    }

    const isVolume = isVolumeItem(item);
    const urlRaw = isVolume ? '' : await extract('chapterUrl', rules.chapterUrl ?? '');

    if (!isVolume && !urlRaw) {
      continue;
    }

    const updateRaw = rules.updateTime ? await extract('updateTime', rules.updateTime) : null;
    const meta = splitChapterMeta(updateRaw, item);

    chapters.push({
      name,
      url: urlRaw ? resolveRuleUrl(baseUrl, urlRaw) : '',
      isVolume,
      volume: meta.volume,
      updateTime: meta.updateTime,
    });
  }

  return chapters;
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

export async function parseContent(
  content: string,
  config: LegadoSourceConfig,
  baseUrl: string,
  context: RuleEvaluationContext,
): Promise<string> {
  const rule = config.ruleContent.content;

  if (!rule) {
    throw new AppError('RULE_UNSUPPORTED', '书源没有配置正文规则 ruleContent.content');
  }

  const raw = await tracedEvaluateContent(content, rule, 'ruleContent.content', {
    ...context,
    baseUrl,
  });

  if (!raw) {
    throw new AppError('VALIDATION_FAILED', '没有解析到正文，请检查 ruleContent 配置');
  }

  // 先把段评气泡与正文图片替换成占位符，再由 htmlToText 去掉其余标签，
  // 否则图片会随 <img> 一起被剥掉。内联标签转成不可见标记，
  // 阅读页据此按高亮标签规则给指定内容着色。
  const marked = extractBubbles(raw, baseUrl);
  const text = marked.includes('<') ? htmlToTextWithTagMarks(marked) : marked;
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
