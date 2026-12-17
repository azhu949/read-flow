import {
  createRepositories,
  getDatabase,
  type ChapterHighlightWithBook,
  type Repositories,
} from '@/database';
import type { ChapterHighlight, HighlightColor, HighlightStyle } from '@/domain';
import { toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';

/**
 * 正文划线服务。
 *
 * 划线以「段落下标 + 段内字符区间」定位，只依赖格式化后的正文，
 * 不保存渲染出的 HTML，重新排版或切换字号后仍能恢复。
 */

export type { ChapterHighlightWithBook };

async function withRepositories<T>(task: (repositories: Repositories) => Promise<T>): Promise<T> {
  const db = await getDatabase();
  return task(createRepositories(db));
}

function normalizeNote(note: string | null | undefined): string | null {
  const trimmed = note?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

/** 读取一章的全部划线 */
export async function loadChapterHighlights(chapterId: string): Promise<ChapterHighlight[]> {
  try {
    return await withRepositories((repositories) =>
      repositories.highlights.listByChapter(chapterId),
    );
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取划线失败');
  }
}

/** 读取一本书的全部划线 */
export async function loadBookHighlights(bookId: string): Promise<ChapterHighlight[]> {
  try {
    return await withRepositories((repositories) => repositories.highlights.listByBook(bookId));
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取划线失败');
  }
}

/** 读取全部书籍的划线，按创建时间倒序 */
export async function loadAllHighlights(): Promise<ChapterHighlightWithBook[]> {
  try {
    return await withRepositories((repositories) => repositories.highlights.listAll());
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取划线失败');
  }
}

export interface AddHighlightInput {
  bookId: string;
  chapterId: string;
  chapterIndex: number;
  blockIndex: number;
  startOffset: number;
  endOffset: number;
  text: string;
  color?: HighlightColor;
  style?: HighlightStyle;
  note?: string | null;
}

/** 新增一条划线；区间相同且颜色、样式、备注都未变时直接返回已有记录 */
export async function addHighlight(input: AddHighlightInput): Promise<ChapterHighlight> {
  try {
    return await withRepositories(async (repositories) => {
      const existing = await repositories.highlights.listByChapter(input.chapterId);
      const found = existing.find(
        (item) =>
          item.blockIndex === input.blockIndex &&
          item.startOffset === input.startOffset &&
          item.endOffset === input.endOffset,
      );

      if (found) {
        const nextColor = input.color ?? found.color;
        const nextStyle = input.style ?? found.style;
        const nextNote = input.note === undefined ? found.note : normalizeNote(input.note);

        if (nextColor !== found.color || nextStyle !== found.style || nextNote !== found.note) {
          const updated: ChapterHighlight = {
            ...found,
            color: nextColor,
            style: nextStyle,
            note: nextNote,
            updatedAt: Date.now(),
          };

          await repositories.highlights.save(updated);
          return updated;
        }

        return found;
      }

      const now = Date.now();
      const highlight: ChapterHighlight = {
        id: createId('highlight'),
        bookId: input.bookId,
        chapterId: input.chapterId,
        chapterIndex: input.chapterIndex,
        blockIndex: input.blockIndex,
        startOffset: input.startOffset,
        endOffset: input.endOffset,
        text: input.text,
        color: input.color ?? 'yellow',
        style: input.style ?? 'background',
        note: normalizeNote(input.note),
        createdAt: now,
        updatedAt: now,
      };

      await repositories.highlights.save(highlight);

      return highlight;
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '保存划线失败');
  }
}

export interface UpdateHighlightInput {
  color: HighlightColor;
  style: HighlightStyle;
  note: string | null;
}

/** 更新划线的颜色、样式与备注，锚点位置保持不变 */
export async function updateHighlight(
  highlight: ChapterHighlight,
  input: UpdateHighlightInput,
): Promise<ChapterHighlight> {
  try {
    const updated: ChapterHighlight = {
      ...highlight,
      color: input.color,
      style: input.style,
      note: normalizeNote(input.note),
      updatedAt: Date.now(),
    };

    await withRepositories((repositories) => repositories.highlights.save(updated));

    return updated;
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '保存划线失败');
  }
}

/** 删除一条划线 */
export async function removeHighlight(id: string): Promise<void> {
  try {
    await withRepositories((repositories) => repositories.highlights.remove(id));
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '删除划线失败');
  }
}
