import { loadBookSource } from '@/services/bookSources';
import { captureChapterTheme, type ChapterTheme } from '@/engine/legado-js/readBookConfig';
import { appendSourceDebugLog } from '@/services/sourceDebugLogs';
import {
  isSameSessionState,
  loadSourceSession,
  mergeRuntimeSessionChanges,
  persistRuntimeSession,
  type SourceSessionKey,
} from '@/services/sourceSession';
import { AppError, getErrorMessage, isScriptAbortError, toAppError } from '@/utils/errors';

import {
  fetchHttpSender,
  maskCookieHeader,
  maskSensitiveBody,
  maskSensitiveResponse,
  maskSensitiveUrl,
  prepareSourceContentRequest,
  requestSourceContent,
  sanitizeRequestHeaders,
  sendSourceContentRequest,
  type PreparedSourceContentRequest,
  type SourceContentRequestOptions,
  type SourceContentResponse,
} from '@/engine/legado-js/transport';
import type {
  LegadoBrowserHandler,
  LegadoBrowserPageOptions,
  LegadoHttpSender,
  LegadoJsAction,
  LegadoLoginRequest,
  LegadoScriptOptions,
  LegadoScriptValues,
  LegadoSessionState,
} from '@/engine/legado-js/types';
import { isLegadoStrResponse } from '@/engine/legado-js/javaBridge';
import {
  readOptionCharset,
  readOptionHeaders,
  readOptionJs,
  splitUrlOptions,
} from '@/engine/legado-js/urlOptions';
import {
  applyResponseCookies,
  clearRuleDataVariables,
  cloneSessionState,
  createJsonPathScriptRunner,
  createResponseObject,
  createRuleVariableView,
  jarCookieFor,
  readLoginHeaderMap,
  readResponseMetadata,
  readScriptGInt,
  runLegadoScript,
} from '@/engine/legado-js/interpreter';
import { parseConcurrentRate, runSourceRequest } from '@/engine/network/sourceRateLimit';
import { isLoginHeaderSite } from '@/engine/network/url';
import {
  buildWebJsRuleScript,
  scriptValueToText,
  type RuleScriptRunner,
  type RuleWebJsRequest,
} from '@/engine/rule/script';
import {
  isThemeAware,
  readLegadoSourceConfig,
  resolveSourceLoginScript,
  sourceHeaderProxy,
  type LegadoSourceConfig,
} from '@/engine/source/legadoConfig';
import {
  isScriptHeader,
  resolveSourceHeaders,
  withSessionCookies,
} from '@/engine/source/legadoHeader';
import type { BookSource } from '@/domain';
import { hasUrlTemplate, renderUrlTemplate } from '@/engine/source/urlTemplate';
import { logger } from '@/utils/logger';

import {
  openSourceBrowserAwait,
  openSourceBrowserPage,
  requestSourceVerification,
} from './sourceBrowser';

/**
 * 书源脚本执行服务。
 *
 * 规则解析层只关心「把这段脚本跑出结果」，
 * 书源配置、会话状态与持久化都在这里完成。
 */

export interface SourceRuntime {
  chapterTheme?: ChapterTheme;
  temporaryVariable?: string;
  sessionKey?: SourceSessionKey;
  source: BookSource;
  config: LegadoSourceConfig;
  state: LegadoSessionState;
  /** 创建运行时的会话基线，结束时只把相对基线真正改动的条目合并回数据库 */
  initialSession: LegadoSessionState;
}

/** 仅在进入正文阶段时调用。后续分页和重放都通过同一运行时读取快照。 */
export function bindChapterTheme(
  runtime: SourceRuntime,
  theme?: ChapterTheme,
): ChapterTheme | undefined {
  runtime.chapterTheme = isThemeAware(runtime.config)
    ? (theme ?? captureChapterTheme())
    : undefined;
  return runtime.chapterTheme;
}

export async function loadSourceRuntime(sourceId: string): Promise<SourceRuntime> {
  const { source } = await loadBookSource(sourceId);

  return createSourceRuntime(source);
}

/** 用已有的书源对象组装运行时，避免重复查询数据库 */
export async function createSourceRuntime(source: BookSource): Promise<SourceRuntime> {
  const config = readLegadoSourceConfig(source.rawConfig);
  // 书源级限速统一按 BookSource.url 共享，避免原始配置与数据库地址的空白差异拆成两个限速桶
  if (source.url) {
    config.sourceUrl = source.url;
  }
  const state = await loadSourceSession(source.id);

  return { source, config, state, initialSession: cloneSessionState(state) };
}

/** 脚本内部一次 HTTP 请求/响应的原始调试记录，由调试页出口统一脱敏展示 */
export interface SourceScriptHttpExchange {
  request: {
    method: 'GET' | 'POST' | 'HEAD';
    url: string;
    headers: Record<string, string>;
    body: string | null;
  };
  response: {
    status: number;
    url: string;
    text: string;
    setCookie: string[];
  } | null;
  error: string | null;
  elapsedMs: number;
}

export interface RuleRunnerHooks {
  onHttpExchange?: (exchange: SourceScriptHttpExchange) => void;
  /** 外部取消信号，用于批量测源停止时中止脚本执行与脚本内部请求 */
  signal?: AbortSignal;
  /** 打开书源网页并取回最终 HTML，未传时使用全局网页弹层 */
  openBrowser?: LegadoBrowserHandler;
  /** 打开书源网页浏览 */
  onOpenUrl?: (
    url: string,
    title?: string,
    html?: string,
    options?: LegadoBrowserPageOptions,
  ) => void;
  /** 图片验证码输入，未传时使用全局验证码弹窗 */
  requestVerificationCode?: (imageUrl: string) => Promise<string>;
  /** 规则执行时附带本次输入，供目录区分章节原值与脚本修改的快照。 */
  onSourceAction?: (action: LegadoJsAction, values?: LegadoScriptValues) => void;
  /** 批量正文规则里 java.cacheContent(chapter, content) 的回传 */
  onCacheContent?: LegadoScriptOptions['onCacheContent'];
  /** 单次脚本执行超时（毫秒），未传时走解释器默认值 */
  timeoutMs?: number;
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new AppError('CANCELLED', '已停止测试');
  }
}

interface RuntimeRuleRunner extends RuleScriptRunner {
  /** 登录检查重算地址时，沿用原调用方的脚本钩子，读写当前重放轮的会话。 */
  withRuntime?: (runtime: SourceRuntime, signal?: AbortSignal) => RuleScriptRunner;
}

/** 把运行时包装成规则层可直接调用的脚本执行器 */
export function createRuleRunner(
  runtime: SourceRuntime,
  hooks?: RuleRunnerHooks,
): RuleScriptRunner {
  const pendingErrors: string[] = [];
  let lastGInt: number | undefined;

  const recordFailure = async (error: unknown, code: string): Promise<string> => {
    const message = getErrorMessage(error);
    pendingErrors.push(message);
    await appendSourceDebugLog({
      sourceId: runtime.source.id,
      level: 'error',
      message: `字段脚本执行失败：${message}`,
      detail: code.trim().slice(0, 800),
    }).catch(() => undefined);

    return '';
  };

  const runner: RuntimeRuleRunner = async (code, values) => {
    throwIfCancelled(hooks?.signal);

    // 一次搜索会连续执行多条规则，过程中只更新内存状态，由调用方在流程结束时统一写回。
    try {
      const result = await runSourceScript(runtime, code, {
        // 规则脚本里的 java.put / java.get 参与 ruleData 层（缺口 65）
        values: { ...values, ruleContext: true },
        persist: false,
        onHttpExchange: hooks?.onHttpExchange,
        signal: hooks?.signal,
        timeoutMs: hooks?.timeoutMs,
        openBrowser: hooks?.openBrowser,
        onOpenUrl: hooks?.onOpenUrl,
        requestVerificationCode: hooks?.requestVerificationCode,
        onSourceAction: hooks?.onSourceAction,
        onCacheContent: hooks?.onCacheContent,
      });

      throwIfCancelled(hooks?.signal);

      lastGInt = result.gInt;
      return result.value;
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }

      if (hooks?.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      // 失败也要续接本次执行留下的 gInt：formatJs 常先累加 gInt 再处理标题，
      // 抛错前写下的值必须传给下一章，否则后续章节编号会从旧值继续累加而整体偏移。
      // 读不到时保持原值，等价于「本次执行没有改动 gInt」。
      const failedGInt = readScriptGInt(error);

      if (typeof failedGInt === 'number' && Number.isFinite(failedGInt)) {
        lastGInt = failedGInt;
      }

      // 单个字段的脚本异常不能中断整本书的解析。书源里常见对空字段直接调用
      // split / 下标访问的写法，Legado 对字段规则同样容错，否则详情与目录会整体打不开。
      return recordFailure(error, code);
    }
  };

  runner.withRuntime = (local, signal) =>
    createRuleRunner(local, { ...hooks, signal: signal ?? hooks?.signal });
  // 规则按顺序串行求值，这里按调用边界缓存错误，由调试轨迹在 traced* 中消费。
  runner.takeErrors = () => pendingErrors.splice(0, pendingErrors.length);
  runner.jsonPathRunner = createJsonPathScriptRunner(hooks);
  // 规则级 @put/@get 与脚本 java.put/get 共用 chapter → book → ruleData → source 层级（缺口 65）：
  // 传入本次规则上下文 values，视图据此读写章节变量表与书籍分桶；写入仍经会话变量上限与淘汰记录保护
  runner.ruleVariables = (values) =>
    createRuleVariableView(
      runtime.state,
      { onWarning: (message) => logger.warn('[legado-session]', message) },
      { chapter: values?.chapter, book: values?.book },
    );
  runner.lastGInt = () => lastGInt;
  runner.webJs = async (request) => {
    throwIfCancelled(hooks?.signal);

    try {
      const result = await runSourceWebJs(runtime, request, hooks);
      throwIfCancelled(hooks?.signal);
      return result;
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }

      if (hooks?.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      // 与普通字段脚本一致：@webjs 失败按空值处理，由调试轨迹标注错误原因
      return recordFailure(error, request.code);
    }
  };

  return runner;
}

/** 把运行时状态按基线差异合并回数据库，供规则流程结束后调用 */
export async function flushSourceRuntime(runtime: SourceRuntime): Promise<void> {
  // 规则求值临时变量只在本次流程内有效，落盘前清理，避免占用 locals 配额并残留到下次抓取
  clearRuleDataVariables(runtime.state);

  // 会话相对基线没有改动时跳过写库，避免无故开启独占事务读写整条会话
  if (isSameSessionState(runtime.initialSession, runtime.state)) {
    return;
  }

  await saveRuntimeSession(runtime);
}

async function saveRuntimeSession(runtime: SourceRuntime): Promise<void> {
  const next = await persistRuntimeSession(
    runtime.sessionKey ?? runtime.source.id,
    runtime.initialSession,
    runtime.state,
  );

  runtime.initialSession = cloneSessionState(next);
  runtime.state = next;
}

/** 最近一次登录响应里的 key，用于核对 Cookie 是否被书源脚本截断 */
let lastLoginKey = '';

function readCookieValue(headers: Record<string, string>, name: string): string {
  const header = Object.keys(headers).find((key) => key.toLowerCase() === 'cookie');

  if (!header) {
    return '';
  }

  const found = headers[header]
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));

  return found ? found.slice(name.length + 1) : '';
}

/** 登录响应里带 key，记录长度才能判断脚本取 token 时是否截断 */
function readLoginKey(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const key = (parsed as Record<string, unknown>).key;

      return typeof key === 'string' ? key : '';
    }
  } catch {
    // 非 JSON 响应忽略
  }

  return '';
}

function truncateLogText(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

const RESPONSE_LOG_LIMIT = 1200;
/** 超过该长度的 JSON 响应不再整体解析脱敏，只记录长度摘要，避免阅读热路径卡顿 */
const RESPONSE_LOG_MASK_MAX_LENGTH = 4000;

function formatResponseForLog(text: string): string {
  if (!text) {
    return '（空）';
  }

  if (text.length > RESPONSE_LOG_MASK_MAX_LENGTH) {
    const trimmed = text.trimStart();

    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      return `（JSON 响应共 ${text.length} 字符，内容过大已省略）`;
    }

    return truncateLogText(
      maskSensitiveResponse(text.slice(0, RESPONSE_LOG_MASK_MAX_LENGTH)),
      RESPONSE_LOG_LIMIT,
    );
  }

  return truncateLogText(maskSensitiveResponse(text), RESPONSE_LOG_LIMIT) || '（空）';
}

/**
 * 请求体可能带着账号与密码，日志里把敏感字段的值替换掉。
 */
function maskRequestBody(body: string | null): string {
  if (!body) {
    return '（空）';
  }

  return truncateLogText(maskSensitiveBody(body), 400);
}

/**
 * 给脚本请求加日志。
 *
 * 书源脚本自己拼的 Cookie、请求地址与服务端响应在界面上不可见，
 * 排查「登录成功但接口仍报错」这类问题时只能靠这些记录。
 */
function createLoggedSender(
  sourceId: string,
  onExchange?: (exchange: SourceScriptHttpExchange) => void,
  signal?: AbortSignal,
  rateLimit?: {
    sourceUrl?: string;
    concurrencyLimit?: number;
    concurrentRate?: string;
    /** 动态读取当前 concurrentRate：脚本里 source.putConcurrent 修改后立即生效 */
    getConcurrentRate?: () => string;
  },
): LegadoHttpSender {
  return async (request) => {
    throwIfCancelled(signal);
    let startedAt = Date.now();
    const cookie = maskCookieHeader(request.headers);
    const target = `${request.method} ${truncateLogText(maskSensitiveUrl(request.url), 300)}`;

    try {
      const send = () => {
        startedAt = Date.now();
        return fetchHttpSender(request, { signal });
      };
      // ajaxAll 的 skipRateLimit 只跳过时间窗口。登录检查补发已在 transport 取得名额。
      const response = await (request.sourceSlotHeld
        ? send()
        : runSourceRequest(
            {
              sourceUrl: rateLimit?.sourceUrl,
              concurrencyLimit: rateLimit?.concurrencyLimit,
              concurrentRate: request.skipRateLimit
                ? undefined
                : (rateLimit?.getConcurrentRate?.() ?? rateLimit?.concurrentRate),
              signal,
            },
            send,
          ));
      const elapsedMs = Date.now() - startedAt;
      const headerLines = Object.entries(sanitizeRequestHeaders(request.headers)).map(
        ([name, value]) => `  ${name}: ${truncateLogText(value, 240)}`,
      );

      const loginKey = readLoginKey(response.text);

      if (loginKey) {
        lastLoginKey = loginKey;
      }

      const token = readCookieValue(request.headers, 'qttoken');
      const checks: string[] = [];
      // 服务端用 200 + code/-1 表示登录态失效，单纯看状态码会漏掉
      const needsLogin = /重新登录|登录信息已失效|账号信息异常|请先登录|请先登陆/.test(
        response.text,
      );

      if (loginKey) {
        checks.push(`登录 key 长度：${loginKey.length}`);
      }

      if (lastLoginKey && token) {
        checks.push(
          token === lastLoginKey
            ? 'Cookie 中的 qttoken 与登录 key 一致'
            : `Cookie 中的 qttoken 与登录 key 不一致（${token.length} 位 vs ${lastLoginKey.length} 位）`,
        );
      }

      if (response.setCookie?.length) {
        checks.push(
          `Set-Cookie：${response.setCookie
            .map((item) => maskCookieHeader({ cookie: item }))
            .join(' | ')}`,
        );
      }

      await appendSourceDebugLog({
        sourceId,
        level: response.status >= 400 || needsLogin ? 'warn' : 'debug',
        message: `${target} → HTTP ${response.status}${needsLogin ? '（服务端要求重新登录）' : ''}`,
        detail: [
          ...checks,
          `请求头：${headerLines.length > 0 ? `\n${headerLines.join('\n')}` : '（无）'}`,
          `Cookie：${cookie}`,
          `请求体：${maskRequestBody(request.body)}`,
          `响应：${formatResponseForLog(response.text)}`,
        ].join('\n'),
      }).catch(() => undefined);

      onExchange?.({
        request: {
          method: request.method,
          url: request.url,
          headers: request.headers,
          body: request.body,
        },
        response: {
          status: response.status,
          url: response.url,
          text: response.text,
          setCookie: response.setCookie ?? [],
        },
        error: null,
        elapsedMs,
      });

      return response;
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') {
        throw error;
      }

      const elapsedMs = Date.now() - startedAt;

      await appendSourceDebugLog({
        sourceId,
        level: 'error',
        message: `${target} → 请求失败`,
        detail: [`Cookie：${cookie}`, `错误：${getErrorMessage(error)}`].join('\n'),
      }).catch(() => undefined);

      onExchange?.({
        request: {
          method: request.method,
          url: request.url,
          headers: request.headers,
          body: request.body,
        },
        response: null,
        error: getErrorMessage(error),
        elapsedMs,
      });

      throw error;
    }
  };
}

export interface RunSourceScriptOptions {
  values?: LegadoScriptValues;
  /** 只有请求返回后的登录检查脚本持有本次请求。 */
  loginRequest?: LegadoLoginRequest;
  onLog?: (message: string) => void;
  onToast?: (message: string) => void;
  onOpenUrl?: (
    url: string,
    title?: string,
    html?: string,
    options?: LegadoBrowserPageOptions,
  ) => void;
  /** 打开书源网页并取回最终 HTML 或页面结果，未传时使用全局网页弹层 */
  openBrowser?: LegadoBrowserHandler;
  /** 图片验证码输入，未传时使用全局验证码弹窗 */
  requestVerificationCode?: (imageUrl: string) => Promise<string>;
  /** 书源脚本触发的宿主动作（refreshExplore / searchBook / reLoginView 等） */
  onSourceAction?: RuleRunnerHooks['onSourceAction'];
  /** 批量正文规则里 java.cacheContent(chapter, content) 的回传 */
  onCacheContent?: LegadoScriptOptions['onCacheContent'];
  /** 调试用：记录脚本内部发出的每次 HTTP 请求与响应 */
  onHttpExchange?: (exchange: SourceScriptHttpExchange) => void;
  /** 外部取消信号，用于批量测源停止时中止脚本内部请求 */
  signal?: AbortSignal;
  /** 单次脚本执行超时（毫秒），未传时使用解释器默认值 120000 */
  timeoutMs?: number;
  /** 是否在脚本结束后写回会话状态，默认为 true */
  persist?: boolean;
  /** 内部使用：执行书源 header 脚本时跳过再次求值，避免递归 */
  skipSourceHeaderScript?: boolean;
}

export interface SourceScriptRunResult {
  value: unknown;
  state: LegadoSessionState;
  rounds: number;
  /** 脚本执行结束时全局 gInt 的终值（formatJs 等跨次执行需要） */
  gInt?: number;
  /** 脚本执行期间触发的宿主动作（按调用顺序去重） */
  actions: LegadoJsAction[];
}

async function resolveRuntimeSourceHeaders(
  runtime: SourceRuntime,
  options: RunSourceScriptOptions,
): Promise<Record<string, string>> {
  if (!isScriptHeader(runtime.config.headerText)) {
    return runtime.config.header;
  }

  const runner: RuleScriptRunner = async (code, values) => {
    const result = await runSourceScript(runtime, code, {
      values,
      persist: false,
      skipSourceHeaderScript: true,
      onLog: options.onLog,
      onToast: options.onToast,
      onOpenUrl: options.onOpenUrl,
      openBrowser: options.openBrowser,
      requestVerificationCode: options.requestVerificationCode,
      onSourceAction: options.onSourceAction,
      onHttpExchange: options.onHttpExchange,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });

    return result.value;
  };

  try {
    return await resolveSourceHeaders(
      runtime.config.headerText,
      runtime.config.header,
      runner,
      options.values ?? {},
    );
  } catch (error) {
    if (isScriptAbortError(error)) {
      throw error;
    }

    return runtime.config.header;
  }
}

/** 动作去重签名：无负载类型按 type 折叠；searchBook / openVideoPlayer / updateChapter 按负载区分 */
export function legadoActionSignature(action: LegadoJsAction): string {
  switch (action.type) {
    case 'searchBook':
      return `searchBook\u0000${action.key}\u0000${action.searchScope}`;
    case 'openVideoPlayer':
      return `openVideoPlayer\u0000${action.url}\u0000${action.title}\u0000${action.isFloat ? '1' : '0'}`;
    case 'updateChapter': {
      const chapter = action.chapter;
      return [
        'updateChapter',
        chapter.url,
        chapter.title,
        chapter.imgUrl ?? '',
        chapter.lyric ?? '',
        chapter.danmaku ?? '',
        chapter.variables ?? '',
      ].join('\u0000');
    }
    default:
      return action.type;
  }
}

/** 相同签名的动作只保留首次（跨重放轮次折叠）；负载不同的同类动作各自保留 */
export function isDuplicateLegadoAction(
  actions: readonly LegadoJsAction[],
  action: LegadoJsAction,
): boolean {
  const signature = legadoActionSignature(action);
  return actions.some((item) => legadoActionSignature(item) === signature);
}

export async function runSourceScript(
  runtime: SourceRuntime,
  code: string,
  options: RunSourceScriptOptions = {},
): Promise<SourceScriptRunResult> {
  if (!code.trim()) {
    throw new AppError('VALIDATION_FAILED', '脚本内容为空');
  }

  throwIfCancelled(options.signal);

  const sourceHeaders = options.skipSourceHeaderScript
    ? runtime.config.header
    : await resolveRuntimeSourceHeaders(runtime, options);
  // 基线必须在 header 脚本（可能嵌套改写 runtime.state）之后取，且与传给解释器的
  // 状态一致，脚本结束时只把相对本轮的改动合并回最新的 runtime.state。
  const baseState = cloneSessionState(runtime.state);
  const actions: LegadoJsAction[] = [];
  // 解释器内部持有状态副本，异常时不会返回 result.state；用 sink 取回失败前
  // 已经写入的 Cookie / 会话变量（登录成功后解析抛错时尤其重要）。
  const stateSink: { current: LegadoSessionState | null } = { current: null };

  const scriptOptions: LegadoScriptOptions = {
    chapterTheme: runtime.chapterTheme,
    input: {
      lib: runtime.config.jsLib,
      code,
      values: options.values ?? {},
      sourceName: runtime.source.name,
      temporaryVariable: runtime.temporaryVariable,
      sourceUrl: runtime.source.url,
      bookSourceType: runtime.config.bookSourceType,
      loginUi: runtime.config.loginUi,
      // 对齐 BookSource.getLoginJs()：JS 源的登录函数写在 mainJs 中
      loginUrl: resolveSourceLoginScript(runtime.config),
      sourceHeaders,
    },
    state: baseState,
    stateSink,
    loginRequest: options.loginRequest,
    send: createLoggedSender(runtime.source.id, options.onHttpExchange, options.signal, {
      sourceUrl: runtime.source.url,
      getConcurrentRate: () => runtime.config.concurrentRate,
      concurrencyLimit: runtime.config.concurrencyLimit,
    }),
    // 书源声明了 enabledCookieJar 时，响应里的 Set-Cookie 要被保存并在后续
    // 请求中自动带上，与 Legado 的 CookieJar 行为一致。
    enabledCookieJar: runtime.config.enabledCookieJar,
    openBrowser:
      options.openBrowser ?? ((request) => openSourceBrowserAwait(request, options.signal)),
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    onLog: options.onLog,
    onToast: options.onToast,
    onWarning: (message) => logger.warn('[legado-session]', message),
    onOpenUrl:
      options.onOpenUrl ??
      ((url, title, html, pageOptions) =>
        openSourceBrowserPage(url, title, html, pageOptions, options.signal)),
    onSourceAction: (action) => {
      if (!isDuplicateLegadoAction(actions, action)) {
        actions.push(action);
        options.onSourceAction?.(action, options.values);
      }
    },
    // 对齐 Legado ConcurrentRateLimiter：只有格式合法的 N/ms 或 ms 才覆盖，非法值保持原有配置
    onPutConcurrent: (value) => {
      if (parseConcurrentRate(value)) {
        runtime.config.concurrentRate = String(value ?? '').trim();
      }
    },
    onCacheContent: options.onCacheContent,
    requestVerificationCode:
      options.requestVerificationCode ??
      ((imageUrl) => requestSourceVerification(imageUrl, options.signal)),
  };

  try {
    const result = await runLegadoScript(scriptOptions);

    throwIfCancelled(options.signal);

    // 会话状态必须立刻回写到运行时，后续规则（例如目录写 book_id、正文读取）
    // 依赖它；按相对基线的差异合并，保留并发请求写入的 Cookie 与会话变量。
    // persist 只控制是否落库。
    runtime.state = mergeRuntimeSessionChanges(baseState, result.state, runtime.state);
    // 重放时解释器会复制文章，后续字段只能沿用成功轮次的变量。
    if (options.values?.rssArticle && result.rssArticle) {
      Object.assign(options.values.rssArticle, result.rssArticle);
    }

    if (options.persist !== false) {
      await saveRuntimeSession(runtime);
    }

    return { ...result, state: runtime.state, actions };
  } catch (error) {
    // 失败也要把相对基线的改动合回内存，保持与成功路径同一口径：
    // 只做内存合并，不落库（persist 语义不变），是否写库仍由调用方
    // flushSourceRuntime / saveRuntimeSession 决定。
    if (stateSink.current) {
      runtime.state = mergeRuntimeSessionChanges(baseState, stateSink.current, runtime.state);
    }

    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'RULE_UNSUPPORTED', `书源脚本执行失败：${getErrorMessage(error)}`);
  }
}

export interface RuntimeRequestHooks {
  onSourceAction?: RuleRunnerHooks['onSourceAction'];
  onHttpExchange?: (exchange: SourceScriptHttpExchange) => void;
  /** 在每次发送前，按 URL 脚本的最终地址和登录检查当前轮的会话更新请求头。 */
  resolveHeaders?: (
    runtime: SourceRuntime,
    targetUrl: string,
    headers: Record<string, string>,
  ) => Record<string, string>;
  /** 登录检查脚本的总超时，独立于每次 HTTP 请求的读取超时。 */
  timeoutMs?: number;
}

function readStrResponseField(value: unknown): unknown {
  return typeof value === 'function' ? (value as () => unknown)() : value;
}

function readStrResponseText(value: unknown): string {
  const raw = readStrResponseField(value);
  return raw === null || raw === undefined ? '' : String(raw);
}

function strResponseToSourceContent(value: unknown, fallbackUrl: string): SourceContentResponse {
  const record = value as Record<string, unknown>;
  const code = Number(readStrResponseField(record.code));
  const status = Number.isFinite(code) && code > 0 ? code : 500;
  const metadata = readResponseMetadata(record);

  return {
    url: readStrResponseText(record.url) || fallbackUrl,
    status,
    text: readStrResponseText(record.body),
    headers: metadata?.headers,
    headerEntries: metadata?.headerEntries,
    setCookie: metadata?.setCookie ?? [],
  };
}

function isCancellation(error: unknown, signal?: AbortSignal): boolean {
  return (error instanceof AppError && error.code === 'CANCELLED') || signal?.aborted === true;
}

function throwCancelled(error?: unknown): never {
  if (error instanceof AppError && error.code === 'CANCELLED') {
    throw error;
  }

  throw new AppError('CANCELLED', '已停止测试');
}

async function evaluateLoginCheck(
  runtime: SourceRuntime,
  code: string,
  result: Record<string, unknown>,
  baseUrl: string,
  options: SourceContentRequestOptions,
  hooks: RuntimeRequestHooks,
  loginRequest: LegadoLoginRequest,
): Promise<unknown> {
  const outcome = await runSourceScript(runtime, code, {
    loginRequest,
    values: {
      ...(options.scriptValues ?? {}),
      ruleContext: true,
      result,
      baseUrl: baseUrl || options.scriptValues?.baseUrl || '',
    },
    persist: false,
    signal: options.signal,
    timeoutMs: hooks.timeoutMs,
    onSourceAction: hooks.onSourceAction,
    onHttpExchange: hooks.onHttpExchange,
  });

  return outcome.value;
}

/** 请求入口统一求值地址里的 {{...}} 模板；无模板时原样返回 */
async function resolveRuntimeRequestUrl(
  runtime: SourceRuntime,
  url: string,
  options: SourceContentRequestOptions,
): Promise<string> {
  const scriptValues = options.scriptValues ?? {};
  const runner = options.runScript ?? createRuleRunner(runtime, { signal: options.signal });
  const parsedUrl = splitUrlOptions(url);
  // 模板脚本本身也能发请求，先校验地址附带的请求头。
  readOptionHeaders(parsedUrl.options);
  const inlineCharset = readOptionCharset(parsedUrl.options) ?? '';
  const charset =
    inlineCharset || options.encodeCharset || options.charset || runtime.config.charset || null;
  const rendered = await renderUrlTemplate(url, {
    runner,
    key: scriptValues.key,
    page: scriptValues.page,
    url: parsedUrl.url || url,
    baseUrl: scriptValues.baseUrl ?? runtime.source.url,
    book: scriptValues.book,
    chapter: scriptValues.chapter,
    // infoMap 由脚本执行器按会话状态绑定；显式传入时沿用调用方给定值
    infoMap: scriptValues.infoMap,
    charset,
    missingRunner: 'keep',
  });

  // 模板整体求值为空时保留原地址（Legado replaceKeyPageJs 的 if (url) 语义）
  return rendered.text !== '' ? rendered.text : url;
}

/**
 * 书源规则请求入口：CookieJar 合并与保存、loginCheckJs 包装。
 *
 * 对齐 Legado WebBook 的公共模式：成功响应与异常响应都会交给 loginCheckJs，
 * 脚本返回 StrResponse 时替换响应；异常路径中脚本返回非 500 响应时吞掉原错误。
 */
export async function requestRuntimeSourceContent(
  runtime: SourceRuntime,
  url: string,
  options: SourceContentRequestOptions = {},
  hooks: RuntimeRequestHooks = {},
): Promise<SourceContentResponse> {
  throwIfCancelled(options.signal);
  // 规则地址里的 {{...}} 模板统一在请求入口求值（发现、详情、目录、正文分页等）；
  // infoMap 由脚本执行器从其会话状态绑定，这里不覆盖调用方显式传入的 scriptValues。
  const needsTemplate = !options.urlTemplateEvaluated && hasUrlTemplate(url);
  const requestUrl = needsTemplate ? await resolveRuntimeRequestUrl(runtime, url, options) : url;
  const checkScript = runtime.config.loginCheckJs.trim();
  const parentRunner: RuntimeRuleRunner | undefined = options.runScript;
  const requestOptionsFor = (local: SourceRuntime): SourceContentRequestOptions => ({
    ...options,
    sourceUrl: local.source.url || options.sourceUrl,
    concurrencyLimit: local.config.concurrencyLimit,
    urlTemplateEvaluated: needsTemplate || options.urlTemplateEvaluated,
    runScript:
      local === runtime
        ? parentRunner
        : (parentRunner?.withRuntime?.(local, options.signal) ?? parentRunner),
    // 检查脚本需要看到真实非 2xx 状态与响应正文。
    ...(checkScript ? { allowNon2xxResponse: true } : {}),
    resolveSourceProxy: (targetUrl) => {
      const sourceUrl = local.source.url;
      const login = isLoginHeaderSite(
        sourceUrl,
        targetUrl,
        options.scriptValues?.baseUrl || sourceUrl,
      )
        ? readLoginHeaderMap(local.state, sourceUrl)
        : undefined;
      return (
        sourceHeaderProxy(login) ??
        sourceHeaderProxy(options.headers) ??
        sourceHeaderProxy(local.config.header)
      );
    },
    applyCookies: (headers, targetUrl) =>
      withSessionCookies(
        hooks.resolveHeaders?.(local, targetUrl, headers) ?? headers,
        (cookieUrl) => jarCookieFor(local.state, cookieUrl),
        targetUrl,
      ),
    onSetCookie:
      local.config.enabledCookieJar !== false
        ? (targetUrl, setCookie) => applyResponseCookies(local.state, targetUrl, setCookie)
        : undefined,
  });
  const requestOptions = requestOptionsFor(runtime);
  if (!checkScript) {
    return requestSourceContent(requestUrl, requestOptions);
  }

  const parsed = splitUrlOptions(requestUrl);
  const baseRequestUrl = parsed.url || requestUrl;
  const request = await prepareSourceContentRequest(requestUrl, requestOptions);
  const dynamicUrl = needsTemplate || (options.runScript && readOptionJs(parsed.options));
  let retried = false;

  // 异步求值使用调用点的独立会话。脚本执行器可能替换 local.state，完成后交回重放引擎。
  const initUrl = async (state: LegadoSessionState): Promise<LegadoLoginRequest> => {
    const local = { ...runtime, state };
    const scoped = requestOptionsFor(local);
    const ruleUrl = needsTemplate ? await resolveRuntimeRequestUrl(local, url, scoped) : requestUrl;
    const next = await prepareSourceContentRequest(ruleUrl, scoped);
    Object.assign(state, local.state);
    return createLoginRequest(ruleUrl, next);
  };

  function createLoginRequest(
    ruleUrl: string,
    prepared: PreparedSourceContentRequest,
  ): LegadoLoginRequest {
    return {
      ruleUrl,
      initUrl: dynamicUrl ? initUrl : undefined,
      async getStrResponse(state, send, webViewJs, sourceRegex, useWebView = true) {
        retried = true;
        const local = { ...runtime, state };
        // 直接发送解析后的请求，重试响应交给当前脚本，避免再次进入 loginCheckJs。
        try {
          return await sendSourceContentRequest(
            {
              ...prepared,
              webView: prepared.webView && useWebView,
              webViewJs: prepared.webViewJs || webViewJs,
              sourceRegex: sourceRegex ?? prepared.sourceRegex,
            },
            requestOptionsFor(local),
            send,
          );
        } finally {
          Object.assign(state, local.state);
        }
      },
    };
  }

  const loginRequest = createLoginRequest(requestUrl, request);

  const runCheck = async (
    resultResponse: Record<string, unknown>,
    baseUrl: string,
  ): Promise<SourceContentResponse | null> => {
    const replaced = await evaluateLoginCheck(
      runtime,
      checkScript,
      resultResponse,
      baseUrl,
      options,
      hooks,
      loginRequest,
    );

    return isLegadoStrResponse(replaced) ? strResponseToSourceContent(replaced, baseUrl) : null;
  };

  const handleFailure = async (originalError: unknown): Promise<SourceContentResponse> => {
    if (isCancellation(originalError, options.signal)) {
      throwCancelled(originalError);
    }

    // 请求头格式错误不代表登录失效，不能伪装成 HTTP 500 交给登录脚本重试。
    if (isScriptAbortError(originalError)) {
      throw originalError;
    }

    const message = getErrorMessage(originalError);
    const errorBody =
      originalError instanceof Error && originalError.stack ? originalError.stack : message;
    const errorResponse = createResponseObject(
      {
        url: baseRequestUrl,
        status: 500,
        text: errorBody,
      },
      message,
    );

    try {
      const handled = await runCheck(errorResponse, baseRequestUrl);

      if (handled && handled.status !== 500) {
        return handled;
      }
    } catch (checkError) {
      if (isCancellation(checkError, options.signal)) {
        throwCancelled(checkError);
      }

      if (isScriptAbortError(checkError)) {
        throw checkError;
      }
    }

    throw originalError;
  };

  let response: SourceContentResponse;

  try {
    response = await sendSourceContentRequest(request, requestOptions);
  } catch (error) {
    return handleFailure(error);
  }

  const responseObject = createResponseObject(response);

  let replaced: SourceContentResponse | null = null;

  try {
    replaced = await runCheck(responseObject, response.url);
  } catch (error) {
    // getStrResponse 已按请求的 retry 配置尝试过，不能再用同一脚本发起一轮重试。
    if (retried) {
      throw error;
    }
    return handleFailure(error);
  }

  // 登录检查脚本没有替换响应时，真实非 2xx 仍按请求失败处理，
  // 避免错误页/重定向页被当成正常内容解析成空结果。
  if (!replaced && (response.status < 200 || response.status >= 300)) {
    throwIfCancelled(options.signal);
    throw new AppError('NETWORK_ERROR', `请求失败：HTTP ${response.status}`);
  }

  return replaced ?? response;
}

/**
 * 执行 @webjs: 规则。
 *
 * 生成调用解释器内部 java.webViewRule 的脚本，交给 runSourceScript 走同一套重放、
 * 取消与错误处理后返回 WebView 页面里脚本的完成值。
 */
export async function runSourceWebJs(
  runtime: SourceRuntime,
  request: RuleWebJsRequest,
  hooks?: RuleRunnerHooks,
): Promise<string> {
  throwIfCancelled(hooks?.signal);

  const code = buildWebJsRuleScript(request);
  const result = await runSourceScript(runtime, code, {
    values: {
      ...(request.values ?? {}),
      baseUrl: request.baseUrl ?? request.values?.baseUrl ?? '',
      result: request.result,
    },
    persist: false,
    onHttpExchange: hooks?.onHttpExchange,
    signal: hooks?.signal,
    timeoutMs: hooks?.timeoutMs,
    openBrowser: hooks?.openBrowser,
    onOpenUrl: hooks?.onOpenUrl,
    requestVerificationCode: hooks?.requestVerificationCode,
    onSourceAction: hooks?.onSourceAction,
  });

  throwIfCancelled(hooks?.signal);

  return scriptValueToText(result.value);
}
