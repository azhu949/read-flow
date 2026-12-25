import {
  compactCookieHeader,
  hostOfUrl,
  jarCookieFor,
  mergeCookieStrings,
} from '@/engine/legado-js/interpreter';
import type { SourceContentResponse } from '@/engine/legado-js/transport';
import type { LegadoScriptValues, LegadoSessionState } from '@/engine/legado-js/types';
import {
  DEFAULT_OPTION_RETRY,
  hasOptionRetry,
  isEscapeCharset,
  looksLikeUrl,
  readOptionBody,
  readOptionBodyJs,
  readOptionCharset,
  readOptionFollowRedirects,
  readOptionHeaders,
  readOptionJs,
  readOptionMethod,
  readOptionRetry,
  readOptionTimeout,
  readOptionType,
  splitUrlOptions,
} from '@/engine/legado-js/urlOptions';
import { resolveRuleUrl, resolveUrl } from '@/engine/network/url';
import type { RuleFieldOptions, RuleItem } from '@/engine/rule';
import {
  evaluateUrlScriptSegments,
  extractFieldAsync,
  scriptValueToText,
  type RuleEvaluationContext,
  type RuleScriptRunner,
} from '@/engine/rule/script';
import {
  createLegadoBookContext,
  createLegadoChapterContext,
  createPageItem,
} from '@/engine/source/legadoBook';
import { isJsSource } from '@/engine/source/legadoConfig';
import { resolveSourceHeaders } from '@/engine/source/legadoHeader';
import {
  effectiveReviewAuthorRule,
  effectiveReviewAvatarRule,
  effectiveReviewGenericContentRule,
  effectiveReviewIdRule,
  effectiveReviewListRule,
  effectiveReviewNextPageRule,
  hasReviewDetailRule,
  hasReviewReplyRule,
  hasReviewSummaryRule,
  hasLegacyReviewReplyRule,
  mapReviewItemToComment,
  parseReviewDetailPage,
  parseReviewInt,
  parseReviewReplyPage,
  parseReviewSummary,
  readLegadoReviewRule,
  selectReviewItems,
  splitReviewUrlOptions,
  type LegadoReviewRule,
  type ReviewCommentRecord,
  type ReviewSummaryResult,
} from '@/engine/source/legadoReview';
import type { BookSource } from '@/domain';
import {
  loadJsSourceMeta,
  runJsSourceReviewDetail,
  runJsSourceReviewReplies,
  runJsSourceReviewSummary,
} from '@/services/jsSource';
import {
  createRuleRunner,
  flushSourceRuntime,
  loadSourceRuntime,
  requestRuntimeSourceContent,
  type SourceRuntime,
} from '@/services/sourceScript';
import { AppError, isScriptAbortError } from '@/utils/errors';

/**
 * 段评/本章说评论抓取。
 *
 * 按书源 ruleReview 规则请求评论列表：reviewUrl 模板展开、字段规则解析评论条目，
 * nextReviewUrl 提供下一页地址。分页只允许同一来源，避免书源配置把请求带到任意站点。
 */

export type ChapterCommentKind = 'para' | 'chapter';

export interface ChapterCommentBookInfo {
  title: string | null;
  author: string | null;
  url: string | null;
}

export interface ChapterCommentChapterInfo {
  title: string | null;
  url: string | null;
  index: number | null;
}

export interface ChapterCommentRequest {
  sourceId: string;
  book?: ChapterCommentBookInfo | null;
  chapter?: ChapterCommentChapterInfo | null;
  /** 段评段落序号；用于 URL 模板 {{paraIndex}} 与脚本局部绑定 paraIndex */
  paraIndex?: number | string | null;
  /** 段评段落数据；缺省回落 paraIndex 字符串 */
  paraData?: unknown;
  /** 评论页码，缺省 1 */
  page?: number | null;
  /** 回复列表对应的段评 ID（reviewQuoteUrl 模板变量 {{reviewId}}） */
  reviewId?: string | null;
  /** 批量测源停止时中止在途请求与脚本执行 */
  signal?: AbortSignal;
}

export interface ChapterCommentItem {
  id: string;
  content: string;
  author: string | null;
  avatarUrl: string | null;
  postedAt: string | null;
  /** 新版协议附加字段：被回复者名称（ContentProtocol.replyToName） */
  replyToName?: string | null;
  /** 新版协议附加字段：徽章/称号（detailBadgeRule / replyBadgeRule） */
  badges?: string[];
  /** 新版协议附加字段：内容图片与音频地址（ContentProtocol.img / audio） */
  imageUrl?: string | null;
  audioUrl?: string | null;
  /** 新版协议附加字段：点赞数、回复数（ContentProtocol.likeCount / replyCount） */
  likeCount?: number | null;
  replyCount?: number | null;
  /** 新版协议附加字段：内嵌回复（reviewQuoteUrl 为空时由 replyListRule 解析） */
  replies?: ChapterCommentItem[];
}

/** 段评段落统计（summary 协议）：段落序号到评论数与段落标识数据 */
export type ChapterCommentSummary = ReviewSummaryResult;

export interface ChapterCommentPage {
  comments: ChapterCommentItem[];
  nextPageUrl: string | null;
}

export interface ChapterCommentBootstrapInput {
  sourceId: string | null;
  book?: ChapterCommentBookInfo | null;
  chapter?: ChapterCommentChapterInfo | null;
  /** 段评段落序号；新版详情协议需要 */
  paraIndex?: number | string | null;
  /** 段评段落数据；缺省回落 paraIndex 字符串 */
  paraData?: unknown;
  /** 评论页码，缺省 1 */
  page?: number | null;
  /** 正文段评/本章说气泡给出的评论地址，没有书源规则时直接打开它 */
  uri: string | null;
  /** 批量测源停止时中止在途请求与脚本执行 */
  signal?: AbortSignal;
}

export interface ChapterCommentBootstrap {
  mode: 'list' | 'page' | 'web';
  /** list 模式下为可选的网页地址，page/web 模式下为要打开的网页地址 */
  pageUrl: string | null;
  page: ChapterCommentPage | null;
  /**
   * 书源是否支持加载段评回复（规则源的 reply 规则或 JS 源的 getReviewReplies）；
   * 为 false 时不渲染「查看更多回复」入口
   */
  supportsReplies: boolean;
}

export interface LoadChapterCommentPageInput extends ChapterCommentRequest {
  /** 评论分页地址，不传时加载第一页 */
  pageUrl?: string | null;
}

export interface ChapterCommentRepliesInput extends ChapterCommentRequest {
  /** 要加载回复的段评 ID */
  reviewId: string;
}

interface ReviewRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body: string | null;
  charset: string | null;
  /** 请求参数编码方式（如 escape）；仅用于查询串/表单编码 */
  encodeCharset?: string;
  retry: number;
  /** retry 是否为书源显式配置（分页请求据此决定是否沿用缺省值） */
  retryExplicit: boolean;
  responseType?: string;
  bodyJs?: string;
  /** URL 选项 timeout：请求超时（毫秒），未配置时跟随网络设置 */
  timeoutMs?: number;
  /** URL 选项 followRedirects：false 时不跟随重定向 */
  followRedirects?: boolean;
}

function readChapterReviewRule(config: SourceRuntime['config']): LegadoReviewRule {
  return readLegadoReviewRule(config.ruleReview);
}

function originKey(url: string): string {
  const match = /^(https?):\/\/([^/?#]+)/i.exec(url.trim());

  if (!match?.[1] || !match[2] || match[2].includes('@')) {
    return '';
  }

  const scheme = match[1].toLowerCase();
  let authority = match[2].toLowerCase();

  if (scheme === 'http' && authority.endsWith(':80')) {
    authority = authority.slice(0, -3);
  }

  if (scheme === 'https' && authority.endsWith(':443')) {
    authority = authority.slice(0, -4);
  }

  return authority ? `${scheme}://${authority}` : '';
}

function normalizeHttpUrl(value: string): string | null {
  const raw = value.trim();

  if (!/^https?:\/\//i.test(raw)) {
    return null;
  }

  const hashIndex = raw.indexOf('#');
  const withoutHash = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
  const origin = originKey(withoutHash);

  if (!origin) {
    return null;
  }

  const prefix = /^https?:\/\/[^/?#]*/i.exec(withoutHash)?.[0] ?? '';
  const rest = withoutHash.slice(prefix.length);

  if (!rest) {
    return `${origin}/`;
  }

  if (rest.startsWith('?')) {
    return `${origin}/${rest}`;
  }

  return rest.startsWith('/') ? `${origin}${rest}` : `${origin}/${rest}`;
}

function isSameOrigin(first: string, second: string): boolean {
  const firstOrigin = originKey(first);
  return Boolean(firstOrigin) && firstOrigin === originKey(second);
}

interface OfficialCommentIds {
  chapterId: string;
  bookId: string | null;
}

/** 起点与番茄的官方章节链接可提取原始章节号与书号，供 {{reviewChapterId}} 使用 */
function resolveOfficialCommentIds(
  bookUrl: string | null | undefined,
  chapterUrl: string | null | undefined,
): OfficialCommentIds | null {
  if (!chapterUrl || !/^https?:\/\//i.test(chapterUrl.trim())) {
    return null;
  }

  const chapterMatch = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(chapterUrl.trim());

  if (!chapterMatch?.[1]) {
    return null;
  }

  const host = chapterMatch[1].toLowerCase();
  const pathParts = (chapterMatch[2] ?? '').split('/').filter(Boolean);
  const bookMatch = bookUrl ? /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(bookUrl.trim()) : null;
  const bookHost = bookMatch?.[1]?.toLowerCase() ?? '';
  const bookParts = (bookMatch?.[2] ?? '').split('/').filter(Boolean);

  if (host.includes('qidian.com')) {
    if (
      pathParts.length !== 3 ||
      pathParts[0] !== 'chapter' ||
      !/^\d+$/.test(pathParts[1] ?? '') ||
      !/^\d+$/.test(pathParts[2] ?? '')
    ) {
      return null;
    }

    return { chapterId: pathParts[2] ?? '', bookId: pathParts[1] ?? null };
  }

  if (host.includes('fanqienovel.com')) {
    if (pathParts.length !== 2 || pathParts[0] !== 'reader' || !/^\d+$/.test(pathParts[1] ?? '')) {
      return null;
    }

    const bookId =
      bookHost.includes('fanqienovel.com') &&
      bookParts.length === 2 &&
      bookParts[0] === 'page' &&
      /^\d+$/.test(bookParts[1] ?? '')
        ? (bookParts[1] ?? null)
        : null;

    return { chapterId: pathParts[1] ?? '', bookId };
  }

  return null;
}

function readParaIndex(input: ChapterCommentRequest): string {
  if (input.paraIndex === null || input.paraIndex === undefined) {
    return '';
  }

  return String(input.paraIndex);
}

/** 段落数据缺省回落段落序号字符串（对齐 ReviewController.getDetail） */
function readParaData(input: ChapterCommentRequest): string {
  if (input.paraData === null || input.paraData === undefined) {
    return readParaIndex(input);
  }

  return String(input.paraData);
}

function readReviewId(input: ChapterCommentRequest): string {
  return (input.reviewId ?? '').trim();
}

function resolveCommentPage(input: ChapterCommentRequest, fallback: number): number {
  const raw = input.page;

  if (raw === null || raw === undefined) {
    return fallback;
  }

  const numeric = typeof raw === 'number' ? raw : Number(String(raw).trim());
  return Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : fallback;
}

function buildUrlVariables(
  source: BookSource,
  input: ChapterCommentRequest,
  options: { page?: number; paragraph?: boolean } = {},
): Record<string, string> {
  const chapterUrl = input.chapter?.url ?? '';
  const chapterTitle = input.chapter?.title ?? '';
  const bookUrl = input.book?.url ?? '';
  const bookTitle = input.book?.title ?? '';
  const bookAuthor = input.book?.author ?? '';
  const chapterIndex =
    input.chapter?.index === null || input.chapter?.index === undefined
      ? ''
      : String(input.chapter.index);
  const official = resolveOfficialCommentIds(bookUrl, chapterUrl);
  const paraIndex = options.paragraph || input.paraIndex !== undefined ? readParaIndex(input) : '';
  const paraData = options.paragraph || input.paraData !== undefined ? readParaData(input) : '';
  const page = resolveCommentPage(input, options.page ?? 1);

  return {
    'chapter.url': chapterUrl,
    chapterUrl,
    'chapter.name': chapterTitle,
    chapterName: chapterTitle,
    'chapter.title': chapterTitle,
    'chapter.index': chapterIndex,
    chapterIndex,
    'book.url': bookUrl,
    bookUrl,
    'book.name': bookTitle,
    bookName: bookTitle,
    'book.author': bookAuthor,
    bookAuthor,
    'source.url': source.url,
    sourceUrl: source.url,
    'source.name': source.name,
    sourceName: source.name,
    reviewChapterId: official?.chapterId ?? '',
    reviewBookId: official?.bookId ?? '',
    paraIndex,
    paraData,
    page: String(page),
    reviewId: readReviewId(input),
  };
}

function replaceUrlVariables(template: string, variables: Record<string, string>): string {
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, rawKey: string) => {
    const value = variables[rawKey.trim()];
    return value === undefined ? '' : value;
  });
}

function buildScriptValues(
  input: ChapterCommentRequest,
  options: { page?: number; paragraph?: boolean } = {},
): LegadoScriptValues {
  const values: LegadoScriptValues = {
    book: {
      name: input.book?.title ?? '',
      author: input.book?.author ?? '',
      url: input.book?.url ?? '',
    },
    chapter: {
      name: input.chapter?.title ?? '',
      title: input.chapter?.title ?? '',
      url: input.chapter?.url ?? '',
      index: input.chapter?.index ?? 0,
    },
  };

  if (options.page !== undefined) {
    values.page = options.page;
  }

  // 新版详情/回复规则依赖局部绑定 paraIndex / paraData（第 48 项已注入脚本全局）
  if (options.paragraph) {
    values.paraIndex = readParaIndex(input);
    values.paraData = readParaData(input);
  }

  return values;
}

/** 构造 JS 源段评函数使用的 book/chapter 上下文，字段与 Legado 实体一致 */
function buildJsReviewContexts(input: ChapterCommentRequest): {
  book: Record<string, unknown>;
  chapter: Record<string, unknown>;
} {
  const bookUrl = (input.book?.url ?? '').trim();
  const chapterUrl = (input.chapter?.url ?? '').trim();
  const book = createLegadoBookContext({
    bookUrl,
    name: input.book?.title ?? null,
    author: input.book?.author ?? null,
  });
  const chapter = createLegadoChapterContext({
    url: chapterUrl,
    title: input.chapter?.title ?? null,
    index: input.chapter?.index ?? 0,
    bookUrl,
    baseUrl: chapterUrl,
  });

  return { book, chapter };
}

/** JS 源段评段落序号：对齐 ReviewController.requireParagraphIndex（只允许 -1 或正数） */
function readJsReviewParaIndex(input: ChapterCommentRequest, missingMessage: string): number {
  const raw = readParaIndex(input).trim();

  if (!raw) {
    throw new AppError('VALIDATION_FAILED', missingMessage);
  }

  const parsed = parseReviewInt(raw);

  if (parsed === null || (parsed !== -1 && parsed <= 0)) {
    throw new AppError('VALIDATION_FAILED', '参数 paraIndex 无效');
  }

  return parsed;
}

async function renderUrlTemplate(
  template: string,
  variables: Record<string, string>,
  runner: RuleScriptRunner,
  context: RuleEvaluationContext,
): Promise<string> {
  const trimmed = template.trim();
  const resolved = await evaluateUrlScriptSegments(trimmed, async (code, current) =>
    runner(code, {
      ...(context.values ?? {}),
      baseUrl: context.baseUrl ?? '',
      result: current,
    }),
  );
  const text = resolved.text.trim();

  return replaceUrlVariables(text, variables);
}

function attachSessionCookies(
  headers: Record<string, string>,
  state: LegadoSessionState,
  url: string,
): Record<string, string> {
  const next = { ...headers };
  const jar = jarCookieFor(state, hostOfUrl(url));

  if (!jar) {
    return next;
  }

  const cookieKey = Object.keys(next).find((key) => key.toLowerCase() === 'cookie');
  const merged = cookieKey ? mergeCookieStrings(jar, next[cookieKey] ?? '') : jar;
  const compact = compactCookieHeader(merged);
  const targetKey = cookieKey ?? 'Cookie';

  if (compact) {
    next[targetKey] = compact;
  } else {
    delete next[targetKey];
  }

  return next;
}

async function buildReviewRequest(
  runtime: SourceRuntime,
  input: ChapterCommentRequest,
  runner: RuleScriptRunner,
  templateText: string,
  options: { page?: number; paragraph?: boolean } = {},
): Promise<ReviewRequest> {
  const scriptValues = buildScriptValues(input, options);
  const context: RuleEvaluationContext = {
    runner,
    values: scriptValues,
    baseUrl: runtime.source.url,
  };
  const variables = buildUrlVariables(runtime.source, input, options);
  const { url: template, options: urlOptions } = splitUrlOptions(templateText);
  const optionHeaders = readOptionHeaders(urlOptions);
  const rendered = await renderUrlTemplate(template, variables, runner, context);
  let url = normalizeHttpUrl(resolveRuleUrl(runtime.source.url, rendered));

  if (!url) {
    throw new AppError('VALIDATION_FAILED', '书源评论地址不是有效的 HTTP 或 HTTPS 网址');
  }

  const jsOption = readOptionJs(urlOptions);

  if (jsOption) {
    try {
      const result = await runner(jsOption, {
        ...scriptValues,
        baseUrl: runtime.source.url,
        result: url,
      });
      const text = scriptValueToText(result).trim();

      if (looksLikeUrl(text)) {
        const next = normalizeHttpUrl(resolveUrl(url, text));

        if (next) {
          url = next;
        }
      }
    } catch (error) {
      if (input.signal?.aborted || isScriptAbortError(error)) {
        throw error;
      }

      // 其他 js 选项执行失败时保留原地址
    }
  }

  const method = readOptionMethod(urlOptions) === 'POST' ? 'POST' : 'GET';
  const optionBody = readOptionBody(urlOptions);
  const body =
    method === 'POST' && optionBody !== null ? replaceUrlVariables(optionBody, variables) : null;
  const sourceHeaders = await resolveSourceHeaders(
    runtime.config.headerText,
    runtime.config.header,
    runner,
    { ...scriptValues, baseUrl: url },
  );
  const headers = attachSessionCookies({ ...sourceHeaders, ...optionHeaders }, runtime.state, url);
  const optionCharset = readOptionCharset(urlOptions) ?? '';
  // charset=escape 只用于请求参数编码；响应解码使用真实的显式字符集或书源配置
  const encodeCharset = optionCharset || runtime.config.charset || null;
  const charset = isEscapeCharset(encodeCharset)
    ? isEscapeCharset(runtime.config.charset)
      ? null
      : runtime.config.charset || null
    : encodeCharset;

  return {
    url,
    method,
    headers,
    body,
    charset,
    encodeCharset: isEscapeCharset(encodeCharset) ? (encodeCharset ?? undefined) : undefined,
    retry: readOptionRetry(urlOptions, method),
    retryExplicit: hasOptionRetry(urlOptions),
    responseType: readOptionType(urlOptions) ?? undefined,
    bodyJs: readOptionBodyJs(urlOptions) ?? undefined,
    timeoutMs: readOptionTimeout(urlOptions) ?? undefined,
    followRedirects: readOptionFollowRedirects(urlOptions) ?? undefined,
  };
}

async function sendReviewRequest(
  runtime: SourceRuntime,
  input: ChapterCommentRequest,
  request: ReviewRequest,
  runner: RuleScriptRunner,
  options: { page?: number; paragraph?: boolean } = {},
): Promise<SourceContentResponse> {
  return requestRuntimeSourceContent(runtime, request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    charset: request.charset ?? undefined,
    encodeCharset: request.encodeCharset,
    retry: request.retry,
    responseType: request.responseType,
    bodyJs: request.bodyJs,
    timeoutMs: request.timeoutMs,
    followRedirects: request.followRedirects,
    runScript: runner,
    scriptValues: buildScriptValues(input, options),
    sourceUrl: runtime.source.url,
    concurrentRate: runtime.config.concurrentRate,
    signal: input.signal,
  });
}

async function loadCommentPage(
  runtime: SourceRuntime,
  input: ChapterCommentRequest,
  rule: LegadoReviewRule,
  nextPageUrl: string | null,
): Promise<{ page: ChapterCommentPage; pageUrl: string }> {
  const runner = createRuleRunner(runtime, { signal: input.signal });
  const values = buildScriptValues(input);
  const firstRequest = await buildReviewRequest(runtime, input, runner, rule.reviewUrl);
  let request = firstRequest;

  if (nextPageUrl) {
    if (!effectiveReviewNextPageRule(rule)) {
      throw new AppError('RULE_UNSUPPORTED', '书源没有配置评论分页规则 nextReviewUrl');
    }

    const url = normalizeHttpUrl(splitReviewUrlOptions(nextPageUrl).url);

    if (!url) {
      throw new AppError('VALIDATION_FAILED', '评论分页地址无效');
    }

    if (!isSameOrigin(url, firstRequest.url)) {
      throw new AppError('VALIDATION_FAILED', '评论分页地址与书源不匹配');
    }

    const headers = { ...firstRequest.headers };

    Object.keys(headers).forEach((key) => {
      const lower = key.toLowerCase();

      if (lower === 'content-type' || lower === 'content-length') {
        delete headers[key];
      }
    });

    request = {
      url,
      method: 'GET',
      headers: attachSessionCookies(headers, runtime.state, url),
      body: null,
      charset: firstRequest.charset,
      encodeCharset: firstRequest.encodeCharset,
      retry: firstRequest.retryExplicit ? firstRequest.retry : DEFAULT_OPTION_RETRY,
      retryExplicit: firstRequest.retryExplicit,
      responseType: firstRequest.responseType,
      bodyJs: firstRequest.bodyJs,
      timeoutMs: firstRequest.timeoutMs,
      followRedirects: firstRequest.followRedirects,
    };
  }

  const response = await sendReviewRequest(runtime, input, request, runner);

  if (response.status === 202) {
    throw new AppError('VALIDATION_FAILED', '评论服务仍在处理请求，请稍后重试');
  }

  if (response.status === 204) {
    return { page: { comments: [], nextPageUrl: null }, pageUrl: firstRequest.url };
  }

  if (!response.text.trim()) {
    throw new AppError('VALIDATION_FAILED', '书源返回了空响应');
  }

  const page = await parseReviewResponse({
    response,
    rule,
    runner,
    values,
    firstUrl: firstRequest.url,
    requestedUrl: request.url,
  });

  return { page, pageUrl: firstRequest.url };
}

function toChapterCommentItem(record: ReviewCommentRecord): ChapterCommentItem {
  return {
    id: record.id,
    content: record.content,
    author: record.author,
    avatarUrl: record.avatarUrl,
    postedAt: record.postedAt,
    replyToName: record.replyToName,
    badges: record.badges,
    imageUrl: record.imageUrl,
    audioUrl: record.audioUrl,
    likeCount: record.likeCount,
    replyCount: record.replyCount,
    replies: record.replies.map(toChapterCommentItem),
  };
}

/** 校验下一页地址：必须是 HTTP(S)、与首屏/最终地址同源，且不是已请求过的地址 */
function resolveValidatedNextPageUrl(params: {
  raw: string;
  firstUrl: string;
  finalUrl: string;
  requestedUrl: string;
}): string | null {
  const { url: nextUrlPart, suffix } = splitReviewUrlOptions(params.raw);
  const candidate = normalizeHttpUrl(nextUrlPart);
  const first = normalizeHttpUrl(params.firstUrl);
  const finalUrl = normalizeHttpUrl(params.finalUrl);
  const requested = normalizeHttpUrl(params.requestedUrl);

  if (!candidate || !first || !finalUrl) {
    return null;
  }

  if (!isSameOrigin(candidate, first) || !isSameOrigin(candidate, finalUrl)) {
    return null;
  }

  if (candidate === first || candidate === finalUrl || candidate === requested) {
    return null;
  }

  return `${candidate}${suffix}`.trim();
}

async function loadDetailCommentPage(
  runtime: SourceRuntime,
  input: ChapterCommentRequest,
  rule: LegadoReviewRule,
  nextPageUrl: string | null,
): Promise<{ page: ChapterCommentPage; pageUrl: string }> {
  // 新版详情协议依赖段落序号定位段落，缺少时不能继续发出空段落请求
  if (!readParaIndex(input).trim()) {
    throw new AppError('VALIDATION_FAILED', '段评详情缺少段落序号 paraIndex');
  }

  const runner = createRuleRunner(runtime, { signal: input.signal });
  const firstPage = resolveCommentPage(input, 1);
  const firstRequest = await buildReviewRequest(runtime, input, runner, rule.reviewDetailUrl, {
    page: firstPage,
    paragraph: true,
  });
  let request = firstRequest;
  let pageNumber = firstPage;

  if (nextPageUrl) {
    if (!effectiveReviewNextPageRule(rule)) {
      throw new AppError(
        'RULE_UNSUPPORTED',
        '书源没有配置段评详情分页规则 reviewDetailNextPageUrl',
      );
    }

    // input.page 为本次分页请求的页码（1 基）；调用方未传时仅按兼容口径回落第 2 页
    pageNumber = resolveCommentPage(input, 2);
    const candidateUrl = splitReviewUrlOptions(nextPageUrl).url;
    const candidate = normalizeHttpUrl(candidateUrl);

    if (!candidate) {
      throw new AppError('VALIDATION_FAILED', '评论分页地址无效');
    }

    if (!isSameOrigin(candidate, firstRequest.url)) {
      throw new AppError('VALIDATION_FAILED', '评论分页地址与书源不匹配');
    }

    request = await buildReviewRequest(runtime, input, runner, nextPageUrl, {
      page: pageNumber,
      paragraph: true,
    });

    if (!isSameOrigin(request.url, firstRequest.url)) {
      throw new AppError('VALIDATION_FAILED', '评论分页地址与书源不匹配');
    }
  }

  const requestOptions = { page: pageNumber, paragraph: true };
  const response = await sendReviewRequest(runtime, input, request, runner, requestOptions);

  if (response.status === 202) {
    throw new AppError('VALIDATION_FAILED', '评论服务仍在处理请求，请稍后重试');
  }

  if (response.status === 204) {
    return { page: { comments: [], nextPageUrl: null }, pageUrl: firstRequest.url };
  }

  const values = buildScriptValues(input, requestOptions);
  const result = await parseReviewDetailPage(response.text, {
    rule,
    runner,
    values,
    baseUrl: response.url,
    paraIndex: readParaIndex(input),
    paraData: readParaData(input),
    page: String(pageNumber),
  });

  const comments: ChapterCommentItem[] = [];
  const knownIds = new Set<string>();

  result.items.forEach((item, index) => {
    const record = mapReviewItemToComment(item, {
      baseUrl: response.url,
      index,
      page: pageNumber,
    });
    const comment = toChapterCommentItem(record);

    if (knownIds.has(comment.id)) {
      return;
    }

    knownIds.add(comment.id);
    comments.push(comment);
  });

  const resolvedNextPageUrl =
    result.items.length > 0 && result.nextPageUrl
      ? resolveValidatedNextPageUrl({
          raw: result.nextPageUrl,
          firstUrl: firstRequest.url,
          finalUrl: response.url,
          requestedUrl: request.url,
        })
      : null;

  return {
    page: { comments, nextPageUrl: resolvedNextPageUrl },
    pageUrl: firstRequest.url,
  };
}

/**
 * JS 源段评详情页（getReviewDetail）。
 *
 * 与规则版共用评论映射与去重口径；分页由 page 数字驱动（input.page / nextPageUrl 非空回落第 2 页），
 * 返回的 nextPageUrl 仅作为「还有下一页」标记，不解析为请求地址，因此不套 URL 同源校验。
 */
async function loadJsSourceDetailPage(
  runtime: SourceRuntime,
  input: ChapterCommentRequest,
  nextPageUrl: string | null,
): Promise<{ page: ChapterCommentPage; pageUrl: string }> {
  const paraIndex = readJsReviewParaIndex(input, '段评详情缺少段落序号 paraIndex');
  const paraData = readParaData(input);
  const pageNumber = nextPageUrl ? resolveCommentPage(input, 2) : resolveCommentPage(input, 1);
  const { book, chapter } = buildJsReviewContexts(input);
  const baseUrl = (input.chapter?.url ?? '').trim() || runtime.source.url;
  const result = await runJsSourceReviewDetail(
    runtime,
    {
      book,
      chapter,
      paraIndex,
      paraData,
      page: pageNumber,
    },
    { signal: input.signal },
  );

  if (!result) {
    return { page: { comments: [], nextPageUrl: null }, pageUrl: baseUrl };
  }

  const comments: ChapterCommentItem[] = [];
  const knownIds = new Set<string>();

  result.items.forEach((item, index) => {
    const comment = toChapterCommentItem(
      mapReviewItemToComment(item, { baseUrl, index, page: pageNumber }),
    );

    if (knownIds.has(comment.id)) {
      return;
    }

    knownIds.add(comment.id);
    comments.push(comment);
  });

  const nextPageUrlResult =
    result.items.length > 0 && result.nextPageUrl?.trim() ? result.nextPageUrl.trim() : null;

  return {
    page: { comments, nextPageUrl: nextPageUrlResult },
    pageUrl: baseUrl,
  };
}

async function readOptionalField(
  item: RuleItem,
  rule: string,
  context: RuleEvaluationContext,
  fieldOptions?: RuleFieldOptions,
): Promise<string | null> {
  if (!rule.trim()) {
    return null;
  }

  const value = await extractFieldAsync(item, rule, context, fieldOptions);
  const trimmed = value?.trim() ?? '';

  return trimmed || null;
}

async function parseReviewResponse(params: {
  response: SourceContentResponse;
  rule: LegadoReviewRule;
  runner: RuleScriptRunner;
  values: LegadoScriptValues;
  firstUrl: string;
  requestedUrl: string;
}): Promise<ChapterCommentPage> {
  const { response, rule, runner, values, firstUrl, requestedUrl } = params;
  const context: RuleEvaluationContext = {
    runner,
    values,
    baseUrl: response.url,
  };
  const listRule = effectiveReviewListRule(rule);
  const contentRule = effectiveReviewGenericContentRule(rule);
  const idRule = effectiveReviewIdRule(rule);
  const authorRule = effectiveReviewAuthorRule(rule);
  const avatarRule = effectiveReviewAvatarRule(rule);
  const nextRule = effectiveReviewNextPageRule(rule);
  const pageItem = createPageItem(response.text);
  let rows: RuleItem[];

  if (listRule) {
    rows = await selectReviewItems(response.text, listRule, context);
  } else if (pageItem.kind === 'json' && Array.isArray(pageItem.value)) {
    rows = pageItem.value.map((value) => ({ kind: 'json' as const, value }));
  } else {
    rows = [pageItem];
  }

  const comments: ChapterCommentItem[] = [];
  const knownIds = new Set<string>();

  for (const row of rows) {
    const content = (await extractFieldAsync(row, contentRule, context))?.trim() ?? '';

    if (!content) {
      continue;
    }

    const idRaw = idRule
      ? await extractFieldAsync(row, idRule, context, { mergeHtmlValues: false })
      : null;
    const trimId = idRaw?.trim() ?? '';
    const id = trimId ? `source:${trimId}` : `row:${requestedUrl}:${comments.length}`;

    if (knownIds.has(id)) {
      continue;
    }

    knownIds.add(id);

    const author = await readOptionalField(row, authorRule, context);
    const postedAt = await readOptionalField(row, rule.postTimeRule, context);
    const avatarRaw = await readOptionalField(row, avatarRule, context, {
      mergeHtmlValues: false,
    });
    const avatarUrl = avatarRaw ? normalizeHttpUrl(resolveRuleUrl(response.url, avatarRaw)) : null;

    comments.push({ id, content, author, avatarUrl, postedAt });
  }

  if (rows.length > 0 && comments.length === 0) {
    throw new AppError('VALIDATION_FAILED', '未能从评论响应中解析到内容，请检查书源评论规则');
  }

  let nextPageUrl: string | null = null;

  if (nextRule) {
    const raw = await readOptionalField(pageItem, nextRule, context, { mergeHtmlValues: false });

    if (raw) {
      const { url: rawUrlPart, suffix } = splitReviewUrlOptions(raw);
      const candidateRaw = `${resolveRuleUrl(response.url, rawUrlPart)}${suffix}`;
      nextPageUrl = resolveValidatedNextPageUrl({
        raw: candidateRaw,
        firstUrl,
        finalUrl: response.url,
        requestedUrl,
      });
    }
  }

  return { comments, nextPageUrl };
}

/** 书源是否支持原生评论列表、只提供评论网页，或完全没有评论规则 */
export async function loadChapterCommentBootstrap(
  input: ChapterCommentBootstrapInput,
): Promise<ChapterCommentBootstrap> {
  if (input.signal?.aborted) {
    throw new AppError('CANCELLED', '已停止测试');
  }

  const fallbackUrl = normalizeHttpUrl(input.uri ?? '');

  if (!input.sourceId) {
    if (fallbackUrl) {
      return { mode: 'web', pageUrl: fallbackUrl, page: null, supportsReplies: false };
    }

    throw new AppError('VALIDATION_FAILED', '没有可用的评论地址');
  }

  const request: ChapterCommentRequest = {
    sourceId: input.sourceId,
    book: input.book,
    chapter: input.chapter,
    paraIndex: input.paraIndex,
    paraData: input.paraData,
    page: input.page,
    signal: input.signal,
  };
  let runtime: SourceRuntime;

  try {
    runtime = await loadSourceRuntime(input.sourceId);
  } catch (error) {
    if (input.signal?.aborted) {
      throw error;
    }

    if (fallbackUrl) {
      return { mode: 'web', pageUrl: fallbackUrl, page: null, supportsReplies: false };
    }

    throw error;
  }

  const rule = readChapterReviewRule(runtime.config);

  if (isJsSource(runtime.config)) {
    try {
      const meta = await loadJsSourceMeta(runtime, { signal: input.signal });

      if (meta.functions.getReviewDetail) {
        if (!readParaIndex(request).trim()) {
          if (fallbackUrl) {
            return { mode: 'web', pageUrl: fallbackUrl, page: null, supportsReplies: false };
          }

          throw new AppError('VALIDATION_FAILED', '段评详情缺少段落序号 paraIndex');
        }

        const loaded = await loadJsSourceDetailPage(runtime, request, null);

        return {
          mode: 'list',
          pageUrl: fallbackUrl,
          page: loaded.page,
          supportsReplies: Boolean(meta.functions.getReviewReplies),
        };
      }
    } catch (error) {
      if (input.signal?.aborted || isScriptAbortError(error)) {
        throw error;
      }

      if (fallbackUrl) {
        return { mode: 'web', pageUrl: fallbackUrl, page: null, supportsReplies: false };
      }

      throw error;
    } finally {
      await flushSourceRuntime(runtime).catch(() => undefined);
    }
  }

  if (hasReviewDetailRule(rule)) {
    if (!readParaIndex(request).trim()) {
      if (fallbackUrl) {
        return { mode: 'web', pageUrl: fallbackUrl, page: null, supportsReplies: false };
      }

      throw new AppError('VALIDATION_FAILED', '段评详情缺少段落序号 paraIndex');
    }

    const loaded = await loadDetailCommentPage(runtime, request, rule, null);

    return {
      mode: 'list',
      pageUrl: fallbackUrl,
      page: loaded.page,
      supportsReplies: hasReviewReplyRule(rule),
    };
  }

  if (rule.reviewUrl && effectiveReviewGenericContentRule(rule)) {
    const loaded = await loadCommentPage(runtime, request, rule, null);

    return {
      mode: 'list',
      pageUrl: fallbackUrl,
      page: loaded.page,
      // 旧协议评论没有 replyCount，但只要配置了 reviewQuoteUrl 与旧正文规则，仍可按 reviewId 分页加载回复
      supportsReplies: hasReviewReplyRule(rule) || hasLegacyReviewReplyRule(rule),
    };
  }

  if (rule.reviewUrl) {
    try {
      const runner = createRuleRunner(runtime, { signal: input.signal });
      const built = await buildReviewRequest(runtime, request, runner, rule.reviewUrl);

      return { mode: 'page', pageUrl: built.url, page: null, supportsReplies: false };
    } catch (error) {
      if (input.signal?.aborted || isScriptAbortError(error)) {
        throw error;
      }

      if (fallbackUrl) {
        return { mode: 'web', pageUrl: fallbackUrl, page: null, supportsReplies: false };
      }

      throw error;
    }
  }

  if (fallbackUrl) {
    return { mode: 'web', pageUrl: fallbackUrl, page: null, supportsReplies: false };
  }

  throw new AppError('RULE_UNSUPPORTED', '书源没有配置评论规则，也没有可用的评论地址');
}

/** 加载评论列表分页；pageUrl 为空时加载第一页 */
export async function loadChapterCommentPage(
  input: LoadChapterCommentPageInput,
): Promise<ChapterCommentPage> {
  const runtime = await loadSourceRuntime(input.sourceId);

  if (isJsSource(runtime.config)) {
    try {
      const meta = await loadJsSourceMeta(runtime);

      if (meta.functions.getReviewDetail) {
        const loaded = await loadJsSourceDetailPage(runtime, input, input.pageUrl ?? null);

        return loaded.page;
      }
    } finally {
      await flushSourceRuntime(runtime).catch(() => undefined);
    }
  }

  const rule = readChapterReviewRule(runtime.config);

  if (hasReviewDetailRule(rule)) {
    const loaded = await loadDetailCommentPage(runtime, input, rule, input.pageUrl ?? null);

    return loaded.page;
  }

  if (!rule.reviewUrl || !effectiveReviewGenericContentRule(rule)) {
    throw new AppError('RULE_UNSUPPORTED', '书源缺少评论地址或内容规则');
  }

  const loaded = await loadCommentPage(runtime, input, rule, input.pageUrl ?? null);

  return loaded.page;
}

/** 段评段落统计的空结果（对齐参考 ReviewController 的 SummaryResult(emptyMap(), emptyMap())） */
function emptyCommentSummary(): ChapterCommentSummary {
  return { counts: {}, keys: {} };
}

/** 加载段评段落统计（summary 协议）；规则不完整或响应为空返回空结果对象，不返回 null */
export async function loadChapterCommentSummary(
  input: ChapterCommentRequest,
): Promise<ChapterCommentSummary> {
  if (input.signal?.aborted) {
    throw new AppError('CANCELLED', '已停止测试');
  }

  const runtime = await loadSourceRuntime(input.sourceId);

  if (isJsSource(runtime.config)) {
    try {
      const meta = await loadJsSourceMeta(runtime, { signal: input.signal });

      if (meta.functions.getReviewSummary) {
        const { book, chapter } = buildJsReviewContexts(input);
        const summary = await runJsSourceReviewSummary(
          runtime,
          { book, chapter },
          { signal: input.signal },
        );

        return summary;
      }
    } finally {
      await flushSourceRuntime(runtime).catch(() => undefined);
    }
  }

  const rule = readChapterReviewRule(runtime.config);

  if (!hasReviewSummaryRule(rule)) {
    return emptyCommentSummary();
  }

  const runner = createRuleRunner(runtime, { signal: input.signal });
  const request = await buildReviewRequest(runtime, input, runner, rule.reviewSummaryUrl);
  const response = await sendReviewRequest(runtime, input, request, runner);

  if (response.status === 202) {
    throw new AppError('VALIDATION_FAILED', '评论服务仍在处理请求，请稍后重试');
  }

  if (response.status === 204 || !response.text.trim()) {
    return emptyCommentSummary();
  }

  const summary = await parseReviewSummary(response.text, {
    rule,
    runner,
    values: buildScriptValues(input),
    baseUrl: response.url,
  });

  return summary ?? emptyCommentSummary();
}

/**
 * 加载某条段评的回复列表（reply 协议）；按 input.page 加载对应页，不自动跟随下一页。
 *
 * 返回 null 表示书源不支持回复（没有 reply 规则，或 JS 源未声明 getReviewReplies），
 * 返回空数组表示本页没有更多回复。
 */
export async function loadChapterCommentReplies(
  input: ChapterCommentRepliesInput,
): Promise<ChapterCommentItem[] | null> {
  const reviewId = (input.reviewId ?? '').trim();

  if (!reviewId) {
    throw new AppError('VALIDATION_FAILED', '参数 reviewId 不能为空');
  }

  const runtime = await loadSourceRuntime(input.sourceId);

  if (isJsSource(runtime.config)) {
    try {
      const meta = await loadJsSourceMeta(runtime);

      if (meta.functions.getReviewReplies) {
        const paraIndex = readJsReviewParaIndex(input, '参数 paraIndex 无效');
        const page = resolveCommentPage(input, 1);
        const { book, chapter } = buildJsReviewContexts(input);
        const baseUrl = (input.chapter?.url ?? '').trim() || runtime.source.url;
        const items = await runJsSourceReviewReplies(runtime, {
          book,
          chapter,
          paraIndex,
          paraData: readParaData(input),
          reviewId,
          page,
        });

        return (items ?? []).map((item, index) =>
          toChapterCommentItem(
            mapReviewItemToComment(item, {
              baseUrl,
              index,
              page,
              parentId: `review:${reviewId}`,
            }),
          ),
        );
      }
    } finally {
      await flushSourceRuntime(runtime).catch(() => undefined);
    }
  }

  const rule = readChapterReviewRule(runtime.config);
  const hasReplyRule = hasReviewReplyRule(rule);
  const legacyReply = !hasReplyRule && hasLegacyReviewReplyRule(rule);

  // 书源不支持回复时返回 null（而不是空列表）：调用方据此不渲染展开入口，而不是让用户点击后才看到按钮消失
  if (!hasReplyRule && !legacyReply) {
    return null;
  }

  const runner = createRuleRunner(runtime);
  const page = resolveCommentPage(input, 1);
  const options = { page, paragraph: true };
  const request = await buildReviewRequest(runtime, input, runner, rule.reviewQuoteUrl, options);
  const response = await sendReviewRequest(runtime, input, request, runner, options);

  if (response.status === 202) {
    throw new AppError('VALIDATION_FAILED', '评论服务仍在处理请求，请稍后重试');
  }

  const values = buildScriptValues(input, options);

  if (legacyReply) {
    // 旧协议回复页沿用评论列表的旧字段解析；空响应按没有更多回复处理
    if (response.status === 204 || !response.text.trim()) {
      return [];
    }

    const legacyPage = await parseReviewResponse({
      response,
      rule,
      runner,
      values,
      firstUrl: request.url,
      requestedUrl: request.url,
    });

    return legacyPage.comments;
  }

  // 空 body（含 204）由 parseReviewReplyPage 抛出「段评回复内容为空」，与参考实现一致
  const items = await parseReviewReplyPage(response.text, {
    rule,
    runner,
    values,
    baseUrl: response.url,
    paraIndex: readParaIndex(input),
    paraData: readParaData(input),
    page: String(page),
  });

  return items.map((item, index) =>
    toChapterCommentItem(
      mapReviewItemToComment(item, {
        baseUrl: response.url,
        index,
        page,
        parentId: `review:${reviewId}`,
      }),
    ),
  );
}
