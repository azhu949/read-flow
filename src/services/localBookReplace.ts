import { File } from 'expo-file-system';

import { createRepositories, getDatabase, replaceChaptersInTransaction } from '@/database';
import { parseEpub } from '@/features/local-books/epub/parser';
import { persistSourceFile, type LocalBookAsset } from '@/features/local-books/sourceFile';
import { decodeTextFile } from '@/features/local-books/txt/decoding';
import { parseTxtChapters } from '@/features/local-books/txt/parser';
import type { TxtTocRule } from '@/features/local-books/txt/tocRules';
import { loadTxtTocRules } from '@/services/txtTocRules';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';

/**
 * 本地书替换文件。
 *
 * 选择新的 TXT / EPUB 文件后先完整解析，再替换应用内保存的副本并重建目录与正文缓存。
 * 保留书籍 ID、书名、作者、封面、分组、收藏与状态；
 * 阅读进度按章节序号近似迁移，书签按序号重绑并删除越界书签，
 * 原有划线保留但标记为失效，与「重新分章」口径一致。
 */

export interface ReplaceLocalBookOptions {
  rules?: readonly TxtTocRule[];
}

export interface ReplaceLocalBookResult {
  format: 'txt' | 'epub';
  chapterCount: number;
  characterCount: number;
  /** TXT 文件编码；EPUB 为 null */
  encoding: string | null;
  /** 迁移后的阅读位置（章节序号从 1 开始），0 表示原来没有阅读记录 */
  resumeChapter: number;
}

function resolveReplacementFormat(name: string): 'txt' | 'epub' {
  const lower = name.toLowerCase();

  if (lower.endsWith('.epub')) {
    return 'epub';
  }

  if (lower.endsWith('.txt')) {
    return 'txt';
  }

  throw new AppError('VALIDATION_FAILED', '当前仅支持替换为 TXT 或 EPUB 文件');
}

function deleteLocalFile(uri: string | null): void {
  if (!uri) {
    return;
  }

  try {
    const file = new File(uri);

    if (file.exists) {
      file.delete();
    }
  } catch {
    // 旧文件可能已被系统清理或被占用，清理失败时忽略
  }
}

export async function replaceLocalBookFile(
  bookId: string,
  asset: LocalBookAsset,
  options?: ReplaceLocalBookOptions,
): Promise<ReplaceLocalBookResult> {
  let storedUri: string | null = null;
  let committed = false;

  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const book = await repositories.books.getById(bookId);

    if (!book) {
      throw new AppError('NOT_FOUND', '书籍不存在或已被删除');
    }

    if (book.format !== 'txt' && book.format !== 'epub') {
      throw new AppError('VALIDATION_FAILED', '只有本地导入的 TXT / EPUB 书籍可以替换文件');
    }

    const format = resolveReplacementFormat(asset.name);
    let bytes: Uint8Array;

    try {
      const source = new File(asset.uri);
      bytes = new Uint8Array(await source.arrayBuffer());
    } catch {
      throw new AppError('NOT_FOUND', '无法读取所选文件，请重新选择');
    }

    let chapters: { title: string; content: string }[];
    let characterCount: number;
    let encoding: string | null = null;

    if (format === 'txt') {
      const decoded = decodeTextFile(bytes);
      const rules = options?.rules ?? (await loadTxtTocRules());
      chapters = parseTxtChapters(decoded.text, book.title, rules);
      characterCount = decoded.text.replace(/\s/g, '').length;
      encoding = decoded.encoding;
    } else {
      const parsed = parseEpub(bytes, book.title);
      chapters = parsed.chapters;
      characterCount = parsed.characterCount;
    }

    if (chapters.length === 0) {
      throw new AppError('VALIDATION_FAILED', '所选文件没有可读取的正文内容');
    }

    // 解析成功后再复制副本，避免无效文件留下残留
    const stored = await persistSourceFile({ uri: asset.uri, name: asset.name, size: asset.size });
    storedUri = stored.uri;

    const oldLocalPath = book.localPath;
    const now = Date.now();
    const outcome: { chapterCount: number; nextIndex: number | null } = {
      chapterCount: 0,
      nextIndex: null,
    };

    await db.withTransactionAsync(async () => {
      const chapterCount = await replaceChaptersInTransaction(db, bookId, chapters, {
        preserveEdited: false,
      });

      await repositories.books.updateLocalSource(
        bookId,
        {
          format,
          localPath: stored.uri,
          totalChapters: chapterCount,
          latestChapterTitle: chapters[chapters.length - 1]?.title ?? null,
          newChapterCount: 0,
          wordCount: characterCount,
        },
        now,
      );

      // 新目录更短时丢弃越界进度，回到第一章；否则按章节序号原地保留
      const oldProgress = await repositories.progress.get(bookId);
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

      outcome.chapterCount = chapterCount;
      outcome.nextIndex = nextIndex;
    });

    const { chapterCount, nextIndex } = outcome;

    committed = true;

    if (oldLocalPath && oldLocalPath !== stored.uri) {
      deleteLocalFile(oldLocalPath);
    }

    return {
      format,
      chapterCount,
      characterCount,
      encoding,
      resumeChapter: nextIndex === null ? 0 : nextIndex + 1,
    };
  } catch (error) {
    if (!committed) {
      deleteLocalFile(storedUri);
    }

    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `替换文件失败：${getErrorMessage(error)}`);
  }
}
