import { htmlToText } from '@/features/local-books/epub/html';
import { AppError } from '@/utils/errors';

import { resolveUrl } from '../network/url';
import { extractField, parseRuleJson, selectItems, type RuleItem } from '../rule';
import { parseHtml } from '../rule/html';
import type { LegadoSourceConfig } from './legadoConfig';

/**
 * 详情、目录与正文规则解析。
 *
 * 详情与正文规则作用在整个页面上，目录规则先按 chapterList 拆条目，
 * 再对每个条目提取章节名与地址。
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

export function parseBookDetail(
  content: string,
  config: LegadoSourceConfig,
  baseUrl: string,
): SourceBookDetail {
  const rules = config.ruleBookInfo;
  const item = createPageItem(content);
  const coverRaw = extractField(item, rules.coverUrl ?? '', baseUrl);
  const tocRaw = extractField(item, rules.tocUrl ?? '', baseUrl);

  return {
    name: extractField(item, rules.name ?? ''),
    author: extractField(item, rules.author ?? ''),
    intro: extractField(item, rules.intro ?? ''),
    kind: extractField(item, rules.kind ?? ''),
    lastChapter: extractField(item, rules.lastChapter ?? ''),
    coverUrl: coverRaw ? resolveUrl(baseUrl, coverRaw) : null,
    wordCount: extractField(item, rules.wordCount ?? ''),
    tocUrl: tocRaw ? resolveUrl(baseUrl, tocRaw) : null,
  };
}

export function parseCatalog(
  content: string,
  config: LegadoSourceConfig,
  baseUrl: string,
): SourceChapter[] {
  const rules = config.ruleToc;
  const listRule = rules.chapterList;

  if (!listRule) {
    throw new AppError('RULE_UNSUPPORTED', '书源没有配置目录规则 ruleToc.chapterList');
  }

  const chapters: SourceChapter[] = [];

  selectItems(content, listRule).forEach((item) => {
    const name = extractField(item, rules.chapterName ?? '');
    const urlRaw = extractField(item, rules.chapterUrl ?? '', baseUrl);

    if (!name || !urlRaw) {
      return;
    }

    chapters.push({ name, url: resolveUrl(baseUrl, urlRaw) });
  });

  if (chapters.length === 0) {
    throw new AppError('VALIDATION_FAILED', '没有解析到章节，请检查 ruleToc 配置');
  }

  return chapters;
}

export function parseContent(content: string, config: LegadoSourceConfig, baseUrl: string): string {
  const rule = config.ruleContent.content;

  if (!rule) {
    throw new AppError('RULE_UNSUPPORTED', '书源没有配置正文规则 ruleContent.content');
  }

  const item = createPageItem(content);
  const raw = extractField(item, rule, baseUrl);

  if (!raw) {
    throw new AppError('VALIDATION_FAILED', '没有解析到正文，请检查 ruleContent 配置');
  }

  const text = raw.includes('<') ? htmlToText(raw) : raw;
  const normalized = text
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!normalized) {
    throw new AppError('VALIDATION_FAILED', '正文内容为空');
  }

  return normalized;
}
