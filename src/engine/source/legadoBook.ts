import { htmlToTextWithTagMarks } from '@/features/local-books/epub/html';
import { AppError } from '@/utils/errors';

import { resolveRuleUrl } from '../network/url';
import { parseHtml } from '../rule/html';
import { parseRuleJson, type RuleItem } from '../rule';
import {
  extractFieldAsync,
  selectItemsAsync,
  tracedEvaluateContent,
  tracedExtractField,
  tracedSelectItems,
  type RuleEvaluationContext,
} from '../rule/script';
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
 * 正文不渲染图片，这里转成和段评一样的占位符，由阅读页显示成可点的「本章说」。
 */
const REVIEW_IMAGE = /<img\b[^>]*src="(https?:\/\/[^"]*)"[^>]*>/gi;

function extractBubbles(html: string, origin: string): string {
  const base = /^https?:\/\//i.test(origin) ? origin.replace(/\/+$/, '') : '';

  const resolve = (path: string): string =>
    base && path.startsWith('/') ? `${base}${path}` : path;

  return html
    .replace(BUBBLE_IMAGE, (tag: string, payload: string) => {
      const path = /showCmt\('([^']+)'/.exec(tag)?.[1] ?? '';

      if (!path) {
        return '';
      }

      // 保留书源按「段评设置」生成的原始 SVG（样式、颜色、自定义模板都在其中），
      // 阅读页直接渲染，避免自行画一套样式。
      return `{{DP|${resolve(path)}|${payload}}}`;
    })
    .replace(REVIEW_IMAGE, (tag: string) => {
      const path = /showCmt\('([^']+)'/.exec(tag)?.[1] ?? '';

      if (!path) {
        // 普通正文配图，交给 htmlToText 剥掉
        return '';
      }

      // 本章说是一张服务端生成的 SVG，取 src 里逗号前的图片地址
      const image = /src="(https?:[^",]+)/.exec(tag)?.[1] ?? '';

      return `{{MS|${resolve(path)}|${image}}}`;
    });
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

  // 先把段评气泡替换成占位符，再由 htmlToText 去掉其余标签，
  // 否则气泡会随 <img> 一起被剥掉。内联标签转成不可见标记，
  // 阅读页据此按高亮标签规则给指定内容着色。
  const marked = extractBubbles(raw, baseUrl);
  const text = marked.includes('<') ? htmlToTextWithTagMarks(marked) : marked;
  const normalized = text
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!normalized) {
    throw new AppError('VALIDATION_FAILED', '正文内容为空');
  }

  return normalized;
}
