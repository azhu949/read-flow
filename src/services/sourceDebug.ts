import {
  maskCookieHeader,
  maskSensitiveBody,
  maskSensitiveResponse,
  maskSensitiveUrl,
  sanitizeRequestHeaders,
  type SourceContentRequestOptions,
  type SourceContentResponse,
} from '@/engine/legado-js/transport';
import { resolveRuleUrl } from '@/engine/network/url';
import type { LegadoJsAction, LegadoScriptValues } from '@/engine/legado-js/types';
import type { RuleTraceRecorder } from '@/engine/rule/script';
import { parseScriptRule, scriptValueToText } from '@/engine/rule/script';
import {
  createLegadoBookContext,
  createLegadoChapterContext,
  getContentWebViewOptions,
  parseBookDetail,
  parseCatalog,
  parseContent,
} from '@/engine/source/legadoBook';
import { resolveSourceHeaders } from '@/engine/source/legadoHeader';
import { isJsSource } from '@/engine/source/legadoConfig';
import {
  buildSearchRequest,
  hasRuleBookUrl,
  parseSearchResults,
  readLegadoSearchConfig,
  resolveCheckKeyWord,
  type SourceSearchBook,
} from '@/engine/source/legadoSearch';
import {
  addSourceErrorComment,
  loadBookSource,
  recordSourceError,
  recordSourceRespondTime,
  removeSourceErrorComment,
} from '@/services/bookSources';
import { appendSourceDebugLog } from '@/services/sourceDebugLogs';
import {
  loadJsSourceMeta,
  runJsSourceBookInfo,
  runJsSourceChapters,
  runJsSourceContent,
  runJsSourceSearch,
} from '@/services/jsSource';
import {
  createRuleRunner,
  createSourceRuntime,
  flushSourceRuntime,
  requestRuntimeSourceContent,
  runSourceScript,
  type SourceRuntime,
  type SourceScriptHttpExchange,
} from '@/services/sourceScript';
import { searchBookUrlForRefresh } from '@/services/sourceRefresh';
import {
  probeSourceContentBatch,
  probeSourceExplore,
  probeSourceReview,
  type SourceProbeKey,
  type SourceProbeOutcome,
} from '@/services/sourceTest';
import { getErrorMessage } from '@/utils/errors';

/**
 * 书源调试。
 *
 * 按搜索 → 详情/目录 → 正文的完整链路执行一次规则解析，
 * 同时记录每次 HTTP 请求的请求头/请求体、响应状态/响应体，
 * 以及每个规则字段（bookList、name、chapterList、content 等）的提取结果，
 * 供书源调试页逐步定位规则问题。请求头、请求体与 JSON 响应体里的 Cookie、密码、令牌等敏感字段会脱敏。
 * 深度为 explore / review / contentBatch 时另外探测发现、段评与批量正文三项可选能力，结果单独记录。
 */

/**
 * 调试深度：search / catalog / content 沿主链路逐级加深；
 * explore（发现）、review（段评）与 contentBatch（批量正文）是可选能力探测，
 * 只记录该步结果，不改变调试结论
 */
export type SourceDebugDepth =
  'search' | 'catalog' | 'content' | 'explore' | 'review' | 'contentBatch';

export type SourceDebugStage = 'search' | 'detail' | 'toc' | 'content';

/** 可选能力探测（发现 / 段评 / 批量正文）的单步结果：未配置、无数据或失败只记录在调试结果里，不写回书源错误 */
export interface SourceDebugProbe extends SourceProbeOutcome {
  key: SourceProbeKey;
}

export interface SourceDebugRequest {
  method: 'GET' | 'POST' | 'HEAD';
  url: string;
  /** 已脱敏的请求头 */
  headers: Record<string, string>;
  /** 已脱敏的请求体，无请求体时为 null */
  body: string | null;
}

export interface SourceDebugResponse {
  status: number;
  url: string;
  setCookie: string[];
  /** 响应体前若干字符，超出时 truncated 为 true */
  body: string;
  bodyLength: number;
  truncated: boolean;
}

export interface SourceDebugExchange {
  stage: SourceDebugStage;
  request: SourceDebugRequest;
  response: SourceDebugResponse | null;
  error: string | null;
  elapsedMs: number;
}

export interface SourceDebugStep {
  stage: SourceDebugStage;
  /** 对应书源配置里的字段，例如 ruleSearch.name、ruleToc.chapterList */
  field: string;
  rule: string;
  status: 'success' | 'empty' | 'error';
  /** 字段输出前缀；列表规则为 null，用 itemCount 表示命中条数 */
  output: string | null;
  itemCount: number | null;
  /** 列表条目从 0 开始的下标，非条目级字段为 null */
  itemIndex: number | null;
  error: string | null;
  /** 无错误但需要提示的附加说明，例如列表条目被上限截断 */
  note: string | null;
  elapsedMs: number;
}

export interface SourceDebugResult {
  sourceId: string;
  sourceName: string;
  keyword: string;
  depth: SourceDebugDepth;
  status: 'success' | 'empty' | 'failed';
  error: string | null;
  elapsedMs: number;
  /** 搜索阶段的请求地址，不随后续阶段改写 */
  searchRequestUrl: string;
  /** 最后执行阶段的请求地址，用于定位失败阶段 */
  requestUrl: string;
  total: number;
  books: SourceSearchBook[];
  chapterCount: number;
  contentLength: number;
  exchanges: SourceDebugExchange[];
  steps: SourceDebugStep[];
  /** 深度为 explore / review / contentBatch 时的可选能力探测结果，其余深度为空数组 */
  probes: SourceDebugProbe[];
}

export const SOURCE_DEBUG_RESPONSE_LIMIT = 4000;
const REQUEST_BODY_LIMIT = 2000;
const RULE_OUTPUT_LIMIT = 300;
const RULE_TEXT_LIMIT = 400;

function truncateText(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function previewRequestBody(body: string | null): string | null {
  if (!body) {
    return null;
  }

  return truncateText(maskSensitiveBody(body), REQUEST_BODY_LIMIT);
}

function previewResponseBody(text: string): { body: string; truncated: boolean } {
  if (!text) {
    return { body: '', truncated: false };
  }

  // 超过展示上限的响应不再整包 JSON.parse 脱敏，只保留长度摘要，避免调试页卡顿
  if (text.length > SOURCE_DEBUG_RESPONSE_LIMIT) {
    const trimmed = text.trimStart();

    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      return {
        body: `（JSON 响应共 ${text.length} 字符，内容过大已省略）`,
        truncated: true,
      };
    }

    return {
      body: `${maskSensitiveResponse(text.slice(0, SOURCE_DEBUG_RESPONSE_LIMIT))}…`,
      truncated: true,
    };
  }

  const masked = maskSensitiveResponse(text);

  return {
    body: truncateText(masked, SOURCE_DEBUG_RESPONSE_LIMIT),
    truncated: masked.length > SOURCE_DEBUG_RESPONSE_LIMIT,
  };
}

function buildExchange(
  stage: SourceDebugStage,
  request: {
    method: 'GET' | 'POST' | 'HEAD';
    url: string;
    headers: Record<string, string>;
    body: string | null;
  },
  response: {
    status: number;
    url: string;
    text: string;
    setCookie: string[];
  } | null,
  error: string | null,
  elapsedMs: number,
): SourceDebugExchange {
  const responsePreview = response ? previewResponseBody(response.text) : null;

  return {
    stage,
    request: {
      method: request.method,
      url: maskSensitiveUrl(request.url),
      headers: sanitizeRequestHeaders(request.headers),
      body: previewRequestBody(request.body),
    },
    response: response
      ? {
          status: response.status,
          url: maskSensitiveUrl(response.url),
          setCookie: response.setCookie.map((item) => maskCookieHeader({ cookie: item })),
          body: responsePreview?.body ?? '',
          bodyLength: response.text.length,
          truncated: responsePreview?.truncated ?? false,
        }
      : null,
    error,
    elapsedMs,
  };
}

function buildScriptExchange(
  stage: SourceDebugStage,
  exchange: SourceScriptHttpExchange,
): SourceDebugExchange {
  return buildExchange(
    stage,
    exchange.request,
    exchange.response,
    exchange.error,
    exchange.elapsedMs,
  );
}

async function captureExchange(
  stage: SourceDebugStage,
  url: string,
  options: SourceContentRequestOptions,
  exchanges: SourceDebugExchange[],
  rateLimit: { sourceUrl?: string; concurrentRate?: string },
  runtime: SourceRuntime,
): Promise<SourceContentResponse> {
  const startedAt = Date.now();
  const displayRequest = {
    method: options.method ?? 'GET',
    url,
    headers: options.headers ?? {},
    body: options.body ?? null,
  };

  try {
    const response = await requestRuntimeSourceContent(
      runtime,
      url,
      {
        ...options,
        sourceUrl: rateLimit.sourceUrl ?? options.sourceUrl,
        concurrentRate: rateLimit.concurrentRate ?? options.concurrentRate,
      },
      {
        onHttpExchange: (exchange) => {
          exchanges.push(buildScriptExchange(stage, exchange));
        },
      },
    );
    exchanges.push(
      buildExchange(
        stage,
        displayRequest,
        {
          status: response.status,
          url: response.url,
          text: response.text,
          setCookie: response.setCookie,
        },
        null,
        Date.now() - startedAt,
      ),
    );
    return response;
  } catch (error) {
    exchanges.push(
      buildExchange(stage, displayRequest, null, getErrorMessage(error), Date.now() - startedAt),
    );
    throw error;
  }
}

function createTraceCollector(
  stage: SourceDebugStage,
  steps: SourceDebugStep[],
): RuleTraceRecorder {
  return (event) => {
    const output =
      event.output === undefined || event.output === null
        ? null
        : truncateText(event.output, RULE_OUTPUT_LIMIT);

    steps.push({
      stage,
      field: event.field ?? '',
      rule: truncateText(event.rule, RULE_TEXT_LIMIT),
      status: event.status,
      output,
      itemCount: event.itemCount ?? null,
      itemIndex: event.itemIndex ?? null,
      error: event.error ?? null,
      note: event.note ?? null,
      elapsedMs: event.elapsedMs ?? 0,
    });
  };
}

/** 可选能力探测的摘要文案（调试日志与调试结果页共用），例如「发现 12 条」「段评未配置」 */
export function describeSourceProbeProgress(probe: SourceDebugProbe): string {
  const label = probe.key === 'explore' ? '发现' : probe.key === 'review' ? '段评' : '批量正文';

  if (probe.status === 'success') {
    const unit = probe.key === 'contentBatch' ? '章' : '条';

    return `${label} ${probe.count} ${unit}`;
  }

  if (probe.status === 'skipped') {
    return `${label}未配置`;
  }

  return probe.status === 'failed' ? `${label}探测失败` : `${label}无数据`;
}

/** 详情 / 目录链路抛错时把尚未执行的探测记为未完成，保证探测结果与步骤序列完整 */
function markDependentProbeSkipped(
  probes: SourceDebugProbe[],
  depth: SourceDebugDepth,
  reason: string,
): void {
  if (depth !== 'review' && depth !== 'contentBatch') {
    return;
  }

  if (!probes.some((probe) => probe.key === depth)) {
    const label = depth === 'review' ? '段评' : '批量正文';
    probes.push({
      key: depth,
      status: 'skipped',
      count: 0,
      elapsedMs: 0,
      message: `${reason}，未执行${label}探测`,
    });
  }
}

/** 纯 JS 单文件书源的调试链路：按 search → getBookInfo/getChapters → getContent 记录步骤与 HTTP 交换 */
async function debugJsSourceRuntime(
  runtime: SourceRuntime,
  keyword: string,
  depth: SourceDebugDepth,
): Promise<SourceDebugResult> {
  const source = runtime.source;
  const startedAt = Date.now();
  const exchanges: SourceDebugExchange[] = [];
  const steps: SourceDebugStep[] = [];
  const probes: SourceDebugProbe[] = [];
  // 段评与批量正文探测需要目录，所以 review / contentBatch 深度同样要抓详情与目录
  const includeCatalog =
    depth === 'catalog' || depth === 'content' || depth === 'review' || depth === 'contentBatch';
  let status: SourceDebugResult['status'] = 'success';
  let errorMessage: string | null = null;
  let total = 0;
  let books: SourceSearchBook[] = [];
  let chapterCount = 0;
  let contentLength = 0;
  let currentStage: SourceDebugStage = 'search';
  const searchRequestUrl = maskSensitiveUrl(source.url);
  let requestUrl = searchRequestUrl;
  let searchElapsedMs: number | null = null;

  const hooks = {
    onHttpExchange: (exchange: SourceScriptHttpExchange) => {
      exchanges.push(buildScriptExchange(currentStage, exchange));
    },
  };
  const recordStep = (
    field: string,
    rule: string,
    outcome: SourceDebugStep['status'],
    options: {
      output?: string | null;
      itemCount?: number | null;
      error?: string | null;
      elapsedMs?: number;
    } = {},
  ) => {
    steps.push({
      stage: currentStage,
      field,
      rule,
      status: outcome,
      output: options.output ?? null,
      itemCount: options.itemCount ?? null,
      itemIndex: null,
      error: options.error ?? null,
      note: null,
      elapsedMs: options.elapsedMs ?? 0,
    });
  };

  try {
    const metaStart = Date.now();
    await loadJsSourceMeta(runtime, hooks);
    recordStep('mainJs', 'mainJs 配置与函数校验', 'success', {
      output: 'JS 源配置与必备函数校验通过',
      elapsedMs: Date.now() - metaStart,
    });

    const searchStart = Date.now();
    books = await runJsSourceSearch(runtime, keyword, 1, hooks);
    total = books.length;
    recordStep('mainJs.search', 'search(key, page)', total > 0 ? 'success' : 'empty', {
      output:
        total > 0
          ? books
              .slice(0, 2)
              .map((book) => book.name)
              .join('\n')
          : null,
      itemCount: total,
      elapsedMs: Date.now() - searchStart,
    });

    // 响应时间只记录搜索阶段（含元数据校验），不含详情、目录与正文
    searchElapsedMs = Date.now() - startedAt;

    if (total === 0) {
      status = 'empty';
      errorMessage = 'JS 源搜索没有返回结果';
    }

    if (status === 'success' && includeCatalog) {
      const matchedBook = books.find(hasRuleBookUrl);

      if (!matchedBook) {
        status = 'empty';
        errorMessage = '搜索结果缺少可用的书籍地址';
      } else {
        currentStage = 'detail';
        const bookUrl = matchedBook.bookUrl?.trim() ?? '';
        requestUrl = maskSensitiveUrl(bookUrl);
        const baseBook = createLegadoBookContext({
          bookUrl,
          name: matchedBook.name,
          author: matchedBook.author,
          kind: matchedBook.kind,
          coverUrl: matchedBook.coverUrl,
          intro: matchedBook.intro,
          latestChapterTitle: matchedBook.latestChapter,
          updateTime: matchedBook.updateTime,
          wordCount: matchedBook.wordCount,
          type: matchedBook.type,
        });
        const detailStart = Date.now();
        const info = await runJsSourceBookInfo(runtime, baseBook, { canReName: true, hooks });

        recordStep('mainJs.getBookInfo', 'getBookInfo(book)', 'success', {
          output: info.detail.name,
          elapsedMs: Date.now() - detailStart,
        });

        if (info.bookKind === 'file') {
          if (info.detail.downloadUrls.length === 0) {
            status = 'failed';
            errorMessage = '下载链接为空';
          } else {
            recordStep('mainJs.getBookInfo', 'downloadUrls', 'success', {
              itemCount: info.detail.downloadUrls.length,
            });
          }
        } else {
          currentStage = 'toc';
          const tocStart = Date.now();
          const chapters = await runJsSourceChapters(runtime, info.book, hooks);

          chapterCount = chapters.filter((chapter) => !chapter.isVolume).length;
          recordStep(
            'mainJs.getChapters',
            'getChapters(book)',
            chapterCount > 0 ? 'success' : 'empty',
            {
              output:
                chapterCount > 0
                  ? chapters
                      .slice(0, 2)
                      .map((chapter) => chapter.name)
                      .join('\n')
                  : null,
              itemCount: chapterCount,
              elapsedMs: Date.now() - tocStart,
            },
          );

          if (chapterCount === 0) {
            status = 'empty';
            errorMessage = 'JS 源目录为空';
          }

          if (depth === 'review') {
            // 段评探测取目录首章：目录为空记为未执行，规则未配置或失败不改变调试结论
            const reviewChapter = chapters.find(
              (chapter) => !chapter.isVolume && Boolean(chapter.url.trim()),
            );

            if (!reviewChapter) {
              probes.push({
                key: 'review',
                status: 'skipped',
                count: 0,
                elapsedMs: 0,
                message: '目录中没有可用的章节地址，未执行段评探测',
              });
            } else {
              probes.push({
                key: 'review',
                ...(await probeSourceReview(source.id, {
                  book: {
                    title: info.detail.name,
                    author: info.detail.author,
                    url: bookUrl,
                  },
                  chapter: {
                    title: reviewChapter.name,
                    url: reviewChapter.url,
                    index: reviewChapter.index ?? 0,
                  },
                })),
              });
            }
          }

          if (depth === 'contentBatch') {
            // 批量正文探测取目录前两章：目录不足两章记为未执行，规则未配置或失败不改变调试结论
            const batchChapters = chapters.filter(
              (chapter) => !chapter.isVolume && Boolean(chapter.url.trim()),
            );

            if (batchChapters.length < 2) {
              probes.push({
                key: 'contentBatch',
                status: 'skipped',
                count: 0,
                elapsedMs: 0,
                message: '目录中不足两章可用章节，未执行批量正文探测',
              });
            } else {
              probes.push({
                key: 'contentBatch',
                ...(await probeSourceContentBatch(source.id, {
                  book: info.book,
                  bookUrl,
                  chapters: batchChapters,
                })),
              });
            }
          }

          if (status === 'success' && depth === 'content') {
            const readable = chapters.filter(
              (chapter) => !chapter.isVolume && Boolean(chapter.url.trim()),
            );
            const firstChapter = readable[0];

            if (!firstChapter) {
              status = 'empty';
              errorMessage = '目录中没有可用的章节地址';
            } else {
              currentStage = 'content';
              requestUrl = maskSensitiveUrl(firstChapter.url);
              const nextChapter = readable[1] ?? readable[0];
              const chapterContext = createLegadoChapterContext({
                url: firstChapter.url,
                resourceUrl: firstChapter.resourceUrl,
                start: firstChapter.start,
                end: firstChapter.end,
                title: firstChapter.name,
                baseUrl: bookUrl,
                bookUrl,
                index: firstChapter.index ?? 0,
                tag: firstChapter.updateTime ?? firstChapter.tag ?? null,
              });
              const contentStart = Date.now();
              const parsed = await runJsSourceContent(
                runtime,
                {
                  book: info.book,
                  chapter: chapterContext,
                  nextChapterUrl: nextChapter?.url ?? '',
                  baseUrl: firstChapter.url,
                },
                hooks,
              );

              contentLength = parsed.content.length;
              recordStep(
                'mainJs.getContent',
                'getContent(chapter, book, nextChapterUrl)',
                contentLength > 0 ? 'success' : 'empty',
                {
                  output: contentLength > 0 ? parsed.content.slice(0, RULE_OUTPUT_LIMIT) : null,
                  itemCount: contentLength,
                  elapsedMs: Date.now() - contentStart,
                },
              );

              if (contentLength === 0) {
                status = 'empty';
                errorMessage = 'JS 源正文为空';
              }
            }
          }
        }
      }
    }
  } catch (error) {
    status = 'failed';
    errorMessage = getErrorMessage(error);
    recordStep('mainJs', 'JS 源执行', 'error', { error: errorMessage });
    markDependentProbeSkipped(probes, depth, '前置链路未通过');
  }

  if (depth === 'explore') {
    // 发现探测不依赖搜索结果：搜索抛错也照常探测，未配置或失败只记录在探测结果里，不改变调试结论
    probes.push({ key: 'explore', ...(await probeSourceExplore(source.id)) });
  }

  // 搜索未通过、缺少书籍地址或文件书源等提前结束路径同样补齐依赖目录的探测跳过记录
  markDependentProbeSkipped(probes, depth, '前置链路未通过');

  try {
    // 搜索阶段解析到结果即记录搜索耗时，不受后续详情/目录/正文阶段结果影响
    if (searchElapsedMs !== null && total > 0) {
      await recordSourceRespondTime(source.id, searchElapsedMs).catch(() => undefined);
    }

    if (status === 'success') {
      await recordSourceError(source.id, null);
      await removeSourceErrorComment(source.id).catch(() => undefined);
    } else if (status === 'failed') {
      const message = errorMessage ?? '调试未通过';
      await recordSourceError(source.id, message);
      await addSourceErrorComment(source.id, message).catch(() => undefined);
    }
  } catch {
    // 记录书源最近错误失败不影响调试结果
  }

  const progress = [
    `搜索 ${total} 条`,
    includeCatalog ? `目录 ${chapterCount} 章` : null,
    depth === 'content' ? `正文 ${contentLength} 字` : null,
    ...probes.map(describeSourceProbeProgress),
  ]
    .filter((item): item is string => Boolean(item))
    .join('，');

  await appendSourceDebugLog({
    sourceId: source.id,
    level: status === 'failed' ? 'error' : status === 'empty' ? 'warn' : 'info',
    message:
      status === 'failed'
        ? `调试「${keyword}」失败：${errorMessage ?? '未知错误'}`
        : `调试「${keyword}」${status === 'empty' ? '未得到完整结果' : '完成'}：${progress}`,
    detail:
      requestUrl && requestUrl !== searchRequestUrl
        ? `${searchRequestUrl}\n最终请求：${requestUrl}`
        : searchRequestUrl || null,
  }).catch(() => undefined);

  return {
    sourceId: source.id,
    sourceName: source.name,
    keyword,
    depth,
    status,
    error: errorMessage,
    elapsedMs: Date.now() - startedAt,
    searchRequestUrl,
    requestUrl,
    total,
    books,
    chapterCount,
    contentLength,
    exchanges,
    steps,
    probes,
  };
}

export async function debugSource(
  sourceId: string,
  keyword: string,
  options: { depth?: SourceDebugDepth } = {},
): Promise<SourceDebugResult> {
  let trimmed = keyword.trim();

  const depth = options.depth ?? 'search';
  const startedAt = Date.now();
  const exchanges: SourceDebugExchange[] = [];
  const steps: SourceDebugStep[] = [];
  const probes: SourceDebugProbe[] = [];
  // 段评与批量正文探测需要目录，所以 review / contentBatch 深度同样要抓详情与目录
  const includeCatalog =
    depth === 'catalog' || depth === 'content' || depth === 'review' || depth === 'contentBatch';
  let sourceName = '';
  let searchRequestUrl = '';
  let requestUrl = '';
  let total = 0;
  let books: SourceSearchBook[] = [];
  let chapterCount = 0;
  let contentLength = 0;
  let searchElapsedMs: number | null = null;
  let status: SourceDebugResult['status'] = 'success';
  let errorMessage: string | null = null;
  let runtime: SourceRuntime | null = null;

  try {
    const { source } = await loadBookSource(sourceId);
    sourceName = source.name;
    runtime = await createSourceRuntime(source);

    // 纯 JS 单文件书源：按 mainJs 顶层函数走独立调试链路
    if (isJsSource(runtime.config)) {
      const jsKeyword = trimmed || resolveCheckKeyWord(runtime.config.ruleSearch.checkKeyWord);
      return await debugJsSourceRuntime(runtime, jsKeyword, depth);
    }

    const activeRuntime = runtime;
    const searchConfig = readLegadoSearchConfig(source.rawConfig);
    const fullConfig = runtime.config;
    const rateLimit = { sourceUrl: source.url, concurrentRate: fullConfig.concurrentRate };
    if (!trimmed) {
      // 未填写调试关键词时回退到书源的测试关键词，缺省为「我的」
      trimmed = resolveCheckKeyWord(searchConfig.checkKeyWord);
    }
    let currentStage: SourceDebugStage = 'search';
    const runner = createRuleRunner(runtime, {
      onHttpExchange: (exchange) => {
        exchanges.push(buildScriptExchange(currentStage, exchange));
      },
    });
    const resolveHeaders = (url: string, values: LegadoScriptValues = {}) =>
      resolveSourceHeaders(fullConfig.headerText, fullConfig.header, runner, {
        ...values,
        baseUrl: url,
      });

    try {
      currentStage = 'search';
      const request = await buildSearchRequest(source.url, searchConfig, trimmed, runner);
      searchRequestUrl = maskSensitiveUrl(request.url);
      requestUrl = searchRequestUrl;
      const response = await captureExchange(
        'search',
        request.url,
        {
          method: request.method,
          headers: request.headers,
          body: request.body,
          charset: request.charset ?? undefined,
          encodeCharset: request.encodeCharset,
          webView: request.webView,
          webViewDelayMs: request.webViewDelayMs,
          webViewJs: request.webViewJs,
          retry: request.retry,
          responseType: request.responseType,
          bodyJs: request.bodyJs,
          timeoutMs: request.timeoutMs,
          followRedirects: request.followRedirects,
          runScript: runner,
          scriptValues: { key: trimmed, page: 1, baseUrl: source.url },
          urlTemplateEvaluated: true,
        },
        exchanges,
        rateLimit,
        runtime,
      );
      books = await parseSearchResults(
        response.text,
        searchConfig,
        response.url,
        runner,
        createTraceCollector('search', steps),
        request.url,
      );
      total = books.length;
      // 响应时间只记录搜索阶段（含书源加载与运行时初始化），与测源口径一致
      searchElapsedMs = Date.now() - startedAt;

      if (total === 0) {
        status = 'empty';
        errorMessage = '请求成功但没有解析到结果';
      }
    } catch (error) {
      status = 'failed';
      errorMessage = getErrorMessage(error);
    }

    if (depth === 'explore') {
      // 发现探测不依赖搜索结果：未配置或失败只记录在探测结果里，不改变调试结论
      probes.push({ key: 'explore', ...(await probeSourceExplore(sourceId)) });
    }

    if (status === 'success' && includeCatalog) {
      const matchedBook = books.find(hasRuleBookUrl);
      const bookUrl = matchedBook?.bookUrl?.trim() ?? null;

      if (!bookUrl) {
        status = 'empty';
        errorMessage = '搜索结果缺少可用的书籍地址';
      } else {
        try {
          const initialBookContext = createLegadoBookContext({
            bookUrl,
            name: matchedBook?.name,
            author: matchedBook?.author,
            kind: matchedBook?.kind,
            coverUrl: matchedBook?.coverUrl,
            intro: matchedBook?.intro,
            latestChapterTitle: matchedBook?.latestChapter,
            updateTime: matchedBook?.updateTime,
            wordCount: matchedBook?.wordCount,
          });
          const loadDetail = async (targetUrl: string) => {
            currentStage = 'detail';
            requestUrl = maskSensitiveUrl(targetUrl);
            const detailBook = createLegadoBookContext({ bookUrl: targetUrl }, initialBookContext);
            const detailResponse = await captureExchange(
              'detail',
              targetUrl,
              {
                headers: await resolveHeaders(targetUrl, { book: detailBook }),
                charset: fullConfig.charset ?? undefined,
                runScript: runner,
                scriptValues: { book: detailBook, baseUrl: targetUrl },
              },
              exchanges,
              rateLimit,
              activeRuntime,
            );
            const detail = await parseBookDetail(
              detailResponse.text,
              fullConfig,
              detailResponse.url,
              {
                runner,
                values: { book: detailBook },
                trace: createTraceCollector('detail', steps),
              },
            );
            const context = createLegadoBookContext(
              {
                bookUrl: targetUrl,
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
              },
              detailBook,
            );
            const resolvedTocUrl = detail.tocUrl
              ? resolveRuleUrl(detailResponse.url, detail.tocUrl)
              : detailResponse.url;

            return { detailResponse, context, tocUrl: resolvedTocUrl };
          };

          let currentBookUrl = bookUrl;
          let detailPage = await loadDetail(currentBookUrl);
          let bookContext = detailPage.context;
          let tocUrl = detailPage.tocUrl;
          let detailResponse = detailPage.detailResponse;
          const preUpdateJs = (fullConfig.ruleToc.preUpdateJs ?? '').trim();
          /** preUpdateJs 的输入与返回值：目录页内容与地址都没变时交给 parseCatalog 复用 */
          let preUpdateRun: { baseUrl: string; input: string; output: string } | null = null;

          if (preUpdateJs) {
            const requested: { action: LegadoJsAction | null } = { action: null };
            const preUpdateCode = parseScriptRule(preUpdateJs)?.code ?? preUpdateJs;
            const preUpdateInput = detailResponse.text;

            try {
              const result = await runSourceScript(runtime, preUpdateCode, {
                values: {
                  book: bookContext,
                  baseUrl: tocUrl,
                  preUpdateJs: true,
                  fromBookInfo: true,
                  src: preUpdateInput,
                  result: preUpdateInput,
                },
                persist: false,
                onSourceAction: (action) => {
                  if (
                    !requested.action &&
                    (action.type === 'refreshTocUrl' || action.type === 'reGetBook')
                  ) {
                    requested.action = action;
                  }
                },
              });

              preUpdateRun = {
                baseUrl: tocUrl,
                input: preUpdateInput,
                output: scriptValueToText(result.value),
              };

              if (!requested.action) {
                const found = result.actions.find(
                  (action) => action.type === 'refreshTocUrl' || action.type === 'reGetBook',
                );

                if (found) {
                  requested.action = found;
                }
              }
            } catch {
              // preUpdateJs 失败不阻断目录解析
            }

            if (requested.action?.type === 'reGetBook') {
              const nextBookUrl = await searchBookUrlForRefresh(
                runtime,
                runner,
                typeof bookContext.name === 'string' ? bookContext.name : '',
                typeof bookContext.author === 'string' ? bookContext.author : '',
              );

              if (nextBookUrl) {
                currentBookUrl = nextBookUrl;
              }
            }

            if (requested.action) {
              detailPage = await loadDetail(currentBookUrl);
              bookContext = detailPage.context;
              tocUrl = detailPage.tocUrl;
              detailResponse = detailPage.detailResponse;
            }
          }

          requestUrl = maskSensitiveUrl(tocUrl);
          currentStage = 'toc';
          let tocHtml = detailResponse.text;
          let tocPageUrl = detailResponse.url;

          if (tocUrl !== detailResponse.url) {
            const tocResponse = await captureExchange(
              'toc',
              tocUrl,
              {
                headers: await resolveHeaders(tocUrl, { book: bookContext }),
                charset: fullConfig.charset ?? undefined,
                runScript: runner,
                scriptValues: { book: bookContext, baseUrl: tocUrl },
              },
              exchanges,
              rateLimit,
              runtime,
            );
            tocHtml = tocResponse.text;
            tocPageUrl = tocResponse.url;
          }

          const preUpdateJsResult =
            preUpdateRun !== null &&
            preUpdateRun.baseUrl === tocUrl &&
            preUpdateRun.input === tocHtml
              ? { body: preUpdateRun.output }
              : null;
          const chapters = await parseCatalog(
            tocHtml,
            fullConfig,
            tocUrl,
            {
              runner,
              values: { book: bookContext },
              trace: createTraceCollector('toc', steps),
            },
            {
              firstPageUrl: tocPageUrl,
              fromBookInfo: true,
              ...(preUpdateJsResult ? { preUpdateJsResult } : {}),
              fetchPage: async (url) => {
                const pageResponse = await captureExchange(
                  'toc',
                  url,
                  {
                    headers: await resolveHeaders(url, { book: bookContext }),
                    charset: fullConfig.charset ?? undefined,
                    runScript: runner,
                    scriptValues: { book: bookContext, baseUrl: url },
                  },
                  exchanges,
                  rateLimit,
                  activeRuntime,
                );

                return { text: pageResponse.text, url: pageResponse.url };
              },
            },
          );
          chapterCount = chapters.filter((chapter) => !chapter.isVolume).length;

          if (chapterCount === 0) {
            status = 'empty';
            errorMessage = '详情解析成功但目录为空';
          }

          if (depth === 'review') {
            // 段评探测取目录首章：目录为空记为未执行，规则未配置或失败不改变调试结论
            const reviewChapter = chapters.find(
              (chapter) => !chapter.isVolume && Boolean(chapter.url.trim()),
            );

            if (!reviewChapter) {
              probes.push({
                key: 'review',
                status: 'skipped',
                count: 0,
                elapsedMs: 0,
                message: '目录中没有可用的章节地址，未执行段评探测',
              });
            } else {
              const title = bookContext.name;

              probes.push({
                key: 'review',
                ...(await probeSourceReview(sourceId, {
                  book: {
                    title:
                      typeof title === 'string' && title.trim()
                        ? title
                        : (matchedBook?.name ?? null),
                    author: typeof bookContext.author === 'string' ? bookContext.author : null,
                    url: bookUrl,
                  },
                  chapter: {
                    title: reviewChapter.name,
                    url: reviewChapter.url,
                    index: reviewChapter.index ?? 0,
                  },
                })),
              });
            }
          }

          if (depth === 'contentBatch') {
            // 批量正文探测取目录前两章：目录不足两章记为未执行，规则未配置或失败不改变调试结论
            const batchChapters = chapters.filter(
              (chapter) => !chapter.isVolume && Boolean(chapter.url.trim()),
            );

            if (batchChapters.length < 2) {
              probes.push({
                key: 'contentBatch',
                status: 'skipped',
                count: 0,
                elapsedMs: 0,
                message: '目录中不足两章可用章节，未执行批量正文探测',
              });
            } else {
              probes.push({
                key: 'contentBatch',
                ...(await probeSourceContentBatch(sourceId, {
                  book: bookContext,
                  bookUrl,
                  chapters: batchChapters,
                })),
              });
            }
          }

          if (status === 'success' && depth === 'content') {
            const readableChapters = chapters.filter(
              (chapter) => !chapter.isVolume && Boolean(chapter.url.trim()),
            );
            const firstChapter = readableChapters[0];

            if (!firstChapter) {
              status = 'empty';
              errorMessage = '目录中没有可用的章节地址';
            } else {
              currentStage = 'content';
              requestUrl = maskSensitiveUrl(firstChapter.url);
              const nextChapter = readableChapters[1] ?? readableChapters[0];
              const contentValues = {
                book: bookContext,
                chapter: createLegadoChapterContext({
                  url: firstChapter.url,
                  resourceUrl: firstChapter.resourceUrl,
                  start: firstChapter.start,
                  end: firstChapter.end,
                  title: firstChapter.name,
                  baseUrl: bookUrl,
                  bookUrl,
                  index: 0,
                  tag: firstChapter.updateTime,
                }),
                nextChapterUrl: nextChapter?.url ?? '',
              };
              const contentResponse = await captureExchange(
                'content',
                firstChapter.url,
                {
                  headers: await resolveHeaders(firstChapter.url, contentValues),
                  charset: fullConfig.charset ?? undefined,
                  runScript: runner,
                  scriptValues: { ...contentValues, baseUrl: firstChapter.url },
                  ...getContentWebViewOptions(fullConfig),
                },
                exchanges,
                rateLimit,
                runtime,
              );
              const content = await parseContent(
                contentResponse.text,
                fullConfig,
                contentResponse.url,
                {
                  runner,
                  values: contentValues,
                  trace: createTraceCollector('content', steps),
                },
                {
                  firstPageUrl: contentResponse.url,
                  decodeImages: false,
                  requestContent: (targetUrl, requestOptions) =>
                    captureExchange(
                      'content',
                      targetUrl,
                      requestOptions ?? {},
                      exchanges,
                      rateLimit,
                      activeRuntime,
                    ),
                  fetchPage: async (url) => {
                    const pageResponse = await captureExchange(
                      'content',
                      url,
                      {
                        headers: await resolveHeaders(url, contentValues),
                        charset: fullConfig.charset ?? undefined,
                        runScript: runner,
                        scriptValues: { ...contentValues, baseUrl: url },
                        ...getContentWebViewOptions(fullConfig, false),
                      },
                      exchanges,
                      rateLimit,
                      activeRuntime,
                    );

                    return { text: pageResponse.text, url: pageResponse.url };
                  },
                },
              );
              contentLength = content.length;
              requestUrl = maskSensitiveUrl(contentResponse.url);
            }
          }
        } catch (error) {
          status = 'failed';
          errorMessage = getErrorMessage(error);
          markDependentProbeSkipped(probes, depth, '前置详情或目录未通过');
        }
      }
    }
  } catch (error) {
    status = 'failed';
    errorMessage = getErrorMessage(error);
    markDependentProbeSkipped(probes, depth, '前置链路未通过');
  } finally {
    if (runtime) {
      await flushSourceRuntime(runtime).catch(() => undefined);
    }
  }

  // 搜索未通过、缺少书籍地址等提前结束路径同样补齐依赖目录的探测跳过记录
  markDependentProbeSkipped(probes, depth, '前置链路未通过');

  try {
    // 搜索阶段解析到结果即记录搜索耗时，不受后续详情/目录/正文阶段结果影响
    if (searchElapsedMs !== null && total > 0) {
      await recordSourceRespondTime(sourceId, searchElapsedMs).catch(() => undefined);
    }

    if (status === 'success') {
      await recordSourceError(sourceId, null).catch(() => undefined);
      await removeSourceErrorComment(sourceId).catch(() => undefined);
    } else if (status === 'failed') {
      const message = errorMessage ?? '调试未通过';
      await recordSourceError(sourceId, message).catch(() => undefined);
      await addSourceErrorComment(sourceId, message).catch(() => undefined);
    }
  } catch {
    // 记录书源最近错误失败不影响调试结果
  }

  const progress = [
    `搜索 ${total} 条`,
    includeCatalog ? `目录 ${chapterCount} 章` : null,
    depth === 'content' ? `正文 ${contentLength} 字` : null,
    ...probes.map(describeSourceProbeProgress),
  ]
    .filter((item): item is string => Boolean(item))
    .join('，');
  const failedStep = steps.find((step) => step.status === 'error');

  await appendSourceDebugLog({
    sourceId,
    level: status === 'failed' ? 'error' : status === 'empty' ? 'warn' : 'info',
    message:
      status === 'failed'
        ? `调试「${trimmed}」失败：${errorMessage ?? '未知错误'}`
        : `调试「${trimmed}」${status === 'empty' ? '未得到完整结果' : '完成'}：${progress}`,
    detail:
      [
        searchRequestUrl || requestUrl || null,
        requestUrl && searchRequestUrl && requestUrl !== searchRequestUrl
          ? `最终请求：${requestUrl}`
          : null,
        failedStep ? `规则 ${failedStep.field} 失败：${failedStep.error ?? '未知错误'}` : null,
      ]
        .filter((item): item is string => Boolean(item))
        .join('\n') || null,
  }).catch(() => undefined);

  return {
    sourceId,
    sourceName,
    keyword: trimmed,
    depth,
    status,
    error: errorMessage,
    elapsedMs: Date.now() - startedAt,
    searchRequestUrl,
    requestUrl,
    total,
    books,
    chapterCount,
    contentLength,
    exchanges,
    steps,
    probes,
  };
}
