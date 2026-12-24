import { replaceBookVariables, resetSourceScriptScope } from '@/engine/legado-js/interpreter';
import type { LegadoScriptValues } from '@/engine/legado-js/types';
import {
  createLegadoBookContext,
  createLegadoChapterContext,
  serializeChapterVariables,
  type ParsedSourceContent,
  type SourceBookDetail,
  type SourceChapter,
} from '@/engine/source/legadoBook';
import {
  createContentBatchChapterContexts,
  resolveContentBatchChapter,
  type ContentBatchChapter,
} from '@/engine/source/legadoContentBatch';
import {
  getLegadoBookKind,
  isJsSource,
  type LegadoBookKind,
  type LegadoBookSourceType,
} from '@/engine/source/legadoConfig';
import {
  applyJsSourceConfigMeta,
  buildJsSourceCallScript,
  buildJsSourceConfigScript,
  mergeJsBookInfo,
  normalizeJsContent,
  parseJsBookInfo,
  parseJsChapters,
  parseJsReviewDetail,
  parseJsReviewReplies,
  parseJsReviewSummary,
  parseJsSearchBooks,
  parseJsSourceMeta,
  type JsSourceFunctionName,
  type JsSourceMeta,
} from '@/engine/source/jsSource';
import type {
  LegadoReviewDetailItem,
  ReviewDetailPageResult,
  ReviewSummaryResult,
} from '@/engine/source/legadoReview';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
import { AppError } from '@/utils/errors';

import { runSourceScript, type RuleRunnerHooks, type SourceRuntime } from './sourceScript';

/**
 * 纯 JS 单文件书源（mainJs）执行服务。
 *
 * 复用普通书源脚本内核（runSourceScript → 解释器重放、宿主桥接、CookieJar、限速与取消），
 * 每次调用执行「mainJs + 顶层函数调用表达式」，参数通过解释器注入的全局变量绑定，
 * 与 LegadoTeam JsSourceEngine 的 scope 绑定一致；再把返回值按 JsSourceMarshaller 编组。
 */

export type JsSourceHooks = RuleRunnerHooks;

const META_CACHE_LIMIT = 32;
const metaCache = new Map<string, JsSourceMeta>();
/** 记录每个书源最近一次执行的 mainJs 摘要，脚本变更时清空旧顶层函数残留 */
const lastMainJsHashBySource = new Map<string, string>();

function hashMainJs(text: string): string {
  let hash = 5381;

  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash * 33) ^ text.charCodeAt(index)) >>> 0;
  }

  return hash.toString(36);
}

function metaCacheKey(runtime: SourceRuntime): string {
  const mainJs = runtime.config.mainJs;

  return [runtime.source.id, runtime.source.url, mainJs.length, hashMainJs(mainJs)].join('\n');
}

/** 让出超长元数据缓存，避免频繁修改书源时内存无界增长 */
function rememberMeta(key: string, meta: JsSourceMeta): void {
  if (metaCache.size >= META_CACHE_LIMIT) {
    const oldest = metaCache.keys().next();

    if (!oldest.done) {
      metaCache.delete(oldest.value);
    }
  }

  metaCache.set(key, meta);
}

/** 实际的 JS 源类型：mainJs config 未声明时沿用 rawConfig 的 bookSourceType */
function resolveBookSourceType(runtime: SourceRuntime, meta: JsSourceMeta): LegadoBookSourceType {
  return meta.config.bookSourceTypeDeclared
    ? meta.config.bookSourceType
    : (runtime.config.bookSourceType ?? 0);
}

function requireMainJs(runtime: SourceRuntime): string {
  if (!isJsSource(runtime.config)) {
    throw new AppError('RULE_UNSUPPORTED', '书源没有配置 mainJs，不是纯 JS 书源');
  }

  return runtime.config.mainJs;
}

/**
 * 执行 mainJs 读取 config 与顶层函数声明，并按 JsSourceConfig 规则校验。
 * 元数据按书源与 mainJs 内容缓存，重复调用不再整段重跑主脚本。
 */
export async function loadJsSourceMeta(
  runtime: SourceRuntime,
  hooks?: JsSourceHooks,
): Promise<JsSourceMeta> {
  const mainJs = requireMainJs(runtime);
  const mainJsHash = hashMainJs(mainJs);
  const scopeKey = `${runtime.source.id}@${runtime.source.url}`;
  const previousHash = lastMainJsHashBySource.get(scopeKey);

  if (previousHash !== undefined && previousHash !== mainJsHash) {
    // mainJs 被编辑后清空旧顶层函数残留，避免被删掉的函数继续被 typeof 命中
    resetSourceScriptScope(runtime.source.url);
  }

  lastMainJsHashBySource.set(scopeKey, mainJsHash);

  const key = metaCacheKey(runtime);
  const cached = metaCache.get(key);

  if (cached) {
    // 缺口 61：每次加载都把 mainJs config 里的书源级字段投影到运行配置，
    // 覆盖 rawConfig 顶层缺省的 header/jsLib/coverDecodeJs/concurrentRate 等
    applyJsSourceConfigMeta(runtime.config, cached.config);
    return cached;
  }

  const result = await runSourceScript(runtime, buildJsSourceConfigScript(mainJs), {
    values: { baseUrl: runtime.source.url },
    persist: false,
    signal: hooks?.signal,
    timeoutMs: hooks?.timeoutMs,
    onHttpExchange: hooks?.onHttpExchange,
  });

  const meta = parseJsSourceMeta(result.value);
  applyJsSourceConfigMeta(runtime.config, meta.config);

  rememberMeta(key, meta);

  return meta;
}

function requireJsFunction(meta: JsSourceMeta, name: JsSourceFunctionName): void {
  if (!meta.functions[name]) {
    throw new AppError('RULE_UNSUPPORTED', `JS源缺少函数 ${name}`);
  }
}

async function callJsSourceFunction(
  runtime: SourceRuntime,
  name: JsSourceFunctionName,
  argsExpression: string,
  values: LegadoScriptValues,
  hooks?: JsSourceHooks,
): Promise<unknown> {
  const mainJs = requireMainJs(runtime);
  const result = await runSourceScript(
    runtime,
    buildJsSourceCallScript(mainJs, name, argsExpression),
    {
      values: { baseUrl: runtime.source.url, ...values },
      persist: false,
      signal: hooks?.signal,
      onHttpExchange: hooks?.onHttpExchange,
      openBrowser: hooks?.openBrowser,
      onOpenUrl: hooks?.onOpenUrl,
      requestVerificationCode: hooks?.requestVerificationCode,
      onSourceAction: hooks?.onSourceAction,
      onCacheContent: hooks?.onCacheContent,
      timeoutMs: hooks?.timeoutMs,
    },
  );

  return result.value;
}

/** JS 源搜索：调用 search(key, page) 并编组搜索结果 */
export async function runJsSourceSearch(
  runtime: SourceRuntime,
  keyword: string,
  page = 1,
  hooks?: JsSourceHooks,
): Promise<SourceSearchBook[]> {
  const meta = await loadJsSourceMeta(runtime, hooks);

  requireJsFunction(meta, 'search');

  const value = await callJsSourceFunction(
    runtime,
    'search',
    'key, page',
    { key: keyword, page, baseUrl: runtime.source.url },
    hooks,
  );

  return parseJsSearchBooks(value, { bookSourceType: resolveBookSourceType(runtime, meta) });
}

/** JS 源发现：调用 explore(url, page) 并编组书籍列表 */
export async function runJsSourceExplore(
  runtime: SourceRuntime,
  url: string,
  page = 1,
  hooks?: JsSourceHooks,
): Promise<SourceSearchBook[]> {
  const meta = await loadJsSourceMeta(runtime, hooks);

  requireJsFunction(meta, 'explore');

  const value = await callJsSourceFunction(
    runtime,
    'explore',
    'url, page',
    { url, page, baseUrl: runtime.source.url },
    hooks,
  );

  return parseJsSearchBooks(value, { bookSourceType: resolveBookSourceType(runtime, meta) });
}

export interface JsSourceBookInfoResult {
  detail: SourceBookDetail;
  /** 合并详情字段后的 book 宿主上下文，交给 getChapters / getContent 使用 */
  book: Record<string, unknown>;
  bookKind: LegadoBookKind;
  meta: JsSourceMeta;
}

/** JS 源详情：调用 getBookInfo(book)；未定义或无返回时沿用搜索阶段字段 */
export async function runJsSourceBookInfo(
  runtime: SourceRuntime,
  baseBook: Record<string, unknown>,
  options: { canReName?: boolean; hooks?: JsSourceHooks } = {},
): Promise<JsSourceBookInfoResult> {
  const meta = await loadJsSourceMeta(runtime, options.hooks);
  const bookSourceType = resolveBookSourceType(runtime, meta);
  const bookKind = getLegadoBookKind(bookSourceType);
  let info: Record<string, unknown> | null = null;

  if (meta.functions.getBookInfo) {
    const value = await callJsSourceFunction(
      runtime,
      'getBookInfo',
      'book',
      { book: baseBook, baseUrl: runtime.source.url },
      options.hooks,
    );
    info = parseJsBookInfo(value);
  }

  const detail = mergeJsBookInfo(baseBook, info, {
    canReName: options.canReName,
    bookKind,
    bookSourceType,
  });

  if (bookKind === 'file' && detail.downloadUrls.length === 0) {
    throw new AppError('VALIDATION_FAILED', '下载链接为空');
  }

  const bookUrl = typeof baseBook.bookUrl === 'string' ? baseBook.bookUrl : '';

  // getBookInfo 返回的 variable 按 clear + putAll 语义写回当前书的会话分桶，
  // 后续 getChapters / getContent 通过 book.variableMap / book.getVariable 读取
  if (detail.variableMap !== undefined) {
    replaceBookVariables(runtime.state, bookUrl, detail.variableMap);
  }

  const book = createLegadoBookContext(
    {
      bookUrl,
      tocUrl: detail.tocUrl,
      name: detail.name,
      author: detail.author,
      kind: detail.kind,
      coverUrl: detail.coverUrl,
      intro: detail.intro,
      latestChapterTitle: detail.lastChapter,
      updateTime: detail.updateTime,
      wordCount: detail.wordCount,
      downloadUrls: detail.downloadUrls,
      type: detail.type,
    },
    baseBook,
  );

  if (detail.variableMap !== undefined) {
    book.variableMap = { ...detail.variableMap };
    book.variable = JSON.stringify(book.variableMap);
  }

  return { detail, book, bookKind, meta };
}

/** JS 源目录：调用 getChapters(book) 并编组章节列表 */
export async function runJsSourceChapters(
  runtime: SourceRuntime,
  book: Record<string, unknown>,
  hooks?: JsSourceHooks,
): Promise<SourceChapter[]> {
  const meta = await loadJsSourceMeta(runtime, hooks);

  requireJsFunction(meta, 'getChapters');

  const value = await callJsSourceFunction(
    runtime,
    'getChapters',
    'book',
    { book, baseUrl: runtime.source.url },
    hooks,
  );
  const bookUrl = typeof book.bookUrl === 'string' ? book.bookUrl.trim() : '';
  const tocUrl = typeof book.tocUrl === 'string' ? book.tocUrl.trim() : '';

  return parseJsChapters(value, { bookUrl, tocUrl: tocUrl || bookUrl });
}

/** JS 源段评调用的 book/chapter 上下文（与 mainJs 其他函数一致） */
export interface JsSourceReviewContext {
  book: Record<string, unknown>;
  chapter: Record<string, unknown>;
}

export interface JsSourceReviewDetailInput extends JsSourceReviewContext {
  /** 段落序号（JS 侧为数字，验证通过后为 -1 或正数） */
  paraIndex: number;
  paraData: string;
  page: number;
}

export interface JsSourceReviewRepliesInput extends JsSourceReviewContext {
  paraIndex: number;
  paraData: string;
  reviewId: string;
  page: number;
}

/** 段评解析基准地址：优先章节地址，缺失时回退书源地址（对齐 JsSourceReview 使用 chapter.url） */
function reviewBaseUrl(runtime: SourceRuntime, input: JsSourceReviewContext): string {
  const chapterUrl = input.chapter.url;

  return typeof chapterUrl === 'string' && chapterUrl.trim()
    ? chapterUrl.trim()
    : runtime.source.url;
}

/**
 * JS 源段评段落统计：调用 getReviewSummary(chapter, book)。
 *
 * 函数未声明或返回空值/非数组时返回空统计（对齐 JsSourceReview.getReviewSummaryAwait
 * 返回 null 后由 ReviewController 兜底为空结果）；调用方无需再判空。
 */
export async function runJsSourceReviewSummary(
  runtime: SourceRuntime,
  input: JsSourceReviewContext,
  hooks?: JsSourceHooks,
): Promise<ReviewSummaryResult> {
  const meta = await loadJsSourceMeta(runtime, hooks);

  if (!meta.functions.getReviewSummary) {
    return { counts: {}, keys: {} };
  }

  const value = await callJsSourceFunction(
    runtime,
    'getReviewSummary',
    'chapter, book',
    {
      book: input.book,
      chapter: input.chapter,
      baseUrl: reviewBaseUrl(runtime, input),
    },
    hooks,
  );

  return parseJsReviewSummary(value);
}

/**
 * JS 源段评详情：调用 getReviewDetail(chapter, book, paraIndex, paraData, page)。
 *
 * 函数缺失按 JsSourceEngine.callFunction 语义抛「JS源缺少函数 getReviewDetail」；
 * 返回空值或缺少 items 数组时返回 null（对齐 JsSourceReview.getReviewDetailAwait）。
 */
export async function runJsSourceReviewDetail(
  runtime: SourceRuntime,
  input: JsSourceReviewDetailInput,
  hooks?: JsSourceHooks,
): Promise<ReviewDetailPageResult | null> {
  const meta = await loadJsSourceMeta(runtime, hooks);

  requireJsFunction(meta, 'getReviewDetail');

  const value = await callJsSourceFunction(
    runtime,
    'getReviewDetail',
    'chapter, book, paraIndex, paraData, page',
    {
      book: input.book,
      chapter: input.chapter,
      paraIndex: input.paraIndex,
      paraData: input.paraData,
      page: input.page,
      baseUrl: reviewBaseUrl(runtime, input),
    },
    hooks,
  );

  return parseJsReviewDetail(value, reviewBaseUrl(runtime, input));
}

/**
 * JS 源段评回复：调用 getReviewReplies(chapter, book, paraIndex, paraData, reviewId, page)。
 *
 * 函数未声明返回 null（对齐 callOptionalFunction）；返回空值视为空列表；
 * 返回格式错误或缺少 items 数组时抛出「JS源 getReviewReplies 返回格式错误」语义的错误。
 */
export async function runJsSourceReviewReplies(
  runtime: SourceRuntime,
  input: JsSourceReviewRepliesInput,
  hooks?: JsSourceHooks,
): Promise<LegadoReviewDetailItem[] | null> {
  const meta = await loadJsSourceMeta(runtime, hooks);

  if (!meta.functions.getReviewReplies) {
    return null;
  }

  const value = await callJsSourceFunction(
    runtime,
    'getReviewReplies',
    'chapter, book, paraIndex, paraData, reviewId, page',
    {
      book: input.book,
      chapter: input.chapter,
      paraIndex: input.paraIndex,
      paraData: input.paraData,
      reviewId: input.reviewId,
      page: input.page,
      baseUrl: reviewBaseUrl(runtime, input),
    },
    hooks,
  );

  return parseJsReviewReplies(value, reviewBaseUrl(runtime, input));
}

export interface JsSourceContentInput {
  book?: Record<string, unknown>;
  chapter?: Record<string, unknown>;
  nextChapterUrl?: string;
  baseUrl?: string;
}

function readChapterContextText(
  chapter: Record<string, unknown>,
  key: 'imgUrl' | 'lyric' | 'danmaku',
): string | null {
  const value = chapter[key];

  return typeof value === 'string' ? value.trim() || null : null;
}

function buildParsedContent(
  content: string,
  chapter: Record<string, unknown>,
): ParsedSourceContent {
  return {
    content,
    title: null,
    imgUrl: readChapterContextText(chapter, 'imgUrl'),
    imageStyle: null,
    variables: serializeChapterVariables(chapter),
    lyric: readChapterContextText(chapter, 'lyric'),
    danmaku: readChapterContextText(chapter, 'danmaku'),
  };
}

/** JS 源正文：调用 getContent(chapter, book, nextChapterUrl)，同时收集章节变量与歌词/弹幕 */
export async function runJsSourceContent(
  runtime: SourceRuntime,
  input: JsSourceContentInput,
  hooks?: JsSourceHooks,
): Promise<ParsedSourceContent> {
  const meta = await loadJsSourceMeta(runtime, hooks);

  requireJsFunction(meta, 'getContent');

  const book = input.book ?? {};
  const chapter = createLegadoChapterContext(input.chapter ?? {}, {});
  const chapterUrl = typeof chapter.url === 'string' ? chapter.url : '';
  const chapterTitle = typeof chapter.title === 'string' ? chapter.title : '';

  // 分卷章节没有可请求的正文页，对齐 JsSourceBook.getContentAwait 直接返回空串
  if (chapter.isVolume === true && chapterTitle && chapterUrl.startsWith(chapterTitle)) {
    return buildParsedContent('', chapter);
  }

  const value = await callJsSourceFunction(
    runtime,
    'getContent',
    'chapter, book, nextChapterUrl',
    {
      book,
      chapter,
      nextChapterUrl: input.nextChapterUrl ?? '',
      baseUrl: input.baseUrl ?? (chapterUrl || runtime.source.url),
    },
    hooks,
  );
  const content = normalizeJsContent(value);

  if (chapter.isVolume !== true && !content.trim()) {
    throw new AppError('VALIDATION_FAILED', '内容为空');
  }

  return buildParsedContent(content, chapter);
}

function describeBatchIdentifier(identifier: unknown): string {
  if (identifier === null || identifier === undefined) {
    return String(identifier);
  }

  if (typeof identifier === 'string' || typeof identifier === 'number') {
    return String(identifier);
  }

  try {
    return JSON.stringify(identifier) ?? String(identifier);
  } catch {
    return String(identifier);
  }
}

/**
 * JS 源批量正文：调用 getContentBatch(chapters, book)。
 *
 * 书源逐章调用 `java.cacheContent(chapter, content)` 回存，按章节 index 收集已回存内容；
 * 未回存的章节不在结果中，由调用方退回单章流程。
 */
export async function runJsSourceContentBatch(
  runtime: SourceRuntime,
  chapters: readonly ContentBatchChapter[],
  book: Record<string, unknown>,
  options: { baseUrl?: string; hooks?: JsSourceHooks } = {},
): Promise<Map<number, ParsedSourceContent>> {
  const meta = await loadJsSourceMeta(runtime, options.hooks);

  if (!meta.functions.getContentBatch || chapters.length === 0) {
    return new Map();
  }

  const baseUrl = (options.baseUrl ?? runtime.config.sourceUrl ?? runtime.source.url ?? '').trim();
  const bookUrl = typeof book.bookUrl === 'string' ? book.bookUrl.trim() : '';
  const contexts = createContentBatchChapterContexts(chapters, { baseUrl, bookUrl });
  const captured = new Map<number, string>();
  const capturedContexts = new Map<number, Record<string, unknown>>();
  const onCacheContent = (chapterIdentifier: unknown, content: string): boolean => {
    const chapter = resolveContentBatchChapter(chapterIdentifier, chapters, baseUrl);

    if (!chapter) {
      throw new AppError(
        'VALIDATION_FAILED',
        `java.cacheContent 未唯一匹配到本批次章节,重复 URL 请传章节对象: ${describeBatchIdentifier(
          chapterIdentifier,
        )}`,
      );
    }

    if (!content || !content.trim()) {
      return false;
    }

    captured.set(chapter.index, content);

    const position = chapters.findIndex((item) => item.index === chapter.index);

    if (position >= 0) {
      capturedContexts.set(chapter.index, contexts[position] ?? {});
    }

    return true;
  };

  await callJsSourceFunction(
    runtime,
    'getContentBatch',
    'chapters, book',
    {
      book,
      chapters: contexts,
      result: contexts,
      chapter: contexts[0],
      baseUrl,
    },
    { ...options.hooks, onCacheContent },
  );

  const saved = new Map<number, ParsedSourceContent>();

  captured.forEach((content, index) => {
    saved.set(index, buildParsedContent(content, capturedContexts.get(index) ?? {}));
  });

  return saved;
}
