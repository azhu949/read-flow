import { File, FileMode, Paths, type FileHandle } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import { Zip, ZipDeflate } from 'fflate';

import { createRepositories, getDatabase } from '@/database';
import { readLegadoSourceConfig } from '@/engine/source/legadoConfig';
import { formatChapterContent } from '@/features/reader/utils/formatChapter';
import { sanitizeFileName } from '@/features/local-books/sourceFile';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';

/**
 * 导出单本书。
 *
 * 本地 TXT / EPUB 直接复制原文件；在线书与 RSS 书把已缓存的章节正文
 * 按目录顺序拼成 UTF-8 的 TXT。没有缓存的章节写入「[未缓存章节]」占位
 * 标记，导出文件头会注明「已缓存 n / 共 m 章」与占位标记说明，避免用户
 * 以为导出的是整本。
 */

export const MAX_BATCH_EXPORT_BOOKS = 100;
export const MAX_BATCH_EXPORT_TOTAL_BYTES = 200 * 1024 * 1024;
const EXPORT_CHUNK_BYTES = 64 * 1024;
/** 导出 TXT 时未缓存章节的占位标记 */
const UNCACHED_CHAPTER_MARKER = '[未缓存章节]';
/** 有缓存但按正文规则清理后没有可显示内容的章节标记 */
const EMPTY_CHAPTER_MARKER = '[本章暂无正文]';

function deleteTempExportFile(uri: string): void {
  try {
    const file = new File(uri);

    if (file.exists) {
      file.delete();
    }
  } catch {
    // 临时文件可能已不存在或被占用，清理失败时忽略
  }
}

export interface BookExportFile {
  uri: string;
  fileName: string;
  mimeType: string;
}

export async function exportBookFile(bookId: string): Promise<BookExportFile> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const book = await repositories.books.getById(bookId);

    if (!book) {
      throw new AppError('NOT_FOUND', '书籍不存在或已被删除');
    }

    if (book.format === 'txt' || book.format === 'epub') {
      if (!book.localPath) {
        throw new AppError('NOT_FOUND', '找不到原始文件，请重新导入后再导出');
      }

      const source = new File(book.localPath);

      if (!source.exists) {
        throw new AppError('NOT_FOUND', '原始文件已不在设备上，请重新导入后再导出');
      }

      const extension = book.format === 'epub' ? 'epub' : 'txt';
      const fileName = `${sanitizeFileName(book.title)}.${extension}`;
      const target = new File(Paths.cache, fileName);

      try {
        target.create({ overwrite: true });
        await FileSystem.copyAsync({ from: source.uri, to: target.uri });
      } catch (error) {
        deleteTempExportFile(target.uri);
        throw error;
      }

      return {
        uri: target.uri,
        fileName,
        mimeType: extension === 'epub' ? 'application/epub+zip' : 'text/plain',
      };
    }

    if (book.format === 'online' && book.sourceId) {
      const source = await repositories.sources.getById(book.sourceId);
      if (source && readLegadoSourceConfig(source.rawConfig).noExport) {
        throw new AppError('VALIDATION_FAILED', '该书源已禁止整本导出 TXT');
      }
    }

    const chapters = await repositories.chapters.listByBook(bookId);

    if (chapters.length === 0) {
      throw new AppError('VALIDATION_FAILED', '这本书还没有目录，暂时无法导出');
    }

    const parts: string[] = [];
    let cachedCount = 0;
    let uncachedCount = 0;

    for (const chapter of chapters) {
      const heading = `第 ${chapter.index + 1} 章 ${chapter.title}`;
      const content = await repositories.chapters.getContent(chapter.id);

      if (!content) {
        uncachedCount += 1;
        parts.push(`${heading}\n\n${UNCACHED_CHAPTER_MARKER}\n`);
        continue;
      }

      // 缓存正文含段评/本章说占位符与不可见标签标记，导出前按阅读页同一套规则拆段清理
      const paragraphs = formatChapterContent(chapter.title, content, { bookName: book.title })
        .blocks.map((block) => block.text.trim())
        .filter((text) => text.length > 0);

      if (paragraphs.length === 0) {
        parts.push(`${heading}\n\n${EMPTY_CHAPTER_MARKER}\n`);
        continue;
      }

      cachedCount += 1;
      parts.push(`${heading}\n\n${paragraphs.join('\n\n')}\n`);
    }

    if (cachedCount === 0) {
      throw new AppError('VALIDATION_FAILED', '还没有缓存正文，请先阅读或缓存章节后再导出');
    }

    const header = [
      `《${book.title}》`,
      book.author ? `作者：${book.author}` : '',
      `导出时间：${new Date().toLocaleString()}`,
      cachedCount < chapters.length ? `已缓存 ${cachedCount} / 共 ${chapters.length} 章` : '',
      uncachedCount > 0 ? `未缓存章节以 ${UNCACHED_CHAPTER_MARKER} 标记` : '',
    ]
      .filter((line) => line.length > 0)
      .join('\n');

    const fileName = `${sanitizeFileName(book.title)}.txt`;
    const target = new File(Paths.cache, fileName);

    try {
      target.create({ overwrite: true });
      await target.write(`${header}\n\n${parts.join('\n')}`);
    } catch (error) {
      deleteTempExportFile(target.uri);
      throw error;
    }

    return { uri: target.uri, fileName, mimeType: 'text/plain' };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', '导出书籍失败');
  }
}

export interface BatchBookExportFailure {
  bookId: string;
  title: string;
  reason: string;
}

export interface BatchBookExportResult {
  file: BookExportFile;
  exportedCount: number;
  failed: BatchBookExportFailure[];
}

function formatExportStamp(date: Date): string {
  const pad = (value: number) => `${value}`.padStart(2, '0');

  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** 同名书籍导出时在文件名后追加序号，避免 zip 内条目互相覆盖 */
function reserveEntryName(fileName: string, used: Set<string>): string {
  if (!used.has(fileName)) {
    used.add(fileName);
    return fileName;
  }

  const dotIndex = fileName.lastIndexOf('.');
  const base = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
  const extension = dotIndex > 0 ? fileName.slice(dotIndex) : '';
  let index = 2;
  let candidate = `${base} (${index})${extension}`;

  while (used.has(candidate)) {
    index += 1;
    candidate = `${base} (${index})${extension}`;
  }

  used.add(candidate);
  return candidate;
}

/**
 * 批量导出选中书籍：逐本走单本导出逻辑（本地书复制原文件，在线/RSS 书拼接已缓存正文），
 * 成功导出的文件按块流式写入 zip 后分享。单本失败不中断整批，失败原因随结果返回。
 */
export async function exportBooksZip(bookIds: readonly string[]): Promise<BatchBookExportResult> {
  const uniqueIds = Array.from(new Set(bookIds.filter((id) => Boolean(id))));

  if (uniqueIds.length === 0) {
    throw new AppError('VALIDATION_FAILED', '请先选择要导出的书籍');
  }

  if (uniqueIds.length > MAX_BATCH_EXPORT_BOOKS) {
    throw new AppError(
      'VALIDATION_FAILED',
      `单次最多导出 ${MAX_BATCH_EXPORT_BOOKS} 本，请分批导出`,
    );
  }

  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const usedNames = new Set<string>();
    const failed: BatchBookExportFailure[] = [];
    const fileName = `readflow-books-${formatExportStamp(new Date())}.zip`;
    const target = new File(Paths.cache, fileName);

    target.create({ overwrite: true });

    const pendingChunks: Uint8Array[] = [];
    const zipState: { error: Error | null; finished: boolean } = {
      error: null,
      finished: false,
    };
    const zip = new Zip((error, chunk, final) => {
      if (error) {
        zipState.error = error;
        return;
      }

      if (chunk.length > 0) {
        pendingChunks.push(chunk);
      }

      if (final) {
        zipState.finished = true;
      }
    });

    let outHandle: FileHandle | null = target.open(FileMode.WriteOnly);
    let completed = false;
    let exportedCount = 0;
    let accumulatedBytes = 0;

    const drainPendingChunks = async (): Promise<void> => {
      if (!outHandle) {
        throw new AppError('UNKNOWN', '导出文件已关闭');
      }

      while (pendingChunks.length > 0) {
        const chunk = pendingChunks.shift();

        if (chunk) {
          await outHandle.writeBytes(chunk);
        }
      }

      if (zipState.error) {
        throw zipState.error;
      }
    };

    try {
      for (const bookId of uniqueIds) {
        let title = '未知书籍';
        let exported: BookExportFile;

        try {
          const book = await repositories.books.getById(bookId);

          if (!book) {
            throw new AppError('NOT_FOUND', '书籍不存在或已被删除');
          }

          title = book.title;
          exported = await exportBookFile(bookId);
        } catch (error) {
          failed.push({
            bookId,
            title,
            reason: error instanceof AppError ? error.message : getErrorMessage(error),
          });
          continue;
        }

        const sourceFile = new File(exported.uri);

        try {
          let inHandle: FileHandle;

          try {
            inHandle = sourceFile.open(FileMode.ReadOnly);
          } catch (error) {
            failed.push({
              bookId,
              title,
              reason: error instanceof AppError ? error.message : getErrorMessage(error),
            });
            continue;
          }

          try {
            const size = inHandle.size ?? 0;

            if (accumulatedBytes + size > MAX_BATCH_EXPORT_TOTAL_BYTES) {
              failed.push({
                bookId,
                title,
                reason: `单次导出总大小不能超过 ${Math.round(
                  MAX_BATCH_EXPORT_TOTAL_BYTES / (1024 * 1024),
                )} MB，请分批导出`,
              });
              continue;
            }

            const entryName = reserveEntryName(exported.fileName, usedNames);
            const entry = new ZipDeflate(entryName, { level: 6 });

            zip.add(entry);
            await drainPendingChunks();

            let processedBytes = 0;
            let finalized = false;

            while (!finalized) {
              const bytes = await inHandle.readBytes(EXPORT_CHUNK_BYTES);

              if (bytes.length === 0) {
                entry.push(new Uint8Array(0), true);
                finalized = true;
              } else {
                processedBytes += bytes.length;
                const isFinal =
                  size > 0 ? processedBytes >= size : bytes.length < EXPORT_CHUNK_BYTES;
                entry.push(bytes, isFinal);
                finalized = isFinal;
              }

              await drainPendingChunks();
            }

            exportedCount += 1;
            accumulatedBytes += size > 0 ? size : processedBytes;
          } finally {
            inHandle.close();
          }
        } finally {
          deleteTempExportFile(exported.uri);
        }
      }

      if (exportedCount === 0) {
        const firstFailure = failed[0];

        throw new AppError(
          'VALIDATION_FAILED',
          firstFailure ? `选中书籍都未能导出：${firstFailure.reason}` : '选中书籍都未能导出',
        );
      }

      zip.end();
      await drainPendingChunks();

      if (!zipState.finished) {
        throw new AppError('UNKNOWN', '导出压缩包未能正常结束');
      }

      outHandle.close();
      outHandle = null;
      completed = true;

      return {
        file: { uri: target.uri, fileName, mimeType: 'application/zip' },
        exportedCount,
        failed,
      };
    } finally {
      if (outHandle) {
        try {
          outHandle.close();
        } catch {
          // 句柄可能已关闭或失效，清理阶段忽略
        }
      }

      if (!completed) {
        try {
          target.delete();
        } catch {
          // 半成品文件可能已被系统清理，忽略
        }
      }
    }
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', '批量导出书籍失败');
  }
}
