import { createRepositories, getDatabase } from '@/database';
import { requestText } from '@/engine/network/client';
import { createId } from '@/utils/id';

/**
 * RSS 订阅源。
 *
 * 字段与 Legado 的 RssSource 对齐：sourceUrl / sourceName / sortUrl /
 * ruleArticles / ruleTitle / ruleLink / ruleContent 等，便于直接导入
 * Legado 的订阅源文件。规则为空时按标准 RSS/Atom 解析。
 *
 * 与其它规则一致存 app_settings 的 JSON，不新增表、不升数据库版本。
 */

const SOURCES_KEY = 'rss.sources';
export const RSS_SOURCE_LIMIT = 100;
const MAX_NAME_LENGTH = 80;
const MAX_URL_LENGTH = 2000;
const MAX_RULE_LENGTH = 4000;
const MAX_COMMENT_LENGTH = 400;
const MAX_VARIABLE_COMMENT_LENGTH = 2000;
const MAX_IMPORT_CHARS = 4_000_000;
/** 解码前的字节上限：content-length 超限时直接拒绝，避免先缓冲整个响应 */
const MAX_IMPORT_BYTES = 4_000_000;

export interface RssSource {
  id: string;
  /** 源地址：标准 feed 地址或站点首页 */
  sourceUrl: string;
  sourceName: string;
  sourceIcon: string;
  sourceGroup: string;
  sourceComment: string;
  /** 源变量说明，对应 Legado 的 variableComment */
  variableComment: string;
  enabled: boolean;
  /** 分类/列表页地址，留空使用 sourceUrl */
  sortUrl: string;
  /** 单 URL 源，没有分类列表 */
  singleUrl: boolean;
  /** 列表规则；为空时走标准 RSS/Atom 解析 */
  ruleArticles: string;
  ruleNextPage: string;
  ruleTitle: string;
  rulePubDate: string;
  ruleDescription: string;
  ruleImage: string;
  ruleLink: string;
  /** 正文规则，为空时优先使用 feed 自带正文或描述 */
  ruleContent: string;
  header: Record<string, string>;
  charset: string;
  jsLib: string;
  /** 0 网页，1 图片，2 视频；当前只按网页文章处理 */
  type: number;
  order: number;
}

export interface RssSourceDraft {
  sourceUrl: string;
  sourceName: string;
  sourceIcon: string;
  sourceGroup: string;
  sourceComment: string;
  variableComment: string;
  sortUrl: string;
  singleUrl: boolean;
  ruleArticles: string;
  ruleNextPage: string;
  ruleTitle: string;
  rulePubDate: string;
  ruleDescription: string;
  ruleImage: string;
  ruleLink: string;
  ruleContent: string;
  header: Record<string, string>;
  charset: string;
  jsLib: string;
  type: number;
  /** 不填表示启用 */
  enabled?: boolean;
}

export const RSS_SOURCE_FIELD_DEFAULTS: Omit<RssSourceDraft, 'sourceUrl'> = {
  sourceName: '',
  sourceIcon: '',
  sourceGroup: '',
  sourceComment: '',
  variableComment: '',
  sortUrl: '',
  singleUrl: false,
  ruleArticles: '',
  ruleNextPage: '',
  ruleTitle: '',
  rulePubDate: '',
  ruleDescription: '',
  ruleImage: '',
  ruleLink: '',
  ruleContent: '',
  header: {},
  charset: '',
  jsLib: '',
  type: 0,
};

export function createEmptyRssSource(): RssSource {
  return {
    id: createId('rss'),
    sourceUrl: '',
    ...RSS_SOURCE_FIELD_DEFAULTS,
    enabled: true,
    order: 0,
  };
}

export function isValidRssSourceUrl(value: string): boolean {
  return /^https?:\/\/\S+/i.test(value.trim());
}

function readText(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** header 在 Legado 导出里是 JSON 字符串，本地存对象 */
export function parseRssHeader(value: unknown): Record<string, string> {
  let source: unknown = value;

  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      return {};
    }
  }

  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return {};
  }

  const headers: Record<string, string> = {};

  Object.entries(source as Record<string, unknown>).forEach(([key, item]) => {
    if (item === null || item === undefined) {
      return;
    }

    const name = key.trim();

    if (!name) {
      return;
    }

    headers[name] = String(item);
  });

  return headers;
}

/** 归一化导入的规则字段，兼容 enable 与 enabled 两种写法 */
export interface NormalizeRssSourceOptions {
  /**
   * 导入时与编辑页保持同样校验：填了列表规则就必须同时给出标题与链接规则，
   * 否则解析列表时条目会被全部丢弃，用户只看到空列表。
   */
  requireRuleFields?: boolean;
}

export function normalizeRssSourceDraft(
  value: unknown,
  options: NormalizeRssSourceOptions = {},
): RssSourceDraft | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const sourceUrl = readText(record.sourceUrl ?? record.url, MAX_URL_LENGTH);

  if (!isValidRssSourceUrl(sourceUrl)) {
    return null;
  }

  const draft: RssSourceDraft = {
    sourceUrl,
    sourceName: readText(record.sourceName ?? record.name, MAX_NAME_LENGTH) || sourceUrl,
    sourceIcon: readText(record.sourceIcon ?? record.icon, MAX_URL_LENGTH),
    sourceGroup: readText(record.sourceGroup ?? record.group, MAX_NAME_LENGTH),
    sourceComment: readText(record.sourceComment ?? record.comment, MAX_COMMENT_LENGTH),
    variableComment: readText(record.variableComment, MAX_VARIABLE_COMMENT_LENGTH),
    sortUrl: readText(record.sortUrl, MAX_URL_LENGTH),
    singleUrl: readBoolean(record.singleUrl, false),
    ruleArticles: readText(record.ruleArticles, MAX_RULE_LENGTH),
    ruleNextPage: readText(record.ruleNextPage, MAX_RULE_LENGTH),
    ruleTitle: readText(record.ruleTitle, MAX_RULE_LENGTH),
    rulePubDate: readText(record.rulePubDate, MAX_RULE_LENGTH),
    ruleDescription: readText(record.ruleDescription, MAX_RULE_LENGTH),
    ruleImage: readText(record.ruleImage, MAX_RULE_LENGTH),
    ruleLink: readText(record.ruleLink, MAX_RULE_LENGTH),
    ruleContent: readText(record.ruleContent, MAX_RULE_LENGTH),
    header: parseRssHeader(record.header),
    charset: readText(record.charset, 40),
    jsLib: typeof record.jsLib === 'string' ? record.jsLib.slice(0, 200_000) : '',
    type: readNumber(record.type, 0),
    enabled: record.enabled !== false && record.enable !== false,
  };

  if (options.requireRuleFields && draft.ruleArticles && (!draft.ruleTitle || !draft.ruleLink)) {
    return null;
  }

  return draft;
}

/** 归一化规则列表：丢弃非法地址、按 order 排序、按 sourceUrl 去重 */
export function normalizeRssSources(value: unknown): RssSource[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set<string>();

  return value
    .flatMap((item, index): RssSource[] => {
      if (!item || typeof item !== 'object') {
        return [];
      }

      const record = item as Record<string, unknown>;
      const draft = normalizeRssSourceDraft(record);

      if (!draft || seen.has(draft.sourceUrl)) {
        return [];
      }

      seen.add(draft.sourceUrl);

      return [
        {
          id: typeof record.id === 'string' && record.id.length > 0 ? record.id : createId('rss'),
          sourceUrl: draft.sourceUrl,
          sourceName: draft.sourceName,
          sourceIcon: draft.sourceIcon,
          sourceGroup: draft.sourceGroup,
          sourceComment: draft.sourceComment,
          variableComment: draft.variableComment,
          enabled: draft.enabled ?? true,
          sortUrl: draft.sortUrl,
          singleUrl: draft.singleUrl,
          ruleArticles: draft.ruleArticles,
          ruleNextPage: draft.ruleNextPage,
          ruleTitle: draft.ruleTitle,
          rulePubDate: draft.rulePubDate,
          ruleDescription: draft.ruleDescription,
          ruleImage: draft.ruleImage,
          ruleLink: draft.ruleLink,
          ruleContent: draft.ruleContent,
          header: draft.header,
          charset: draft.charset,
          jsLib: draft.jsLib,
          type: draft.type,
          order: readNumber(record.order, index),
        },
      ];
    })
    .sort((left, right) => left.order - right.order)
    .slice(0, RSS_SOURCE_LIMIT)
    .map((source, index) => ({ ...source, order: index }));
}

/**
 * 订阅源模块缓存。
 *
 * 阅读器每加载一章都要按 originUrl 找源，自动缓存还会连续加载多章；
 * 每次都重新读 app_settings 并 JSON.parse 全部源（含上限 200KB 的 jsLib）
 * 在源较多时开销明显。写入路径 saveRssSources 成功后同步更新缓存。
 */
let sourcesCache: RssSource[] | null = null;

/**
 * 读取订阅源。
 *
 * 没有记录时返回空数组；读取失败或 JSON 损坏必须抛错，
 * 不能当成「用户没有任何订阅源」，否则后续写入会用空数组覆盖真实数据。
 */
export async function loadRssSources(): Promise<RssSource[]> {
  if (sourcesCache) {
    return [...sourcesCache];
  }

  const db = await getDatabase();
  const repositories = createRepositories(db);
  const raw = await repositories.settings.get(SOURCES_KEY);

  if (raw === null) {
    sourcesCache = [];

    return [];
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('订阅源数据已损坏，已阻止读取与覆盖写入');
  }

  if (!Array.isArray(parsed)) {
    throw new Error('订阅源数据格式异常，已阻止读取与覆盖写入');
  }

  const sources = normalizeRssSources(parsed);
  sourcesCache = sources;

  return [...sources];
}

/** 写入订阅源；失败必须向上抛出，避免 UI 误报保存成功 */
export async function saveRssSources(sources: readonly RssSource[]): Promise<void> {
  const db = await getDatabase();
  const repositories = createRepositories(db);

  await repositories.settings.set(
    SOURCES_KEY,
    JSON.stringify(
      sources.map((source) => ({
        id: source.id,
        sourceUrl: source.sourceUrl,
        sourceName: source.sourceName,
        sourceIcon: source.sourceIcon,
        sourceGroup: source.sourceGroup,
        sourceComment: source.sourceComment,
        variableComment: source.variableComment,
        enabled: source.enabled,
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
        header: source.header,
        charset: source.charset,
        jsLib: source.jsLib,
        type: source.type,
        order: source.order,
      })),
    ),
  );

  sourcesCache = sources.map((source) => ({ ...source }));
}

/** 按 feed 地址查源，RSS 转书籍的正文按需抓取依赖它 */
export async function findRssSourceByUrl(sourceUrl: string): Promise<RssSource | null> {
  const target = sourceUrl.trim();

  if (!target) {
    return null;
  }

  const sources = await loadRssSources();

  return sources.find((source) => source.sourceUrl === target) ?? null;
}

/**
 * 解析导入的订阅源文本。
 *
 * 兼容 Legado 导出的数组、`{ rssSources: [...] }` 与单个源对象。
 */
export function parseImportedRssSources(raw: string): {
  sources: RssSourceDraft[];
  /** 地址非法、规则不完整或超出上限而跳过的条数 */
  skipped: number;
} {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('内容不是有效的 JSON，请检查规则地址或粘贴的规则内容');
  }

  let list: unknown = parsed;

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    list = record.rssSources ?? record.sources ?? (record.sourceUrl ? [record] : null);
  }

  if (!Array.isArray(list)) {
    throw new Error('未找到订阅源数组');
  }

  const sources = list
    .flatMap((item): RssSourceDraft[] => {
      // 与编辑页同一套校验：列表规则存在时标题与链接规则必填
      const draft = normalizeRssSourceDraft(item, { requireRuleFields: true });

      return draft ? [draft] : [];
    })
    .slice(0, RSS_SOURCE_LIMIT);

  if (sources.length === 0) {
    throw new Error('导入内容里没有可用的订阅源（地址无效，或填写了列表规则但缺少标题/链接规则）');
  }

  return { sources, skipped: Math.max(0, list.length - sources.length) };
}

/**
 * 从地址拉取订阅源文本。
 *
 * 统一走书源网络层：默认 UA、超时、GBK/GB18030 等编码识别与错误包装都与
 * 规则抓取一致；响应字节超限在解码前就拒绝，避免先缓冲整个文件。
 */
export async function fetchRssSourcesFromUrl(
  url: string,
): Promise<{ sources: RssSourceDraft[]; skipped: number }> {
  const target = url.trim();

  if (!/^https?:\/\//i.test(target)) {
    throw new Error('请填写 http 或 https 地址');
  }

  const response = await requestText(target, { maxBytes: MAX_IMPORT_BYTES });
  const text = response.text;

  if (text.length > MAX_IMPORT_CHARS) {
    throw new Error('返回内容过大，请改用更小的订阅源文件');
  }

  return parseImportedRssSources(text);
}
