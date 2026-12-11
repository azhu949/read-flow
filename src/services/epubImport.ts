import { File } from 'expo-file-system';

import { createRepositories, getDatabase } from '@/database';
import type { Book } from '@/domain';
import { parseEpub } from '@/features/local-books/epub/parser';
import { persistSourceFile, type LocalBookAsset } from '@/features/local-books/sourceFile';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';

/**
 * EPUB 导入。
 *
 * 流程：复制到应用文档目录 → ZIP 解包 → 解析 OPF 目录与正文
 * → 写入 books / chapters / chapter_contents。
 */

export type EpubImportAsset = LocalBookAsset;

export interface EpubImportResult {
  bookId: string;
  title: string;
  author: string | null;
  chapterCount: number;
  characterCount: number;
}

export async function importEpubFile(asset: EpubImportAsset): Promise<EpubImportResult> {
  try {
    const stored = await persistSourceFile(asset);
    const file = new File(stored.uri);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = parseEpub(bytes, stored.title);

    const db = await getDatabase();
    const repositories = createRepositories(db);
    const now = Date.now();
    const bookId = createId('book');

    const book: Book = {
      id: bookId,
      title: parsed.title,
      author: parsed.author,
      coverUrl: null,
      intro: null,
      sourceId: null,
      groupId: null,
      localPath: stored.uri,
      originUrl: null,
      format: 'epub',
      status: 'unread',
      totalChapters: parsed.chapters.length,
      latestChapterTitle: parsed.chapters[0]?.title ?? null,
      newChapterCount: 0,
      wordCount: parsed.characterCount,
      isFavorite: false,
      createdAt: now,
      updatedAt: now,
      lastReadAt: null,
    };

    await repositories.books.save(book);
    const chapterCount = await repositories.chapters.replaceChapters(bookId, parsed.chapters);

    return {
      bookId,
      title: parsed.title,
      author: parsed.author,
      chapterCount,
      characterCount: parsed.characterCount,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `导入失败：${getErrorMessage(error)}`);
  }
}
