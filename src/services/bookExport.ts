import { File, Paths } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';

import { createRepositories, getDatabase } from '@/database';
import { formatChapterContent } from '@/features/reader/utils/formatChapter';
import { sanitizeFileName } from '@/features/local-books/sourceFile';
import { AppError, toAppError } from '@/utils/errors';

/**
 * 导出单本书。
 *
 * 本地 TXT / EPUB 直接复制原文件；在线书与 RSS 书把已缓存的章节正文
 * 按顺序拼成 UTF-8 的 TXT。没有缓存的章节会跳过，导出文件头会注明
 * 「已缓存 n / 共 m 章」，避免用户以为导出的是整本。
 */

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

      target.create({ overwrite: true });
      await FileSystem.copyAsync({ from: source.uri, to: target.uri });

      return {
        uri: target.uri,
        fileName,
        mimeType: extension === 'epub' ? 'application/epub+zip' : 'text/plain',
      };
    }

    const chapters = await repositories.chapters.listByBook(bookId);

    if (chapters.length === 0) {
      throw new AppError('VALIDATION_FAILED', '这本书还没有目录，暂时无法导出');
    }

    const parts: string[] = [];
    let cachedCount = 0;

    for (const chapter of chapters) {
      const content = await repositories.chapters.getContent(chapter.id);

      if (!content) {
        continue;
      }

      // 缓存正文含段评/本章说占位符与不可见标签标记，导出前按阅读页同一套规则拆段清理
      const paragraphs = formatChapterContent(chapter.title, content)
        .blocks.map((block) => block.text.trim())
        .filter((text) => text.length > 0);

      if (paragraphs.length === 0) {
        continue;
      }

      cachedCount += 1;
      parts.push(`第 ${chapter.index + 1} 章 ${chapter.title}\n\n${paragraphs.join('\n\n')}\n`);
    }

    if (cachedCount === 0) {
      throw new AppError('VALIDATION_FAILED', '还没有缓存正文，请先阅读或缓存章节后再导出');
    }

    const header = [
      `《${book.title}》`,
      book.author ? `作者：${book.author}` : '',
      `导出时间：${new Date().toLocaleString()}`,
      cachedCount < chapters.length ? `已缓存 ${cachedCount} / 共 ${chapters.length} 章` : '',
    ]
      .filter((line) => line.length > 0)
      .join('\n');

    const fileName = `${sanitizeFileName(book.title)}.txt`;
    const target = new File(Paths.cache, fileName);

    target.create({ overwrite: true });
    await target.write(`${header}\n\n${parts.join('\n')}`);

    return { uri: target.uri, fileName, mimeType: 'text/plain' };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', '导出书籍失败');
  }
}
