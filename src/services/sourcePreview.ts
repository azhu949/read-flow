import { requestText } from '@/engine/network/client';
import { resolveUrl } from '@/engine/network/url';
import {
  parseBookDetail,
  parseCatalog,
  parseContent,
  type SourceBookDetail,
  type SourceChapter,
} from '@/engine/source/legadoBook';
import { readLegadoSourceConfig, type LegadoSourceConfig } from '@/engine/source/legadoConfig';
import { loadBookSource } from '@/services/bookSources';
import { appendSourceDebugLog } from '@/services/sourceDebugLogs';
import { AppError, getErrorMessage } from '@/utils/errors';

/**
 * 书源预览。
 *
 * 调试用：按书籍详情地址抓取详情页与目录，再按章节地址抓取正文。
 * 所有请求都会带上书源 header，结果与错误写入调试日志。
 */

async function loadSourceConfig(sourceId: string): Promise<LegadoSourceConfig> {
  const { source } = await loadBookSource(sourceId);

  return readLegadoSourceConfig(source.rawConfig);
}

export interface SourceCatalogPreview {
  detail: SourceBookDetail;
  chapters: SourceChapter[];
  requestUrl: string;
}

export async function loadSourceCatalog(
  sourceId: string,
  bookUrl: string,
): Promise<SourceCatalogPreview> {
  let requestUrl = bookUrl;

  try {
    const config = await loadSourceConfig(sourceId);
    const detailResponse = await requestText(bookUrl, { headers: config.header });
    const detail = parseBookDetail(detailResponse.text, config, detailResponse.url);

    const tocUrl = detail.tocUrl
      ? resolveUrl(detailResponse.url, detail.tocUrl)
      : detailResponse.url;
    requestUrl = tocUrl;

    const tocHtml =
      tocUrl === detailResponse.url
        ? detailResponse.text
        : (await requestText(tocUrl, { headers: config.header })).text;

    const chapters = parseCatalog(tocHtml, config, tocUrl);

    await appendSourceDebugLog({
      sourceId,
      level: 'info',
      message: `详情与目录解析成功：${detail.name ?? '未命名'}，共 ${chapters.length} 章`,
      detail: tocUrl,
    }).catch(() => undefined);

    return { detail, chapters, requestUrl: tocUrl };
  } catch (error) {
    const message = getErrorMessage(error);

    await appendSourceDebugLog({
      sourceId,
      level: 'error',
      message: `详情或目录解析失败：${message}`,
      detail: requestUrl,
    }).catch(() => undefined);

    throw error instanceof AppError ? error : new AppError('UNKNOWN', message, error);
  }
}

export interface SourceContentPreview {
  text: string;
  requestUrl: string;
}

export async function loadSourceContent(
  sourceId: string,
  chapterUrl: string,
): Promise<SourceContentPreview> {
  try {
    const config = await loadSourceConfig(sourceId);
    const response = await requestText(chapterUrl, { headers: config.header });
    const text = parseContent(response.text, config, response.url);

    await appendSourceDebugLog({
      sourceId,
      level: 'info',
      message: `正文解析成功：${text.length} 字`,
      detail: response.url,
    }).catch(() => undefined);

    return { text, requestUrl: response.url };
  } catch (error) {
    const message = getErrorMessage(error);

    await appendSourceDebugLog({
      sourceId,
      level: 'error',
      message: `正文解析失败：${message}`,
      detail: chapterUrl,
    }).catch(() => undefined);

    throw error instanceof AppError ? error : new AppError('UNKNOWN', message, error);
  }
}
