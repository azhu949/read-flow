import { File, Paths } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';

import { createRepositories, getDatabase } from '@/database';
import { hasRuleBookUrl } from '@/engine/source/legadoSearch';
import { loadSources } from '@/services/bookSources';
import { addOnlineBook } from '@/services/onlineBook';
import { searchAcrossSources, type SearchAcrossSourcesOptions } from '@/services/sourceSearch';
import { normalizeAuthor, normalizeTitle } from '@/services/sourceSwitch';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';

/**
 * 书架书单导入与导出。
 *
 * 导出格式与 Legado 的「导出书单」一致：JSON 数组，每项只包含 name / author / intro。
 * 导入时使用已启用的书源按书名搜索并校对作者，把匹配到的在线书加入书架；
 * 书单不含书源地址，因此本地 TXT / EPUB 与 RSS 书只能依赖书源搜索找回。
 */

export const BOOK_LIST_FILE_NAME = 'books.json';
export const MAX_IMPORT_BOOKS = 100;
export const MAX_IMPORT_SEARCH_SOURCES = 8;

const BOOK_LIMIT = 10_000;
const MAX_BOOK_LIST_CHARS = 5_000_000;
/** 合法 UTF-8 文本中每个 UTF-16 码元最多占 3 字节 */
export const MAX_BOOK_LIST_BYTES = MAX_BOOK_LIST_CHARS * 3;
const IMPORT_SEARCH_INTERVAL_MS = 300;

export interface BookListItem {
  name: string;
  author: string;
  intro: string;
}

export interface BookListExportResult {
  uri: string;
  fileName: string;
  mimeType: string;
  count: number;
}

export type ImportBookListOutcome = 'added' | 'existed' | 'not_found' | 'failed';

export interface ImportBookListItemResult {
  name: string;
  author: string;
  outcome: ImportBookListOutcome;
  /** 成功时为命中的书源名，失败时为原因 */
  detail: string | null;
}

export interface ImportBookListResult {
  total: number;
  added: number;
  existed: number;
  notFound: number;
  failed: number;
  canceled: boolean;
  items: ImportBookListItemResult[];
}

export interface ImportBookListOptions {
  onProgress?: (done: number, total: number, current: BookListItem) => void;
  shouldCancel?: () => boolean;
  signal?: AbortSignal;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 解析 Legado 书单（JSON 数组），也宽容接受 `{ books: [...] }` 包装与多余字段 */
export function parseBookListJson(raw: string): BookListItem[] {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    throw new AppError('VALIDATION_FAILED', '书单不是有效的 JSON 文件');
  }

  let list: unknown[] | null = null;

  if (Array.isArray(parsed)) {
    list = parsed;
  } else {
    const record = asRecord(parsed);

    if (record && Array.isArray(record.books)) {
      list = record.books;
    }
  }

  if (!list) {
    throw new AppError('VALIDATION_FAILED', '书单格式不正确，需要 JSON 数组');
  }

  if (list.length > MAX_IMPORT_BOOKS) {
    throw new AppError(
      'VALIDATION_FAILED',
      `书单条目过多，单次最多导入 ${MAX_IMPORT_BOOKS} 本，请拆分后重试`,
    );
  }

  const items: BookListItem[] = [];

  for (const entry of list) {
    const record = asRecord(entry);

    if (!record) {
      continue;
    }

    const name = readString(record.name);

    if (!name) {
      continue;
    }

    items.push({
      name,
      author: readString(record.author),
      intro: typeof record.intro === 'string' ? record.intro : '',
    });
  }

  if (items.length === 0) {
    throw new AppError('VALIDATION_FAILED', '书单里没有可导入的书籍');
  }

  return items;
}

/** 读取用户选择的本地 JSON 书单文件 */
export async function readBookListFile(uri: string): Promise<BookListItem[]> {
  try {
    const file = new File(uri);

    if (Number.isFinite(file.size) && file.size > MAX_BOOK_LIST_BYTES) {
      throw new AppError('VALIDATION_FAILED', '书单文件过大，请精简后再导入');
    }

    const text = await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.UTF8,
    });

    if (text.length > MAX_BOOK_LIST_CHARS) {
      throw new AppError('VALIDATION_FAILED', '书单文件过大，请精简后再导入');
    }

    return parseBookListJson(text);
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', '读取书单失败');
  }
}

/** 把当前书架的书籍导出为 Legado 兼容的 books.json 并写入缓存目录 */
export async function exportBookListFile(): Promise<BookListExportResult> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const books = await repositories.books.list({ limit: BOOK_LIMIT });

    if (books.length === 0) {
      throw new AppError('VALIDATION_FAILED', '书架还是空的，没有可导出的书单');
    }

    const items = books.map((book) => ({
      name: book.title,
      author: book.author ?? '',
      intro: book.intro ?? '',
    }));
    const target = new File(Paths.cache, BOOK_LIST_FILE_NAME);

    target.create({ overwrite: true });
    await target.write(JSON.stringify(items, null, 2));

    return {
      uri: target.uri,
      fileName: BOOK_LIST_FILE_NAME,
      mimeType: 'application/json',
      count: items.length,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', '导出书单失败');
  }
}

function bookIdentityKey(title: string, author: string | null): string {
  return `${normalizeTitle(title)}|${normalizeAuthor(author)}`;
}

/** 与整书换源一致：忽略空白与标点比对书名，书单有作者时按包含关系校对作者 */
function candidateAuthorMatches(
  candidateAuthor: string | null,
  normalizedTargetAuthor: string,
): boolean {
  if (!normalizedTargetAuthor) {
    return true;
  }

  const normalizedCandidate = normalizeAuthor(candidateAuthor);

  if (!normalizedCandidate) {
    return false;
  }

  return (
    normalizedCandidate.includes(normalizedTargetAuthor) ||
    normalizedTargetAuthor.includes(normalizedCandidate)
  );
}

interface MatchedOnlineBook {
  sourceId: string;
  sourceName: string;
  bookUrl: string;
  type?: number;
}

async function findOnlineBookForListItem(
  item: BookListItem,
  searchOptions: SearchAcrossSourcesOptions = {},
): Promise<MatchedOnlineBook | null> {
  const normalizedTitle = normalizeTitle(item.name);
  const normalizedAuthor = normalizeAuthor(item.author);
  const search = await searchAcrossSources(item.name, undefined, searchOptions);

  for (const group of search.groups) {
    for (const candidate of group.books) {
      if (!hasRuleBookUrl(candidate)) {
        continue;
      }

      if (normalizeTitle(candidate.name) !== normalizedTitle) {
        continue;
      }

      if (!candidateAuthorMatches(candidate.author, normalizedAuthor)) {
        continue;
      }

      return {
        sourceId: group.sourceId,
        sourceName: group.sourceName,
        bookUrl: candidate.bookUrl,
        type: candidate.type,
      };
    }
  }

  return null;
}

function delayImport(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 导入书单：逐本用启用书源精确搜索并加入书架。
 *
 * 已有同名同作者的书跳过；单本搜索不到、搜索失败或加入失败只记录结果，不中断整批；
 * 每本之间间隔 300 毫秒，减轻书源请求压力。
 */
export async function importBookList(
  items: readonly BookListItem[],
  options: ImportBookListOptions = {},
): Promise<ImportBookListResult> {
  if (items.length === 0) {
    throw new AppError('VALIDATION_FAILED', '书单里没有可导入的书籍');
  }

  if (items.length > MAX_IMPORT_BOOKS) {
    throw new AppError(
      'VALIDATION_FAILED',
      `书单条目过多，单次最多导入 ${MAX_IMPORT_BOOKS} 本，请拆分后重试`,
    );
  }

  const isCanceled = () => Boolean(options.shouldCancel?.()) || Boolean(options.signal?.aborted);

  try {
    const sourceData = await loadSources({ enabledOnly: true, limit: 500 });
    const searchableSources = sourceData.sources.filter((source) => source.enabledSearch);

    if (searchableSources.length === 0) {
      throw new AppError('VALIDATION_FAILED', '没有可用的搜索书源，请先在书源页导入并启用');
    }

    const db = await getDatabase();
    const repositories = createRepositories(db);
    const existingBooks = await repositories.books.list({ limit: BOOK_LIMIT });
    const existingKeys = new Set(
      existingBooks.map((book) => bookIdentityKey(book.title, book.author)),
    );
    const results: ImportBookListItemResult[] = [];
    let added = 0;
    let existed = 0;
    let notFound = 0;
    let failed = 0;
    let canceled = false;
    let searchCount = 0;

    for (let index = 0; index < items.length; index += 1) {
      if (isCanceled()) {
        canceled = true;
        break;
      }

      const item = items[index];

      if (!item) {
        continue;
      }

      options.onProgress?.(index, items.length, item);

      const key = bookIdentityKey(item.name, item.author || null);

      if (existingKeys.has(key)) {
        existed += 1;
        results.push({ name: item.name, author: item.author, outcome: 'existed', detail: null });
        continue;
      }

      try {
        if (searchCount > 0) {
          await delayImport(IMPORT_SEARCH_INTERVAL_MS);

          if (isCanceled()) {
            canceled = true;
            break;
          }
        }

        searchCount += 1;

        const found = await findOnlineBookForListItem(item, {
          sources: searchableSources,
          maxSources: MAX_IMPORT_SEARCH_SOURCES,
          shouldCancel: options.shouldCancel,
          signal: options.signal,
        });

        if (isCanceled()) {
          canceled = true;
          break;
        }

        if (!found) {
          notFound += 1;
          results.push({
            name: item.name,
            author: item.author,
            outcome: 'not_found',
            detail: '没有找到书名、作者一致的书源结果',
          });
          continue;
        }

        const addedResult = await addOnlineBook({
          sourceId: found.sourceId,
          bookUrl: found.bookUrl,
          type: found.type,
          title: item.name,
        });

        existingKeys.add(key);

        if (addedResult.existed) {
          existed += 1;
          results.push({
            name: item.name,
            author: item.author,
            outcome: 'existed',
            detail: found.sourceName,
          });
        } else {
          added += 1;
          results.push({
            name: item.name,
            author: item.author,
            outcome: 'added',
            detail: found.sourceName,
          });
        }

        if (isCanceled()) {
          canceled = true;
          break;
        }
      } catch (error) {
        if (isCanceled() || (error instanceof AppError && error.code === 'CANCELLED')) {
          canceled = true;
          break;
        }

        failed += 1;
        results.push({
          name: item.name,
          author: item.author,
          outcome: 'failed',
          detail: error instanceof AppError ? error.message : getErrorMessage(error),
        });
      }
    }

    return {
      total: items.length,
      added,
      existed,
      notFound,
      failed,
      canceled,
      items: results,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `导入书单失败：${getErrorMessage(error)}`);
  }
}
