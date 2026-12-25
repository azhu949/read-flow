/**
 * Legado 兼容备份文件。
 *
 * 导出遵循 Legado 备份 zip 的结构（bookshelf.json / bookSource.json / ...），
 * 安卓端可以直接恢复；解析时对缺失字段保持宽容，单条损坏只跳过该条，
 * 不因为一条脏数据让整包恢复失败。
 *
 * ReadFlow 自身的划线、阅读设置与规则顺序放在额外的 readflow.json 里，
 * Legado 恢复时会忽略这个文件，本应用恢复时用它补齐 Legado 没有的字段。
 */

import {
  normalizeBookmarkStyle,
  normalizeHighlightColor,
  normalizeHighlightStyle,
  normalizeScrollRatio,
  type Book,
  type BookGroup,
  type Bookmark,
  type BookmarkStyle,
  type ChapterHighlight,
  type ReadingProgress,
} from '@/domain';
import { validateLegadoBookType } from '@/engine/source/legadoConfig';
import type { TxtTocRule } from '@/features/local-books/txt/tocRules';
import type { DictRule } from '@/services/dictRules';
import type { HighlightTagRule } from '@/services/highlightTagRules';
import type { ReplaceRule } from '@/services/replaceRules';
import type { RssFavoriteArticle } from '@/services/rssFavorites';
import type { RssSource } from '@/services/rssSources';

export const LEGADO_FILE_NAMES = {
  bookshelf: 'bookshelf.json',
  bookSources: 'bookSource.json',
  bookGroups: 'bookGroup.json',
  bookmarks: 'bookmark.json',
  readRecords: 'readRecord.json',
  replaceRules: 'replaceRule.json',
  txtTocRules: 'txtTocRule.json',
  dictRules: 'dictRule.json',
  highlightTagRules: 'readflowHighlightTagRule.json',
  rssSources: 'rssSources.json',
  rssStars: 'rssStar.json',
  readflow: 'readflow.json',
} as const;

/** 旧版 ReadFlow 曾把本应用格式写入 Legado 的 highlightTagRule.json，仅在恢复时兼容读取 */
export const LEGACY_HIGHLIGHT_TAG_RULE_FILE_NAME = 'highlightTagRule.json';

/** 可以在备份里带出的 app_settings 前缀；WebDAV 凭据永远不写入备份 */
const BACKUP_SETTING_PREFIXES = [
  'preferences.',
  'replace.',
  'txt.',
  'dict.',
  'reader.',
  'rss.',
  // 书源订阅是完整键，不能写成 'source.'：source.session.* 存书源登录信息与 Cookie，
  // 用命名空间前缀会把凭据一起写进明文备份
  'source.subscriptions',
] as const;

export function isBackupSettingKey(key: string): boolean {
  if (key.startsWith('webdav.')) {
    return false;
  }

  // RSS 源会话与文章变量可能保存登录凭据或临时 token，不随明文备份导出
  if (key.startsWith('rss.session.') || key === 'rss.articleVariables') {
    return false;
  }

  return BACKUP_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** 恢复时同样只接受这些前缀，避免备份文件覆盖 WebDAV 一类的设备配置 */
export function isRestorableSettingKey(key: string): boolean {
  return isBackupSettingKey(key);
}

export function legadoBookUrl(book: Book): string {
  if (book.localPath) {
    return book.localPath;
  }

  if (book.originUrl) {
    return book.originUrl;
  }

  return `readflow://book/${book.id}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function readNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);

    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return fallback;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readJsonArray(raw: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(raw);

    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Legado 的分组 ID 是 2 的幂位掩码；本应用导出时按分组顺序分配一位 */
function legacyGroupIdAt(index: number): number {
  return 2 ** index;
}

const LEGACY_GROUP_IDS_BITMASK = (ids: readonly number[]): boolean => {
  const positive = ids.filter((id) => id > 0);

  return positive.length > 0 && positive.every((id) => Number.isInteger(Math.log2(id)));
};

/**
 * 把备份里的分组值解析为分组名。
 * Legado 的 Book.group 是位掩码，属于多个分组时降级取第一个匹配项；
 * 旧版 ReadFlow 备份使用连续序号，按精确值匹配。
 */
export function resolveLegacyGroupName(
  groupValue: number,
  groupNamesById: ReadonlyMap<number, string>,
): string | null {
  if (!(groupValue > 0) || groupNamesById.size === 0) {
    return null;
  }

  if (!LEGACY_GROUP_IDS_BITMASK(Array.from(groupNamesById.keys()))) {
    return groupNamesById.get(groupValue) ?? null;
  }

  for (const [legacyId, name] of groupNamesById) {
    if (legacyId > 0 && Math.floor(groupValue / legacyId) % 2 === 1) {
      return name;
    }
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* 书架                                                                        */
/* -------------------------------------------------------------------------- */

export interface BackupShelfBook {
  book: Book;
  progress: ReadingProgress | null;
  /** 当前阅读章节标题，Legado 用它显示「读至 xxx」 */
  chapterTitle: string | null;
  sourceUrl: string | null;
  sourceName: string | null;
  groupName: string | null;
}

export interface LegacyBookItem {
  bookUrl: string;
  sourceType: number | null;
  tocUrl: string | null;
  kind: string | null;
  origin: string;
  originName: string;
  name: string;
  author: string;
  coverUrl: string | null;
  intro: string | null;
  /** Legado 分组 id，0 表示未分组 */
  groupId: number;
  latestChapterTitle: string | null;
  totalChapterNum: number;
  durChapterIndex: number;
  durChapterPos: number;
  durChapterTime: number;
  wordCount: number | null;
  isLocal: boolean;
}

export function buildBookshelfJson(
  items: readonly BackupShelfBook[],
  groups: readonly BookGroup[],
): string {
  const groupIds = new Map<string, number>();

  groups.forEach((group, index) => {
    groupIds.set(group.name, legacyGroupIdAt(index));
  });

  const payload = items.map(
    ({ book, progress, chapterTitle, sourceUrl, sourceName, groupName }) => {
      const isLocal = book.format === 'txt' || book.format === 'epub';

      return {
        bookUrl: legadoBookUrl(book),
        tocUrl: book.tocUrl ?? '',
        origin: isLocal
          ? 'loc_book'
          : (sourceUrl ?? (book.format === 'rss' ? (book.originUrl ?? '') : '')),
        originName: sourceName ?? (isLocal ? book.title : ''),
        name: book.title,
        author: book.author ?? '',
        kind: book.kind ?? null,
        customTag: null,
        seriesId: null,
        seriesOrder: 0,
        coverUrl: book.coverUrl,
        customCoverUrl: null,
        intro: book.intro,
        customIntro: null,
        remark: null,
        charset: null,
        // Legado 的 BookType：8 = 文本，256 = 本地书
        type: isLocal ? 264 : (validateLegadoBookType(book.sourceType) ?? 8),
        group: groupName ? (groupIds.get(groupName) ?? 0) : 0,
        isPrivate: false,
        latestChapterTitle: book.latestChapterTitle,
        latestChapterTime: book.updatedAt,
        lastCheckTime: book.updatedAt,
        lastCheckCount: book.newChapterCount,
        totalChapterNum: book.totalChapters,
        durChapterTitle: chapterTitle,
        durChapterIndex: progress?.chapterIndex ?? 0,
        durChapterPos: progress?.characterOffset ?? 0,
        durChapterTime: progress?.updatedAt ?? book.lastReadAt ?? 0,
        wordCount: book.wordCount === null ? '0' : String(book.wordCount),
        canUpdate: book.format === 'online',
        disableReadRecord: false,
        order: 0,
        originOrder: 0,
        variable: null,
        readConfig: null,
        syncTime: 0,
        listIntro: null,
      };
    },
  );

  return JSON.stringify(payload, null, 2);
}

export function parseBookshelfJson(raw: string): LegacyBookItem[] {
  return readJsonArray(raw).flatMap((item): LegacyBookItem[] => {
    const record = asRecord(item);

    if (!record) {
      return [];
    }

    const name = readString(record.name).trim();
    const bookUrl = readString(record.bookUrl).trim();

    if (!name || !bookUrl) {
      return [];
    }

    return [
      {
        bookUrl,
        sourceType: validateLegadoBookType(readNumber(record.type, 0)),
        kind: readOptionalString(record.kind),
        tocUrl: readOptionalString(record.tocUrl),
        origin: readString(record.origin),
        originName: readString(record.originName),
        name,
        author: readString(record.author),
        coverUrl: readOptionalString(record.coverUrl),
        intro: readOptionalString(record.intro),
        groupId: Math.max(0, Math.round(readNumber(record.group, 0))),
        latestChapterTitle: readOptionalString(record.latestChapterTitle),
        totalChapterNum: Math.max(0, Math.round(readNumber(record.totalChapterNum, 0))),
        durChapterIndex: Math.max(0, Math.round(readNumber(record.durChapterIndex, 0))),
        durChapterPos: Math.max(0, Math.round(readNumber(record.durChapterPos, 0))),
        durChapterTime: Math.max(0, Math.round(readNumber(record.durChapterTime, 0))),
        wordCount:
          readNumber(record.wordCount, -1) >= 0
            ? Math.round(readNumber(record.wordCount, 0))
            : null,
        isLocal: readString(record.origin) === 'loc_book' || readString(record.origin) === 'local',
      },
    ];
  });
}

/* -------------------------------------------------------------------------- */
/* 书架分组                                                                    */
/* -------------------------------------------------------------------------- */

export interface LegacyBookGroup {
  legacyId: number;
  name: string;
  order: number;
}

export function buildBookGroupsJson(groups: readonly BookGroup[]): string {
  return JSON.stringify(
    groups.map((group, index) => ({
      groupId: legacyGroupIdAt(index),
      groupName: group.name,
      cover: null,
      order: index,
      enableRefresh: true,
      show: true,
      bookSort: -1,
      isPrivate: false,
    })),
    null,
    2,
  );
}

export function parseBookGroupsJson(raw: string): LegacyBookGroup[] {
  return readJsonArray(raw).flatMap((item, index): LegacyBookGroup[] => {
    const record = asRecord(item);

    if (!record) {
      return [];
    }

    const name = readString(record.groupName).trim();

    if (!name) {
      return [];
    }

    return [
      {
        legacyId: Math.round(readNumber(record.groupId, legacyGroupIdAt(index))),
        name,
        order: Math.round(readNumber(record.order, index)),
      },
    ];
  });
}

/* -------------------------------------------------------------------------- */
/* 书签                                                                        */
/* -------------------------------------------------------------------------- */

export interface BackupBookmark {
  bookmark: Bookmark;
  bookTitle: string;
  bookAuthor: string | null;
  bookUrl: string;
  chapterTitle: string | null;
}

export interface LegacyBookmarkItem {
  bookName: string;
  bookAuthor: string;
  bookUrl: string;
  chapterIndex: number;
  chapterPos: number;
  chapterName: string;
  bookText: string;
  content: string;
  time: number;
  style: BookmarkStyle;
}

export function buildBookmarksJson(items: readonly BackupBookmark[]): string {
  const payload = items.map(({ bookmark, bookTitle, bookAuthor, bookUrl, chapterTitle }) => ({
    time: bookmark.createdAt,
    bookName: bookTitle,
    bookAuthor: bookAuthor ?? '',
    bookUrl,
    chapterIndex: bookmark.chapterIndex,
    chapterPos: bookmark.characterOffset,
    chapterName: chapterTitle ?? '',
    bookText: bookmark.excerpt ?? '',
    content: bookmark.note ?? '',
    style: bookmark.style,
  }));

  return JSON.stringify(payload, null, 2);
}

export function parseBookmarksJson(raw: string): LegacyBookmarkItem[] {
  return readJsonArray(raw).flatMap((item): LegacyBookmarkItem[] => {
    const record = asRecord(item);

    if (!record) {
      return [];
    }

    const bookName = readString(record.bookName).trim();
    const bookUrl = readString(record.bookUrl).trim();

    if (!bookName && !bookUrl) {
      return [];
    }

    return [
      {
        bookName,
        bookAuthor: readString(record.bookAuthor),
        bookUrl,
        chapterIndex: Math.max(0, Math.round(readNumber(record.chapterIndex, 0))),
        chapterPos: Math.max(0, Math.round(readNumber(record.chapterPos, 0))),
        chapterName: readString(record.chapterName),
        bookText: readString(record.bookText),
        content: readString(record.content),
        time: Math.max(0, Math.round(readNumber(record.time, Date.now()))),
        style: normalizeBookmarkStyle(readString(record.style)),
      },
    ];
  });
}

/* -------------------------------------------------------------------------- */
/* 阅读记录                                                                    */
/* -------------------------------------------------------------------------- */

export interface BackupReadRecord {
  bookTitle: string;
  bookAuthor: string | null;
  readMillis: number;
  lastRead: number;
}

export interface LegacyReadRecordItem {
  bookName: string;
  bookAuthor: string;
  readTime: number;
  lastRead: number;
}

export function buildReadRecordsJson(items: readonly BackupReadRecord[]): string {
  return JSON.stringify(
    items.map((item) => ({
      deviceId: 'readflow',
      bookName: item.bookTitle,
      bookAuthor: item.bookAuthor ?? '',
      readTime: Math.max(0, Math.round(item.readMillis)),
      lastRead: Math.max(0, Math.round(item.lastRead)),
    })),
    null,
    2,
  );
}

export function parseReadRecordsJson(raw: string): LegacyReadRecordItem[] {
  return readJsonArray(raw).flatMap((item): LegacyReadRecordItem[] => {
    const record = asRecord(item);

    if (!record) {
      return [];
    }

    const bookName = readString(record.bookName).trim();

    if (!bookName) {
      return [];
    }

    return [
      {
        bookName,
        bookAuthor: readString(record.bookAuthor),
        readTime: Math.max(0, Math.round(readNumber(record.readTime, 0))),
        lastRead: Math.max(0, Math.round(readNumber(record.lastRead, 0))),
      },
    ];
  });
}

/* -------------------------------------------------------------------------- */
/* 规则                                                                        */
/* -------------------------------------------------------------------------- */

export function buildReplaceRulesJson(rules: readonly ReplaceRule[]): string {
  return JSON.stringify(
    rules.map((rule, index) => ({
      id: index + 1,
      name: rule.name,
      group: null,
      pattern: rule.pattern,
      replacement: rule.replacement,
      scope: null,
      scopeTitle: false,
      scopeContent: true,
      excludeScope: null,
      isEnabled: rule.enabled,
      isRegex: rule.isRegex,
      timeoutMillisecond: 3000,
      order: rule.order,
    })),
    null,
    2,
  );
}

export function buildTxtTocRulesJson(rules: readonly TxtTocRule[]): string {
  return JSON.stringify(
    rules.map((rule, index) => ({
      id: index + 1,
      name: rule.name,
      rule: rule.rule,
      replacement: '',
      example: rule.example,
      serialNumber: rule.order,
      enable: rule.enabled,
    })),
    null,
    2,
  );
}

export function buildDictRulesJson(rules: readonly DictRule[]): string {
  return JSON.stringify(
    rules.map((rule) => ({
      name: rule.name,
      urlRule: rule.urlRule,
      showRule: '',
      enabled: rule.enabled,
      sortNumber: rule.order,
    })),
    null,
    2,
  );
}

/**
 * 高亮标签规则使用本应用独立文件名保存，避免占用 Legado 的 highlightTagRule.json：
 * 后者是 title + pattern 的正则规则，安卓端恢复时会整表覆盖。
 */
export function buildHighlightTagRulesJson(rules: readonly HighlightTagRule[]): string {
  return JSON.stringify(
    rules.map((rule) => ({
      name: rule.name,
      tag: rule.tag,
      color: rule.color,
      enabled: rule.enabled,
      order: rule.order,
    })),
    null,
    2,
  );
}

/** 解析替换规则，保留 Legado 的 isEnabled 与 order；空 pattern 丢弃 */
export function parseReplaceRulesJson(raw: string): ReplaceRule[] {
  return readJsonArray(raw).flatMap((item, index): ReplaceRule[] => {
    const record = asRecord(item);

    if (!record) {
      return [];
    }

    const pattern = readString(record.pattern, readString(record.rule)).trim();

    if (!pattern) {
      return [];
    }

    return [
      {
        id: `backup-replace-${index + 1}`,
        name: readString(record.name).slice(0, 120),
        pattern,
        replacement: readString(record.replacement),
        isRegex: readBoolean(record.isRegex, true),
        enabled: readBoolean(record.isEnabled, true),
        order: Math.round(readNumber(record.order, index)),
      },
    ];
  });
}

/** Legado 的 TXT 目录规则字段是 rule 与 replacement；旧版 ReadFlow 导出曾写成 chapterRule，解析时兼容 */
export function parseTxtTocRulesJson(raw: string): unknown[] {
  return readJsonArray(raw).map((item) => {
    const record = asRecord(item);

    if (!record) {
      return item;
    }

    return {
      ...record,
      rule: readString(record.rule, readString(record.chapterRule)),
      example: readString(record.example),
      enabled: readBoolean(record.enable, true),
      order: Math.round(readNumber(record.serialNumber, 0)),
    };
  });
}

export function parseDictRulesJson(raw: string): unknown[] {
  return readJsonArray(raw).map((item, index) => {
    const record = asRecord(item);

    if (!record) {
      return item;
    }

    return {
      ...record,
      enabled: readBoolean(record.enabled, true),
      order: Math.round(readNumber(record.sortNumber, index)),
    };
  });
}

/* -------------------------------------------------------------------------- */
/* RSS                                                                         */
/* -------------------------------------------------------------------------- */

export function buildRssSourcesJson(sources: readonly RssSource[]): string {
  return JSON.stringify(
    sources.map((source) => ({
      sourceUrl: source.sourceUrl,
      sourceName: source.sourceName,
      sourceIcon: source.sourceIcon,
      sourceGroup: source.sourceGroup,
      sourceComment: source.sourceComment,
      variableComment: source.variableComment,
      enabled: source.enabled,
      jsLib: source.jsLib,
      header: JSON.stringify(source.header),
      sortUrl: source.sortUrl,
      singleUrl: source.singleUrl,
      ruleArticles: source.ruleArticles,
      ruleNextPage: source.ruleNextPage,
      ruleTitle: source.ruleTitle,
      rulePubDate: source.rulePubDate,
      ruleDescription: source.ruleDescription,
      ruleImage: source.ruleImage,
      ruleLink: source.ruleLink,
      ruleContent: source.ruleContent,
      charset: source.charset,
      type: source.type,
      customOrder: source.order,
    })),
    null,
    2,
  );
}

export function buildRssStarsJson(favorites: readonly RssFavoriteArticle[]): string {
  return JSON.stringify(
    favorites.map((favorite) => ({
      origin: favorite.sourceId,
      originName: favorite.sourceName,
      sort: '',
      title: favorite.title,
      starTime: favorite.savedAt,
      link: favorite.link,
      pubDate: favorite.pubDate,
      description: favorite.summary,
      content: favorite.body,
      image: favorite.image,
      group: '默认分组',
      variable: null,
      type: 0,
      durPos: 0,
    })),
    null,
    2,
  );
}

export function parseRssStarsJson(raw: string): RssFavoriteArticle[] {
  return readJsonArray(raw).flatMap((item): RssFavoriteArticle[] => {
    const record = asRecord(item);

    if (!record) {
      return [];
    }

    const link = readString(record.link).trim();
    const title = readString(record.title).trim();

    if (!link || !title) {
      return [];
    }

    return [
      {
        link,
        title,
        sourceId: readString(record.origin),
        sourceName: readString(record.originName),
        pubDate: readOptionalString(record.pubDate),
        summary: readOptionalString(record.description),
        body: readOptionalString(record.content),
        image: readOptionalString(record.image),
        savedAt: Math.max(0, Math.round(readNumber(record.starTime, Date.now()))),
      },
    ];
  });
}

/* -------------------------------------------------------------------------- */
/* readflow.json                                                               */
/* -------------------------------------------------------------------------- */

export interface ReadflowBackupHighlight {
  bookUrl: string;
  chapterIndex: number;
  blockIndex: number;
  startOffset: number;
  endOffset: number;
  text: string;
  color: string;
  style: string;
  note: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ReadflowBackupEditedChapter {
  bookUrl: string;
  chapterIndex: number;
  chapterTitle: string;
  content: string;
  cachedAt: number;
}

export interface ReadflowBackupBook {
  bookUrl: string;
  /** 区分真实文本书与旧版 bookshelf.json 固定写入的 type=8。 */
  sourceType?: number | null;
  /** 恢复时用来区分在线书、RSS 书与本地书 */
  format: string;
  /** 阅读状态，纯 Legado 备份没有这个字段 */
  status: string | null;
  /** 收藏标记；旧备份没有该字段时保持现有收藏状态 */
  favorite: boolean | null;
  /** 分页模式下当前章节的页码；滚动阅读或旧备份没有该字段时为 null */
  paragraphIndex: number | null;
  /** 滚动模式下当前章节的滚动比例；分页阅读或旧备份没有该字段时为 null */
  scrollRatio: number | null;
  /** 添加时间；旧备份没有该字段时为 null */
  createdAt: number | null;
}

export interface ReadflowBackupPayload {
  format: 'readflow-backup';
  version: 1;
  createdAt: number;
  /** 备份是否明确提供了可用的 highlights 数据 */
  hasHighlights: boolean;
  settings: Record<string, string>;
  books: ReadflowBackupBook[];
  highlights: ReadflowBackupHighlight[];
  editedChapters: ReadflowBackupEditedChapter[];
}

export interface BackupHighlight {
  highlight: ChapterHighlight;
  bookUrl: string;
}

export function buildReadflowJson(
  settings: Record<string, string>,
  books: readonly ReadflowBackupBook[],
  highlights: readonly BackupHighlight[],
  createdAt: number,
  editedChapters: readonly ReadflowBackupEditedChapter[] = [],
): string {
  const payload: ReadflowBackupPayload = {
    format: 'readflow-backup',
    version: 1,
    createdAt,
    hasHighlights: true,
    settings,
    books: books.map((book) => ({
      bookUrl: book.bookUrl,
      format: book.format,
      sourceType: book.sourceType,
      status: book.status,
      favorite: book.favorite,
      paragraphIndex: book.paragraphIndex,
      scrollRatio: book.scrollRatio,
      createdAt: book.createdAt,
    })),
    highlights: highlights.map(({ highlight, bookUrl }) => ({
      bookUrl,
      chapterIndex: highlight.chapterIndex,
      blockIndex: highlight.blockIndex,
      startOffset: highlight.startOffset,
      endOffset: highlight.endOffset,
      text: highlight.text,
      color: highlight.color,
      style: highlight.style,
      note: highlight.note,
      createdAt: highlight.createdAt,
      updatedAt: highlight.updatedAt,
    })),
    editedChapters: editedChapters.map((chapter) => ({
      bookUrl: chapter.bookUrl,
      chapterIndex: chapter.chapterIndex,
      chapterTitle: chapter.chapterTitle,
      content: chapter.content,
      cachedAt: chapter.cachedAt,
    })),
  };

  return JSON.stringify(payload, null, 2);
}

export function parseReadflowJson(raw: string): ReadflowBackupPayload | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const record = asRecord(parsed);

  if (!record || record.format !== 'readflow-backup' || readNumber(record.version, 0) !== 1) {
    return null;
  }

  const settingsRecord = asRecord(record.settings);
  const settings: Record<string, string> = {};

  if (settingsRecord) {
    Object.entries(settingsRecord).forEach(([key, value]) => {
      if (isRestorableSettingKey(key) && typeof value === 'string') {
        settings[key] = value;
      }
    });
  }

  const highlights = Array.isArray(record.highlights)
    ? record.highlights.flatMap((item): ReadflowBackupHighlight[] => {
        const highlight = asRecord(item);

        if (!highlight) {
          return [];
        }

        const bookUrl = readString(highlight.bookUrl).trim();
        const text = readString(highlight.text);

        if (!bookUrl || !text) {
          return [];
        }

        return [
          {
            bookUrl,
            chapterIndex: Math.max(0, Math.round(readNumber(highlight.chapterIndex, 0))),
            blockIndex: Math.max(0, Math.round(readNumber(highlight.blockIndex, 0))),
            startOffset: Math.max(0, Math.round(readNumber(highlight.startOffset, 0))),
            endOffset: Math.max(0, Math.round(readNumber(highlight.endOffset, 0))),
            text,
            color: normalizeHighlightColor(readString(highlight.color)),
            style: normalizeHighlightStyle(readString(highlight.style)),
            note: readOptionalString(highlight.note),
            createdAt: Math.max(0, Math.round(readNumber(highlight.createdAt, Date.now()))),
            updatedAt: Math.max(0, Math.round(readNumber(highlight.updatedAt, Date.now()))),
          },
        ];
      })
    : [];

  const editedChapters = Array.isArray(record.editedChapters)
    ? record.editedChapters.flatMap((item): ReadflowBackupEditedChapter[] => {
        const chapter = asRecord(item);

        if (!chapter) {
          return [];
        }

        const bookUrl = readString(chapter.bookUrl).trim();
        const content = readString(chapter.content);

        if (!bookUrl || content.length === 0) {
          return [];
        }

        return [
          {
            bookUrl,
            chapterIndex: Math.max(0, Math.round(readNumber(chapter.chapterIndex, 0))),
            chapterTitle: readString(chapter.chapterTitle),
            content,
            cachedAt: Math.max(0, Math.round(readNumber(chapter.cachedAt, Date.now()))),
          },
        ];
      })
    : [];

  const books = Array.isArray(record.books)
    ? record.books.flatMap((item): ReadflowBackupBook[] => {
        const book = asRecord(item);

        if (!book) {
          return [];
        }

        const bookUrl = readString(book.bookUrl).trim();
        const format = readString(book.format).trim();

        return bookUrl && format
          ? [
              {
                bookUrl,
                format,
                sourceType: validateLegadoBookType(book.sourceType),
                status: readOptionalString(book.status),
                favorite: typeof book.favorite === 'boolean' ? book.favorite : null,
                paragraphIndex:
                  readNumber(book.paragraphIndex, -1) >= 0
                    ? Math.max(0, Math.round(readNumber(book.paragraphIndex, 0)))
                    : null,
                scrollRatio:
                  readNumber(book.scrollRatio, -1) >= 0
                    ? normalizeScrollRatio(book.scrollRatio)
                    : null,
                createdAt:
                  readNumber(book.createdAt, -1) >= 0
                    ? Math.max(0, Math.round(readNumber(book.createdAt, 0)))
                    : null,
              },
            ]
          : [];
      })
    : [];

  return {
    format: 'readflow-backup',
    version: 1,
    createdAt: Math.max(0, Math.round(readNumber(record.createdAt, Date.now()))),
    hasHighlights:
      Array.isArray(record.highlights) && (record.highlights.length === 0 || highlights.length > 0),
    settings,
    books,
    highlights,
    editedChapters,
  };
}
