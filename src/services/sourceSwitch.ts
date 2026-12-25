import { createRepositories, getDatabase, insertChapter } from '@/database';
import type { Book } from '@/domain';
import { base64Decode } from '@/engine/legado-js/encoding';
import { hasRuleBookUrl } from '@/engine/source/legadoSearch';
import { deleteBookCoverFile, materializeBookCover } from '@/services/bookCover';
import { parseWordCount } from '@/services/onlineBook';
import { loadSourceCatalog } from '@/services/sourcePreview';
import { searchAcrossSources, type MultiSourceSearchResult } from '@/services/sourceSearch';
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
  type?: number;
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

export function normalizeTitle(value: string): string {
  return value
    .replace(/[\s《》〈〉「」『』〖〗【】〔〕_\-—–~～·•:：,，.。!！?？'"“”‘’()（）\[\]{}]/g, '')
    .toLowerCase();
}

export function normalizeAuthor(value: string | null): string {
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
 * 从多书源搜索结果里挑出书名与作者一致、且不是当前详情页的候选。
 *
 * 搜索接口通常是模糊匹配，因此必须再按书名精确匹配（忽略空白与标点），
 * 并校对作者，只保留同一本书。
 */
function collectSwitchCandidates(
  result: MultiSourceSearchResult,
  current: { sourceId: string; originUrl: string | null; title: string; author: string | null },
): SwitchSourceCandidate[] {
  const normalizedTitle = normalizeTitle(current.title);
  const normalizedAuthor = normalizeAuthor(current.author);
  const seen = new Set<string>();
  const candidates: SwitchSourceCandidate[] = [];

  for (const group of result.groups) {
    for (const item of group.books) {
      if (!hasRuleBookUrl(item)) {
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
      if (group.sourceId === current.sourceId && item.bookUrl === current.originUrl) {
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
        type: item.type,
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

  return candidates;
}

/**
 * 书源预览页的切换书源候选：还没有加入书架，按书名与作者搜索其它启用搜索的书源。
 */
export interface PreviewSwitchCandidates {
  candidates: SwitchSourceCandidate[];
  searchedSources: number;
  failedSources: number;
}

export async function loadPreviewSwitchCandidates(
  input: { sourceId: string; bookUrl: string; title: string; author: string | null },
  onProgress?: (done: number, total: number) => void,
): Promise<PreviewSwitchCandidates> {
  const title = input.title.trim();

  if (!title) {
    throw new AppError('VALIDATION_FAILED', '缺少书名，无法查找其它书源');
  }

  try {
    const result = await searchAcrossSources(title, onProgress);
    const candidates = collectSwitchCandidates(result, {
      sourceId: input.sourceId,
      originUrl: input.bookUrl,
      title,
      author: input.author,
    });

    return {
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
    const candidates = collectSwitchCandidates(result, {
      sourceId: book.sourceId,
      originUrl: book.originUrl,
      title: book.title,
      author: book.author,
    });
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
  type?: number;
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

    const catalog = await loadSourceCatalog(target.sourceId, target.bookUrl, {
      book: { type: target.type },
    });
    const finalBookUrl = catalog.finalBookUrl?.trim() ?? '';
    const originUrl = finalBookUrl || target.bookUrl;

    // reGetBook 可能把目标地址换成当前书源下正在使用的地址，需在写库前拦截
    if (book.sourceId === target.sourceId && book.originUrl === originUrl) {
      throw new AppError('VALIDATION_FAILED', '这已经是当前使用的书籍地址');
    }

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
    const requestedCover = catalog.detail.coverUrl?.trim() || book.coverUrl;
    const coverUrl = (await materializeBookCover(bookId, requestedCover)) ?? book.coverUrl;
    const nextBook: Book = {
      ...book,
      title: catalog.detail.name?.trim() || book.title,
      author: catalog.detail.author ?? book.author,
      coverUrl,
      intro: catalog.detail.intro ?? book.intro,
      sourceId: target.sourceId,
      originUrl,
      sourceType: catalog.detail.type ?? null,
      kind: catalog.detail.kind ?? null,
      tocUrl: catalog.detail.tocUrl ?? null,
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
          imgUrl: chapter.imgUrl ?? null,
          resourceUrl: chapter.resourceUrl ?? null,
          variables: chapter.variable ?? null,
          start: chapter.start ?? null,
          end: chapter.end ?? null,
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

    // 事务已提交，新封面地址确实生效后才回收旧封面文件，避免回滚后封面指向已删除文件
    if (coverUrl && coverUrl !== book.coverUrl) {
      await deleteBookCoverFile(book.coverUrl);
    }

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

export type BatchSwitchPlanStatus = 'ready' | 'no_candidate' | 'skipped' | 'failed';

export interface BatchSwitchPlanItem {
  bookId: string;
  title: string;
  author: string | null;
  status: BatchSwitchPlanStatus;
  currentSourceName: string | null;
  currentChannel: string | null;
  /** status 为 ready 时按排序取第一条候选 */
  candidate: SwitchSourceCandidate | null;
  candidateCount: number;
  reason: string | null;
}

export interface BatchSwitchPlan {
  items: BatchSwitchPlanItem[];
  readyCount: number;
  skippedCount: number;
}

export interface LoadBatchSwitchPlanOptions {
  onProgress?: (done: number, total: number) => void;
  shouldCancel?: () => boolean;
}

const BATCH_SWITCH_INTERVAL_MS = 300;

function delayBatchSwitch(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 批量换源前逐本搜索最佳候选。
 *
 * 仅处理在线书：本地书与 RSS 书标记跳过；找不到候选或搜索失败的书保留失败原因，
 * 不中断整批搜索。候选沿用单本换源的书名、作者精确匹配与排序规则，取第一条。
 */
export async function loadBatchSwitchPlan(
  bookIds: readonly string[],
  options: LoadBatchSwitchPlanOptions = {},
): Promise<BatchSwitchPlan> {
  const uniqueIds = Array.from(new Set(bookIds.filter((id) => Boolean(id))));

  if (uniqueIds.length === 0) {
    throw new AppError('VALIDATION_FAILED', '请先选择要换源的书籍');
  }

  const db = await getDatabase();
  const repositories = createRepositories(db);
  const items: BatchSwitchPlanItem[] = [];

  for (let index = 0; index < uniqueIds.length; index += 1) {
    if (options.shouldCancel?.()) {
      break;
    }

    options.onProgress?.(index, uniqueIds.length);

    const bookId = uniqueIds[index];

    if (!bookId) {
      continue;
    }

    const book = await repositories.books.getById(bookId);

    if (!book) {
      items.push({
        bookId,
        title: '未知书籍',
        author: null,
        status: 'failed',
        currentSourceName: null,
        currentChannel: null,
        candidate: null,
        candidateCount: 0,
        reason: '书籍不存在或已被删除',
      });
      continue;
    }

    if (book.format !== 'online' || !book.sourceId) {
      items.push({
        bookId: book.id,
        title: book.title,
        author: book.author,
        status: 'skipped',
        currentSourceName: null,
        currentChannel: null,
        candidate: null,
        candidateCount: 0,
        reason: '仅在线书籍支持换源',
      });
      continue;
    }

    try {
      if (index > 0) {
        await delayBatchSwitch(BATCH_SWITCH_INTERVAL_MS);
      }

      if (options.shouldCancel?.()) {
        break;
      }

      const result = await loadSwitchCandidates(book.id);
      const candidate = result.candidates[0] ?? null;

      items.push({
        bookId: book.id,
        title: book.title,
        author: book.author,
        status: candidate ? 'ready' : 'no_candidate',
        currentSourceName: result.currentSourceName,
        currentChannel: result.currentChannel,
        candidate,
        candidateCount: result.candidates.length,
        reason: candidate ? null : '没有书名、作者一致的可换书源',
      });
    } catch (error) {
      items.push({
        bookId: book.id,
        title: book.title,
        author: book.author,
        status: 'failed',
        currentSourceName: null,
        currentChannel: null,
        candidate: null,
        candidateCount: 0,
        reason: getErrorMessage(error),
      });
    }
  }

  options.onProgress?.(items.length, uniqueIds.length);

  const readyCount = items.filter((item) => item.status === 'ready').length;

  return { items, readyCount, skippedCount: items.length - readyCount };
}

export interface BatchSwitchItemResult {
  bookId: string;
  title: string;
  sourceName: string | null;
  ok: boolean;
  message: string;
}

export interface BatchSwitchApplyResult {
  succeeded: number;
  failed: number;
  total: number;
  remaining: number;
  cancelled: boolean;
  items: BatchSwitchItemResult[];
}

export interface ApplyBatchSwitchPlanOptions {
  onProgress?: (done: number, total: number) => void;
  shouldCancel?: () => boolean;
}

/**
 * 应用批量换源方案。逐本调用单本换源，单本失败只记录结果、不中断后续书籍；
 * 成功前其余逻辑与单本换源一致（进度与书签按章节序号迁移，正文缓存清空）。
 */
export async function applyBatchSwitchPlan(
  plan: BatchSwitchPlan,
  options: ApplyBatchSwitchPlanOptions = {},
): Promise<BatchSwitchApplyResult> {
  const targets = plan.items.filter(
    (item): item is BatchSwitchPlanItem & { candidate: SwitchSourceCandidate } =>
      item.status === 'ready' && item.candidate !== null,
  );
  const items: BatchSwitchItemResult[] = [];
  let cancelled = false;

  for (let index = 0; index < targets.length; index += 1) {
    if (options.shouldCancel?.()) {
      cancelled = true;
      break;
    }

    options.onProgress?.(index, targets.length);

    const item = targets[index];

    if (!item) {
      continue;
    }

    const candidate = item.candidate;

    try {
      if (index > 0) {
        await delayBatchSwitch(BATCH_SWITCH_INTERVAL_MS);
      }

      if (options.shouldCancel?.()) {
        cancelled = true;
        break;
      }

      const result = await switchBookSource(item.bookId, {
        sourceId: candidate.sourceId,
        bookUrl: candidate.bookUrl,
        type: candidate.type,
      });
      items.push({
        bookId: item.bookId,
        title: item.title,
        sourceName: candidate.sourceName,
        ok: true,
        message: `已切换到「${candidate.sourceName}」，共 ${result.chapterCount} 章`,
      });
    } catch (error) {
      items.push({
        bookId: item.bookId,
        title: item.title,
        sourceName: candidate.sourceName,
        ok: false,
        message: getErrorMessage(error),
      });
    }
  }

  options.onProgress?.(items.length, targets.length);

  const succeeded = items.filter((item) => item.ok).length;

  return {
    succeeded,
    failed: items.length - succeeded,
    items,
    total: targets.length,
    remaining: targets.length - items.length,
    cancelled,
  };
}
