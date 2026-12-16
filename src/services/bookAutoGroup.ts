import { createRepositories, getDatabase } from '@/database';
import type { Book } from '@/domain';
import { AppError, toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';

/**
 * 书架自动分组。
 *
 * 只处理未分组书籍（books.group_id IS NULL），内置三类本地规则，
 * 同一本书按 系列 > 来源 > 字数 的顺序匹配第一条命中的规则：
 * 1. 系列：识别书名里的分卷/序号后缀，同系列至少 2 本才归为一组；
 * 2. 来源：在线书按书源名称，本地书归「本地书籍」，RSS 书归「RSS 订阅」；
 * 3. 字数：按 30 万 / 100 万 / 200 万分档。
 * 方案先在页面预览，确认后才创建或复用分组并写回 books.group_id。
 */

export type AutoGroupRuleKey = 'series' | 'source' | 'wordCount';

export interface AutoGroupRuleFlags {
  series: boolean;
  source: boolean;
  wordCount: boolean;
}

export const AUTO_GROUP_RULES: readonly AutoGroupRuleKey[] = ['series', 'source', 'wordCount'];

export const AUTO_GROUP_RULE_LABELS: Record<AutoGroupRuleKey, string> = {
  series: '按系列',
  source: '按来源',
  wordCount: '按字数',
};

export const AUTO_GROUP_RULE_DESCRIPTIONS: Record<AutoGroupRuleKey, string> = {
  series: '识别书名里的分卷或序号后缀，同一系列至少 2 本才建组',
  source: '在线书按书源名称归类，本地书籍与 RSS 订阅各自成组',
  wordCount: '按 30 万 / 100 万 / 200 万字分为四档',
};

export const DEFAULT_AUTO_GROUP_RULES: AutoGroupRuleFlags = {
  series: true,
  source: true,
  wordCount: true,
};

export interface AutoGroupBookInput {
  id: string;
  title: string;
  format: Book['format'];
  sourceId: string | null;
  sourceName: string | null;
  wordCount: number | null;
}

export interface AutoGroupPlanGroup {
  name: string;
  rule: AutoGroupRuleKey;
  bookIds: string[];
  bookTitles: string[];
  /** 书架里已有同名分组，应用时复用而不是新建 */
  existing: boolean;
}

export interface AutoGroupPlanUnassigned {
  bookId: string;
  title: string;
}

export interface AutoGroupPlan {
  totalBooks: number;
  ungroupedBooks: number;
  groupedBooks: number;
  groups: AutoGroupPlanGroup[];
  unassigned: AutoGroupPlanUnassigned[];
}

export interface AutoGroupApplyResult {
  createdGroups: number;
  reusedGroups: number;
  updatedBooks: number;
  skippedBooks: number;
}

interface AutoGroupCountsRow {
  total: number;
  ungrouped: number;
  grouped: number;
}

interface AutoGroupBookRow {
  id: string;
  title: string;
  format: string;
  source_id: string | null;
  source_name: string | null;
  word_count: number | null;
}

interface DraftGroup {
  name: string;
  rule: AutoGroupRuleKey;
  bookIds: string[];
  bookTitles: string[];
}

const MAX_GROUP_NAME_LENGTH = 40;

const RULE_ORDER: Record<AutoGroupRuleKey, number> = {
  series: 0,
  source: 1,
  wordCount: 2,
};

const WORD_COUNT_TIERS: readonly { name: string; max: number | null }[] = [
  { name: '30万字以下', max: 300_000 },
  { name: '30-100万字', max: 1_000_000 },
  { name: '100-200万字', max: 2_000_000 },
  { name: '200万字以上', max: null },
];

const WORD_COUNT_TIER_RANKS = new Map(WORD_COUNT_TIERS.map((tier, index) => [tier.name, index]));

/**
 * 书名分卷/序号后缀。命中后第一组捕获内容就是系列名。
 * 只处理明确的卷次写法，避免把普通副标题或纯数字书名拆错。
 */
const SERIES_SUFFIX_PATTERNS: readonly RegExp[] = [
  /^(.+?)[\s·•\-_:：]*第\s*[0-9０-９一二三四五六七八九十百千零两]+\s*[部卷册集季篇]\s*$/,
  /^(.+?)[\s·•\-_:：]*(?:卷|卷之|Vol\.?|Volume)\s*[0-9０-９一二三四五六七八九十百千零两]+\s*$/i,
  /^(.+?)[\s·•\-_:：]+(?:上|中|下)(?:册|卷|部)?\s*$/,
  /^(.+?)\s*[（(\[【]\s*(?:第\s*)?[0-9０-９一二三四五六七八九十百千零两]+\s*[部卷册集季篇]?\s*[）)\]】]\s*$/,
  /^(.+?)\s*[（(\[【]\s*(?:上|中|下|续集?)\s*[）)\]】]\s*$/,
  /^(.+?)[\s·•\-_:：]+\s*[0-9０-９]+\s*$/,
];

/** 从书名提取系列名；无法可靠识别时返回 null */
export function extractSeriesBase(title: string): string | null {
  const trimmed = title.trim();

  if (!trimmed) {
    return null;
  }

  for (const pattern of SERIES_SUFFIX_PATTERNS) {
    const match = trimmed.match(pattern);

    if (!match) {
      continue;
    }

    const base = (match[1] ?? '').trim().replace(/[\s·•\-_:：]+$/g, '');
    const meaningful = base.replace(/[\s0-9０-９·•\-_:：()（）[\]【】]/g, '');

    if (!base || base === trimmed || meaningful.length < 2) {
      continue;
    }

    return base.slice(0, MAX_GROUP_NAME_LENGTH);
  }

  return null;
}

function resolveWordCountGroup(wordCount: number | null): string | null {
  if (wordCount === null || wordCount <= 0) {
    return null;
  }

  const tier = WORD_COUNT_TIERS.find((item) => item.max === null || wordCount < item.max);
  return tier?.name ?? null;
}

function resolveSourceGroupName(book: AutoGroupBookInput): string | null {
  if (book.format === 'txt' || book.format === 'epub') {
    return '本地书籍';
  }

  if (book.format === 'rss') {
    return 'RSS 订阅';
  }

  const name = book.sourceName?.trim();
  return name ? name.slice(0, MAX_GROUP_NAME_LENGTH) : null;
}

/**
 * 计算每本书的系列归属。
 * 先收集带分卷后缀的书名，再把书名正好等于系列名的书并入同一系列；
 * 同系列不足 2 本时不认定，避免把孤立书名误判成系列。
 */
function collectSeriesAssignments(books: readonly AutoGroupBookInput[]): Map<string, string> {
  const bases = new Map<string, string>();
  const members = new Map<string, AutoGroupBookInput[]>();
  const perBook = new Map<string, string>();

  const addMember = (key: string, book: AutoGroupBookInput) => {
    const list = members.get(key);

    if (list) {
      list.push(book);
    } else {
      members.set(key, [book]);
    }
  };

  for (const book of books) {
    const base = extractSeriesBase(book.title);

    if (!base) {
      continue;
    }

    const key = base.toLowerCase();
    bases.set(key, base);
    perBook.set(book.id, base);
    addMember(key, book);
  }

  for (const book of books) {
    if (perBook.has(book.id)) {
      continue;
    }

    const key = book.title.trim().toLowerCase();
    const base = bases.get(key);

    if (!base) {
      continue;
    }

    perBook.set(book.id, base);
    addMember(key, book);
  }

  const validKeys = new Set<string>();

  for (const [key, list] of members) {
    if (list.length >= 2) {
      validKeys.add(key);
    }
  }

  const assignments = new Map<string, string>();

  for (const [bookId, base] of perBook) {
    if (validKeys.has(base.toLowerCase())) {
      assignments.set(bookId, base);
    }
  }

  return assignments;
}

export interface BuildAutoGroupPlanInput {
  books: readonly AutoGroupBookInput[];
  options: AutoGroupRuleFlags;
  existingGroupNames: readonly string[];
  totalBooks: number;
  groupedBooks: number;
}

/** 根据未分组书籍与启用的规则生成分组方案（纯计算，不读写数据库） */
export function buildAutoGroupPlan(input: BuildAutoGroupPlanInput): AutoGroupPlan {
  const { books, options, existingGroupNames, totalBooks, groupedBooks } = input;
  const drafts = new Map<string, DraftGroup>();
  const unassigned: AutoGroupPlanUnassigned[] = [];
  const seriesAssignments = options.series
    ? collectSeriesAssignments(books)
    : new Map<string, string>();
  const existingKeys = new Set(
    existingGroupNames.map((name) => name.trim().toLowerCase()).filter((name) => name.length > 0),
  );

  const addBook = (rule: AutoGroupRuleKey, rawName: string, book: AutoGroupBookInput): void => {
    const name = rawName.trim().slice(0, MAX_GROUP_NAME_LENGTH);

    if (!name) {
      unassigned.push({ bookId: book.id, title: book.title });
      return;
    }

    const key = name.toLowerCase();
    const existing = drafts.get(key);

    if (existing) {
      existing.bookIds.push(book.id);
      existing.bookTitles.push(book.title);
      return;
    }

    drafts.set(key, {
      name,
      rule,
      bookIds: [book.id],
      bookTitles: [book.title],
    });
  };

  for (const book of books) {
    let matched = false;

    if (options.series) {
      const series = seriesAssignments.get(book.id);

      if (series) {
        addBook('series', series, book);
        matched = true;
      }
    }

    if (!matched && options.source) {
      const source = resolveSourceGroupName(book);

      if (source) {
        addBook('source', source, book);
        matched = true;
      }
    }

    if (!matched && options.wordCount) {
      const tier = resolveWordCountGroup(book.wordCount);

      if (tier) {
        addBook('wordCount', tier, book);
        matched = true;
      }
    }

    if (!matched) {
      unassigned.push({ bookId: book.id, title: book.title });
    }
  }

  const groups = Array.from(drafts.values())
    .map<AutoGroupPlanGroup>((draft) => ({
      name: draft.name,
      rule: draft.rule,
      bookIds: draft.bookIds,
      bookTitles: draft.bookTitles,
      existing: existingKeys.has(draft.name.toLowerCase()),
    }))
    .sort((left, right) => {
      const ruleDiff = RULE_ORDER[left.rule] - RULE_ORDER[right.rule];

      if (ruleDiff !== 0) {
        return ruleDiff;
      }

      if (left.rule === 'wordCount' && right.rule === 'wordCount') {
        const rankDiff =
          (WORD_COUNT_TIER_RANKS.get(left.name) ?? 99) -
          (WORD_COUNT_TIER_RANKS.get(right.name) ?? 99);

        if (rankDiff !== 0) {
          return rankDiff;
        }
      }

      if (left.bookIds.length !== right.bookIds.length) {
        return right.bookIds.length - left.bookIds.length;
      }

      return left.name.localeCompare(right.name);
    });

  return {
    totalBooks,
    ungroupedBooks: books.length,
    groupedBooks,
    groups,
    unassigned,
  };
}

/** 读取当前未分组书籍与已有分组，生成预览方案 */
export async function loadAutoGroupPlan(options: AutoGroupRuleFlags): Promise<AutoGroupPlan> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const [counts, rows, groups] = await Promise.all([
      db.getFirstAsync<AutoGroupCountsRow>(
        `SELECT
           (SELECT COUNT(*) FROM books) AS total,
           (SELECT COUNT(*) FROM books WHERE group_id IS NULL) AS ungrouped,
           (SELECT COUNT(*) FROM books WHERE group_id IS NOT NULL) AS grouped`,
      ),
      db.getAllAsync<AutoGroupBookRow>(
        `SELECT b.id, b.title, b.format, b.source_id, b.word_count, s.name AS source_name
         FROM books b
         LEFT JOIN book_sources s ON s.id = b.source_id
         WHERE b.group_id IS NULL
         ORDER BY b.title COLLATE NOCASE ASC, b.id ASC`,
      ),
      repositories.groups.list(),
    ]);

    const books: AutoGroupBookInput[] = rows.map((row) => ({
      id: row.id,
      title: row.title,
      format: row.format as Book['format'],
      sourceId: row.source_id,
      sourceName: row.source_name,
      wordCount: row.word_count,
    }));

    return buildAutoGroupPlan({
      books,
      options,
      existingGroupNames: groups.map((group) => group.name),
      totalBooks: counts?.total ?? 0,
      groupedBooks: counts?.grouped ?? 0,
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '生成自动分组方案失败');
  }
}

/**
 * 应用预览方案。
 * 已有同名分组直接复用；写回时带 group_id IS NULL 条件，
 * 保证已有分组归属不会被覆盖，预览后被手动移动的书也会跳过。
 */
export async function applyAutoGroupPlan(plan: AutoGroupPlan): Promise<AutoGroupApplyResult> {
  const activeGroups = plan.groups.filter((group) => group.bookIds.length > 0);

  if (activeGroups.length === 0) {
    throw new AppError('VALIDATION_FAILED', '没有可应用的自动分组');
  }

  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const now = Date.now();
    let createdGroups = 0;
    let reusedGroups = 0;
    let updatedBooks = 0;
    let skippedBooks = 0;

    await db.withTransactionAsync(async () => {
      const existing = await repositories.groups.list();
      const byName = new Map(existing.map((group) => [group.name.trim().toLowerCase(), group]));
      let nextSortOrder = existing.reduce((max, group) => Math.max(max, group.sortOrder), -1) + 1;

      for (const planGroup of activeGroups) {
        const name = planGroup.name.trim().slice(0, MAX_GROUP_NAME_LENGTH);
        const key = name.toLowerCase();
        let group = byName.get(key);

        if (group) {
          reusedGroups += 1;
        } else {
          group = {
            id: createId('group'),
            name,
            sortOrder: nextSortOrder,
            createdAt: now,
            updatedAt: now,
          };
          nextSortOrder += 1;
          await repositories.groups.save(group);
          byName.set(key, group);
          createdGroups += 1;
        }

        for (const bookId of planGroup.bookIds) {
          const result = await db.runAsync(
            'UPDATE books SET group_id = ?, updated_at = ? WHERE id = ? AND group_id IS NULL',
            [group.id, now, bookId],
          );

          if (result.changes > 0) {
            updatedBooks += 1;
          } else {
            skippedBooks += 1;
          }
        }
      }
    });

    return { createdGroups, reusedGroups, updatedBooks, skippedBooks };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'DATABASE_QUERY_FAILED', '应用自动分组失败');
  }
}
