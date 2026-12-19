import { requestSourceContent } from '@/engine/legado-js/transport';
import { resolveRuleUrl } from '@/engine/network/url';
import {
  createLegadoBookContext,
  createLegadoChapterContext,
  parseBookDetail,
  parseCatalog,
  parseContent,
  type SourceBookDetail,
  type SourceChapter,
} from '@/engine/source/legadoBook';
import { resolveSourceHeaders } from '@/engine/source/legadoHeader';
import { stripReaderImageMarkers } from '@/features/reader/utils/formatChapter';
import { stripTagMarks } from '@/features/reader/utils/tagMarks';
import {
  createRuleRunner,
  flushSourceRuntime,
  loadSourceRuntime,
  type SourceRuntime,
} from '@/services/sourceScript';
import { appendSourceDebugLog } from '@/services/sourceDebugLogs';
import { AppError, getErrorMessage } from '@/utils/errors';

/**
 * 书源书籍详情。
 *
 * 调试用：按书籍详情地址抓取详情页与目录，再按章节地址抓取正文。
 * 所有请求都会带上书源 header，结果与错误写入调试日志。
 */

interface PreviewRuntime {
  runtime: SourceRuntime;
  runner: ReturnType<typeof createRuleRunner>;
}

async function loadPreviewRuntime(
  sourceId: string,
  options: SourcePreviewOptions = {},
): Promise<PreviewRuntime> {
  const runtime = await loadSourceRuntime(sourceId);

  return { runtime, runner: createRuleRunner(runtime, { signal: options.signal }) };
}

export interface SourcePreviewOptions {
  /** 外部取消信号，用于批量测源停止时中止在途请求 */
  signal?: AbortSignal;
  /** 批量任务停止检查，返回 true 时不再发起后续请求 */
  shouldStop?: () => boolean;
  /** 规则脚本里的 book 上下文（字段与 Legado Book 一致） */
  book?: Record<string, unknown>;
  /** 规则脚本里的 chapter 上下文（字段与 Legado BookChapter 一致） */
  chapter?: Record<string, unknown>;
  /** 正文规则里的下一章地址 */
  nextChapterUrl?: string;
}

function isCancelled(options: SourcePreviewOptions): boolean {
  return options.shouldStop?.() === true || options.signal?.aborted === true;
}

function throwIfCancelled(options: SourcePreviewOptions): void {
  if (isCancelled(options)) {
    throw new AppError('CANCELLED', '已停止测试');
  }
}

export interface SourceCatalogPreview {
  detail: SourceBookDetail;
  chapters: SourceChapter[];
  requestUrl: string;
}

export async function loadSourceCatalog(
  sourceId: string,
  bookUrl: string,
  options: SourcePreviewOptions = {},
): Promise<SourceCatalogPreview> {
  let requestUrl = bookUrl;
  let preview: PreviewRuntime | null = null;

  try {
    preview = await loadPreviewRuntime(sourceId, options);
    const { runner } = preview;
    const config = preview.runtime.config;
    const initialBook = createLegadoBookContext({ bookUrl }, options.book ?? {});
    const context = { runner, values: { book: initialBook } };
    throwIfCancelled(options);
    const detailHeaders = await resolveSourceHeaders(config.headerText, config.header, runner, {
      book: initialBook,
      baseUrl: bookUrl,
    });
    const detailResponse = await requestSourceContent(bookUrl, {
      headers: detailHeaders,
      charset: config.charset ?? undefined,
      signal: options.signal,
      runScript: runner,
      scriptValues: { book: initialBook, baseUrl: bookUrl },
    });
    throwIfCancelled(options);
    const detail = await parseBookDetail(detailResponse.text, config, detailResponse.url, context);
    const bookContext = createLegadoBookContext(
      {
        bookUrl,
        tocUrl: detail.tocUrl,
        name: detail.name,
        author: detail.author,
        kind: detail.kind,
        coverUrl: detail.coverUrl,
        intro: detail.intro,
        latestChapterTitle: detail.lastChapter,
        wordCount: detail.wordCount,
      },
      initialBook,
    );
    const tocContext = { runner, values: { book: bookContext } };

    const tocUrl = detail.tocUrl
      ? resolveRuleUrl(detailResponse.url, detail.tocUrl)
      : detailResponse.url;
    requestUrl = tocUrl;

    let tocHtml = detailResponse.text;
    let tocPageUrl = detailResponse.url;

    if (tocUrl !== detailResponse.url) {
      throwIfCancelled(options);
      const tocHeaders = await resolveSourceHeaders(config.headerText, config.header, runner, {
        book: bookContext,
        baseUrl: tocUrl,
      });
      const tocResponse = await requestSourceContent(tocUrl, {
        headers: tocHeaders,
        charset: config.charset ?? undefined,
        signal: options.signal,
        runScript: runner,
        scriptValues: { book: bookContext, baseUrl: tocUrl },
      });
      tocHtml = tocResponse.text;
      tocPageUrl = tocResponse.url;
    }

    throwIfCancelled(options);
    const chapters = await parseCatalog(tocHtml, config, tocUrl, tocContext, {
      firstPageUrl: tocPageUrl,
      signal: options.signal,
    });
    const chapterCount = chapters.filter((chapter) => !chapter.isVolume).length;

    await appendSourceDebugLog({
      sourceId,
      level: chapterCount > 0 ? 'info' : 'warn',
      message:
        chapterCount > 0
          ? `详情与目录解析成功：${detail.name ?? '未命名'}，共 ${chapterCount} 章`
          : `详情解析成功，目录为空：${detail.name ?? '未命名'}`,
      detail: tocUrl,
    }).catch(() => undefined);

    return { detail, chapters, requestUrl: tocUrl };
  } catch (error) {
    if (error instanceof AppError && error.code === 'CANCELLED') {
      throw error;
    }

    const message = getErrorMessage(error);

    await appendSourceDebugLog({
      sourceId,
      level: 'error',
      message: `详情或目录解析失败：${message}`,
      detail: requestUrl,
    }).catch(() => undefined);

    throw error instanceof AppError ? error : new AppError('UNKNOWN', message, error);
  } finally {
    if (preview) {
      await flushSourceRuntime(preview.runtime).catch(() => undefined);
    }
  }
}

export interface SourceContentPreview {
  text: string;
  requestUrl: string;
}

export async function loadSourceContent(
  sourceId: string,
  chapterUrl: string,
  options: SourcePreviewOptions = {},
): Promise<SourceContentPreview> {
  let preview: PreviewRuntime | null = null;

  try {
    preview = await loadPreviewRuntime(sourceId, options);
    throwIfCancelled(options);
    // 正文里的内联标签标记只服务于阅读页着色，图片占位符也只用于阅读页渲染；
    // 预览显示前统一转成纯文本，避免露出标记与图片地址
    const bookContext = createLegadoBookContext({}, options.book ?? {});
    const chapterBase = { bookUrl: bookContext.bookUrl, ...(options.chapter ?? {}) };
    const chapterContext = createLegadoChapterContext({ url: chapterUrl }, chapterBase);
    const values = {
      book: bookContext,
      chapter: chapterContext,
      nextChapterUrl: options.nextChapterUrl ?? '',
    };
    const contentHeaders = await resolveSourceHeaders(
      preview.runtime.config.headerText,
      preview.runtime.config.header,
      preview.runner,
      { ...values, baseUrl: chapterUrl },
    );
    const response = await requestSourceContent(chapterUrl, {
      headers: contentHeaders,
      charset: preview.runtime.config.charset ?? undefined,
      signal: options.signal,
      runScript: preview.runner,
      scriptValues: { ...values, baseUrl: chapterUrl },
    });
    throwIfCancelled(options);
    const text = stripReaderImageMarkers(
      stripTagMarks(
        await parseContent(
          response.text,
          preview.runtime.config,
          response.url,
          {
            runner: preview.runner,
            values,
          },
          {
            firstPageUrl: response.url,
            signal: options.signal,
          },
        ),
      ),
    );

    await appendSourceDebugLog({
      sourceId,
      level: 'info',
      message: `正文解析成功：${text.length} 字`,
      detail: response.url,
    }).catch(() => undefined);

    return { text, requestUrl: response.url };
  } catch (error) {
    if (error instanceof AppError && error.code === 'CANCELLED') {
      throw error;
    }

    const message = getErrorMessage(error);

    await appendSourceDebugLog({
      sourceId,
      level: 'error',
      message: `正文解析失败：${message}`,
      detail: chapterUrl,
    }).catch(() => undefined);

    throw error instanceof AppError ? error : new AppError('UNKNOWN', message, error);
  } finally {
    if (preview) {
      await flushSourceRuntime(preview.runtime).catch(() => undefined);
    }
  }
}
