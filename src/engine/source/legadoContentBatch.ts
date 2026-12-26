import { AppError, isScriptAbortError } from '@/utils/errors';

import type { LegadoScriptValues, StageChapterWrite } from '../legado-js/types';
import { splitUrlOptions } from '../legado-js/urlOptions';
import { resolveRuleUrl } from '../network/url';
import { findTopLevelScriptSegment } from '../rule/script';
import { createLegadoChapterContext, type ParsedSourceContent } from './legadoBook';
import type { LegadoSourceConfig } from './legadoConfig';

/**
 * 批量正文（contentBatch）解析。
 *
 * 对齐 LegadoTeam：
 * - `BookSource.supportContentBatch` / `contentBatchSize`：需要 contentBatch 非空且 maxBatchSize > 1；
 * - `BookContent.analyzeContentBatch`：把整批章节交给 contentBatch 脚本，脚本逐章调用
 *   `java.cacheContent(chapter, content)` 回存，未回存的章节由调用方退回单章流程；
 * - `BatchContentContext`：按章节 index 认章，URL 只有在本批唯一时才接受字符串标识，
 *   不接受纯数字下标；回存正文套用 ruleContent.replaceRegex。
 */

/** 书源声明的最大批量数量上限（对齐 BookSource.MAX_CONTENT_BATCH_SIZE） */
export const MAX_CONTENT_BATCH_SIZE = 50;

export interface ContentBatchChapter {
  id?: string;
  index: number;
  url: string;
  title: string;
  isVolume?: boolean;
  isVip?: boolean;
  isPay?: boolean;
  tag?: string | null;
  wordCount?: string | null;
  bookUrl?: string;
  baseUrl?: string;
  /** JS 源批量正文上下文沿用的已持久化章节扩展字段（只读，供 chapter.putVariable 增量修改） */
  resourceUrl?: string | null;
  start?: number | null;
  end?: number | null;
  imgUrl?: string | null;
  reviewImg?: string | null;
  lyric?: string | null;
  danmaku?: string | null;
  variableMap?: Record<string, unknown>;
}

/** 书源是否支持批量正文：配置了 contentBatch 且 maxBatchSize > 1 */
export function supportsContentBatch(
  config: Pick<LegadoSourceConfig, 'contentBatch' | 'maxBatchSize'>,
): boolean {
  return config.maxBatchSize > 1 && (config.contentBatch ?? '').trim().length > 0;
}

/** 每批章节数：不支持时返回 1；支持时限制在 1..50 */
export function contentBatchSize(
  config: Pick<LegadoSourceConfig, 'contentBatch' | 'maxBatchSize'>,
): number {
  if (!supportsContentBatch(config)) {
    return 1;
  }

  return Math.min(MAX_CONTENT_BATCH_SIZE, Math.max(1, Math.floor(config.maxBatchSize)));
}

/** 把章节元数据转成批量脚本里的 chapters 数组（含 Legado BookChapter 常用方法） */
export function createContentBatchChapterContexts(
  chapters: readonly ContentBatchChapter[],
  options: { bookUrl?: string; baseUrl?: string } = {},
): Record<string, unknown>[] {
  return chapters.map((chapter) => {
    const baseUrl = chapter.baseUrl ?? options.bookUrl ?? options.baseUrl ?? '';
    const context = createLegadoChapterContext({
      url: chapter.url,
      resourceUrl: chapter.resourceUrl,
      start: chapter.start,
      end: chapter.end,
      title: chapter.title,
      isVolume: chapter.isVolume,
      isVip: chapter.isVip,
      isPay: chapter.isPay,
      baseUrl,
      bookUrl: chapter.bookUrl ?? options.bookUrl ?? '',
      index: chapter.index,
      tag: chapter.tag ?? null,
      wordCount: chapter.wordCount ?? null,
      reviewImg: chapter.reviewImg,
      ...(chapter.imgUrl ? { imgUrl: chapter.imgUrl } : {}),
      ...(chapter.lyric ? { lyric: chapter.lyric } : {}),
      ...(chapter.danmaku ? { danmaku: chapter.danmaku } : {}),
      ...(chapter.variableMap ? { variableMap: chapter.variableMap } : {}),
    });

    context.getAbsoluteURL = () => {
      const url = String(context.url ?? '');
      const title = String(context.title ?? '');

      if (context.isVolume && title && url.startsWith(title)) {
        return String(context.baseUrl ?? '');
      }

      return resolveRuleUrl(String(context.baseUrl ?? ''), url) || url;
    };
    context.toString = () => String(context.title ?? '');

    return context;
  });
}

/**
 * 把 contentBatch 规则拆成可执行的 JS 片段。
 *
 * 对齐 BookContent.analyzeContentBatch：裸 JS 原样执行（内部出现 `<js>` 字符串也不拆）；
 * 以 `<js>` / `@js:` 开头时只允许连续的 JS 片段，出现普通规则段直接报错。
 */
export function splitContentBatchScript(rule: string): string[] {
  const trimmed = rule.trim();

  if (!trimmed) {
    return [];
  }

  const lower = trimmed.toLowerCase();

  if (!lower.startsWith('<js>') && !lower.startsWith('@js:')) {
    return [trimmed];
  }

  const codes: string[] = [];
  let rest = trimmed;

  while (rest.trim()) {
    const segment = findTopLevelScriptSegment(rest);

    if (!segment || segment.index !== 0) {
      throw new AppError('VALIDATION_FAILED', '批量正文规则只能包含 JavaScript');
    }

    if (segment.kind === 'at') {
      const code = rest.slice(4).trim();

      if (code) {
        codes.push(code);
      }

      break;
    }

    const code = rest.slice(4, segment.end);

    if (code.trim()) {
      codes.push(code);
    }

    rest = rest.slice(segment.end + '</js>'.length).trim();
  }

  if (codes.length === 0) {
    throw new AppError('VALIDATION_FAILED', '批量正文规则只能包含 JavaScript');
  }

  return codes;
}

function normalizeBatchUrl(baseUrl: string, url: string): string {
  const trimmed = url.trim();

  if (!trimmed) {
    return '';
  }

  if (!baseUrl) {
    return trimmed;
  }

  return resolveRuleUrl(baseUrl, trimmed) || trimmed;
}

/** 直接回存没有响应地址，按每章 URL 解析媒体路径，排除请求选项中 Referer 等地址的干扰。 */
export function resolveBatchMediaBaseUrl(
  chapter: ContentBatchChapter,
  baseUrl: string,
  bookUrl: string,
): string {
  const batchBase = splitUrlOptions(baseUrl).url;
  const chapterBase = chapter.baseUrl?.trim() || chapter.bookUrl?.trim() || bookUrl.trim();
  const base = normalizeBatchUrl(batchBase, splitUrlOptions(chapterBase).url) || batchBase;

  return normalizeBatchUrl(base, splitUrlOptions(chapter.url).url) || base;
}

function describeBatchIdentifier(identifier: unknown): string {
  if (identifier === null || identifier === undefined) {
    return String(identifier);
  }

  if (typeof identifier === 'string' || typeof identifier === 'number') {
    return String(identifier);
  }

  try {
    return JSON.stringify(identifier);
  } catch {
    return String(identifier);
  }
}

/**
 * 解析书源回传的章节标识（对齐 BatchContentContext.resolveChapter）：
 * - 章节对象：按 index 匹配本批章节（`chapter` / `chapters[i]` 都可以）；
 * - url 字符串：仅接受本批唯一命中，多章共用同一 url 时返回 null；
 * - 纯数字下标等其它值一律拒绝，避免误写章节。
 */
export function resolveContentBatchChapter(
  identifier: unknown,
  chapters: readonly ContentBatchChapter[],
  baseUrl = '',
): ContentBatchChapter | null {
  if (identifier === null || identifier === undefined) {
    return null;
  }

  if (typeof identifier === 'string') {
    const trimmed = identifier.trim();

    if (!trimmed) {
      return null;
    }

    const absolute = normalizeBatchUrl(baseUrl, trimmed);
    const candidates: ContentBatchChapter[] = [];

    chapters.forEach((chapter) => {
      const rawUrl = chapter.url?.trim() ?? '';

      if (!rawUrl) {
        return;
      }

      const chapterBase = chapter.baseUrl ?? baseUrl;
      const chapterAbsolute = normalizeBatchUrl(chapterBase, rawUrl);
      const matched =
        rawUrl === trimmed ||
        (absolute !== '' && chapterAbsolute !== '' && chapterAbsolute === absolute);

      if (matched && !candidates.some((item) => item.index === chapter.index)) {
        candidates.push(chapter);
      }
    });

    return candidates.length === 1 ? (candidates[0] ?? null) : null;
  }

  if (typeof identifier === 'object' && !Array.isArray(identifier)) {
    const record = identifier as Record<string, unknown>;
    const rawIndex = record.index;
    const index =
      typeof rawIndex === 'number'
        ? rawIndex
        : typeof rawIndex === 'string' && rawIndex.trim()
          ? Number(rawIndex.trim())
          : NaN;

    if (Number.isFinite(index)) {
      return chapters.find((chapter) => chapter.index === index) ?? null;
    }
  }

  return null;
}

/** contentBatch 脚本返回的章节地址/内容条目 */
export interface ContentBatchTarget {
  index?: number;
  url: string;
  content?: string;
}

function readTargetEntry(entry: unknown): ContentBatchTarget | null {
  if (typeof entry === 'string') {
    return /^https?:\/\//i.test(entry.trim()) ? { url: entry.trim() } : null;
  }

  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return null;
  }

  const record = entry as Record<string, unknown>;
  const rawIndex = record.index;
  const index =
    typeof rawIndex === 'number'
      ? rawIndex
      : typeof rawIndex === 'string' && rawIndex.trim()
        ? Number(rawIndex.trim())
        : NaN;
  const url =
    typeof record.url === 'string'
      ? record.url.trim()
      : typeof record.chapterUrl === 'string'
        ? record.chapterUrl.trim()
        : '';
  const content =
    typeof record.content === 'string'
      ? record.content
      : typeof record.body === 'string'
        ? record.body
        : typeof record.text === 'string'
          ? record.text
          : undefined;

  if (!url && !(Number.isFinite(index) && content !== undefined)) {
    return null;
  }

  return {
    ...(Number.isFinite(index) ? { index } : {}),
    url,
    ...(content !== undefined ? { content } : {}),
  };
}

/**
 * 解析 contentBatch 规则返回的章节地址列表 / JSON。
 *
 * 支持：URL 数组、`{ index?, url, content? }` 数组、`{ url: content }` 映射，
 * 以及 `{ chapters | list | data: [...] }` 包装；无法识别的返回值返回空数组。
 */
export function parseContentBatchRuleOutput(value: unknown): ContentBatchTarget[] {
  let parsed: unknown = value;

  if (typeof parsed === 'string') {
    const text = parsed.trim();

    if (!text) {
      return [];
    }

    if (text.startsWith('[') || text.startsWith('{')) {
      try {
        parsed = JSON.parse(text);
      } catch {
        return /^https?:\/\//i.test(text) ? [{ url: text }] : [];
      }
    } else {
      const urls = text.split(/\s+/).filter((item) => /^https?:\/\//i.test(item));
      return urls.map((url) => ({ url }));
    }
  }

  if (Array.isArray(parsed)) {
    return parsed
      .map((entry) => readTargetEntry(entry))
      .filter((entry): entry is ContentBatchTarget => entry !== null);
  }

  if (!parsed || typeof parsed !== 'object') {
    return [];
  }

  const record = parsed as Record<string, unknown>;

  for (const key of ['chapters', 'list', 'data']) {
    if (Array.isArray(record[key])) {
      return parseContentBatchRuleOutput(record[key]);
    }
  }

  const targets: ContentBatchTarget[] = [];

  Object.entries(record).forEach(([key, item]) => {
    if (typeof item === 'string' && /^https?:\/\//i.test(key)) {
      targets.push({ url: key, content: item });
    }
  });

  return targets;
}

/** 规则源和 JS 源共用同一套认章和回存逻辑。只有解释器重放时才需要延迟写入。 */
export function createContentBatchCapture(
  chapters: readonly ContentBatchChapter[],
  baseUrl: string,
  isCancelled?: () => boolean,
) {
  const captured = new Map<ContentBatchChapter, string>();
  const onCacheContent = (
    identifier: unknown,
    content: string,
    stage?: StageChapterWrite,
  ): boolean => {
    if (isCancelled?.()) return false;

    const chapter = resolveContentBatchChapter(identifier, chapters, baseUrl);
    if (!chapter) {
      throw new AppError(
        'VALIDATION_FAILED',
        `java.cacheContent 未唯一匹配到本批次章节,重复 URL 请传章节对象: ${describeBatchIdentifier(identifier)}`,
      );
    }
    if (!content.trim()) return false;

    const write = () => captured.set(chapter, content);
    if (stage) stage(chapter.index, write);
    else write();
    return true;
  };
  return { captured, onCacheContent };
}

export type ContentBatchScriptRunner = (
  code: string,
  values: LegadoScriptValues,
  onCacheContent: (chapter: unknown, content: string, stage?: StageChapterWrite) => boolean,
) => Promise<unknown>;

export interface ParseContentBatchRequest {
  config: Pick<LegadoSourceConfig, 'contentBatch' | 'maxBatchSize' | 'ruleContent' | 'sourceUrl'>;
  /** 本批章节（以 index 定位） */
  chapters: readonly ContentBatchChapter[];
  /** 脚本变量 book */
  book?: Record<string, unknown>;
  /** 目录页地址 / 书源地址，默认取 config.sourceUrl */
  baseUrl?: string;
  /** 执行 contentBatch 脚本，onCacheContent 需透传给解释器 java.cacheContent */
  runScript: ContentBatchScriptRunner;
  /** 对回存正文套用 replaceRegex 等后处理；返回 null 表示未成功回存 */
  finalizeContent: (
    chapter: ContentBatchChapter,
    content: string,
    /** 本次批量脚本书写的章节上下文（contexts[position]），脚本 putVariable 等落于其上 */
    chapterContext?: Record<string, unknown>,
  ) => Promise<ParsedSourceContent | null>;
  /**
   * 脚本返回章节地址列表/JSON 时的逐章正文解析钩子。
   * values 已包含 chapters / page / paraIndex / paraData 局部绑定，可直接透传给
   * ruleContent.content 的脚本执行器。
   */
  parseChapterFromTarget?: (
    chapter: ContentBatchChapter,
    target: ContentBatchTarget,
    values: LegadoScriptValues,
  ) => Promise<ParsedSourceContent | null>;
  isCancelled?: () => boolean;
  /** 脚本中途抛错时是否保留已经回存的章节（默认 true，对齐 CacheBook） */
  keepPartialOnError?: boolean;
  onLog?: (message: string) => void;
}

export interface ParseContentBatchResult {
  /** 已回存章节：章节 index -> ParsedSourceContent */
  saved: Map<number, ParsedSourceContent>;
  /** 未回存的章节，调用方按单章流程兜底 */
  missing: ContentBatchChapter[];
  /** 脚本或回存后处理错误（不影响已回存章节） */
  errors: string[];
}

function isCancellationError(error: unknown): boolean {
  return isScriptAbortError(error) || (error instanceof AppError && error.code === 'CANCELLED');
}

/**
 * 批量正文解析入口。
 *
 * 执行书源的 contentBatch 规则（裸 JS / `<js>` / `@js:` 连续片段），把本批章节数组
 * 通过 `chapters`（同时作为 `result`）注入脚本，由脚本一次或多次请求后逐章调用
 * `java.cacheContent` 回存；未回存的章节进入 `missing` 交由单章流程兜底。
 * 若脚本没有调用 cacheContent 而是返回章节地址列表/JSON，则按返回值逐章解析。
 */
export async function parseContentBatch(
  request: ParseContentBatchRequest,
): Promise<ParseContentBatchResult> {
  const { config, chapters } = request;
  const scriptText = (config.contentBatch ?? '').trim();

  if (!scriptText) {
    throw new AppError('RULE_UNSUPPORTED', '书源未配置批量正文规则');
  }

  if (chapters.length === 0) {
    return { saved: new Map(), missing: [], errors: [] };
  }

  const bookUrl = typeof request.book?.bookUrl === 'string' ? request.book.bookUrl : '';
  const baseUrl = (request.baseUrl ?? config.sourceUrl ?? '').trim() || bookUrl;
  const contexts = createContentBatchChapterContexts(chapters, { baseUrl, bookUrl });
  const { captured, onCacheContent } = createContentBatchCapture(
    chapters,
    baseUrl,
    request.isCancelled,
  );
  const saved = new Map<number, ParsedSourceContent>();
  const errors: string[] = [];
  const recordError = (message: string) => {
    errors.push(message);
    request.onLog?.(message);
  };

  const baseValues: LegadoScriptValues = {
    ...(request.book ? { book: request.book } : {}),
    chapters: contexts,
    result: contexts,
    chapter: contexts[0],
    baseUrl,
  };
  const codes = splitContentBatchScript(scriptText);
  const keepPartial = request.keepPartialOnError !== false;
  let lastOutput: unknown;

  for (const code of codes) {
    if (request.isCancelled?.()) {
      break;
    }

    try {
      lastOutput = await request.runScript(code, baseValues, onCacheContent);
    } catch (error) {
      if (isCancellationError(error) || request.isCancelled?.()) {
        throw error;
      }

      const message = error instanceof Error ? error.message : String(error);
      recordError(`批量正文脚本执行失败：${message}`);

      if (!keepPartial) {
        throw error;
      }

      break;
    }
  }

  const finalizeChapter = async (
    chapter: ContentBatchChapter,
    rawContent: string,
    chapterContext?: Record<string, unknown>,
  ) => {
    try {
      const parsed = await request.finalizeContent(chapter, rawContent, chapterContext);

      if (parsed && parsed.content.trim()) {
        saved.set(chapter.index, parsed);
      }
    } catch (error) {
      if (isCancellationError(error)) {
        throw error;
      }

      recordError(
        `批量正文后处理失败（章节 ${chapter.index}）：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  for (const [chapter, rawContent] of captured) {
    if (request.isCancelled?.()) {
      break;
    }

    await finalizeChapter(chapter, rawContent, contexts[chapters.indexOf(chapter)]);
  }

  // 脚本没有通过 cacheContent 回存时，兼容返回章节地址列表/JSON 的写法
  if (saved.size === 0 && lastOutput !== undefined && lastOutput !== null) {
    const targets = parseContentBatchRuleOutput(lastOutput);

    for (const target of targets) {
      if (request.isCancelled?.()) {
        break;
      }

      const chapter =
        typeof target.index === 'number'
          ? (chapters.find((item) => item.index === target.index) ?? null)
          : resolveContentBatchChapter(target.url, chapters, baseUrl);

      if (!chapter || saved.has(chapter.index)) {
        continue;
      }

      if (target.content !== undefined) {
        const contentPosition = chapters.findIndex((item) => item.index === chapter.index);
        await finalizeChapter(
          chapter,
          target.content,
          contentPosition >= 0 ? contexts[contentPosition] : undefined,
        );
        continue;
      }

      if (!request.parseChapterFromTarget || !target.url) {
        continue;
      }

      const position = chapters.findIndex((item) => item.index === chapter.index);
      const chapterValues: LegadoScriptValues = {
        ...(request.book ? { book: request.book } : {}),
        chapters: contexts,
        result: contexts,
        chapter: contexts[position] ?? contexts[0],
        title: chapter.title,
        baseUrl,
        page: position >= 0 ? position + 1 : 1,
        paraIndex: chapter.index,
        paraData: null,
      };

      try {
        const parsed = await request.parseChapterFromTarget(chapter, target, chapterValues);

        if (parsed && parsed.content.trim()) {
          saved.set(chapter.index, parsed);
        }
      } catch (error) {
        if (isCancellationError(error)) {
          throw error;
        }

        recordError(
          `批量正文按地址解析失败（章节 ${chapter.index}）：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  return {
    saved,
    missing: chapters.filter((chapter) => !saved.has(chapter.index)),
    errors,
  };
}
