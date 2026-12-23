import type { LegadoBrowserHandler } from '@/engine/legado-js/types';
import { readOptionCharset, splitUrlOptions } from '@/engine/legado-js/urlOptions';
import { resolveSourceHeaders } from '@/engine/source/legadoHeader';
import { isJsSource, legadoBookTypeOf } from '@/engine/source/legadoConfig';
import {
  applyExplorePageUrl,
  canExplorePagePaginate,
  readLegadoExploreConfig,
  resolveExploreBookRules,
  resolveExploreUrl,
  type ExploreEntry,
} from '@/engine/source/legadoExplore';
import { parseBookList, type SourceSearchBook } from '@/engine/source/legadoSearch';
import { hasUrlTemplate, renderUrlTemplate } from '@/engine/source/urlTemplate';
import { AppError, getErrorMessage } from '@/utils/errors';

import { loadJsSourceMeta, runJsSourceExplore } from './jsSource';

import {
  createRuleRunner,
  flushSourceRuntime,
  loadSourceRuntime,
  requestRuntimeSourceContent,
  runSourceScript,
} from './sourceScript';
import { appendSourceDebugLog } from './sourceDebugLogs';

/**
 * 书源发现页。
 *
 * 发现页入口由 exploreUrl 脚本生成（分类、筛选按钮等），
 * 点击带地址的入口后再用 ruleExplore 解析书籍列表。
 */

export async function loadExploreEntries(sourceId: string): Promise<ExploreEntry[]> {
  const runtime = await loadSourceRuntime(sourceId);
  const config = readLegadoExploreConfig(runtime.source.rawConfig);
  let exploreUrlText = config.exploreUrl;

  // 纯 JS 单文件书源的 exploreUrl 通常写在 mainJs 的 config 对象里，原始配置缺失时从元数据补齐
  if (isJsSource(runtime.config) && !exploreUrlText.trim()) {
    try {
      const meta = await loadJsSourceMeta(runtime);

      exploreUrlText = meta.config.exploreUrl;
    } catch {
      exploreUrlText = '';
    }
  }

  if (!exploreUrlText.trim()) {
    return [];
  }

  const refreshRequest: { requested: boolean } = { requested: false };
  const runner = createRuleRunner(runtime, {
    onSourceAction: (action) => {
      if (action.type === 'refreshExplore') {
        refreshRequest.requested = true;
      }
    },
  });

  try {
    const entries = await resolveExploreUrl(exploreUrlText, runtime.source.url, runner);

    if (!refreshRequest.requested) {
      return entries;
    }

    // 脚本调用 java.refreshExplore()：忽略首次结果，重新拉取一次分类
    return await resolveExploreUrl(exploreUrlText, runtime.source.url, runner);
  } catch (error) {
    await appendSourceDebugLog({
      sourceId,
      level: 'error',
      message: `发现页加载失败：${getErrorMessage(error)}`,
      detail: runtime.source.url,
    }).catch(() => undefined);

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
  entryUrl: string,
  signal?: AbortSignal,
  page = 1,
): Promise<ExploreBooksResult> {
  const runtime = await loadSourceRuntime(sourceId);
  const config = readLegadoExploreConfig(runtime.source.rawConfig);
  const runner = createRuleRunner(runtime);
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const canPaginate = canExplorePagePaginate(entryUrl, config.pageParam);

  try {
    const rawEntryUrl = applyExplorePageUrl(entryUrl, safePage, config.pageParam);
    let requestEntryUrl = rawEntryUrl;

    // 分类地址里的 {{...}} 模板在请求入口求值；页码参数判定（supportsExplorePageParam）已基于原地址完成
    if (hasUrlTemplate(rawEntryUrl)) {
      const inlineCharset = readOptionCharset(splitUrlOptions(rawEntryUrl).options) ?? '';
      const rendered = await renderUrlTemplate(rawEntryUrl, {
        runner,
        page: safePage,
        url: rawEntryUrl,
        baseUrl: runtime.source.url,
        charset: inlineCharset || config.charset || null,
        missingRunner: 'keep',
      });

      if (rendered.text !== '') {
        requestEntryUrl = rendered.text;
      }
    }

    const { url } = splitUrlOptions(requestEntryUrl);

    // 纯 JS 单文件书源：执行 mainJs 的 explore(url, page)
    if (isJsSource(runtime.config)) {
      const books = await runJsSourceExplore(runtime, url, safePage, { signal });

      await appendSourceDebugLog({
        sourceId,
        level: 'info',
        message: `JS 源发现页解析成功：${books.length} 条结果`,
        detail: url,
      }).catch(() => undefined);

      return { books, canPaginate };
    }

    const sourceHeaders = await resolveSourceHeaders(config.headerText, config.header, runner, {
      baseUrl: runtime.source.url,
      page: safePage,
    });
    const response = await requestRuntimeSourceContent(runtime, requestEntryUrl, {
      headers: sourceHeaders,
      charset: config.charset ?? undefined,
      runScript: runner,
      scriptValues: { baseUrl: runtime.source.url, page: safePage },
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

    return { books, canPaginate };
  } catch (error) {
    if (signal?.aborted) {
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

/** 执行发现页按钮声明的脚本，例如刷新云端配置 */
export async function runExploreAction(
  sourceId: string,
  action: string,
  onOpenUrl?: (url: string, title?: string, html?: string) => void,
  openBrowser?: LegadoBrowserHandler,
): Promise<string> {
  const runtime = await loadSourceRuntime(sourceId);
  const messages: string[] = [];

  try {
    await runSourceScript(runtime, action, {
      onToast: (message) => messages.push(message.trim()),
      onOpenUrl,
      openBrowser,
    });

    return messages.filter(Boolean).pop() ?? '';
  } finally {
    await flushSourceRuntime(runtime).catch(() => undefined);
  }
}
