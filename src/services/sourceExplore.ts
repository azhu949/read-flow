import { cloneSessionState } from '@/engine/legado-js/interpreter';
import type {
  LegadoBrowserHandler,
  LegadoBrowserPageOptions,
  LegadoJsAction,
} from '@/engine/legado-js/types';
import {
  findUrlOptionsSeparator,
  readOptionCharset,
  readOptionHeaders,
  splitUrlOptions,
} from '@/engine/legado-js/urlOptions';
import { resolveRuleUrl } from '@/engine/network/url';
import { mergeHomepageEntries, parseSourceModules } from '@/engine/source/legadoModules';
import { resolveUrlRule } from '@/engine/source/urlRule';
import { resolveSourceHeaders } from '@/engine/source/legadoHeader';
import { isJsSource, legadoBookTypeOf } from '@/engine/source/legadoConfig';
import {
  ExploreUrlFormatError,
  applyExplorePageUrl,
  canExplorePagePaginate,
  classifyExploreEntry,
  initialExploreFilterValues,
  isHomepageRanking,
  readLegadoExploreConfig,
  resolveExploreAction,
  resolveExploreBookRules,
  resolveExploreEntryViewNames,
  resolveExploreUrl,
  type ExploreEntry,
} from '@/engine/source/legadoExplore';
import { parseBookList, type SourceSearchBook } from '@/engine/source/legadoSearch';
import { hasUrlTemplate, renderUrlTemplate } from '@/engine/source/urlTemplate';
import { AppError, getErrorMessage, isScriptAbortError } from '@/utils/errors';
import { getNetworkSettings } from '@/services/networkSettings';

import { loadJsSourceMeta, runJsSourceExplore } from './jsSource';

import {
  createRuleRunner,
  flushSourceRuntime,
  loadSourceRuntime,
  requestRuntimeSourceContent,
  runSourceScript,
  type SourceRuntime,
} from './sourceScript';
import { loadSourceSession, updateSourceSession } from './sourceSession';
import { appendSourceDebugLog } from './sourceDebugLogs';

/**
 * 书源发现页。
 *
 * 发现页入口由 exploreUrl 脚本生成（分类、筛选按钮等），
 * 点击带地址的入口后再用 ruleExplore 解析书籍列表。
 */

export async function loadExploreEntries(
  sourceId: string,
  options: { signal?: AbortSignal } = {},
): Promise<ExploreEntry[]> {
  if (options.signal?.aborted) {
    throw new AppError('CANCELLED', '已停止测试');
  }

  const runtime = await loadSourceRuntime(sourceId);
  const config = readLegadoExploreConfig(runtime.config);
  let exploreUrlText = config.exploreUrl;
  const modules = parseSourceModules(
    runtime.config.homepageModules,
    'homepageModules',
    (message) => {
      void appendSourceDebugLog({ sourceId, level: 'error', message }).catch(() => undefined);
    },
  );

  // 纯 JS 单文件书源的 exploreUrl 通常写在 mainJs 的 config 对象里，原始配置缺失时从元数据补齐
  if (isJsSource(runtime.config) && !exploreUrlText.trim()) {
    try {
      const meta = await loadJsSourceMeta(runtime, { signal: options.signal });

      exploreUrlText = meta.config.exploreUrl;
    } catch (error) {
      if (options.signal?.aborted || isScriptAbortError(error)) {
        throw error;
      }

      exploreUrlText = '';
    }
  }

  if (!exploreUrlText.trim()) {
    return mergeHomepageEntries([], modules, '');
  }

  const refreshRequest: { requested: boolean } = { requested: false };
  const runner = createRuleRunner(runtime, {
    signal: options.signal,
    onSourceAction: (action) => {
      if (action.type === 'refreshExplore') {
        refreshRequest.requested = true;
      }
    },
  });

  try {
    const resolved = await resolveExploreUrl(exploreUrlText, runtime.source.url, runner);
    const withRefresh = refreshRequest.requested
      ? // 脚本调用 java.refreshExplore()：忽略首次结果，重新拉取一次分类
        await resolveExploreUrl(exploreUrlText, runtime.source.url, runner)
      : resolved;
    // viewName 按当前 InfoMap 求值成展示文本（求值失败回落 title，不影响分类本身）
    const entries = await resolveExploreEntryViewNames(withRefresh, {
      runner,
      infoMap: runtime.state.infoMap,
      baseUrl: runtime.source.url,
    });

    return mergeHomepageEntries(entries, modules, exploreUrlText);
  } catch (error) {
    // 取消信号不包装成规则不支持，原样上抛交给调用方按停止处理
    if (options.signal?.aborted || isScriptAbortError(error)) {
      throw error;
    }

    // JSON 数组格式错误时把脚本求值后的完整文本带进调试日志，便于定位是哪段脚本结果破坏了结构
    const resolvedText = error instanceof ExploreUrlFormatError ? error.resolvedText.trim() : '';

    await appendSourceDebugLog({
      sourceId,
      level: 'error',
      message: `发现页加载失败：${getErrorMessage(error)}`,
      detail: resolvedText || runtime.source.url,
    }).catch(() => undefined);

    const fallback = mergeHomepageEntries([], modules, '');
    if (fallback.length) return fallback;
    throw new AppError('RULE_UNSUPPORTED', `发现页加载失败：${getErrorMessage(error)}`, error);
  } finally {
    await flushSourceRuntime(runtime).catch(() => undefined);
  }
}

export interface ExploreBooksResult {
  books: SourceSearchBook[];
  /** 当前分类地址是否能随页码变化；为 false 时前端不应启用下一页 */
  canPaginate: boolean;
}

export async function loadExploreBooks(
  sourceId: string,
  entry: string | ExploreEntry,
  signal?: AbortSignal,
  page = 1,
): Promise<ExploreBooksResult> {
  const entryUrl = typeof entry === 'string' ? entry : entry.url;
  if (!entryUrl) throw new AppError('VALIDATION_FAILED', '该分类没有可用地址');
  const homepage = typeof entry === 'string' ? undefined : entry.homepage;
  const load = async (index: number) =>
    requestExplorePage(await loadSourceRuntime(sourceId), entryUrl, signal, index, homepage);
  const first = await load(page);
  if (!homepage || typeof entry === 'string') {
    return { books: first.books, canPaginate: first.canPaginate };
  }
  if (!isHomepageRanking(entry)) {
    const infinite = homepage.type === 'waterfall' || homepage.type === 'infiniteGrid';
    return { books: first.books, canPaginate: infinite && first.canPaginate };
  }
  // MD3 排行榜最多补至三页、二十本，翻页失败保留前面已取到的书。
  const books = [...first.books];
  for (let next = 2; first.canPaginate && books.length < 20 && next <= 3; next++) {
    try {
      const result = await load(next);
      if (!result.books.length) break;
      books.push(...result.books);
    } catch (error) {
      if (signal?.aborted || isScriptAbortError(error)) throw error;
      break;
    }
  }
  return { books: books.slice(0, 20), canPaginate: false };
}

/** 只对书源配置的模块地址执行脚本。列表项里的地址不能借此执行新代码。 */
async function requestExplorePage(
  runtime: SourceRuntime,
  entryUrl: string,
  signal: AbortSignal | undefined,
  page: number,
  homepage?: ExploreEntry['homepage'],
  book?: Record<string, unknown>,
): Promise<ExploreBooksResult & { resolvedUrl: string }> {
  if (signal?.aborted) throw new AppError('CANCELLED', '已取消加载');
  const sourceId = runtime.source.id;
  runtime.temporaryVariable = homepage?.args;
  const config = readLegadoExploreConfig(runtime.config);
  const runner = createRuleRunner(runtime, { signal });
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const values = { baseUrl: runtime.source.url, page: safePage, book };

  try {
    const moduleUrl = homepage || book ? await resolveUrlRule(entryUrl, { runner, values }) : null;
    const rule = moduleUrl?.text.trim() ?? entryUrl;
    if (!rule) throw new AppError('RULE_UNSUPPORTED', '模块地址脚本没有返回可用地址');
    const canPaginate = moduleUrl?.matched
      ? /\bpage\b/.test(entryUrl)
      : canExplorePagePaginate(rule, config.pageParam);
    const rawEntryUrl = applyExplorePageUrl(
      rule,
      safePage,
      moduleUrl?.matched ? null : config.pageParam,
    );
    let requestEntryUrl = rawEntryUrl;

    // 分类地址里的 {{...}} 模板在请求入口求值；页码参数判定（supportsExplorePageParam）已基于原地址完成
    if (hasUrlTemplate(rawEntryUrl)) {
      const inlineOptions = splitUrlOptions(rawEntryUrl).options;
      readOptionHeaders(inlineOptions);
      const inlineCharset = readOptionCharset(inlineOptions) ?? '';
      const rendered = await renderUrlTemplate(rawEntryUrl, {
        runner,
        ...values,
        url: rawEntryUrl,
        // 筛选条写入的 InfoMap：地址里的 {{infoMap[...]}} 表达式按当前选中值拼接参数
        infoMap: runtime.state.infoMap,
        charset: inlineCharset || config.charset || null,
        missingRunner: 'keep',
      });

      if (rendered.text !== '') {
        requestEntryUrl = rendered.text;
      }
    }

    if (moduleUrl && !isJsSource(runtime.config)) {
      const separator = findUrlOptionsSeparator(requestEntryUrl);
      const path = separator < 0 ? requestEntryUrl : requestEntryUrl.slice(0, separator);
      const suffix = separator < 0 ? '' : requestEntryUrl.slice(separator);
      requestEntryUrl = resolveRuleUrl(runtime.source.url, path) + suffix;
    }
    const { url, options } = splitUrlOptions(requestEntryUrl);
    readOptionHeaders(options);

    // 纯 JS 单文件书源：执行 mainJs 的 explore(url, page)
    if (isJsSource(runtime.config)) {
      const books = await runJsSourceExplore(runtime, url, safePage, { signal });

      await appendSourceDebugLog({
        sourceId,
        level: 'info',
        message: `JS 源发现页解析成功：${books.length} 条结果`,
        detail: url,
      }).catch(() => undefined);

      return { books, canPaginate, resolvedUrl: url };
    }

    const sourceHeaders = await resolveSourceHeaders(
      config.headerText,
      config.header,
      runner,
      values,
    );
    const response = await requestRuntimeSourceContent(runtime, requestEntryUrl, {
      headers: sourceHeaders,
      charset: config.charset ?? undefined,
      runScript: runner,
      scriptValues: values,
      sourceUrl: runtime.source.url,
      concurrentRate: runtime.config.concurrentRate,
      signal,
      urlTemplateEvaluated: true,
    });
    // 对齐 Legado BookList.analyzeBookList：发现规则没有 bookList 时回退搜索规则
    const { rules, scope } = resolveExploreBookRules(config);
    const books = await parseBookList(
      response.text,
      rules,
      response.url,
      runner,
      scope,
      undefined,
      legadoBookTypeOf(config.bookSourceType),
    );

    await appendSourceDebugLog({
      sourceId,
      level: 'info',
      message: `发现页解析成功：${books.length} 条结果`,
      detail: url,
    }).catch(() => undefined);

    return { books, canPaginate, resolvedUrl: response.url };
  } catch (error) {
    if (signal?.aborted || isScriptAbortError(error)) {
      throw error;
    }

    await appendSourceDebugLog({
      sourceId,
      level: 'error',
      message: `发现页书籍解析失败：${getErrorMessage(error)}`,
      detail: entryUrl,
    }).catch(() => undefined);

    throw new AppError('RULE_UNSUPPORTED', `发现页解析失败：${getErrorMessage(error)}`, error);
  } finally {
    await flushSourceRuntime(runtime).catch(() => undefined);
  }
}

export interface RelatedBookModule {
  key: string;
  title: string;
  url: string;
  resolvedUrl: string;
  books: SourceSearchBook[];
}

/** 独立请求各模块，单个模块失败不影响目录。只在地址、请求头及登录检查中传入原书。 */
export async function loadRelatedBooks(
  sourceId: string,
  book: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<RelatedBookModule[]> {
  if (signal?.aborted) throw new AppError('CANCELLED', '已取消加载');
  const runtime = await loadSourceRuntime(sourceId);
  const log = (message: string, detail?: string) =>
    appendSourceDebugLog({ sourceId, level: detail ? 'error' : 'info', message, detail }).catch(
      () => undefined,
    );
  const definitions = parseSourceModules(
    runtime.config.ruleBookInfo.relatedBooks ?? '',
    'relatedBooks',
    (message) => {
      void log('关联书籍配置无效', message);
    },
  );
  if (!definitions.length) return [];
  const load = async ({ key, title, url }: (typeof definitions)[number], index: number) => {
    const label = `关联书籍 relatedBooks[${index + 1}] ${title}`;
    try {
      // 使用一次详情的会话快照，模块私有的 ruleData 和运行期限速调整不串入其它模块。
      const local = {
        ...runtime,
        config: { ...runtime.config },
        state: cloneSessionState(runtime.state),
      };
      const result = await requestExplorePage(local, url, signal, 1, undefined, book);
      const books = result.books.filter((item) => item.bookUrl !== book.bookUrl);
      await log(`${label} 获取 ${result.books.length} 本，过滤当前书籍后 ${books.length} 本`);
      return books.length ? { key, title, url, resolvedUrl: result.resolvedUrl, books } : null;
    } catch (error) {
      if (signal?.aborted || (error instanceof AppError && error.code === 'CANCELLED')) throw error;
      await log(`${label} 加载失败`, getErrorMessage(error));
      return null;
    }
  };
  const modules: (RelatedBookModule | null)[] = [];
  let next = 0;
  const worker = async () => {
    while (next < definitions.length && !signal?.aborted) {
      const index = next++;
      const definition = definitions[index];
      if (definition) modules[index] = await load(definition, index);
    }
  };
  const concurrency = Math.max(1, getNetworkSettings().searchConcurrency || 1);
  await Promise.all(Array.from({ length: Math.min(concurrency, definitions.length) }, worker));
  if (signal?.aborted) throw new AppError('CANCELLED', '已取消加载');
  return modules.filter((item) => item !== null);
}

/** 读取书源发现页 InfoMap（会话存储，供筛选条初始化与回显） */
export async function loadExploreInfoMap(sourceId: string): Promise<Record<string, string>> {
  const session = await loadSourceSession(sourceId);

  return { ...session.infoMap };
}

/** 写入发现页 InfoMap 的若干键（筛选条选中值 / 默认值），只合并传入的键并落库 */
export async function saveExploreInfoMap(
  sourceId: string,
  values: Record<string, string>,
): Promise<Record<string, string>> {
  if (Object.keys(values).length === 0) {
    return loadExploreInfoMap(sourceId);
  }

  const state = await updateSourceSession(sourceId, (current) => ({
    ...current,
    infoMap: { ...current.infoMap, ...values },
  }));

  return { ...state.infoMap };
}

/** 按当前 InfoMap 重新求值发现条目的 viewName（筛选值变化后刷新动态标题） */
export async function resolveExploreEntryViewTexts(
  sourceId: string,
  entries: readonly ExploreEntry[],
  signal?: AbortSignal,
): Promise<ExploreEntry[]> {
  if (!entries.some((entry) => entry.viewName)) return [...entries];
  const runtime = await loadSourceRuntime(sourceId);
  const runner = createRuleRunner(runtime, { signal });

  try {
    return await resolveExploreEntryViewNames(entries, {
      runner,
      infoMap: runtime.state.infoMap,
      baseUrl: runtime.source.url,
    });
  } finally {
    await flushSourceRuntime(runtime).catch(() => undefined);
  }
}

/** 发现页条目 action 执行时可选的宿主动作透传 */
export interface RunExploreActionOptions {
  signal?: AbortSignal;
  /** 书源脚本触发的宿主动作（如 refreshExplore），未传时忽略 */
  onSourceAction?: (action: LegadoJsAction) => void;
}

/** 执行发现页按钮/筛选条目声明的脚本，例如刷新云端配置；action 里的 {{...}} 模板先按 InfoMap 求值 */
export async function runExploreAction(
  sourceId: string,
  action: string,
  onOpenUrl?: (
    url: string,
    title?: string,
    html?: string,
    options?: LegadoBrowserPageOptions,
  ) => void,
  openBrowser?: LegadoBrowserHandler,
  options?: RunExploreActionOptions,
): Promise<string> {
  const runtime = await loadSourceRuntime(sourceId);
  const messages: string[] = [];

  try {
    const runner = createRuleRunner(runtime, {
      signal: options?.signal,
      onSourceAction: options?.onSourceAction,
    });
    const resolvedAction = await resolveExploreAction(action, {
      runner,
      infoMap: runtime.state.infoMap,
      baseUrl: runtime.source.url,
    });

    await runSourceScript(runtime, resolvedAction, {
      signal: options?.signal,
      onToast: (message) => messages.push(message.trim()),
      onOpenUrl,
      openBrowser,
      onSourceAction: options?.onSourceAction,
    });

    return messages.filter(Boolean).pop() ?? '';
  } finally {
    await flushSourceRuntime(runtime).catch(() => undefined);
  }
}

/** 发现页按书源持有一份完整条目和筛选快照，不按同名分类共享值。 */
export interface ExploreState {
  entries: ExploreEntry[];
  infoMap: Record<string, string>;
}

/** 仅交互入口补齐默认值，调试、测源继续使用只解析条目的 loadExploreEntries。 */
export async function loadExploreState(
  sourceId: string,
  options: { signal?: AbortSignal } = {},
): Promise<ExploreState> {
  const entries = await loadExploreEntries(sourceId, options);
  if (!entries.some((entry) => classifyExploreEntry(entry) === 'filter')) {
    return { entries, infoMap: {} };
  }

  const infoMap = await loadExploreInfoMap(sourceId);
  if (!Object.keys(initialExploreFilterValues(entries, infoMap)).length) {
    return { entries, infoMap };
  }

  // 两个发现入口可能同时初始化同一来源，事务内再次核对，不能用旧默认值覆盖用户刚提交的内容。
  const state = await updateSourceSession(sourceId, (current) => ({
    ...current,
    infoMap: { ...current.infoMap, ...initialExploreFilterValues(entries, current.infoMap) },
  }));
  return {
    entries: await resolveExploreEntryViewTexts(sourceId, entries, options.signal),
    infoMap: state.infoMap,
  };
}

/** value 缺省表示只执行按钮；空字符串则是一次明确的清空操作。 */
export async function changeExploreEntry(
  sourceId: string,
  entries: readonly ExploreEntry[],
  entry: ExploreEntry,
  value?: string,
  options: {
    signal?: AbortSignal;
    onOpenUrl?: (
      url: string,
      title?: string,
      html?: string,
      options?: LegadoBrowserPageOptions,
    ) => void;
    openBrowser?: LegadoBrowserHandler;
    reloadAfterAction?: boolean;
  } = {},
): Promise<ExploreState & { output: string }> {
  const { signal } = options;
  const saved =
    value !== undefined ? await saveExploreInfoMap(sourceId, { [entry.title]: value }) : null;
  let output = '';
  let refresh = false;
  if (entry.action) {
    try {
      output = await runExploreAction(
        sourceId,
        entry.action,
        options.onOpenUrl,
        options.openBrowser,
        {
          signal,
          onSourceAction: (action) => {
            if (action.type === 'refreshExplore') refresh = true;
          },
        },
      );
      if (refresh || options.reloadAfterAction) {
        return { ...(await loadExploreState(sourceId, { signal })), output };
      }
    } catch (error) {
      if (signal?.aborted || (error instanceof AppError && error.code === 'CANCELLED')) throw error;
      // 动作失败不回滚已提交的筛选值，仍回读会话并更新列表，避免控件和实际请求不一致。
      output = (refresh ? '刷新发现失败：' : '书源动作失败：') + getErrorMessage(error);
    }
  }
  const infoMap = saved && !entry.action ? saved : await loadExploreInfoMap(sourceId);
  return {
    entries: await resolveExploreEntryViewTexts(sourceId, entries, signal),
    infoMap,
    output,
  };
}
