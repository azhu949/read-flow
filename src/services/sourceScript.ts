import { loadBookSource } from '@/services/bookSources';
import { appendSourceDebugLog } from '@/services/sourceDebugLogs';
import {
  isSameSessionState,
  loadSourceSession,
  persistRuntimeSession,
} from '@/services/sourceSession';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';

import {
  fetchHttpSender,
  maskCookieHeader,
  maskSensitiveBody,
  maskSensitiveResponse,
  maskSensitiveUrl,
  sanitizeRequestHeaders,
} from '@/engine/legado-js/transport';
import type {
  LegadoBrowserHandler,
  LegadoHttpSender,
  LegadoJsAction,
  LegadoScriptOptions,
  LegadoScriptValues,
  LegadoSessionState,
} from '@/engine/legado-js/types';
import {
  cloneSessionState,
  createRuleVariableView,
  readScriptGInt,
  runLegadoScript,
} from '@/engine/legado-js/interpreter';
import { parseConcurrentRate, waitForSourceRateLimit } from '@/engine/network/sourceRateLimit';
import {
  buildWebJsRuleScript,
  scriptValueToText,
  type RuleScriptRunner,
  type RuleWebJsRequest,
} from '@/engine/rule/script';
import { readLegadoSourceConfig, type LegadoSourceConfig } from '@/engine/source/legadoConfig';
import { isScriptHeader, resolveSourceHeaders } from '@/engine/source/legadoHeader';
import type { BookSource } from '@/domain';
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
  source: BookSource;
  config: LegadoSourceConfig;
  state: LegadoSessionState;
  /** 创建运行时的会话基线，结束时只把相对基线真正改动的条目合并回数据库 */
  initialSession: LegadoSessionState;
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
  onOpenUrl?: (url: string, title?: string, html?: string) => void;
  /** 图片验证码输入，未传时使用全局验证码弹窗 */
  requestVerificationCode?: (imageUrl: string) => Promise<string>;
  /** 书源脚本触发的宿主动作（refreshExplore / searchBook / reLoginView 等） */
  onSourceAction?: (action: LegadoJsAction) => void;
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new AppError('CANCELLED', '已停止测试');
  }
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

  const runner: RuleScriptRunner = async (code, values) => {
    throwIfCancelled(hooks?.signal);

    // 一次搜索会连续执行多条规则，过程中只更新内存状态，由调用方在流程结束时统一写回。
    try {
      const result = await runSourceScript(runtime, code, {
        values,
        persist: false,
        onHttpExchange: hooks?.onHttpExchange,
        signal: hooks?.signal,
        openBrowser: hooks?.openBrowser,
        onOpenUrl: hooks?.onOpenUrl,
        requestVerificationCode: hooks?.requestVerificationCode,
        onSourceAction: hooks?.onSourceAction,
      });

      throwIfCancelled(hooks?.signal);

      lastGInt = result.gInt;
      return result.value;
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') {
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

  // 规则按顺序串行求值，这里按调用边界缓存错误，由调试轨迹在 traced* 中消费。
  runner.takeErrors = () => pendingErrors.splice(0, pendingErrors.length);
  // 规则级 @put/@get 与脚本 java.put/get 共用书源会话的 locals，跨规则保留；
  // 通过视图写入，保证 @put 同样受会话变量上限与淘汰记录保护
  runner.ruleVariables = () =>
    createRuleVariableView(runtime.state, {
      onWarning: (message) => logger.warn('[legado-session]', message),
    });
  runner.lastGInt = () => lastGInt;
  runner.webJs = async (request) => {
    throwIfCancelled(hooks?.signal);

    try {
      const result = await runSourceWebJs(runtime, request, hooks);
      throwIfCancelled(hooks?.signal);
      return result;
    } catch (error) {
      if (error instanceof AppError && error.code === 'CANCELLED') {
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
  // 会话相对基线没有改动时跳过写库，避免无故开启独占事务读写整条会话
  if (isSameSessionState(runtime.initialSession, runtime.state)) {
    return;
  }

  await saveRuntimeSession(runtime);
}

async function saveRuntimeSession(runtime: SourceRuntime): Promise<void> {
  const next = await persistRuntimeSession(
    runtime.source.id,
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
    concurrentRate?: string;
    /** 动态读取当前 concurrentRate：脚本里 source.putConcurrent 修改后立即生效 */
    getConcurrentRate?: () => string;
  },
): LegadoHttpSender {
  return async (request) => {
    throwIfCancelled(signal);
    // 书源 concurrentRate：脚本里的 java.ajax 等请求与规则请求共用同一书源限速。
    // 同一逻辑请求的重试由宿主带上 skipRateLimit，避免一次请求反复占用额度。
    if (!request.skipRateLimit) {
      const concurrentRate = rateLimit?.getConcurrentRate
        ? rateLimit.getConcurrentRate()
        : rateLimit?.concurrentRate;
      await waitForSourceRateLimit(rateLimit?.sourceUrl, concurrentRate, signal);
    }
    throwIfCancelled(signal);

    const startedAt = Date.now();
    const cookie = maskCookieHeader(request.headers);
    const target = `${request.method} ${truncateLogText(maskSensitiveUrl(request.url), 300)}`;

    try {
      const response = await fetchHttpSender(request, { signal });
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
  onLog?: (message: string) => void;
  onToast?: (message: string) => void;
  onOpenUrl?: (url: string, title?: string, html?: string) => void;
  /** 打开书源网页并取回最终 HTML 或页面结果，未传时使用全局网页弹层 */
  openBrowser?: LegadoBrowserHandler;
  /** 图片验证码输入，未传时使用全局验证码弹窗 */
  requestVerificationCode?: (imageUrl: string) => Promise<string>;
  /** 书源脚本触发的宿主动作（refreshExplore / searchBook / reLoginView 等） */
  onSourceAction?: (action: LegadoJsAction) => void;
  /** 调试用：记录脚本内部发出的每次 HTTP 请求与响应 */
  onHttpExchange?: (exchange: SourceScriptHttpExchange) => void;
  /** 外部取消信号，用于批量测源停止时中止脚本内部请求 */
  signal?: AbortSignal;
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
  } catch {
    return runtime.config.header;
  }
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
  const actions: LegadoJsAction[] = [];

  const scriptOptions: LegadoScriptOptions = {
    input: {
      lib: runtime.config.jsLib,
      code,
      values: options.values ?? {},
      sourceName: runtime.source.name,
      sourceUrl: runtime.source.url,
      loginUi: runtime.config.loginUi,
      loginUrl: runtime.config.loginUrl,
      sourceHeaders,
    },
    state: runtime.state,
    send: createLoggedSender(runtime.source.id, options.onHttpExchange, options.signal, {
      sourceUrl: runtime.source.url,
      getConcurrentRate: () => runtime.config.concurrentRate,
    }),
    // 书源声明了 enabledCookieJar 时，响应里的 Set-Cookie 要被保存并在后续
    // 请求中自动带上，与 Legado 的 CookieJar 行为一致。
    enabledCookieJar: runtime.config.enabledCookieJar,
    openBrowser:
      options.openBrowser ?? ((request) => openSourceBrowserAwait(request, options.signal)),
    signal: options.signal,
    onLog: options.onLog,
    onToast: options.onToast,
    onWarning: (message) => logger.warn('[legado-session]', message),
    onOpenUrl: options.onOpenUrl ?? openSourceBrowserPage,
    onSourceAction: (action) => {
      const duplicate = actions.some(
        (item) =>
          item.type === action.type &&
          (item.type !== 'searchBook' ||
            (action.type === 'searchBook' &&
              item.key === action.key &&
              item.searchScope === action.searchScope)),
      );

      if (!duplicate) {
        actions.push(action);
      }

      options.onSourceAction?.(action);
    },
    // 对齐 Legado ConcurrentRateLimiter：只有格式合法的 N/ms 或 ms 才覆盖，非法值保持原有配置
    onPutConcurrent: (value) => {
      if (parseConcurrentRate(value)) {
        runtime.config.concurrentRate = String(value ?? '').trim();
      }
    },
    requestVerificationCode:
      options.requestVerificationCode ??
      ((imageUrl) => requestSourceVerification(imageUrl, options.signal)),
  };

  try {
    const result = await runLegadoScript(scriptOptions);

    throwIfCancelled(options.signal);

    // 会话状态必须立刻回写到运行时，后续规则（例如目录写 book_id、正文读取）
    // 依赖它；persist 只控制是否落库。
    runtime.state = result.state;

    if (options.persist !== false) {
      await saveRuntimeSession(runtime);
    }

    return { ...result, state: runtime.state, actions };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'RULE_UNSUPPORTED', `书源脚本执行失败：${getErrorMessage(error)}`);
  }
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
    openBrowser: hooks?.openBrowser,
    onOpenUrl: hooks?.onOpenUrl,
    requestVerificationCode: hooks?.requestVerificationCode,
    onSourceAction: hooks?.onSourceAction,
  });

  throwIfCancelled(hooks?.signal);

  return scriptValueToText(result.value);
}
