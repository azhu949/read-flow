import { File } from 'expo-file-system';

import { createRepositories, getDatabase } from '@/database';
import type { Book } from '@/domain';
import { persistSourceFile, type LocalBookAsset } from '@/features/local-books/sourceFile';
import { decodeTextFile } from '@/features/local-books/txt/decoding';
import { parseTxtChapters } from '@/features/local-books/txt/parser';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';

/**
 * TXT 导入。
 *
 * 流程：复制到应用文档目录 → 读取字节 → 识别编码解码 → 解析章节
 * → 写入 books / chapters / chapter_contents。
 */

export type TxtImportAsset = LocalBookAsset;

export interface TxtImportResult {
  bookId: string;
  title: string;
  chapterCount: number;
  characterCount: number;
  encoding: string;
}

export async function importTxtFile(asset: TxtImportAsset): Promise<TxtImportResult> {
  try {
    const stored = await persistSourceFile(asset);
    const file = new File(stored.uri);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const decoded = decodeTextFile(bytes);
    const chapters = parseTxtChapters(decoded.text, stored.title);

    if (chapters.length === 0) {
      throw new AppError('VALIDATION_FAILED', '文件内容为空，无法导入');
    }

    const db = await getDatabase();
    const repositories = createRepositories(db);
    const now = Date.now();
    const bookId = createId('book');
    const characterCount = decoded.text.replace(/\s/g, '').length;

    const book: Book = {
      id: bookId,
      title: stored.title,
      author: null,
      coverUrl: null,
      intro: null,
      sourceId: null,
      groupId: null,
      localPath: stored.uri,
      originUrl: null,
      format: 'txt',
      status: 'unread',
      totalChapters: chapters.length,
      latestChapterTitle: chapters[0]?.title ?? null,
      newChapterCount: 0,
      wordCount: characterCount,
      isFavorite: false,
      createdAt: now,
      updatedAt: now,
      lastReadAt: null,
    };

    await repositories.books.save(book);
    const chapterCount = await repositories.chapters.replaceChapters(bookId, chapters);

    return {
      bookId,
      title: stored.title,
      chapterCount,
      characterCount,
      encoding: decoded.encoding,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `导入失败：${getErrorMessage(error)}`);
  }
}
