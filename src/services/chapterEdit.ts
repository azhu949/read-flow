import { File } from 'expo-file-system';

import { createRepositories, getDatabase, type Repositories } from '@/database';
import type { Book, Chapter } from '@/domain';
import { decodeTextFile } from '@/features/local-books/txt/decoding';
import { parseTxtChapters } from '@/features/local-books/txt/parser';
import { scheduleChapterCacheLimitCleanup } from '@/services/chapterCacheLimit';
import { readChapterExtras, writeBackChapterExtras } from '@/services/chapterExtras';
import { fetchOnlineChapter } from '@/services/onlineBook';
import { loadTxtTocRules } from '@/services/txtTocRules';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';

/**
 * 章节正文编辑。
 *
 * 编辑结果写回 chapter_contents 并记录 edited_by_user 标记：
 * - 刷新章节与重新抓取正文时不会覆盖手改内容；
 * - 「恢复原文」重新从书源或本地 TXT 文件取回原始正文并清零标记；
 * - 仅在线书籍与导入的 TXT 书籍可用，EPUB 为结构化内容不开放编辑。
 */

async function withRepositories<T>(task: (repositories: Repositories) => Promise<T>): Promise<T> {
  const db = await getDatabase();
  return task(createRepositories(db));
}

/** 当前书籍是否支持编辑章节正文 */
export function canEditChapterContent(book: Book): boolean {
  return book.format === 'online' || book.format === 'txt';
}

/** 查询章节正文是否由读者手动编辑过 */
export async function isChapterContentEdited(chapterId: string): Promise<boolean> {
  try {
    return await withRepositories(async (repositories) => {
      const state = await repositories.chapters.getContentState(chapterId);
      return state?.editedByUser ?? false;
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取章节编辑状态失败');
  }
}

/** 保存读者手动编辑的正文，写入章节缓存并打上编辑标记 */
export async function saveChapterEdit(chapterId: string, content: string): Promise<void> {
  if (content.trim().length === 0) {
    throw new AppError('VALIDATION_FAILED', '正文不能为空');
  }

  try {
    await withRepositories((repositories) =>
      repositories.chapters.saveContent(chapterId, content, { editedByUser: true }),
    );
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `保存章节正文失败：${getErrorMessage(error)}`);
  }
}

export interface RestoreChapterInput {
  book: Book;
  chapter: Chapter;
}

/** 章节标题比对前折叠空白，兼容全角空格与旧数据中的首尾空白 */
function normalizeChapterTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim();
}

/**
 * 恢复章节原始正文并清除编辑标记。
 *
 * - 在线书籍：重新向书源请求本章正文，请求成功后覆盖缓存；
 * - 本地 TXT：读取原始文件，按当前目录规则重新解析并取回同序号章节；
 *   原始文件缺失或解析结果与当前目录对不上时保持当前编辑内容不变。
 */
export async function restoreChapterContent(input: RestoreChapterInput): Promise<string> {
  const { book, chapter } = input;

  try {
    if (book.format === 'online') {
      if (!book.sourceId || !chapter.url) {
        throw new AppError('VALIDATION_FAILED', '缺少书源或章节地址，无法重新获取原文');
      }

      const fetched = await fetchOnlineChapter(book.sourceId, chapter.url, {
        book,
        chapter,
      });

      if (fetched.contentFromEmptyRule) {
        throw new AppError('VALIDATION_FAILED', '书源未配置正文规则，无法恢复原文');
      }

      if (fetched.title && fetched.title !== chapter.title) {
        await withRepositories((repositories) =>
          repositories.chapters.updateTitle(chapter.id, fetched.title ?? ''),
        );
      }

      // 图标地址与标题同源，无值时保留章节原有图标
      const nextImgUrl = fetched.imgUrl?.trim() ?? '';

      if (nextImgUrl && nextImgUrl !== (chapter.imgUrl ?? '')) {
        await withRepositories((repositories) =>
          repositories.chapters.updateImgUrl(chapter.id, nextImgUrl),
        );
      }

      // 章节变量、歌词与弹幕只在非空且与旧值不同时写回，空值不覆盖旧值
      await withRepositories((repositories) =>
        writeBackChapterExtras(
          repositories.chapters,
          chapter.id,
          readChapterExtras(chapter),
          fetched,
        ),
      );

      if (fetched.content.trim().length === 0) {
        throw new AppError('VALIDATION_FAILED', '书源没有返回本章正文');
      }

      await withRepositories((repositories) =>
        repositories.chapters.saveContent(chapter.id, fetched.content, {
          editedByUser: false,
          overwriteEdited: true,
        }),
      );
      scheduleChapterCacheLimitCleanup({ protectChapterIds: [chapter.id] });

      return fetched.content;
    }

    if (book.format === 'txt') {
      if (!book.localPath) {
        throw new AppError('NOT_FOUND', '找不到原始 TXT 文件，无法恢复原文');
      }

      let bytes: Uint8Array;

      try {
        const file = new File(book.localPath);
        bytes = new Uint8Array(await file.arrayBuffer());
      } catch {
        throw new AppError('NOT_FOUND', '找不到原始 TXT 文件，无法恢复原文');
      }

      const decoded = decodeTextFile(bytes);
      const parsedChapters = parseTxtChapters(decoded.text, book.title, await loadTxtTocRules());
      const parsed = parsedChapters[chapter.index];

      if (
        !parsed ||
        parsed.content.trim().length === 0 ||
        normalizeChapterTitle(parsed.title) !== normalizeChapterTitle(chapter.title)
      ) {
        throw new AppError(
          'VALIDATION_FAILED',
          '原始文件按当前目录规则解析出的章节与书籍目录不一致，无法恢复本章原文，请先重新分章后再试',
        );
      }

      await withRepositories((repositories) =>
        repositories.chapters.saveContent(chapter.id, parsed.content, {
          editedByUser: false,
          overwriteEdited: true,
        }),
      );

      return parsed.content;
    }

    throw new AppError('VALIDATION_FAILED', '当前书籍格式不支持编辑正文');
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `恢复原文失败：${getErrorMessage(error)}`);
  }
}
