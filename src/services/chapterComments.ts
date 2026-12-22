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
import type { RuleItem } from '@/engine/rule';
import { queryJsonPath } from '@/engine/rule/jsonpath';
import {
  evaluateUrlScriptSegments,
  extractFieldAsync,
  scriptValueToText,
  selectItemsAsync,
  type RuleEvaluationContext,
  type RuleScriptRunner,
} from '@/engine/rule/script';
import { createPageItem } from '@/engine/source/legadoBook';
import { resolveSourceHeaders } from '@/engine/source/legadoHeader';
import type { BookSource } from '@/domain';
import {
  createRuleRunner,
  loadSourceRuntime,
  requestRuntimeSourceContent,
  type SourceRuntime,
} from '@/services/sourceScript';
import { AppError } from '@/utils/errors';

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
}

export interface ChapterCommentItem {
  id: string;
  content: string;
  author: string | null;
  avatarUrl: string | null;
  postedAt: string | null;
}

export interface ChapterCommentPage {
  comments: ChapterCommentItem[];
  nextPageUrl: string | null;
}

export interface ChapterCommentBootstrapInput {
  sourceId: string | null;
  book?: ChapterCommentBookInfo | null;
  chapter?: ChapterCommentChapterInfo | null;
  /** 正文段评/本章说气泡给出的评论地址，没有书源规则时直接打开它 */
  uri: string | null;
}

export interface ChapterCommentBootstrap {
  mode: 'list' | 'page' | 'web';
  /** list 模式下为可选的网页地址，page/web 模式下为要打开的网页地址 */
  pageUrl: string | null;
  page: ChapterCommentPage | null;
}

export interface LoadChapterCommentPageInput extends ChapterCommentRequest {
  /** 评论分页地址，不传时加载第一页 */
  pageUrl?: string | null;
}

interface ChapterReviewRule {
  reviewUrl: string;
  reviewList: string;
  nextReviewUrl: string;
  idRule: string;
  authorRule: string;
  avatarRule: string;
  contentRule: string;
  postTimeRule: string;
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

function readChapterReviewRule(config: SourceRuntime['config']): ChapterReviewRule {
  const rules = config.ruleReview;
  const read = (key: string): string => (rules[key] ?? '').trim();

  return {
    reviewUrl: read('reviewUrl'),
    reviewList: read('reviewList'),
    nextReviewUrl: read('nextReviewUrl'),
    idRule: read('idRule'),
    authorRule: read('authorRule'),
    avatarRule: read('avatarRule'),
    contentRule: read('contentRule'),
    postTimeRule: read('postTimeRule'),
  };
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

function buildUrlVariables(
  source: BookSource,
  input: ChapterCommentRequest,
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
    page: '1',
  };
}

function replaceUrlVariables(template: string, variables: Record<string, string>): string {
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, rawKey: string) => {
    const value = variables[rawKey.trim()];
    return value === undefined ? '' : value;
  });
}

function buildScriptValues(input: ChapterCommentRequest): LegadoScriptValues {
  return {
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
  rule: ChapterReviewRule,
  runner: RuleScriptRunner,
): Promise<ReviewRequest> {
  const scriptValues = buildScriptValues(input);
  const context: RuleEvaluationContext = {
    runner,
    values: scriptValues,
    baseUrl: runtime.source.url,
  };
  const variables = buildUrlVariables(runtime.source, input);
  const { url: template, options } = splitUrlOptions(rule.reviewUrl);
  const rendered = await renderUrlTemplate(template, variables, runner, context);
  let url = normalizeHttpUrl(resolveRuleUrl(runtime.source.url, rendered));

  if (!url) {
    throw new AppError('VALIDATION_FAILED', '书源评论地址不是有效的 HTTP 或 HTTPS 网址');
  }

  const jsOption = readOptionJs(options);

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
    } catch {
      // js 选项执行失败时保留原地址
    }
  }

  const method = readOptionMethod(options) === 'POST' ? 'POST' : 'GET';
  const optionBody = readOptionBody(options);
  const body =
    method === 'POST' && optionBody !== null ? replaceUrlVariables(optionBody, variables) : null;
  const sourceHeaders = await resolveSourceHeaders(
    runtime.config.headerText,
    runtime.config.header,
    runner,
    { ...scriptValues, baseUrl: url },
  );
  const headers = attachSessionCookies(
    { ...sourceHeaders, ...readOptionHeaders(options) },
    runtime.state,
    url,
  );
  const optionCharset = readOptionCharset(options) ?? '';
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
    retry: readOptionRetry(options, method),
    retryExplicit: hasOptionRetry(options),
    responseType: readOptionType(options) ?? undefined,
    bodyJs: readOptionBodyJs(options) ?? undefined,
    timeoutMs: readOptionTimeout(options) ?? undefined,
    followRedirects: readOptionFollowRedirects(options) ?? undefined,
  };
}

async function loadCommentPage(
  runtime: SourceRuntime,
  input: ChapterCommentRequest,
  rule: ChapterReviewRule,
  nextPageUrl: string | null,
): Promise<{ page: ChapterCommentPage; pageUrl: string }> {
  const runner = createRuleRunner(runtime);
  const values = buildScriptValues(input);
  const firstRequest = await buildReviewRequest(runtime, input, rule, runner);
  let request = firstRequest;

  if (nextPageUrl) {
    if (!rule.nextReviewUrl) {
      throw new AppError('RULE_UNSUPPORTED', '书源没有配置评论分页规则 nextReviewUrl');
    }

    const url = normalizeHttpUrl(nextPageUrl);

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

  const response = await requestRuntimeSourceContent(runtime, request.url, {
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
    scriptValues: buildScriptValues(input),
    sourceUrl: runtime.source.url,
    concurrentRate: runtime.config.concurrentRate,
  });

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

async function selectReviewRows(
  text: string,
  pageItem: RuleItem,
  ruleText: string,
  context: RuleEvaluationContext,
): Promise<RuleItem[]> {
  const rule = ruleText.trim();

  if (pageItem.kind === 'json' && rule.startsWith('$')) {
    const simplePath = /^\$(?:\.[\w-]+)*(?:\[\*\])?$/.test(rule);

    if (simplePath) {
      const values = queryJsonPath(pageItem.value, rule);

      if (rule.endsWith('[*]')) {
        return values.map((value) => ({ kind: 'json' as const, value }));
      }

      const first = values[0];

      if (values.length === 1 && Array.isArray(first)) {
        return first.map((value) => ({ kind: 'json' as const, value }));
      }

      throw new AppError('VALIDATION_FAILED', '评论列表与书源规则不匹配，未返回数组');
    }

    return selectItemsAsync(text, `@json:${rule}`, context);
  }

  return selectItemsAsync(text, rule, context);
}

async function readOptionalField(
  item: RuleItem,
  rule: string,
  context: RuleEvaluationContext,
): Promise<string | null> {
  if (!rule.trim()) {
    return null;
  }

  const value = await extractFieldAsync(item, rule, context);
  const trimmed = value?.trim() ?? '';

  return trimmed || null;
}

async function parseReviewResponse(params: {
  response: SourceContentResponse;
  rule: ChapterReviewRule;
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
  const pageItem = createPageItem(response.text);
  let rows: RuleItem[];

  if (rule.reviewList) {
    rows = await selectReviewRows(response.text, pageItem, rule.reviewList, context);
  } else if (pageItem.kind === 'json' && Array.isArray(pageItem.value)) {
    rows = pageItem.value.map((value) => ({ kind: 'json' as const, value }));
  } else {
    rows = [pageItem];
  }

  const comments: ChapterCommentItem[] = [];
  const knownIds = new Set<string>();

  for (const row of rows) {
    const content = (await extractFieldAsync(row, rule.contentRule, context))?.trim() ?? '';

    if (!content) {
      continue;
    }

    const idRaw = rule.idRule ? await extractFieldAsync(row, rule.idRule, context) : null;
    const trimId = idRaw?.trim() ?? '';
    const id = trimId ? `source:${trimId}` : `row:${requestedUrl}:${comments.length}`;

    if (knownIds.has(id)) {
      continue;
    }

    knownIds.add(id);

    const author = await readOptionalField(row, rule.authorRule, context);
    const postedAt = await readOptionalField(row, rule.postTimeRule, context);
    const avatarRaw = await readOptionalField(row, rule.avatarRule, context);
    const avatarUrl = avatarRaw ? normalizeHttpUrl(resolveRuleUrl(response.url, avatarRaw)) : null;

    comments.push({ id, content, author, avatarUrl, postedAt });
  }

  if (rows.length > 0 && comments.length === 0) {
    throw new AppError('VALIDATION_FAILED', '未能从评论响应中解析到内容，请检查书源评论规则');
  }

  let nextPageUrl: string | null = null;

  if (rule.nextReviewUrl) {
    const raw = await readOptionalField(pageItem, rule.nextReviewUrl, context);

    if (raw) {
      const candidate = normalizeHttpUrl(resolveRuleUrl(response.url, raw));
      const first = normalizeHttpUrl(firstUrl);
      const finalUrl = normalizeHttpUrl(response.url);
      const requested = normalizeHttpUrl(requestedUrl);

      if (
        candidate &&
        first &&
        finalUrl &&
        isSameOrigin(candidate, first) &&
        isSameOrigin(candidate, finalUrl) &&
        candidate !== first &&
        candidate !== finalUrl &&
        candidate !== requested
      ) {
        nextPageUrl = candidate;
      }
    }
  }

  return { comments, nextPageUrl };
}

/** 书源是否支持原生评论列表、只提供评论网页，或完全没有评论规则 */
export async function loadChapterCommentBootstrap(
  input: ChapterCommentBootstrapInput,
): Promise<ChapterCommentBootstrap> {
  const fallbackUrl = normalizeHttpUrl(input.uri ?? '');

  if (!input.sourceId) {
    if (fallbackUrl) {
      return { mode: 'web', pageUrl: fallbackUrl, page: null };
    }

    throw new AppError('VALIDATION_FAILED', '没有可用的评论地址');
  }

  const request: ChapterCommentRequest = {
    sourceId: input.sourceId,
    book: input.book,
    chapter: input.chapter,
  };
  let runtime: SourceRuntime;

  try {
    runtime = await loadSourceRuntime(input.sourceId);
  } catch (error) {
    if (fallbackUrl) {
      return { mode: 'web', pageUrl: fallbackUrl, page: null };
    }

    throw error;
  }

  const rule = readChapterReviewRule(runtime.config);

  if (rule.reviewUrl && rule.contentRule) {
    const loaded = await loadCommentPage(runtime, request, rule, null);

    return {
      mode: 'list',
      pageUrl: fallbackUrl,
      page: loaded.page,
    };
  }

  if (rule.reviewUrl) {
    try {
      const runner = createRuleRunner(runtime);
      const built = await buildReviewRequest(runtime, request, rule, runner);

      return { mode: 'page', pageUrl: built.url, page: null };
    } catch (error) {
      if (fallbackUrl) {
        return { mode: 'web', pageUrl: fallbackUrl, page: null };
      }

      throw error;
    }
  }

  if (fallbackUrl) {
    return { mode: 'web', pageUrl: fallbackUrl, page: null };
  }

  throw new AppError('RULE_UNSUPPORTED', '书源没有配置评论规则，也没有可用的评论地址');
}

/** 加载评论列表分页；pageUrl 为空时加载第一页 */
export async function loadChapterCommentPage(
  input: LoadChapterCommentPageInput,
): Promise<ChapterCommentPage> {
  const runtime = await loadSourceRuntime(input.sourceId);
  const rule = readChapterReviewRule(runtime.config);

  if (!rule.reviewUrl || !rule.contentRule) {
    throw new AppError('RULE_UNSUPPORTED', '书源缺少评论地址或内容规则');
  }

  const loaded = await loadCommentPage(runtime, input, rule, input.pageUrl ?? null);

  return loaded.page;
}
