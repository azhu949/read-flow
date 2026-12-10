import { File, Paths } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';

import { createRepositories, getDatabase } from '@/database';
import type { Book } from '@/domain';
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

export interface TxtImportAsset {
  uri: string;
  name: string;
  size?: number;
}

export interface TxtImportResult {
  bookId: string;
  title: string;
  chapterCount: number;
  characterCount: number;
  encoding: string;
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_');
}

function stripExtension(name: string): string {
  return name.replace(/\.[^./\\]+$/, '').trim() || '未命名书籍';
}

async function persistSourceFile(asset: TxtImportAsset): Promise<{ uri: string; title: string }> {
  const baseDirectory = FileSystem.documentDirectory ?? Paths.document.uri;
  const booksDirectory = `${baseDirectory}books/`;

  await FileSystem.makeDirectoryAsync(booksDirectory, { intermediates: true }).catch(
    () => undefined,
  );

  const destination = `${booksDirectory}${Date.now()}-${sanitizeFileName(asset.name)}`;
  await FileSystem.copyAsync({ from: asset.uri, to: destination });

  return { uri: destination, title: stripExtension(asset.name) };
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
      format: 'txt',
      status: 'unread',
      totalChapters: chapters.length,
      latestChapterTitle: chapters[0]?.title ?? null,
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
