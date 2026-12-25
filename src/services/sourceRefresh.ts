import {
  buildSearchRequest,
  hasRuleBookUrl,
  parseSearchResults,
  readLegadoSearchConfig,
} from '@/engine/source/legadoSearch';
import type { RuleScriptRunner } from '@/engine/rule/script';
import { requestRuntimeSourceContent, type SourceRuntime } from '@/services/sourceScript';
import { AppError } from '@/utils/errors';

/**
 * java.reGetBook() 的落地能力：按书名与作者在该书源精确搜索，返回匹配到的书籍地址。
 *
 * Legado 的 reGetBook 会在 preUpdateJs 中重新搜索书籍并刷新 bookUrl，
 * 这里只负责搜索并返回地址，详情与目录由调用方重新抓取。
 */
export async function searchBookUrlForRefresh(
  runtime: SourceRuntime,
  runner: RuleScriptRunner,
  name: string,
  author: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const nameText = name.trim();

  if (!nameText) {
    return null;
  }

  try {
    const searchConfig = readLegadoSearchConfig(runtime.source.rawConfig);
    const request = await buildSearchRequest(runtime.source.url, searchConfig, nameText, runner);
    const response = await requestRuntimeSourceContent(runtime, request.url, {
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
      scriptValues: { key: nameText, page: 1, baseUrl: runtime.source.url },
      sourceUrl: runtime.source.url,
      concurrentRate: runtime.config.concurrentRate,
      signal,
      urlTemplateEvaluated: true,
    });
    const books = await parseSearchResults(
      response.text,
      searchConfig,
      response.url,
      runner,
      undefined,
      request.url,
    );
    const authorText = author.trim();
    const exact =
      books.find(
        (book) =>
          hasRuleBookUrl(book) &&
          book.name === nameText &&
          (!authorText || book.author === authorText),
      ) ?? books.find((book) => hasRuleBookUrl(book) && book.name === nameText);

    return exact?.bookUrl ?? null;
  } catch (error) {
    if (error instanceof AppError && error.code === 'CANCELLED') {
      throw error;
    }

    if (signal?.aborted) {
      throw new AppError('CANCELLED', '已停止测试');
    }

    return null;
  }
}
