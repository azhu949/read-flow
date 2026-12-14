import { getDatabase } from '@/database';
import { parseStoredEpubContent } from '@/features/local-books/epub/storage';
import { stripTagMarks } from '@/features/reader/utils/tagMarks';
import { AppError, toAppError } from '@/utils/errors';

/**
 * 全书正文搜索。
 *
 * 只搜索本地已缓存的章节正文（chapter_contents），不主动向书源请求，
 * 避免一次搜索触发大量网络请求。每章最多返回几条摘要，全书摘要总量封顶，
 * 防止长书在 JS 侧产生过多结果。
 */

const SNIPPETS_PER_CHAPTER = 3;
const MAX_SNIPPETS = 120;
const EXCERPT_RADIUS = 28;
const BUBBLE_MARKER = /\{\{[^}]*\}\}/g;

export interface ChapterSearchSnippet {
  excerpt: string;
  /** 命中位置在清理后正文中的字符偏移 */
  offset: number;
}

export interface ChapterSearchHit {
  chapterId: string;
  chapterIndex: number;
  title: string;
  /** 本章命中数 */
  total: number;
  snippets: ChapterSearchSnippet[];
}

export interface BookSearchResult {
  keyword: string;
  chapters: ChapterSearchHit[];
  totalHits: number;
  /** 参与搜索的已缓存章节数 */
  searchedChapters: number;
}

interface CachedChapterRow {
  chapter_id: string;
  chapter_index: number;
  title: string;
  content: string;
}

function buildExcerpt(text: string, offset: number, length: number): string {
  const start = Math.max(0, offset - EXCERPT_RADIUS);
  const end = Math.min(text.length, offset + length + EXCERPT_RADIUS);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';

  return `${prefix}${text.slice(start, end)}${suffix}`;
}

export async function searchCachedChapterContents(
  bookId: string,
  keyword: string,
): Promise<BookSearchResult> {
  const trimmed = keyword.trim();

  if (!trimmed) {
    throw new AppError('VALIDATION_FAILED', '请输入搜索关键词');
  }

  try {
    const db = await getDatabase();
    const rows = await db.getAllAsync<CachedChapterRow>(
      `SELECT c.id AS chapter_id, c.chapter_index AS chapter_index, c.title AS title, cc.content AS content
       FROM chapters c
       INNER JOIN chapter_contents cc ON cc.chapter_id = c.id
       WHERE c.book_id = ? AND c.is_cached = 1
       ORDER BY c.chapter_index ASC`,
      [bookId],
    );

    const needle = trimmed.toLowerCase();
    const chapters: ChapterSearchHit[] = [];
    let totalHits = 0;
    let snippetBudget = MAX_SNIPPETS;

    for (const row of rows) {
      // EPUB 结构化章节在库里是 JSON，先还原成纯文本，否则会把 JSON 当正文命中。
      // 内联标签标记只服务于阅读页着色，搜索前要剥离；
      // 段评/本章说占位符不属于正文，去掉后再匹配与截取。
      const stored = parseStoredEpubContent(row.content);
      const text = stripTagMarks(stored ? stored.plainText : row.content)
        .replace(BUBBLE_MARKER, ' ')
        .replace(/\s+/g, ' ');
      const haystack = text.toLowerCase();
      const snippets: ChapterSearchSnippet[] = [];
      let chapterTotal = 0;
      let from = 0;

      while (true) {
        const offset = haystack.indexOf(needle, from);

        if (offset < 0) {
          break;
        }

        chapterTotal += 1;

        if (snippets.length < SNIPPETS_PER_CHAPTER && snippetBudget > 0) {
          snippets.push({ excerpt: buildExcerpt(text, offset, trimmed.length), offset });
          snippetBudget -= 1;
        }

        from = offset + Math.max(1, trimmed.length);
      }

      if (chapterTotal === 0) {
        continue;
      }

      totalHits += chapterTotal;
      chapters.push({
        chapterId: row.chapter_id,
        chapterIndex: row.chapter_index,
        title: row.title,
        total: chapterTotal,
        snippets,
      });
    }

    return {
      keyword: trimmed,
      chapters,
      totalHits,
      searchedChapters: rows.length,
    };
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '搜索全书正文失败');
  }
}
