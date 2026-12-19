import { splitUrlOptions } from '@/engine/legado-js/interpreter';
import { requestSourceContent } from '@/engine/legado-js/transport';
import type { LegadoBrowserHandler } from '@/engine/legado-js/types';
import { isWebViewEnabled, parseWebViewDelay } from '@/engine/network/webView';
import {
  readLegadoExploreConfig,
  resolveExploreUrl,
  type ExploreEntry,
} from '@/engine/source/legadoExplore';
import { parseBookList, type SourceSearchBook } from '@/engine/source/legadoSearch';
import { AppError, getErrorMessage } from '@/utils/errors';

import {
  createRuleRunner,
  flushSourceRuntime,
  loadSourceRuntime,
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

  if (!config.exploreUrl.trim()) {
    return [];
  }

  const runner = createRuleRunner(runtime);

  try {
    return await resolveExploreUrl(config.exploreUrl, runtime.source.url, runner);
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

export async function loadExploreBooks(
  sourceId: string,
  entryUrl: string,
  signal?: AbortSignal,
): Promise<SourceSearchBook[]> {
  const runtime = await loadSourceRuntime(sourceId);
  const config = readLegadoExploreConfig(runtime.source.rawConfig);
  const runner = createRuleRunner(runtime);

  try {
    const { url, options } = splitUrlOptions(entryUrl.replace(/\{\{page\}\}/g, '1'));
    const method =
      typeof options.method === 'string' && options.method.toUpperCase() === 'POST'
        ? 'POST'
        : 'GET';
    const optionCharset =
      typeof options.charset === 'string' && options.charset.trim() ? options.charset.trim() : '';
    const inlineWebJs = typeof options.webJs === 'string' ? options.webJs.trim() : '';
    const response = await requestSourceContent(url, {
      method,
      headers: {
        ...config.header,
        ...(typeof options.headers === 'object' && options.headers
          ? (options.headers as Record<string, string>)
          : {}),
      },
      body: typeof options.body === 'string' ? options.body : null,
      charset: optionCharset || config.charset || undefined,
      webView: isWebViewEnabled(options.webView),
      webViewDelayMs: parseWebViewDelay(options.webViewDelayTime),
      webViewJs: inlineWebJs || undefined,
      signal,
    });
    const books = await parseBookList(
      response.text,
      config.rules,
      response.url,
      runner,
      'ruleExplore',
    );

    await appendSourceDebugLog({
      sourceId,
      level: 'info',
      message: `发现页解析成功：${books.length} 条结果`,
      detail: url,
    }).catch(() => undefined);

    return books;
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
