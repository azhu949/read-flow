import { createRepositories, getDatabase, insertChapter } from '@/database';
import type { Book } from '@/domain';
import { base64Decode } from '@/engine/legado-js/encoding';
import { parseWordCount } from '@/services/onlineBook';
import { loadSourceCatalog } from '@/services/sourcePreview';
import { searchAcrossSources } from '@/services/sourceSearch';
import { AppError, getErrorMessage, toAppError } from '@/utils/errors';

/**
 * 整书换源。
 *
 * 在其他书源中搜索同名书籍，选中后替换书籍的书源、详情与章节目录。
 * 章节 id 由书籍 id 与章节序号生成，因此换源后保持稳定：
 * 阅读进度与书签按章节序号映射到新目录，超出新目录范围的书签保留原样。
 */

export interface SwitchSourceCandidate {
  sourceId: string;
  sourceName: string;
  bookUrl: string;
  title: string;
  author: string | null;
  coverUrl: string | null;
  latestChapter: string | null;
  wordCount: string | null;
  kind: string | null;
  /** 聚合书源内的渠道名，普通书源为 null */
  channel: string | null;
}

export interface SwitchSourceCandidates {
  book: Book;
  currentSourceName: string | null;
  /** 当前书籍在聚合书源内的渠道，普通书源为 null */
  currentChannel: string | null;
  candidates: SwitchSourceCandidate[];
  searchedSources: number;
  failedSources: number;
}

function normalizeTitle(value: string): string {
  return value
    .replace(/[\s《》〈〉「」『』〖〗【】〔〕_\-—–~～·•:：,，.。!！?？'"“”‘’()（）\[\]{}]/g, '')
    .toLowerCase();
}

function normalizeAuthor(value: string | null): string {
  return normalizeTitle((value ?? '').replace(/作者|著/g, ''));
}

/**
 * 解析聚合书源的渠道名。
 *
 * 聚合书源把详情地址编码成 `data:;base64,{book_id, sources, tab, url}`，
 * 其中 sources 就是渠道（如 svip_书旗、svip_万相书城）。普通书源是 http 地址，返回 null。
 */
function resolveChannel(bookUrl: string | null): string | null {
  if (!bookUrl) {
    return null;
  }

  const match = /^data:[^,]*;base64,([A-Za-z0-9+/=]+)/i.exec(bookUrl.trim());

  if (!match?.[1]) {
    return null;
  }

  try {
    const payload: unknown = JSON.parse(base64Decode(match[1]));

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return null;
    }

    const record = payload as Record<string, unknown>;
    const channel = record.sources ?? record.source;

    return typeof channel === 'string' && channel.trim().length > 0 ? channel.trim() : null;
  } catch {
    return null;
  }
}

/** 书名已按精确匹配过滤，这里只负责把作者一致、有最新章节的结果排前面 */
function scoreCandidate(candidate: SwitchSourceCandidate, author: string): number {
  let score = author && normalizeAuthor(candidate.author) === author ? 0 : 1;

  if (!candidate.latestChapter) {
    score += 0.5;
  }

  return score;
}

/**
 * 搜索可用于换源的同名书籍。
 *
 * 对齐 Legado 安卓与 legado-ios：搜索关键词虽然是书名，但搜索接口通常返回模糊结果，
 * 因此必须再按书名精确匹配（忽略空白与标点），并校对作者，只保留同一本书。
 */
export async function loadSwitchCandidates(
  bookId: string,
  onProgress?: (done: number, total: number) => void,
): Promise<SwitchSourceCandidates> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const book = await repositories.books.getById(bookId);

    if (!book) {
      throw new AppError('NOT_FOUND', '书籍不存在或已被删除');
    }

    if (book.format !== 'online' || !book.sourceId) {
      throw new AppError('VALIDATION_FAILED', '只有在线书籍支持换源');
    }

    const currentSource = await repositories.sources.getById(book.sourceId);
    const result = await searchAcrossSources(book.title, onProgress);
    const normalizedTitle = normalizeTitle(book.title);
    const normalizedAuthor = normalizeAuthor(book.author);
    const seen = new Set<string>();
    const candidates: SwitchSourceCandidate[] = [];

    for (const group of result.groups) {
      for (const item of group.books) {
        if (!item.bookUrl) {
          continue;
        }

        // 搜索接口是模糊匹配，这里只保留书名一致的结果，避免把同人、续作当成换源目标
        if (normalizeTitle(item.name) !== normalizedTitle) {
          continue;
        }

        // 同名但作者不同的基本都是同人，原书有作者时必须匹配上（对齐 Legado 的“校对作者”）
        if (normalizedAuthor) {
          const candidateAuthor = normalizeAuthor(item.author);

          if (
            !candidateAuthor ||
            (!candidateAuthor.includes(normalizedAuthor) &&
              !normalizedAuthor.includes(candidateAuthor))
          ) {
            continue;
          }
        }

        // 同一本书的同一个详情页没有换源意义；同书源下的其它地址仍然保留
        if (group.sourceId === book.sourceId && item.bookUrl === book.originUrl) {
          continue;
        }

        const key = `${group.sourceId}|${item.bookUrl}|${item.name}`;

        if (seen.has(key)) {
          continue;
        }

        seen.add(key);
        candidates.push({
          sourceId: group.sourceId,
          sourceName: group.sourceName,
          bookUrl: item.bookUrl,
          title: item.name,
          author: item.author,
          coverUrl: item.coverUrl,
          latestChapter: item.latestChapter,
          wordCount: item.wordCount,
          kind: item.kind,
          channel: resolveChannel(item.bookUrl),
        });
      }
    }

    candidates.sort(
      (left, right) =>
        scoreCandidate(left, normalizedAuthor) - scoreCandidate(right, normalizedAuthor) ||
        left.sourceName.localeCompare(right.sourceName),
    );

    const currentChannel = resolveChannel(book.originUrl);

    return {
      book,
      currentSourceName: currentSource?.name ?? null,
      currentChannel,
      candidates,
      searchedSources: result.searchedSources,
      failedSources: result.failedSources,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `搜索可换书源失败：${getErrorMessage(error)}`);
  }
}

/**
 * 阅读页换源完成信号。
 *
 * 换源会替换章节目录并清空正文缓存，阅读页返回前台后需要重新加载会话；
 * 这里用模块级标记把“刚换过源”这件事通知给阅读页，避免在详情页换源时也触发刷新。
 */
const switchedBookIds = new Set<string>();

export function markBookSourceSwitched(bookId: string): void {
  switchedBookIds.add(bookId);
}

/** 读取并清除换源标记；返回 true 表示这本书刚换过源 */
export function consumeBookSourceSwitch(bookId: string): boolean {
  if (!switchedBookIds.has(bookId)) {
    return false;
  }

  switchedBookIds.delete(bookId);
  return true;
}

export interface SwitchBookSourceTarget {
  sourceId: string;
  bookUrl: string;
}

export interface SwitchBookSourceResult {
  book: Book;
  chapterCount: number;
  /** 迁移后的章节序号，尚未开始阅读时为 null */
  progressChapterIndex: number | null;
  /** 已按章节序号映射到新目录的书签数 */
  migratedBookmarks: number;
  /** 超出新目录范围、保留原样的书签数 */
  orphanBookmarks: number;
}

/**
 * 把一本书切换到目标书源。
 *
 * 目录、进度与书签在同一个事务内写入：任一步失败都会回滚，
 * 不会出现“目录已换、进度没跟上”的中间状态。
 */
export async function switchBookSource(
  bookId: string,
  target: SwitchBookSourceTarget,
): Promise<SwitchBookSourceResult> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const book = await repositories.books.getById(bookId);

    if (!book) {
      throw new AppError('NOT_FOUND', '书籍不存在或已被删除');
    }

    if (book.format !== 'online') {
      throw new AppError('VALIDATION_FAILED', '只有在线书籍支持换源');
    }

    if (book.sourceId === target.sourceId && book.originUrl === target.bookUrl) {
      throw new AppError('VALIDATION_FAILED', '这已经是当前使用的书籍地址');
    }

    const catalog = await loadSourceCatalog(target.sourceId, target.bookUrl);
    const chapters = catalog.chapters.filter((chapter) => !chapter.isVolume);

    if (chapters.length === 0) {
      throw new AppError('UNKNOWN', '目标书源没有解析到章节，换源已取消');
    }

    const [oldProgress, oldBookmarks] = await Promise.all([
      repositories.progress.get(bookId),
      repositories.bookmarks.listByBook(bookId),
    ]);

    const now = Date.now();
    const chapterCount = chapters.length;
    const latestChapterTitle =
      catalog.detail.lastChapter ?? chapters[chapters.length - 1]?.name ?? null;
    const nextBook: Book = {
      ...book,
      title: catalog.detail.name?.trim() || book.title,
      author: catalog.detail.author ?? book.author,
      coverUrl: catalog.detail.coverUrl ?? book.coverUrl,
      intro: catalog.detail.intro ?? book.intro,
      sourceId: target.sourceId,
      originUrl: target.bookUrl,
      totalChapters: chapterCount,
      latestChapterTitle,
      newChapterCount: 0,
      wordCount: parseWordCount(catalog.detail.wordCount) ?? book.wordCount,
      updatedAt: now,
    };

    let progressChapterIndex: number | null = null;
    let migratedBookmarks = 0;
    let orphanBookmarks = 0;

    await db.withTransactionAsync(async () => {
      // 显式清理正文缓存，避免旧书源的正文残留到新目录
      await db.runAsync(
        'DELETE FROM chapter_contents WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)',
        [bookId],
      );
      await db.runAsync('DELETE FROM chapters WHERE book_id = ?', [bookId]);

      for (let index = 0; index < chapters.length; index += 1) {
        const chapter = chapters[index];

        if (!chapter) {
          continue;
        }

        await insertChapter(db, {
          bookId,
          index,
          title: chapter.name,
          url: chapter.url,
          volume: chapter.volume ?? null,
          chapterUpdatedAt: chapter.updateTime ?? null,
          content: null,
          now,
        });
      }

      const stored = await repositories.chapters.listByBook(bookId);
      const chapterIdByIndex = new Map(stored.map((chapter) => [chapter.index, chapter.id]));

      await repositories.books.save(nextBook);

      if (oldProgress) {
        const nextIndex = Math.min(Math.max(oldProgress.chapterIndex, 0), chapterCount - 1);

        await repositories.progress.save({
          ...oldProgress,
          chapterId: chapterIdByIndex.get(nextIndex) ?? null,
          chapterIndex: nextIndex,
          percent: Math.min(1, (nextIndex + 1) / chapterCount),
          updatedAt: now,
        });

        progressChapterIndex = nextIndex;
      }

      for (const bookmark of oldBookmarks) {
        const nextChapterId = chapterIdByIndex.get(bookmark.chapterIndex);

        if (!nextChapterId) {
          orphanBookmarks += 1;
          continue;
        }

        if (bookmark.chapterId !== nextChapterId) {
          await repositories.bookmarks.save({ ...bookmark, chapterId: nextChapterId });
        }

        migratedBookmarks += 1;
      }
    });

    return {
      book: nextBook,
      chapterCount,
      progressChapterIndex,
      migratedBookmarks,
      orphanBookmarks,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'UNKNOWN', `换源失败：${getErrorMessage(error)}`);
  }
}
