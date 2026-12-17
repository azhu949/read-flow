import { File } from 'expo-file-system';

import { createRepositories, getDatabase } from '@/database';
import type { Book } from '@/domain';
import { persistSourceFile, type LocalBookAsset } from '@/features/local-books/sourceFile';
import { decodeTextFile } from '@/features/local-books/txt/decoding';
import { parseTxtChapters } from '@/features/local-books/txt/parser';
import type { TxtTocRule } from '@/features/local-books/txt/tocRules';
import { loadTxtTocRules } from '@/services/txtTocRules';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';

/**
 * TXT 导入与重新分章。
 *
 * 导入流程：复制到应用文档目录 → 读取字节 → 识别编码解码 → 按目录规则解析章节
 * → 写入 books / chapters / chapter_contents。
 *
 * 重新分章只读取已保存的原文件，按当前规则重建目录；
 * 正文缓存会被清空，阅读进度与书签按章节序号迁移。
 */

export type TxtImportAsset = LocalBookAsset;

export interface TxtImportOptions {
  /** 目录规则；不传时读取已保存的规则（没有记录时使用内置规则） */
  rules?: readonly TxtTocRule[];
}

export interface TxtImportResult {
  bookId: string;
  title: string;
  chapterCount: number;
  characterCount: number;
  encoding: string;
}

export interface TxtRebuildResult {
  chapterCount: number;
  characterCount: number;
  encoding: string;
  /** 迁移后的阅读位置（章节序号从 1 开始），0 表示原来没有阅读记录 */
  resumeChapter: number;
}

async function resolveRules(options?: TxtImportOptions): Promise<readonly TxtTocRule[]> {
  return options?.rules ?? (await loadTxtTocRules());
}

export async function importTxtFile(
  asset: TxtImportAsset,
  options?: TxtImportOptions,
): Promise<TxtImportResult> {
  try {
    const stored = await persistSourceFile(asset);
    const file = new File(stored.uri);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const decoded = decodeTextFile(bytes);
    const chapters = parseTxtChapters(decoded.text, stored.title, await resolveRules(options));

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
      latestChapterTitle: chapters[chapters.length - 1]?.title ?? null,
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

/**
 * 按当前目录规则重建一本已导入 TXT 的目录。
 *
 * 会清空本书正文缓存；阅读进度按原章节序号近似迁移到新目录，
 * 书签按章节序号重新绑定，越界书签删除。
 *
 * 章节 id 由「书籍 id + 章节序号」生成，重新分章后同序号的 id 不变，
 * 旧划线会被错误地画到新章节的相同位置上。因此这里把划线的 chapter_id
 * 标记为失效：划线数据保留（划线列表仍能看到原文），但不再参与正文渲染。
 */
export async function rebuildTxtChapters(
  bookId: string,
  options?: TxtImportOptions,
): Promise<TxtRebuildResult> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const book = await repositories.books.getById(bookId);

    if (!book) {
      throw new AppError('NOT_FOUND', '书籍不存在');
    }

    if (book.format !== 'txt' || !book.localPath) {
      throw new AppError('VALIDATION_FAILED', '只有导入的 TXT 书籍可以重新分章');
    }

    let bytes: Uint8Array;

    try {
      const file = new File(book.localPath);
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      throw new AppError('NOT_FOUND', '找不到原始 TXT 文件，请删除后重新导入');
    }

    const decoded = decodeTextFile(bytes);
    const chapters = parseTxtChapters(decoded.text, book.title, await resolveRules(options));

    if (chapters.length === 0) {
      throw new AppError('VALIDATION_FAILED', '按当前规则没有解析出正文');
    }

    const oldProgress = await repositories.progress.get(bookId);
    const chapterCount = await repositories.chapters.replaceChapters(bookId, chapters);
    const characterCount = decoded.text.replace(/\s/g, '').length;
    const now = Date.now();

    await repositories.books.updateCatalogInfo(bookId, {
      totalChapters: chapterCount,
      latestChapterTitle: chapters[chapters.length - 1]?.title ?? null,
      newChapterCount: 0,
      wordCount: characterCount,
    });

    // 新目录更短时丢弃越界进度，回到第一章；否则按章节序号原地保留
    const nextIndex =
      oldProgress === null
        ? null
        : oldProgress.chapterIndex < chapterCount
          ? Math.max(oldProgress.chapterIndex, 0)
          : 0;

    if (oldProgress && nextIndex !== null) {
      await repositories.progress.save({
        bookId,
        chapterId: `${bookId}-c${nextIndex + 1}`,
        chapterIndex: nextIndex,
        paragraphIndex: 0,
        characterOffset: 0,
        percent: chapterCount > 0 ? (nextIndex + 1) / chapterCount : 0,
        scrollRatio: 0,
        updatedAt: now,
      });
    }

    // 划线断开章节关联，书签按章节序号重新绑定；新目录更短时删掉越界的书签
    await db.withTransactionAsync(async () => {
      // chapter_id 用划线自身的 id，保证不命中任何章节且重复执行幂等
      await db.runAsync(
        `UPDATE chapter_highlights SET chapter_id = 'stale-' || id WHERE book_id = ?`,
        [bookId],
      );
      await db.runAsync('DELETE FROM bookmarks WHERE book_id = ? AND chapter_index >= ?', [
        bookId,
        chapterCount,
      ]);
      await db.runAsync(
        `UPDATE bookmarks
         SET chapter_id = book_id || '-c' || (chapter_index + 1)
         WHERE book_id = ?`,
        [bookId],
      );
    });

    return {
      chapterCount,
      characterCount,
      encoding: decoded.encoding,
      resumeChapter: nextIndex === null ? 0 : nextIndex + 1,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `重新分章失败：${getErrorMessage(error)}`);
  }
}
