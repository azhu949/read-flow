import {
  cloneSessionState,
  jarCookieFor,
  readLoginHeaderMap,
} from '@/engine/legado-js/interpreter';
import type { LegadoScriptValues } from '@/engine/legado-js/types';
import { readOptionHeaders, splitUrlOptions } from '@/engine/legado-js/urlOptions';
import { waitForSourceRateLimit } from '@/engine/network/sourceRateLimit';
import { isLoginHeaderSite, resolveRuleUrl } from '@/engine/network/url';
import { type RuleScriptRunner } from '@/engine/rule/script';
import { decodeSourceCover } from '@/engine/source/legadoBook';
import { mergeOptionHeaders, readLegadoSourceConfig } from '@/engine/source/legadoConfig';
import { resolveSourceHeaders, withSessionCookies } from '@/engine/source/legadoHeader';
import { AppError } from '@/utils/errors';

import { loadRssSession } from './rssSession';
import type { RssSource } from './rssSources';
import {
  createRuleRunner,
  flushSourceRuntime,
  requestRuntimeSourceContent,
  runSourceScript,
  type SourceRuntime,
} from './sourceScript';

function scriptBody(value: string) {
  const raw = value.trim();
  if (/^@js:/i.test(raw)) return raw.slice(4);
  return /^<js>([\s\S]*)<\/js>$/i.exec(raw)?.[1] ?? raw;
}

/** 复用书源引擎的脚本、登录和请求能力，不向书源表插入任何记录。 */
export async function createRssRuntime(rss: RssSource): Promise<SourceRuntime> {
  const rawConfig = JSON.stringify({
    bookSourceUrl: rss.sourceUrl,
    jsLib: rss.jsLib,
    header: rss.headerScript || rss.header,
    charset: rss.charset,
    loginUi: rss.loginUi,
    loginUrl: scriptBody(rss.loginUrl),
    loginCheckJs: scriptBody(rss.loginCheckJs),
    enabledCookieJar: rss.enabledCookieJar,
    concurrentRate: rss.concurrentRate,
    coverDecodeJs: rss.coverDecodeJs,
  });
  const state = await loadRssSession(rss.id);
  return {
    source: {
      id: rss.id,
      name: rss.sourceName,
      url: rss.sourceUrl,
      enabled: rss.enabled,
      groupId: null,
      enabledSearch: false,
      enabledExplore: false,
      weight: 0,
      rawConfig,
      lastError: null,
      lastErrorAt: null,
      createdAt: 0,
      updatedAt: rss.lastUpdateTime,
    },
    config: readLegadoSourceConfig(rawConfig),
    sessionKey: { rssId: rss.id },
    state,
    initialSession: cloneSessionState(state),
  };
}

export async function createRssRunner(source: RssSource, signal?: AbortSignal) {
  const runtime = await createRssRuntime(source);
  const runner = createRuleRunner(runtime, { signal });
  return Object.assign(runner, {
    runtime,
    getVariables: () => ({ ...runtime.state.variables }),
    flush: () => flushSourceRuntime(runtime),
  });
}

type RssRunner = Awaited<ReturnType<typeof createRssRunner>>;

function rssHeaders(runtime: SourceRuntime, runner: RuleScriptRunner, values: LegadoScriptValues) {
  return resolveSourceHeaders(runtime.config.headerText, runtime.config.header, runner, values);
}

function rssSessionHeaders(
  runtime: SourceRuntime,
  target: string,
  headers: Record<string, string>,
  explicit: Record<string, string>,
  kind: 'content' | 'web',
) {
  const { url } = runtime.source;
  // 文章和翻页地址由站点返回，不把源站显式配置的登录凭证转交给其它站点。
  if (isLoginHeaderSite(url, target)) {
    const login = readLoginHeaderMap(runtime.state, url);
    // putLoginHeader 已把 Cookie 写入会话。列表和正文沿用发送时的 CookieJar，
    // 避免登录时保存的旧值覆盖 401 响应刚刷新的 Cookie。
    if (kind === 'content') {
      for (const key of Object.keys(login)) {
        if (key.toLowerCase() === 'cookie') delete login[key];
      }
    }
    headers = mergeOptionHeaders(headers, login);
  } else {
    for (const key of Object.keys(headers)) {
      if (/^(?:cookie|authorization|proxy-authorization)$/i.test(key)) delete headers[key];
    }
  }
  return mergeOptionHeaders(headers, explicit);
}

/** 页面提取出的链接只能携带普通 HTTP 参数，不能让页面指定待执行的脚本、代理或 WebView。 */
export async function requestRssContent(
  runner: RssRunner,
  url: string,
  values: LegadoScriptValues,
  sourceOptions?: Record<string, unknown>,
  fromSource = false,
  signal?: AbortSignal,
) {
  const { runtime } = runner;
  const { url: target, options } = sourceOptions
    ? { url, options: sourceOptions }
    : splitUrlOptions(url, { skipTemplates: true });
  if (!/^https?:\/\//i.test(target))
    throw new AppError('VALIDATION_FAILED', '订阅请求只支持 HTTP 或 HTTPS 地址');
  const explicit = readOptionHeaders(options);
  const inline = fromSource
    ? options
    : {
        method: options.method,
        headers: mergeOptionHeaders({}, explicit),
        body: typeof options.body === 'string' ? options.body : undefined,
        charset: options.charset,
      };
  const suffix = JSON.stringify(inline);
  const headers = await rssHeaders(runtime, runner, values);
  return requestRuntimeSourceContent(
    runtime,
    suffix === '{}' ? target : target + ',' + suffix,
    {
      headers,
      sourceUrl: runtime.source.url,
      concurrentRate: runtime.config.concurrentRate,
      charset: runtime.config.charset || undefined,
      urlTemplateEvaluated: true,
      runScript: fromSource ? runner : undefined,
      scriptValues: values,
      signal,
    },
    {
      resolveHeaders: (local, targetUrl, prepared) =>
        rssSessionHeaders(local, targetUrl, prepared, explicit, 'content'),
    },
  );
}

export async function runRssPageScript(source: RssSource, script: string, url: string) {
  const runtime = await createRssRuntime(source);
  const code = scriptBody(script);
  const result = await runSourceScript(runtime, code, {
    values: { url, baseUrl: source.sourceUrl, result: url },
  });
  return result.value;
}

export async function prepareRssWebRequest(source: RssSource, link: string, signal?: AbortSignal) {
  const { url, options } = splitUrlOptions(link);
  const uri = resolveRuleUrl(source.sourceUrl, url);
  if (!/^https?:\/\//i.test(uri)) throw new AppError('VALIDATION_FAILED', '网页地址不受支持');
  const runner = await createRssRunner(source, signal);
  const { runtime } = runner;
  try {
    const base = await rssHeaders(runtime, runner, { baseUrl: uri });
    const headers = rssSessionHeaders(runtime, uri, base, readOptionHeaders(options), 'web');
    await waitForSourceRateLimit(runtime.source.url, runtime.config.concurrentRate, signal);
    return {
      uri,
      headers: withSessionCookies(headers, (target) => jarCookieFor(runtime.state, target), uri),
      ...(String(options.method).toUpperCase() === 'POST'
        ? { method: 'POST' as const, body: typeof options.body === 'string' ? options.body : '' }
        : {}),
    };
  } finally {
    await runner.flush().catch(() => undefined);
  }
}

/** 由可见列表行按需解码封面，避免翻页、转书时下载整页图片。 */
export async function decodeRssCover(source: RssSource, url: string, signal: AbortSignal) {
  const runner = await createRssRunner(source);
  try {
    return await decodeSourceCover(
      url,
      runner.runtime.config,
      {
        runner,
        baseUrl: source.sourceUrl,
        cookieFor: (target) => jarCookieFor(runner.runtime.state, target),
      },
      { signal },
    );
  } finally {
    await runner.flush().catch(() => undefined);
  }
}
