import { decodeHtmlEntities, htmlToTextWithTagMarks } from '@/features/local-books/epub/html';
import { getNetworkSettings } from '@/services/networkSettings';
import { AppError, isScriptAbortError } from '@/utils/errors';

import { formatIntro } from '../legado-js/htmlFormat';
import { requestBytes } from '../network/client';
import { getOrigin, resolveRuleUrl, resolveUrl } from '../network/url';
import { runSourceRequest } from '../network/sourceRateLimit';
import { base64EncodeBytes } from '../legado-js/encoding';
import { toByteList } from '../legado-js/javaBridge';
import {
  requestSourceContent,
  type SourceContentRequestOptions,
  type SourceContentResponse,
} from '../legado-js/transport';
import { parseHtml } from '../rule/html';
import {
  applyReplaceRegex,
  extractAllFromItem,
  parseReplaceRegexRule,
  parseRuleJson,
  type RuleFieldOptions,
  type RuleItem,
} from '../rule';
import {
  ensureRuleVariables,
  evaluateContentAsync,
  extractFieldAsync,
  isScriptRule,
  parseScriptRule,
  scriptValueToText,
  selectItemsAsync,
  tracedEvaluateContent,
  tracedEvaluateContentValues,
  tracedExtractField,
  tracedExtractFieldValues,
  tracedSelectItems,
  type RuleEvaluationContext,
} from '../rule/script';
import { protectSpecialContent } from '../rule/specialContent';
import {
  getLegadoBookKind,
  isThemeAware,
  legadoBookTypeOf,
  type LegadoBookKind,
  type LegadoSourceConfig,
} from './legadoConfig';
import { isScriptHeader, resolveSourceHeaders, withSessionCookies } from './legadoHeader';
import {
  parseLegadoImageParams,
  protectImageOptionQuotes,
  splitLegadoImageSrc,
} from './legadoImageParams';
import { resolveMediaSourceText } from './legadoMediaSource';
import {
  formatBookAuthor,
  formatBookName,
  joinBookKind,
  wordCountFormat,
} from './legadoBookFields';

/**
 * 详情、目录与正文规则解析。
 *
 * 详情规则可能带 init 预处理（脚本把响应转换成 JSON），
 * 目录与正文规则的字段也可能直接是脚本，因此这一层是异步的。
 */

export interface SourceBookDetail {
  name: string | null;
  /** 书源详情规则解析出的书名原值，不受 canReName 与本地已有书名影响 */
  parsedName?: string | null;
  author: string | null;
  /** 书源详情规则解析出的作者原值，不受 canReName 与本地已有作者影响 */
  parsedAuthor?: string | null;
  intro: string | null;
  kind: string | null;
  lastChapter: string | null;
  /** ruleBookInfo.updateTime 原样文本 */
  updateTime: string | null;
  coverUrl: string | null;
  wordCount: string | null;
  tocUrl: string | null;
  /** 目录地址回落详情地址时保存的详情响应原文（对应 Legado Book.tocHtml） */
  tocHtml?: string | null;
  /** ruleBookInfo.downloadUrls 解析出的文件下载地址（去重、已绝对化） */
  downloadUrls: string[];
  /** 书籍类型位掩码（Legado BookType，JS 源 getBookInfo 覆盖或来源书源类型） */
  type?: number;
  /** JS 源 getBookInfo 返回的书籍变量表（clear + putAll 语义；undefined 表示未提供） */
  variableMap?: Record<string, string>;
}

export interface SourceChapter {
  name: string;
  url: string;
  /** 章节在去重排序后的序号（从 0 开始） */
  index?: number;
  /** 目录里的分卷标题，只用于分组展示，不对应正文 */
  isVolume?: boolean;
  /** 是否 VIP 章节，来自 ruleToc.isVip */
  isVip?: boolean;
  /** 是否已购买，来自 ruleToc.isPay */
  isPay?: boolean;
  /** 所属分卷，来自 updateTime 规则里的「卷名 | 时间」前缀 */
  volume?: string | null;
  /** 章节更新时间（非卷已剥离字数） */
  updateTime?: string | null;
  /** Legado BookChapter.tag 原文：分卷为 updateTime 规则原文，非卷为剥离字数后的文本 */
  tag?: string | null;
  /** 从 updateTime 中剥离出的字数文本（如 1.2万字） */
  wordCount?: string | null;
  /** 章节图标地址（JS 源章节对象 imgUrl，落库为 img_url） */
  imgUrl?: string | null;
  /** 音频真实播放地址（JS 源章节对象 resourceUrl） */
  resourceUrl?: string | null;
  /** 章节变量表原文（JS 源章节对象 variable，落库为 variables） */
  variable?: string | null;
  /** JS 源章节起始位置（BookChapter.start） */
  start?: number | null;
  /** JS 源章节结束位置（BookChapter.end） */
  end?: number | null;
}

/** Legado 规则脚本里的 book 字段，名称与 Legado Book 实体一致 */
export interface LegadoBookContext {
  bookUrl?: string | null;
  tocUrl?: string | null;
  name?: string | null;
  author?: string | null;
  kind?: string | null;
  coverUrl?: string | null;
  intro?: string | null;
  latestChapterTitle?: string | null;
  latestChapterTime?: number;
  /** 书籍更新时间（ruleBookInfo.updateTime 原样文本） */
  updateTime?: string | null;
  lastCheckTime?: number;
  lastCheckCount?: number;
  totalChapterNum?: number;
  durChapterTitle?: string | null;
  durChapterIndex?: number;
  wordCount?: string | number | null;
  /** 文件书源下载地址（ruleBookInfo.downloadUrls） */
  downloadUrls?: string[];
  type?: number;
  order?: number;
}

/** Legado 规则脚本里的 chapter 字段，名称与 Legado BookChapter 实体一致 */
export interface LegadoChapterContext {
  url?: string | null;
  resourceUrl?: string | null;
  start?: number | null;
  end?: number | null;
  title?: string | null;
  isVolume?: boolean;
  baseUrl?: string | null;
  bookUrl?: string | null;
  index?: number;
  isVip?: boolean;
  isPay?: boolean;
  tag?: string | null;
  wordCount?: string | null;
  /** 章节图标地址（chapter.putImgUrl 写入） */
  imgUrl?: string | null;
  /** 正文标题附带的段评图标，与 chapter.putImgUrl 的插图独立。 */
  reviewImg?: string | null;
  /** 音频章节歌词（chapter.putLyric / ruleContent.subContent 写入） */
  lyric?: string | null;
  /** 视频章节弹幕（chapter.putDanmaku / ruleContent.subContent 写入） */
  danmaku?: string | null;
  /** 章内变量表（chapter.putVariable / putLyric / putDanmaku），同一次正文解析内共享 */
  variableMap?: Record<string, unknown>;
  /** 章内大变量表（超过 10000 字符的变量），与 variableMap 同一次正文解析内共享 */
  bigVariableMap?: Record<string, unknown>;
}

function contextText(value: string | number | null | undefined, fallback: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  return typeof fallback === 'string' ? fallback : '';
}

function contextNumber(value: number | undefined, fallback: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  return typeof fallback === 'number' && Number.isFinite(fallback) ? fallback : 0;
}

function contextBoolean(value: boolean | undefined, fallback: unknown): boolean {
  if (typeof value === 'boolean') {
    return value;
  }

  return typeof fallback === 'boolean' ? fallback : false;
}

function contextStringList(value: unknown, fallback: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }

  if (Array.isArray(fallback)) {
    return fallback.filter((item): item is string => typeof item === 'string');
  }

  return [];
}

/**
 * 构造规则脚本里的 book 对象。
 *
 * 传入 base 时，未提供（null/undefined）的字段沿用 base 的已有值，
 * 便于详情解析出书名后再合并搜索阶段的书籍信息。
 */
export function createLegadoBookContext(
  input: LegadoBookContext,
  base: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...base,
    bookUrl: contextText(input.bookUrl, base.bookUrl),
    tocUrl: contextText(input.tocUrl, base.tocUrl),
    name: contextText(input.name, base.name),
    author: contextText(input.author, base.author),
    kind: contextText(input.kind, base.kind),
    coverUrl: contextText(input.coverUrl, base.coverUrl),
    intro: contextText(input.intro, base.intro),
    latestChapterTitle: contextText(input.latestChapterTitle, base.latestChapterTitle),
    latestChapterTime: contextNumber(input.latestChapterTime, base.latestChapterTime),
    updateTime: contextText(input.updateTime, base.updateTime),
    lastCheckTime: contextNumber(input.lastCheckTime, base.lastCheckTime),
    lastCheckCount: contextNumber(input.lastCheckCount, base.lastCheckCount),
    totalChapterNum: contextNumber(input.totalChapterNum, base.totalChapterNum),
    durChapterTitle: contextText(input.durChapterTitle, base.durChapterTitle),
    durChapterIndex: contextNumber(input.durChapterIndex, base.durChapterIndex),
    wordCount: contextText(input.wordCount, base.wordCount),
    downloadUrls: contextStringList(input.downloadUrls, base.downloadUrls),
    type: contextNumber(input.type, base.type),
    order: contextNumber(input.order, base.order),
  };
}

function asPlainRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 构造规则脚本里的 chapter 对象，未提供的字段沿用 base 的已有值 */
export function createLegadoChapterContext(
  input: LegadoChapterContext,
  base: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...base,
    url: contextText(input.url, base.url),
    resourceUrl:
      input.resourceUrl ?? (typeof base.resourceUrl === 'string' ? base.resourceUrl : null),
    start: input.start ?? (typeof base.start === 'number' ? base.start : null),
    end: input.end ?? (typeof base.end === 'number' ? base.end : null),
    title: contextText(input.title, base.title),
    isVolume: contextBoolean(input.isVolume, base.isVolume),
    baseUrl: contextText(input.baseUrl, base.baseUrl),
    bookUrl: contextText(input.bookUrl, base.bookUrl),
    index: contextNumber(input.index, base.index),
    isVip: contextBoolean(input.isVip, base.isVip),
    isPay: contextBoolean(input.isPay, base.isPay),
    tag: contextText(input.tag, base.tag),
    wordCount: contextText(input.wordCount, base.wordCount),
    imgUrl: contextText(input.imgUrl, base.imgUrl),
    reviewImg:
      input.reviewImg === undefined
        ? typeof base.reviewImg === 'string'
          ? base.reviewImg
          : null
        : input.reviewImg,
    lyric: contextText(input.lyric, base.lyric),
    danmaku: contextText(input.danmaku, base.danmaku),
    // chapter.putVariable / putLyric / putDanmaku 写入章内变量表；同一次正文解析的
    // 多次脚本执行共用同一个 map，超长值写入 bigVariableMap
    variableMap: asPlainRecord(input.variableMap) ?? asPlainRecord(base.variableMap) ?? {},
    bigVariableMap: asPlainRecord(input.bigVariableMap) ?? asPlainRecord(base.bigVariableMap) ?? {},
  };
}

/** 读取 JSON 条目里的文本字段，非 JSON 条目返回 null */
function readItemString(item: RuleItem, key: string): string | null {
  if (item.kind !== 'json') {
    return null;
  }

  const value = item.value;

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const raw = (value as Record<string, unknown>)[key];

  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

/**
 * 拆分目录条目的时间信息。
 *
 * 光遇聚合把「第一卷：冒险初程 | 2025-12-11 20:32:51」整体放在 updateTime 规则里，
 * 分卷与更新时间用竖线分隔；其他书源可能只有时间，或提供独立的卷名字段。
 */
function splitChapterMeta(
  raw: string | null,
  item: RuleItem,
): { volume: string | null; updateTime: string | null } {
  let volume =
    readItemString(item, 'volume_name') ??
    readItemString(item, 'volumeName') ??
    readItemString(item, 'volume');
  let updateTime = raw;

  if (raw) {
    const separator = raw.includes('|') ? '|' : raw.includes('｜') ? '｜' : '';

    if (separator) {
      const [left, right] = raw.split(separator);
      const volumeText = left?.trim() ?? '';
      const timeText = right?.trim() ?? '';

      if (volumeText && timeText) {
        volume = volume ?? volumeText;
        updateTime = timeText;
      }
    }
  }

  return { volume: volume ?? null, updateTime: updateTime?.trim() || null };
}

/** Legado String?.isTrue()：空白、"null"、false/no/not/none/off/0/0.0 为假，其余非空文本为真 */
function isLegadoTrue(value: string | null | undefined): boolean {
  if (value === null || value === undefined) {
    return false;
  }

  const trimmed = value.trim();

  if (!trimmed || trimmed === 'null') {
    return false;
  }

  return !/^(?:false|no|not|none|off|0|0\.0)$/i.test(trimmed);
}

/** Legado AppPattern.wordCountRegex：从章节信息中拆出字数 */
const CHAPTER_WORD_COUNT_PATTERN = /(?:^|字数[：:、]?|\s+)([0-9万千百.]{1,6}字)/;

/** 从 updateTime 文本中剥离字数，返回剩余文本与字数原文 */
function splitChapterWordCount(text: string | null): { text: string; wordCount: string | null } {
  if (!text) {
    return { text: '', wordCount: null };
  }

  const match = CHAPTER_WORD_COUNT_PATTERN.exec(text);

  if (!match?.[1]) {
    return { text: text.trim(), wordCount: null };
  }

  return {
    text: text.replace(match[0], '').trim(),
    wordCount: match[1].trim(),
  };
}

/** 目录条目是分卷标题：书源用 is_volume 或 source=卷 标记 */
function isVolumeItem(item: RuleItem): boolean {
  if (item.kind !== 'json') {
    return false;
  }

  const value = item.value;

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return record.is_volume === true || record.is_volume === 'true' || record.source === '卷';
}

/** 把整页内容包装成规则条目：JSON 响应按 JSON 处理，其余按 HTML */
export function createPageItem(content: string): RuleItem {
  const trimmed = content.trim();

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { kind: 'json', value: parseRuleJson(trimmed), raw: content };
    } catch {
      // 落到 HTML 分支
    }
  }

  // 整页条目按普通 HTML 解析；XPath 求值时再按原文做表格片段包裹
  return { kind: 'html', node: parseHtml(content), raw: content };
}

/** 调试时每个阶段最多记录前两条目的字段结果 */
const TRACE_ITEM_LIMIT = 2;

/** 规则分页（目录 / 正文）默认最多抓取页数（含首屏） */
const DEFAULT_SOURCE_MAX_PAGES = 100;

/**
 * formatJs 逐章执行的总耗时预算。
 *
 * 每章都会跑一次完整脚本引擎（会话深拷贝、宿主对象重建、eval 编译），
 * 数千章目录会长时间无响应；超预算后放弃剩余章节的标题格式化，
 * 保证目录本身能正常返回。
 */
const FORMAT_JS_BUDGET_MS = 10_000;

/**
 * formatJs 处理过程中每隔多少毫秒让出一次事件循环。
 *
 * 单章脚本耗时差异很大（有的书源在脚本里读全文），按固定章数让步会让连续的
 * 慢章节在累计数十章后才肯让出主线程；按时间让步能把主线程占用切成小片，
 * 长目录的首屏渲染与停止按钮响应都更及时。
 */
const FORMAT_JS_YIELD_INTERVAL_MS = 8;

/** 单张正文图片解密后的字节上限：超过视为异常资源（拼接长图、扫描原图），保留原图地址 */
const CONTENT_IMAGE_DECODE_MAX_BYTES = 512 * 1024;

/**
 * 单章累计解密字节上限：超过后剩余图片保留原图地址。
 *
 * 解密结果以 base64 再经 encodeURIComponent 写入章节正文，落库文本约为原始字节的 1.4 倍，
 * 上限过高会让单章正文膨胀到十几 MB，几章图片书就能把正文缓存撑到上百 MB。
 */
const CONTENT_IMAGE_DECODE_TOTAL_MAX_BYTES = 2 * 1024 * 1024;

/**
 * 单张图片的下载字节上限。
 *
 * 解密前的加密资源可能比解密后的明文更大（异或、重排等），下载层不能直接沿用
 * 解密后的单图上限，否则正常图片会在下载阶段被拒绝。
 */
const CONTENT_IMAGE_DOWNLOAD_MAX_BYTES = 4 * 1024 * 1024;

/**
 * 封面图片的下载字节上限。
 *
 * 封面解密结果最终会以 data URL 落库、再交给图片组件渲染，超大的封面既没有
 * 展示价值，也会把 base64 中间串与内存峰值放大数倍；超限时按解密失败处理，
 * 保留原封面地址。
 */
const COVER_DOWNLOAD_MAX_BYTES = 4 * 1024 * 1024;

/**
 * 封面解密前后的字节上限。
 *
 * 封面解密结果最终会落盘为封面文件，超大的封面既没有展示价值，
 * 也会在 Array.from 转换与 base64 编码阶段放大内存峰值；超限时按解密失败处理，
 * 保留原封面地址。
 */
const COVER_DECODE_MAX_BYTES = 1024 * 1024;

/** 同章图片下载并发上限：再叠加网络设置里的搜索并发，避免一次性占用过多内存 */
const CONTENT_IMAGE_DECODE_MAX_CONCURRENCY = 8;

/** 体积上限的可读文案，用于调试轨迹 */
function formatDecodeBytes(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${Math.round(bytes / (1024 * 1024))} MB`
    : `${Math.round(bytes / 1024)} KB`;
}

export interface ContentPageResponse {
  text: string;
  url: string;
}

export type ContentPageFetcher = (url: string) => Promise<ContentPageResponse>;

/** 规则地址请求执行器：服务层可注入带 CookieJar 与 loginCheckJs 的请求实现 */
export type SourceContentRequester = (
  url: string,
  options?: SourceContentRequestOptions,
) => Promise<SourceContentResponse>;

export interface ParseCatalogOptions {
  /** 目录字段可能在地址解析前触发章节更新，用原始条目序号绑定解析出的真实章节。 */
  onChapterParsed?: (itemIndex: number, chapter: SourceChapter, isUrlFallback: boolean) => void;
  /** 自定义分页请求，默认用书源 header/charset 请求下一页 */
  fetchPage?: ContentPageFetcher;
  /** 自定义规则请求执行器，供默认分页请求使用 */
  requestContent?: SourceContentRequester;
  /** 首屏实际响应地址，用于解析相对分页地址；默认取 baseUrl */
  firstPageUrl?: string;
  /** 最多抓取页数（含首屏），默认 100 */
  maxPages?: number;
  /** 取消信号，传给默认分页请求 */
  signal?: AbortSignal;
  /**
   * 调用方已执行过 preUpdateJs（例如需要捕获 reGetBook / refreshTocUrl 动作）。
   * 传入后 parseCatalog 不再重复执行脚本；body 非空时用它替换首页目录内容，
   * body 为 null 表示调用方已执行但忽略返回值，保留原目录页内容。
   */
  preUpdateJsResult?: { body?: string | null };
  /**
   * 本次目录抓取是否来自书籍详情页语境（Legado BookChapterList 的 isFromBookInfo）。
   * 为 true 时目录规则、preUpdateJs 与分页解析脚本的 fromBookInfo 绑定为 true。
   */
  fromBookInfo?: boolean;
}

function parseDownloadUrlText(text: string | null): string[] {
  if (!text) {
    return [];
  }

  const trimmed = text.trim();

  if (!trimmed) {
    return [];
  }

  if (trimmed.startsWith('[')) {
    try {
      const parsed = parseRuleJson(trimmed);

      if (Array.isArray(parsed)) {
        return parsed
          .map((item) => (typeof item === 'string' ? item : item === null ? '' : String(item)))
          .filter((item) => item.trim().length > 0);
      }
    } catch {
      // 不是合法 JSON 数组时按换行拆分
    }
  }

  return trimmed
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 解析 ruleBookInfo.downloadUrls。
 *
 * 选择器、XPath、JSON 路径与正则规则一次取出全部值；
 * 脚本、模板或 @webjs 规则按文本结果（JSON 数组或换行分隔）拆分。
 * 结果按 Legado getStringList(..., isUrl = true) 语义绝对化并去重。
 */
async function extractBookDownloadUrls(
  item: RuleItem,
  rule: string,
  context: RuleEvaluationContext,
  baseUrl: string,
): Promise<string[]> {
  let values: string[];

  if (isScriptRule(rule)) {
    values = parseDownloadUrlText(await extractFieldAsync(item, rule, context));
  } else {
    values = extractAllFromItem(item, rule, baseUrl, {
      variables: ensureRuleVariables(context),
    });
  }

  const seen = new Set<string>();
  const urls: string[] = [];

  values.forEach((raw) => {
    const value = raw.trim();

    if (!value) {
      return;
    }

    const resolved = resolveRuleUrl(baseUrl, value);

    if (!resolved || seen.has(resolved)) {
      return;
    }

    seen.add(resolved);
    urls.push(resolved);
  });

  return urls;
}

export interface ParseBookDetailOptions {
  /**
   * 是否允许详情解析覆盖 book 上下文中已有的书名与作者，
   * 对齐 Legado BookInfo.analyzeBookInfo 的 canReName 参数（默认 true）。
   * 即使允许，也只有书源配置了 ruleBookInfo.canReName 时才覆盖。
   */
  canReName?: boolean;
}

export async function parseBookDetail(
  content: string,
  config: Pick<LegadoSourceConfig, 'ruleBookInfo'> & {
    bookSourceType?: LegadoSourceConfig['bookSourceType'];
  },
  baseUrl: string,
  context: RuleEvaluationContext,
  options: ParseBookDetailOptions = {},
): Promise<SourceBookDetail> {
  const rules = config.ruleBookInfo;
  const initRule = rules.init;
  let pageContent = content;

  if (initRule) {
    const initOutput = await tracedEvaluateContent(content, initRule, 'ruleBookInfo.init', {
      ...context,
      baseUrl,
    });

    // 整段规则无匹配时 evaluateContentAsync 返回空串；init 语义保留原响应，
    // 因此仅在输出非空时替换后续字段的解析对象
    if (initOutput.trim()) {
      pageContent = initOutput;
    }
  }

  const item = createPageItem(pageContent);
  const itemContext: RuleEvaluationContext = { ...context, baseUrl };
  const field = (name: string, rule: string, fieldOptions?: RuleFieldOptions) =>
    tracedExtractField(item, rule, `ruleBookInfo.${name}`, itemContext, undefined, fieldOptions);
  const updateBook = (patch: LegadoBookContext) => {
    itemContext.values = {
      ...(itemContext.values ?? {}),
      book: createLegadoBookContext(patch, itemContext.values?.book ?? {}),
    };
  };
  const existingBook = context.values?.book;
  const existingName = typeof existingBook?.name === 'string' ? existingBook.name.trim() : '';
  const existingAuthor = typeof existingBook?.author === 'string' ? existingBook.author.trim() : '';
  // 对齐 Android BookInfo.analyzeBookInfo（BookInfo.kt：canReName && !infoRule.canReName.isNullOrBlank()）：
  // 规则配置非空且调用方允许时视为允许改名（原字段为空时总会填入）。
  // 规则文本不做布尔求值，导出成 "false" 的开关同样按非空视为允许；
  // 刷新书籍信息等调用方通过 options.canReName=false 关闭覆盖，保留用户已有的书名 / 作者
  const canReNameRule = (rules.canReName ?? '').trim();
  const allowReName = options.canReName !== false && canReNameRule !== '';

  // 按 Legado BookInfo 的提取顺序逐项写入 book，后续字段的脚本能读到前面的结果
  const parsedName = formatBookName(await field('name', rules.name ?? ''));
  const name =
    parsedName && (allowReName || !existingName) ? parsedName : existingName || parsedName || null;
  updateBook({ name });
  const parsedAuthor = formatBookAuthor(await field('author', rules.author ?? ''));
  const author =
    parsedAuthor && (allowReName || !existingAuthor)
      ? parsedAuthor
      : existingAuthor || parsedAuthor || null;
  updateBook({ author });
  const kind = joinBookKind(
    await tracedExtractFieldValues(item, rules.kind ?? '', 'ruleBookInfo.kind', itemContext),
  );
  updateBook({ kind });
  const wordCount = wordCountFormat(await field('wordCount', rules.wordCount ?? '')) || null;
  updateBook({ wordCount });
  const lastChapter = (await field('lastChapter', rules.lastChapter ?? ''))?.trim() || null;
  updateBook({ latestChapterTitle: lastChapter });
  const updateTime = (await field('updateTime', rules.updateTime ?? ''))?.trim() || null;
  updateBook({ updateTime });
  const introRaw = await field('intro', rules.intro ?? '');
  const introTrimmed = (introRaw ?? '').trimStart();
  let intro: string | null;

  if (
    introTrimmed.startsWith('<usehtml>') ||
    introTrimmed.startsWith('<md>') ||
    introTrimmed.startsWith('<useweb>')
  ) {
    intro = introTrimmed || null;
  } else {
    intro = formatIntro(introRaw ?? '') || null;
  }

  updateBook({ intro });
  const coverRaw = await field('coverUrl', rules.coverUrl ?? '', { mergeHtmlValues: false });
  const coverUrl = coverRaw ? resolveRuleUrl(baseUrl, coverRaw) || null : null;
  updateBook({ coverUrl });

  // 文件书源（bookSourceType=3）不取目录，详情规则取 downloadUrls 且为空时报错
  const webFile = config.bookSourceType === 3;
  let tocUrl: string | null = null;
  let tocHtml: string | null = null;

  if (!webFile) {
    const tocRaw = await field('tocUrl', rules.tocUrl ?? '', { mergeHtmlValues: false });
    tocUrl = tocRaw ? resolveRuleUrl(baseUrl, tocRaw) || null : null;

    if (!tocUrl) {
      tocUrl = baseUrl;
    }

    if (tocUrl === baseUrl) {
      tocHtml = content;
    }

    updateBook({ tocUrl });
  }

  const downloadRule = (rules.downloadUrls ?? '').trim();
  let downloadUrls: string[] = [];

  if (downloadRule) {
    const startedAt = Date.now();
    let downloadError: string | null = null;

    itemContext.runner.takeErrors?.();

    try {
      downloadUrls = await extractBookDownloadUrls(item, downloadRule, itemContext, baseUrl);
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }

      downloadError = error instanceof Error ? error.message : String(error);
    }

    const scriptErrors = itemContext.runner.takeErrors?.() ?? [];
    const failed = downloadError !== null || scriptErrors.length > 0;

    updateBook({ downloadUrls });
    itemContext.trace?.({
      field: 'ruleBookInfo.downloadUrls',
      rule: downloadRule,
      status: failed ? 'error' : downloadUrls.length > 0 ? 'success' : 'empty',
      output: downloadUrls.length > 0 ? downloadUrls.join('\n') : null,
      error: failed ? [downloadError, ...scriptErrors].filter(Boolean).join('；') : null,
      elapsedMs: Date.now() - startedAt,
    });
  }

  if (webFile && downloadUrls.length === 0) {
    if (!downloadRule) {
      itemContext.trace?.({
        field: 'ruleBookInfo.downloadUrls',
        rule: '',
        status: 'error',
        error: '下载链接为空',
      });
    }

    throw new AppError('VALIDATION_FAILED', '下载链接为空');
  }

  return {
    name,
    // 书源解析原值单独返回：刷新书籍信息时需要在 canReName=false 下比较解析值与本地值
    parsedName: parsedName?.trim() || null,
    author,
    parsedAuthor: parsedAuthor?.trim() || null,
    intro,
    kind,
    lastChapter,
    updateTime,
    coverUrl,
    wordCount,
    tocUrl,
    tocHtml,
    downloadUrls,
    type: legadoBookTypeOf(config.bookSourceType ?? 0),
  };
}

interface CatalogPageTask {
  content: string;
  /** 请求地址：页面内相对地址按 pageUrl 解析 */
  baseUrl: string;
  /** 当前页最终响应地址，用于解析页面内相对地址与下一页地址 */
  pageUrl: string;
  /** 是否继续解析本页 nextTocUrl（多地址并发抓取的页面不再继续） */
  followNext?: boolean;
}

export async function parseCatalog(
  content: string,
  config: LegadoSourceConfig,
  baseUrl: string,
  context: RuleEvaluationContext,
  options: ParseCatalogOptions = {},
): Promise<SourceChapter[]> {
  const rules = config.ruleToc;
  // 详情页语境（BookInfo -> 目录）：目录规则、preUpdateJs 与分页解析脚本的 fromBookInfo 绑定为 true
  const catalogContext: RuleEvaluationContext =
    options.fromBookInfo === true
      ? { ...context, values: { ...(context.values ?? {}), fromBookInfo: true } }
      : context;
  const tocCountWords = config.tocCountWords !== false;
  let listRule = (rules.chapterList ?? '').trim();
  /** 前导 `-` 表示目录本身是倒序：按原序去重后反转；前导 `+` 仅去掉前缀 */
  let reverse = false;

  if (listRule.startsWith('-')) {
    reverse = true;
    listRule = listRule.slice(1).trim();
  } else if (listRule.startsWith('+')) {
    listRule = listRule.slice(1).trim();
  }

  if (!listRule) {
    throw new AppError('RULE_UNSUPPORTED', '书源没有配置目录规则 ruleToc.chapterList');
  }

  // Legado prepare_toc_body：preUpdateJs 无开关总是执行，脚本返回非空文本时替换目录页内容，
  // 返回空或执行失败都回退原页面（脚本里的 refreshTocUrl / reGetBook 动作由调用方处理）
  const preUpdateScript = (rules.preUpdateJs ?? '').trim();
  let tocContent = content;

  if (preUpdateScript) {
    if (options.preUpdateJsResult !== undefined) {
      const callerBody = options.preUpdateJsResult.body;

      if (typeof callerBody === 'string' && callerBody.trim()) {
        tocContent = callerBody;
        context.trace?.({
          field: 'ruleToc.preUpdateJs',
          rule: preUpdateScript,
          status: 'success',
          output: '已使用调用方执行 preUpdateJs 返回的内容替换目录页',
        });
      } else {
        context.trace?.({
          field: 'ruleToc.preUpdateJs',
          rule: preUpdateScript,
          status: 'success',
          output: 'preUpdateJs 已由调用方执行，未替换目录页内容',
        });
      }
    } else {
      const startedAt = Date.now();

      try {
        const script = parseScriptRule(preUpdateScript);
        const code = script?.code ?? preUpdateScript;
        const output = scriptValueToText(
          await catalogContext.runner(code, {
            ...(catalogContext.values ?? {}),
            baseUrl,
            preUpdateJs: true,
            src: tocContent,
            result: tocContent,
          }),
        );

        if (output.trim()) {
          tocContent = output;
        }

        context.trace?.({
          field: 'ruleToc.preUpdateJs',
          rule: preUpdateScript,
          status: output.trim() ? 'success' : 'empty',
          output: output.trim() ? '已替换目录页内容' : 'preUpdateJs 返回为空，回退原目录页内容',
          elapsedMs: Date.now() - startedAt,
        });
      } catch (error) {
        if (isScriptAbortError(error)) {
          throw error;
        }

        context.trace?.({
          field: 'ruleToc.preUpdateJs',
          rule: preUpdateScript,
          status: 'error',
          error: error instanceof Error ? error.message : 'preUpdateJs 执行失败',
          note: 'preUpdateJs 执行失败，回退原目录页内容',
          elapsedMs: Date.now() - startedAt,
        });
      }
    }
  }

  // Rust 扩展字段 ruleToc.init（model/rule.rs:57、rule_engine.rs:1703-1705）：
  // 在 preUpdateJs 得到最终目录页内容之后、目录条目选择之前执行，与详情 ruleBookInfo.init 一致地整段求值；
  // 返回文本 trim 非空时作为新的目录页内容（baseUrl 保持当前页地址），空/空白或执行失败都回退原目录页，
  // 不让目录整体失败（取消信号照常抛出）。非 Legado Android 标准字段。
  const initRule = (rules.init ?? '').trim();

  if (initRule) {
    try {
      const initOutput = await tracedEvaluateContent(tocContent, initRule, 'ruleToc.init', {
        ...catalogContext,
        baseUrl,
      });

      if (initOutput.trim()) {
        tocContent = initOutput;
      }
    } catch (error) {
      // tracedEvaluateContent 已记录 ruleToc.init 错误轨迹，这里只吞掉非取消错误并保留原目录页内容
      if (isScriptAbortError(error)) {
        throw error;
      }
    }
  }

  const nextRule = rules.nextTocUrl ?? '';
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? DEFAULT_SOURCE_MAX_PAGES));
  const requestContent = options.requestContent ?? requestSourceContent;
  const fetchPage: ContentPageFetcher =
    options.fetchPage ??
    (async (url: string) => {
      const headers = await resolveSourceHeaders(
        config.headerText,
        config.header,
        catalogContext.runner,
        {
          ...(catalogContext.values ?? {}),
          baseUrl: url,
        },
      );

      return requestContent(url, {
        headers,
        charset: config.charset ?? undefined,
        sourceUrl: config.sourceUrl || undefined,
        concurrentRate: config.concurrentRate,
        concurrencyLimit: config.concurrencyLimit,
        signal: options.signal,
        runScript: catalogContext.runner,
        scriptValues: { ...(catalogContext.values ?? {}), baseUrl: url },
      });
    });
  const firstPageUrl = (options.firstPageUrl ?? baseUrl).trim();
  const visited = new Set<string>();
  const queue: CatalogPageTask[] = [
    { content: tocContent, baseUrl, pageUrl: firstPageUrl || baseUrl, followNext: true },
  ];
  const chapters: SourceChapter[] = [];
  /** 未取到章节地址、URL 回落目录页的章节：共享同一回落地址，不能参与按 URL 去重 */
  const fallbackChapters = new Set<SourceChapter>();
  const bookUrl =
    typeof catalogContext.values?.book?.bookUrl === 'string'
      ? catalogContext.values.book.bookUrl
      : '';
  let pageIndex = 0;
  let itemOffset = 0;

  if (firstPageUrl) {
    visited.add(firstPageUrl);
  }

  while (queue.length > 0 && pageIndex < maxPages) {
    const page = queue.shift();

    if (!page) {
      break;
    }

    const pageBaseUrl = page.pageUrl || page.baseUrl;
    const pageContext: RuleEvaluationContext = { ...catalogContext, baseUrl: pageBaseUrl };
    const items = catalogContext.trace
      ? await tracedSelectItems(page.content, listRule, 'ruleToc.chapterList', pageContext)
      : await selectItemsAsync(page.content, listRule, pageContext);
    const pageItemOffset = itemOffset;
    itemOffset += items.length;

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];

      if (!item) {
        continue;
      }

      const itemIndex = pageItemOffset + index;
      const itemContext: RuleEvaluationContext = {
        ...pageContext,
        baseUrl: pageBaseUrl,
        values: {
          ...(pageContext.values ?? {}),
          chapter: createLegadoChapterContext(
            { bookUrl, baseUrl: bookUrl || pageBaseUrl, index: itemIndex },
            pageContext.values?.chapter ?? {},
          ),
        },
      };
      const updateChapter = (patch: LegadoChapterContext) => {
        itemContext.values = {
          ...(itemContext.values ?? {}),
          chapter: createLegadoChapterContext(patch, itemContext.values?.chapter ?? {}),
        };
      };
      const shouldTrace = Boolean(catalogContext.trace) && index < TRACE_ITEM_LIMIT;
      // 非 trace 条目同样经 traced 提取：单个字段的规则语法错误按空值降级，不中断整次目录解析
      const fieldContext: RuleEvaluationContext = shouldTrace
        ? itemContext
        : { ...itemContext, trace: undefined };
      const extract = (
        field: string,
        rule: string,
        fieldOptions?: RuleFieldOptions,
      ): Promise<string | null> =>
        tracedExtractField(item, rule, `ruleToc.${field}`, fieldContext, itemIndex, fieldOptions);

      const name = (await extract('chapterName', rules.chapterName ?? ''))?.trim() ?? '';

      if (!name) {
        continue;
      }

      updateChapter({ title: name });
      const volumeRaw = rules.isVolume ? await extract('isVolume', rules.isVolume) : null;
      const isVolume = rules.isVolume ? isLegadoTrue(volumeRaw) : isVolumeItem(item);
      const urlRule = rules.chapterUrl ?? '';
      const urlRaw = urlRule.trim()
        ? await extract('chapterUrl', urlRule, { mergeHtmlValues: false })
        : null;
      const trimmedUrlRaw = urlRaw?.trim() ?? '';
      /** 未取到地址的非卷章节：URL 只能回落目录页，不能作为去重身份 */
      const isUrlFallback = !trimmedUrlRaw && !isVolume;
      let url: string;

      if (trimmedUrlRaw) {
        url = resolveRuleUrl(pageBaseUrl, trimmedUrlRaw);
      } else if (isVolume) {
        // Legado：分卷没有地址时用「卷名 + 序号」占位，正文解析据此识别分卷并直接返回 tag
        url = `${name}${itemIndex}`;
      } else {
        // Legado：普通章节没取到地址时回落到目录页地址，不再整条丢弃
        url = page.baseUrl || pageBaseUrl;
      }

      updateChapter({ url, isVolume });
      const updateRaw = rules.updateTime ? await extract('updateTime', rules.updateTime) : null;
      const meta = splitChapterMeta(updateRaw, item);
      let updateTime = meta.updateTime;
      let wordCount: string | null = null;

      if (!isVolume && updateTime && tocCountWords) {
        const counted = splitChapterWordCount(updateTime);
        updateTime = counted.text || null;
        wordCount = counted.wordCount;
      }

      // 分卷的 tag 是 updateTime 规则原文；非卷的 tag 与 updateTime 一致（剥离字数或开关关闭时的原文）
      const tagText = isVolume ? updateRaw?.trim() || meta.updateTime || '' : (updateTime ?? '');
      updateChapter({ tag: tagText });
      const isVip = rules.isVip ? isLegadoTrue(await extract('isVip', rules.isVip)) : false;
      const isPay = rules.isPay ? isLegadoTrue(await extract('isPay', rules.isPay)) : false;
      updateChapter({ isVip, isPay });

      const chapter: SourceChapter = {
        name,
        url,
        isVolume,
        isVip,
        isPay,
        volume: meta.volume,
        updateTime,
        tag: tagText || null,
        wordCount,
      };

      if (isUrlFallback) {
        fallbackChapters.add(chapter);
      }
      if (!isVolume) {
        options.onChapterParsed?.(itemIndex, chapter, isUrlFallback);
      }

      chapters.push(chapter);
    }

    pageIndex += 1;

    if (!nextRule.trim() || page.followNext === false) {
      continue;
    }

    let nextValues: string[] = [];
    const nextContext: RuleEvaluationContext = {
      ...catalogContext,
      baseUrl: pageBaseUrl,
    };

    try {
      // nextTocUrl 在原始页面上求值，不能先把页面拆成章节条目
      nextValues = await tracedEvaluateContentValues(
        page.content,
        nextRule,
        'ruleToc.nextTocUrl',
        nextContext,
      );
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }

      // tracedEvaluateContentValues 已记录错误，页码规则失败时保留已取到的目录
      continue;
    }

    const baseForNext = pageBaseUrl;
    const candidates: string[] = [];

    for (const rawUrl of nextValues.flatMap((value) => parseNextPageUrls(value))) {
      const nextUrl = resolveRuleUrl(baseForNext, rawUrl);

      if (!nextUrl || visited.has(nextUrl)) {
        continue;
      }

      visited.add(nextUrl);
      candidates.push(nextUrl);
    }

    let truncated = false;
    const remainingSlots = Math.max(0, maxPages - (pageIndex + queue.length));
    const targets = candidates.slice(0, remainingSlots);

    if (targets.length < candidates.length) {
      truncated = true;
    }

    if (targets.length > 0) {
      // 单一下一页地址按链式继续；多个地址（如目录下拉框给出全部分页）并发抓取，
      // 并发页不再继续解析各自的 nextTocUrl
      const followNext = targets.length === 1;
      const fetched = await runWithConcurrency(
        targets,
        SOURCE_PAGE_FETCH_CONCURRENCY,
        async (nextUrl) => {
          try {
            const response = await fetchPage(nextUrl);
            const pageUrl = (response.url || nextUrl).trim();

            if (pageUrl && pageUrl !== nextUrl) {
              if (visited.has(pageUrl)) {
                return null;
              }

              visited.add(pageUrl);
            }

            return {
              content: response.text,
              baseUrl: nextUrl,
              pageUrl: pageUrl || nextUrl,
              followNext,
            };
          } catch (error) {
            if (isScriptAbortError(error)) {
              throw error;
            }

            context.trace?.({
              field: 'ruleToc.nextTocUrl',
              rule: nextRule,
              status: 'error',
              error: error instanceof Error ? error.message : '目录分页请求失败',
            });
            return null;
          }
        },
      );

      for (const task of fetched) {
        if (task) {
          queue.push(task);
        }
      }
    }

    if (truncated) {
      context.trace?.({
        field: 'ruleToc.pagination',
        rule: nextRule,
        status: 'error',
        error: `目录分页已达上限 ${maxPages} 页，后续目录未抓取`,
      });
    }
  }

  // 分页目录可能重叠：默认按原序反向去重（后出现的数据覆盖先出现的旧数据）；
  // `-` 前缀的倒序目录按原序正向去重（保留首次出现）后整体反转。
  // 回落章节共享目录页地址，按 URL 去重会把整页缺地址的章节压成一条，因此不参与去重。
  const dedupeKey = (chapter: SourceChapter): string =>
    !fallbackChapters.has(chapter) && !chapter.isVolume && chapter.url ? chapter.url : '';

  const unique: SourceChapter[] = [];
  const seenUrls = new Set<string>();

  if (reverse) {
    for (const chapter of chapters) {
      const key = dedupeKey(chapter);

      if (key) {
        if (seenUrls.has(key)) {
          continue;
        }

        seenUrls.add(key);
      }

      unique.push(chapter);
    }

    unique.reverse();
  } else {
    for (let index = chapters.length - 1; index >= 0; index -= 1) {
      const chapter = chapters[index];

      if (!chapter) {
        continue;
      }

      const key = dedupeKey(chapter);

      if (key) {
        if (seenUrls.has(key)) {
          continue;
        }

        seenUrls.add(key);
      }

      unique.push(chapter);
    }

    unique.reverse();
  }

  // Legado BookChapterList：去重排序后按最终顺序写入章节序号（从 0 开始）
  unique.forEach((chapter, index) => {
    chapter.index = index;
  });

  const formatJs = (rules.formatJs ?? '').trim();

  if (formatJs && unique.length > 0) {
    const script = parseScriptRule(formatJs);
    const code = script?.code ?? formatJs;
    let gInt = 0;
    const formatStartedAt = Date.now();
    let lastYieldAt = formatStartedAt;

    /**
     * 超出耗时预算时记录一次 trace 并返回 true。
     *
     * 循环开头与每章脚本执行后都会调用：单章脚本是同步执行、中途无法打断，
     * 只在开头判断会让超时后再白跑完当前这一章。
     */
    const formatBudgetExceeded = (formattedCount: number): boolean => {
      if (Date.now() - formatStartedAt <= FORMAT_JS_BUDGET_MS) {
        return false;
      }

      context.trace?.({
        field: 'ruleToc.formatJs',
        rule: formatJs,
        status: 'error',
        error: `标题格式化超过 ${FORMAT_JS_BUDGET_MS} ms，已放弃剩余 ${
          unique.length - formattedCount
        } 章的标题格式化`,
        note: `已格式化 ${formattedCount} / ${unique.length} 章`,
        elapsedMs: Date.now() - formatStartedAt,
      });

      return true;
    };

    for (let index = 0; index < unique.length; index += 1) {
      const chapter = unique[index];

      if (!chapter) {
        continue;
      }

      // 每章执行脚本前先看取消信号：目录动辄数千章，点停止后必须立刻退出循环
      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      // 超时后放弃剩余章节：已格式化的标题保留，目录数据本身照常返回
      if (formatBudgetExceeded(index)) {
        break;
      }

      // 长目录按时间片让出事件循环：单章脚本执行时会同步占用主线程，
      // 固定章数让步会在慢章节上累积成数百毫秒的卡顿，按时间让步更平滑
      if (Date.now() - lastYieldAt >= FORMAT_JS_YIELD_INTERVAL_MS) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        lastYieldAt = Date.now();
      }

      const chapterTitleBeforeFormat = chapter.name;
      const chapterContext = createLegadoChapterContext(
        {
          url: chapter.url,
          resourceUrl: chapter.resourceUrl,
          start: chapter.start,
          end: chapter.end,
          title: chapter.name,
          isVolume: chapter.isVolume,
          isVip: chapter.isVip,
          isPay: chapter.isPay,
          baseUrl,
          bookUrl,
          index: chapter.index ?? index,
          tag: chapter.tag ?? chapter.updateTime ?? '',
          wordCount: chapter.wordCount ?? null,
        },
        catalogContext.values?.chapter ?? {},
      );

      try {
        const output = scriptValueToText(
          await catalogContext.runner(code, {
            ...(catalogContext.values ?? {}),
            baseUrl,
            gInt,
            index: index + 1,
            chapter: chapterContext,
            title: chapter.name,
          }),
        );
        const nextGInt = catalogContext.runner.lastGInt?.();

        if (typeof nextGInt === 'number' && Number.isFinite(nextGInt)) {
          gInt = nextGInt;
        }

        if (output) {
          chapter.name = output;

          // 分卷占位地址由改写前的标题拼成；标题被 formatJs 改写后同步前缀，
          // 保证正文解析的 url.startsWith(title) 判定与标题同源
          if (
            chapter.isVolume &&
            chapterTitleBeforeFormat &&
            chapter.url.startsWith(chapterTitleBeforeFormat)
          ) {
            chapter.url = `${chapter.name}${chapter.url.slice(chapterTitleBeforeFormat.length)}`;
          }
        }
      } catch (error) {
        // 取消要立刻向上抛，否则空 catch 会让整份目录继续跑完
        if (isScriptAbortError(error)) {
          throw error;
        }

        // 标题格式化失败时保留原标题
      }

      // 单章脚本是同步执行、无法中途打断：跑完这一章后立刻复核取消信号与预算，
      // 避免点停止或超时后又继续格式化下一章
      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      if (formatBudgetExceeded(index + 1)) {
        break;
      }
    }
  }

  return unique;
}

const CONTENT_IMAGE_TAG = /<img\b[^>]*>/gi;

/** 透明占位图或无效地址，懒加载站点常把它放在 src 上，真实地址在 data-src 等属性里 */
const PLACEHOLDER_IMAGE =
  /^(?:about:blank|data:image\/(?:gif|png);base64,(?:R0lGODlhAQAB|iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB))/i;

function readImageAttribute(tag: string, name: string): string {
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
  const match = pattern.exec(tag);
  const value = match?.[1] ?? match?.[2] ?? match?.[3] ?? '';

  return decodeHtmlEntities(value.trim());
}

function resolveContentImageUrl(rawSrc: string, baseUrl: string): string | null {
  // 先切出图片参数（`,{...}` / 七猫 `,【...】`），只把地址部分绝对化，
  // 避免参数文本被当作地址片段编码或污染后续请求。
  const { url } = splitLegadoImageSrc(rawSrc);
  const src = url.trim();

  if (!src || PLACEHOLDER_IMAGE.test(src)) {
    return null;
  }

  if (/^data:image\//i.test(src)) {
    return src;
  }

  if (/^https?:\/\//i.test(src) || /^\/\//.test(src)) {
    const resolved = resolveUrl(baseUrl, src);
    return /^https?:\/\//i.test(resolved) ? resolved : null;
  }

  const resolved = resolveUrl(baseUrl, src);
  return /^https?:\/\//i.test(resolved) ? resolved : null;
}

/**
 * 把正文里的普通 `<img>` 换成图片块占位符，保留相对地址、协议相对地址与 data URL。
 * 地址已在此处拼成绝对地址并编码，避免正文转纯文本时被剥掉。
 */
function extractContentImages(
  html: string,
  baseUrl: string,
  imageStyle: ContentImageStyle | null = null,
): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|head|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ');

  return protectImageOptionQuotes(cleaned).replace(CONTENT_IMAGE_TAG, (tag: string) => {
    const width = Number.parseFloat(readImageAttribute(tag, 'width'));
    const height = Number.parseFloat(readImageAttribute(tag, 'height'));

    // 1x1 追踪像素不参与正文排版
    if (
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width > 0 &&
      height > 0 &&
      width <= 2 &&
      height <= 2
    ) {
      return '';
    }

    const srcAttr = readImageAttribute(tag, 'src');
    const lazySrc =
      readImageAttribute(tag, 'data-src') ||
      readImageAttribute(tag, 'data-original') ||
      readImageAttribute(tag, 'data-lazy-src') ||
      readImageAttribute(tag, 'data-actualsrc');
    const rawSrc = srcAttr && !PLACEHOLDER_IMAGE.test(srcAttr) ? srcAttr : lazySrc || srcAttr;
    // 图片参数（click/js/style/width 等）原样保留到占位符第 5 段，只绝对化地址部分
    const { rawOption } = splitLegadoImageSrc(rawSrc);
    const resolved = resolveContentImageUrl(rawSrc, baseUrl);

    if (!resolved) {
      return '';
    }

    const alt = readImageAttribute(tag, 'alt');
    const segments = [encodeURIComponent(resolved), encodeURIComponent(alt)];

    if (imageStyle || rawOption) {
      segments.push(imageStyle ?? '');

      if (rawOption) {
        segments.push(encodeURIComponent(rawOption));
      }
    }

    // 标记格式：{{IMG|enc(url)|enc(alt)[|style[|enc(rawOption)]]}}
    const marker = `{{IMG|${segments.join('|')}}}`;
    const params = rawOption ? parseLegadoImageParams(rawSrc) : null;
    if (params?.style?.toLowerCase() === 'text' && (params.click || params.js)) {
      return marker;
    }
    return `\n${marker}\n`;
  });
}

/**
 * 应用书源级 `ruleContent.replaceRegex`。
 *
 * 支持净化、脚本与模板混排，执行前保护图片、段评占位符与分页标记。
 */
async function applySourceReplaceRegex(
  text: string,
  rule: string,
  context: RuleEvaluationContext,
): Promise<string> {
  const trimmed = rule.trim();

  if (!trimmed) {
    return text;
  }

  const script = parseScriptRule(trimmed);

  if (!script && trimmed.startsWith('##')) {
    const parsed = parseReplaceRegexRule(trimmed);

    if (!parsed) {
      return text;
    }

    const protectedContent = protectSpecialContent(text);

    return protectedContent.restore(applyReplaceRegex(protectedContent.text, parsed));
  }

  if (script || trimmed.includes('{{')) {
    const protectedContent = protectSpecialContent(text);
    const output = await evaluateContentAsync(protectedContent.text, trimmed, context);

    // 脚本失败或模板未命中时回退原文，避免丢失整章正文。
    return protectedContent.restore(output.trim() ? output : text);
  }

  return text;
}

export type ContentImageStyle = 'FULL' | 'SINGLE' | 'TEXT';

export interface ParsedSourceContent {
  content: string;
  /** ruleContent.title 解析出的章节标题；未配置或解析为空时为 null */
  title: string | null;
  /** 由 chapter.putImgUrl 或 JS 源单独指定的章名插图。 */
  imgUrl: string | null;
  /** 标题规则未命中时省略，纯文字标题显式清除旧段评。 */
  reviewImg?: string | null;
  /** ruleContent.imageStyle 规范化后的图片样式；默认样式时为 null */
  imageStyle: ContentImageStyle | null;
  /** 章节变量表 JSON（chapter.putVariable 写入），歌词与弹幕单独成列不重复存；未写入时为 null */
  variables: string | null;
  /** 音频章歌词（chapter.putLyric 或音频书源 ruleContent.subContent）；未写入时为 null */
  lyric: string | null;
  /** 视频章弹幕（chapter.putDanmaku 或视频书源 ruleContent.subContent）；未写入时为 null */
  danmaku: string | null;
}

/** 单独成列的章节文本变量键：写入 variables 列时剔除，读取时再由章节列补回变量表 */
const CHAPTER_TEXT_VARIABLE_KEYS = new Set(['lyric', 'danmaku']);

/** 把脚本写入的章内变量表序列化为数据库列；没有可持久化的键时返回 null */
export function serializeChapterVariables(chapter: Record<string, unknown> | null): string | null {
  const map = asPlainRecord(chapter?.variableMap);

  if (!map) {
    return null;
  }

  const entries = Object.entries(map).filter(
    ([key, value]) => !CHAPTER_TEXT_VARIABLE_KEYS.has(key) && value !== undefined,
  );

  return entries.length > 0 ? JSON.stringify(Object.fromEntries(entries)) : null;
}

/** 读取脚本写回章节上下文的文本字段，空白按 null 处理 */
function readChapterContextText(
  chapter: Record<string, unknown> | null,
  key: 'imgUrl' | 'lyric' | 'danmaku',
): string | null {
  const value = chapter?.[key];

  return typeof value === 'string' ? value.trim() || null : null;
}

/** 读取脚本 chapter.putImgUrl 写入的图标并按标题图标协议白名单校验 */
function resolveChapterContextImgUrl(
  chapter: Record<string, unknown> | null,
  baseUrl: string,
): string | null {
  const raw = readChapterContextText(chapter, 'imgUrl');
  return raw ? resolveTitleImageUrl(raw, baseUrl) : null;
}

export interface ContentWebViewRequestOptions {
  webView?: boolean;
  webViewJs?: string;
  sourceRegex?: string;
}

/**
 * 读取 ruleContent.webJs / sourceRegex 作为正文请求的 WebView 选项。
 * 首屏请求同时携带 webJs 与 sourceRegex；分页请求对齐 BookContent 只携带 webJs。
 */
export function getContentWebViewOptions(
  config: Pick<LegadoSourceConfig, 'ruleContent'>,
  includeSourceRegex = true,
): ContentWebViewRequestOptions {
  const webJs = (config.ruleContent.webJs ?? '').trim();
  const sourceRegex = includeSourceRegex ? (config.ruleContent.sourceRegex ?? '').trim() : '';

  if (!webJs && !sourceRegex) {
    return {};
  }

  return {
    webView: true,
    ...(webJs ? { webViewJs: webJs } : {}),
    ...(sourceRegex ? { sourceRegex } : {}),
  };
}

export interface ParseContentOptions {
  /** 自定义分页请求，默认用书源 header/charset 请求下一页 */
  fetchPage?: ContentPageFetcher;
  /** 自定义规则请求执行器，供默认分页请求与 subContent 二次请求使用 */
  requestContent?: SourceContentRequester;
  /** 首屏实际响应地址，用于解析相对分页地址与停止条件；默认取 baseUrl */
  firstPageUrl?: string;
  /** 最多抓取页数（含首屏），默认 100 */
  maxPages?: number;
  /** 取消信号，传给默认分页请求 */
  signal?: AbortSignal;
  /** 是否按 ruleContent.imageDecode 下载并解密正文图片（默认 true；预览与调试可关闭） */
  decodeImages?: boolean;
}

function normalizeContentImageStyle(value: string | undefined): ContentImageStyle | null {
  const upper = (value ?? '').trim().toUpperCase();

  if (upper === 'FULL' || upper === 'SINGLE' || upper === 'TEXT') {
    return upper;
  }

  return null;
}

function parseNextPageUrls(value: string | null): string[] {
  const trimmed = value?.trim() ?? '';

  if (!trimmed) {
    return [];
  }

  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);

      if (Array.isArray(parsed)) {
        return parsed
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
      }
    } catch {
      // 不是 JSON 数组时按文本拆分
    }
  }

  return trimmed
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** 多地址分页并发抓取的上限，避免一次发出过多请求 */
const SOURCE_PAGE_FETCH_CONCURRENCY = 4;

/** 按固定并发上限执行异步任务，结果保持输入顺序 */
async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;

      if (index >= items.length) {
        return;
      }

      results[index] = await worker(items[index] as T);
    }
  });

  await Promise.all(runners);
  return results;
}

/** 规范化地址用于分页停止判断：去 hash、忽略协议与默认端口、去尾斜杠、查询参数排序 */
function normalizeStopUrl(value: string): string {
  let trimmed = value.trim();

  if (!trimmed) {
    return '';
  }

  const hashIndex = trimmed.indexOf('#');

  if (hashIndex >= 0) {
    trimmed = trimmed.slice(0, hashIndex);
  }

  const match = /^(?:https?:)?\/\/([^/?#]+)([^?#]*)(\?[^#]*)?$/i.exec(trimmed);

  if (!match) {
    return trimmed.replace(/\/+$/, '');
  }

  const authority = (match[1] ?? '').toLowerCase().replace(/:(?:80|443)$/, '');
  let path = match[2] ?? '';

  if (path.length > 1) {
    path = path.replace(/\/+$/, '');
  }

  if (!path) {
    path = '/';
  }

  const query = match[3] ?? '';
  const normalizedQuery = query
    ? `?${query
        .slice(1)
        .split('&')
        .filter((item) => item.length > 0)
        .sort()
        .join('&')}`
    : '';

  return `${authority}${path}${normalizedQuery}`;
}

function isSameStopUrl(candidate: string, stopUrl: string): boolean {
  if (!stopUrl) {
    return false;
  }

  return normalizeStopUrl(candidate) === stopUrl;
}

/**
 * `<usehtml>...</usehtml>` 片段先占位保护，全章归一化与图片解密之后再原样还原，供阅读页按 HTML 块解析。
 *
 * 占位符由两个 Unicode 私有区（U+E000..U+F8FF）码位夹住片段序号：旧的 `{usehtml_N}` 文本
 * 会与正文自带的内容撞名而被误替换；私有区码位先在原文里检测，已出现的码位不再使用，
 * 并避开 htmlToTextWithTagMarks 写入正文的行内标签标记（U+E000..U+E002）。
 */
const USEHTML_BLOCK_PATTERN = /<usehtml>[\s\S]*?<\/usehtml>/gi;

/** 行内标签标记占用的私有区码位上界（U+E000..U+E002），不能用作占位符边界 */
const USEHTML_RESERVED_CODE_POINTS = [0xe000, 0xe001, 0xe002];

/** 占位符边界码位 */
interface UseHtmlPlaceholderMarks {
  open: string;
  close: string;
}

/** 全章 `<usehtml>` 片段保护状态：各页共用，占位符序号即 blocks 下标 */
interface UseHtmlProtection {
  /** 占位符边界：首次遇到 usehtml 片段时按该页原文挑选空闲码位 */
  marks: UseHtmlPlaceholderMarks | null;
  /** 全章的 usehtml 片段原文 */
  blocks: string[];
}

function createUseHtmlProtection(): UseHtmlProtection {
  return { marks: null, blocks: [] };
}

/** 在私有区里挑两个原文未出现、且不与行内标签标记冲突的码位作为占位符边界 */
function pickUseHtmlPlaceholderMarks(raw: string): UseHtmlPlaceholderMarks {
  const used = new Set<number>(USEHTML_RESERVED_CODE_POINTS);

  for (const char of raw) {
    const code = char.codePointAt(0) ?? 0;

    if (code >= 0xe000) {
      used.add(code);
    }
  }

  let open = '';

  for (let code = 0xe003; code <= 0xf8ff; code += 1) {
    if (used.has(code)) {
      continue;
    }

    if (!open) {
      open = String.fromCodePoint(code);
      continue;
    }

    return { open, close: String.fromCodePoint(code) };
  }

  throw new AppError('RULE_UNSUPPORTED', '正文占用了过多私有区码位，无法保护 usehtml 片段');
}

/** 把 `<usehtml>` 片段替换成占位符，片段原文按顺序追加到全章共用的 blocks */
function protectUseHtmlBlocks(raw: string, protection: UseHtmlProtection): string {
  if (!/<usehtml>/i.test(raw)) {
    return raw;
  }

  const marks = protection.marks ?? (protection.marks = pickUseHtmlPlaceholderMarks(raw));
  const blocks = protection.blocks;

  return raw.replace(USEHTML_BLOCK_PATTERN, (block) => {
    blocks.push(block);
    return `${marks.open}${blocks.length - 1}${marks.close}`;
  });
}

/**
 * 让每个占位符独立成行：占位符前后的普通文本各成一行（空白片段丢弃）。
 * 对齐 Android ContentProcessor 渲染时用换行把 usehtml 块包成独立段落的做法，
 * 这样块最终独立成行，前后保留段落换行。
 */
function isolateUseHtmlPlaceholders(text: string, marks: UseHtmlPlaceholderMarks): string {
  const lines: string[] = [];

  for (const line of text.split('\n')) {
    let cursor = 0;
    let position = line.indexOf(marks.open, cursor);

    if (position < 0) {
      lines.push(line);
      continue;
    }

    while (position >= 0) {
      const end = line.indexOf(marks.close, position + marks.open.length);

      if (end < 0) {
        break;
      }

      const before = line.slice(cursor, position).trim();

      if (before) {
        lines.push(before);
      }

      lines.push(line.slice(position, end + marks.close.length));
      cursor = end + marks.close.length;
      position = line.indexOf(marks.open, cursor);
    }

    const after = line.slice(cursor).trim();

    if (after) {
      lines.push(after);
    }
  }

  return lines.join('\n');
}

/** 按序号把占位符换回片段原文；找不到对应片段的占位文本原样保留 */
function restoreUseHtmlBlocks(
  text: string,
  marks: UseHtmlPlaceholderMarks,
  blocks: readonly string[],
): string {
  if (blocks.length === 0 || !text.includes(marks.open)) {
    return text;
  }

  let restored = '';
  let cursor = 0;
  let position = text.indexOf(marks.open, cursor);

  while (position >= 0) {
    const end = text.indexOf(marks.close, position + marks.open.length);

    if (end < 0) {
      break;
    }

    const digits = text.slice(position + marks.open.length, end);
    const index = /^\d+$/.test(digits) ? Number(digits) : -1;

    if (index >= 0 && index < blocks.length) {
      restored += text.slice(cursor, position) + blocks[index];
      cursor = end + marks.close.length;
    }

    position = text.indexOf(marks.open, position + marks.open.length);
  }

  return restored + text.slice(cursor);
}

/**
 * 全章归一化之后还原 usehtml 片段：块内不逐行 trim、不去内部空行，块整体独立成行。
 */
function finishUseHtmlBlocks(text: string, protection: UseHtmlProtection): string {
  const marks = protection.marks;

  if (!marks || protection.blocks.length === 0) {
    return text;
  }

  return restoreUseHtmlBlocks(isolateUseHtmlPlaceholders(text, marks), marks, protection.blocks);
}

function renderContentPage(
  raw: string,
  baseUrl: string,
  imageStyle: ContentImageStyle | null,
  useHtml: UseHtmlProtection,
): string {
  // <usehtml> 片段内部保留完整 HTML，先占位保护，避免被 htmlToText 剥标签，
  // 也避免内部的 <img> 被 extractContentImages 当成正文图片提前转换。
  // 占位符一直保留到全章归一化与图片解密之后才还原：逐行 trim 与去空行只作用于普通文本，
  // 块内缩进与空行原样保留；imageDecode 只处理正文图片占位符，块内 <img> 不参与解密
  // （与 Android 在 HtmlFormatter.formatKeepImg 之前占位、之后还原一致）
  const protectedText = protectUseHtmlBlocks(raw, useHtml);
  // 先把段评气泡与正文图片替换成占位符，再由 htmlToText 去掉其余标签，
  // 否则图片会随 <img> 一起被剥掉。内联标签转成不可见标记，
  // 阅读页据此按高亮标签规则给指定内容着色。
  // 段评和本章说都保留原始图片参数。只提取 showCmt 的首个网址会丢掉
  // 平台、评论类型、初始化请求与弹层配置。旧 DP/MS 标记仍由阅读页解析。
  const marked = extractContentImages(protectedText, baseUrl, imageStyle);
  const rendered = marked.includes('<') ? htmlToTextWithTagMarks(marked) : marked;

  return rendered;
}

/** 图片书源（bookSourceType=2）的正文常按行给出图片地址 */
const BARE_IMAGE_URL_LINE = /^(?:https?:)?\/\/\S+$/i;

/** 把图片书源正文里的裸图片地址行转成图片占位符，交给阅读页按图片块渲染 */
function convertBareImageLines(
  text: string,
  baseUrl: string,
  imageStyle: ContentImageStyle | null,
): string {
  if (!text.includes('//')) {
    return text;
  }

  return text
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();

      // 图片地址可能带 Legado 选项（,{...} / 七猫 ,【...】），先分开地址与参数，
      // 只把地址绝对化并原样保留参数文本，避免选项被拼进地址或直接丢掉。
      const { url: bareUrl, rawOption } = splitLegadoImageSrc(trimmed);

      if (!BARE_IMAGE_URL_LINE.test(bareUrl)) {
        return line;
      }

      const resolved = resolveContentImageUrl(bareUrl, baseUrl);

      if (!resolved) {
        return line;
      }

      const stylePart = imageStyle ?? '';
      // 标记格式：{{IMG|enc(url)||style[|enc(rawOption)]}}
      const marker = rawOption
        ? `{{IMG|${encodeURIComponent(resolved)}||${stylePart}|${encodeURIComponent(rawOption)}}}`
        : `{{IMG|${encodeURIComponent(resolved)}||${stylePart}}}`;

      return marker;
    })
    .join('\n');
}

/** 单章与批量直接回存共用播放地址解析，统一在 replaceRegex 之前处理。 */
function resolveRuleMediaContent(
  raw: string,
  baseUrl: string,
  context: RuleEvaluationContext,
  charset?: string | null,
): Promise<string> {
  return resolveMediaSourceText(raw, {
    baseUrl,
    runner: context.runner,
    values: context.values,
    charset: charset ?? null,
    onError: (message) => {
      context.trace?.({
        field: 'ruleContent.content',
        rule: '',
        status: 'error',
        error: message,
      });
    },
  });
}

/**
 * 按 bookSourceType 渲染单页正文：
 * 音频 / 视频书源的正文就是播放地址，不做 HTML 格式化，但按 Legado 播放侧的做法
 * 把地址再分析一次（{{...}} 模板 / <js> 片段求值、相对地址绝对化、`,{...}` 选项原样保留）；
 * 图片书源未配置 imageStyle 时按铺满宽度展示（对齐 Android 漫画默认样式）。
 */
async function renderSourcePage(
  raw: string,
  baseUrl: string,
  imageStyle: ContentImageStyle | null,
  bookKind: LegadoBookKind,
  context: RuleEvaluationContext,
  config: LegadoSourceConfig,
  useHtml: UseHtmlProtection,
): Promise<string> {
  if (bookKind === 'audio' || bookKind === 'video') {
    return resolveRuleMediaContent(raw, baseUrl, context, config.charset);
  }

  const renderedImageStyle: ContentImageStyle | null =
    bookKind === 'image' ? (imageStyle ?? 'FULL') : imageStyle;
  const rendered = renderContentPage(raw, baseUrl, renderedImageStyle, useHtml);

  return bookKind === 'image'
    ? convertBareImageLines(rendered, baseUrl, renderedImageStyle)
    : rendered;
}

interface ContentPageTask {
  content: string;
  /** 全章正文规则与图片/段评相对地址解析统一使用的内容 baseUrl */
  contentBaseUrl: string;
  /** 当前页最终响应地址，用于解析下一页地址 */
  pageUrl: string;
  /** 是否继续解析本页 nextContentUrl（多地址并发抓取的页面不再继续） */
  followNext?: boolean;
}

/**
 * ruleContent.title 的「标题 + 尾部图片地址」协议（AppPattern.imgRegex）。
 *
 * 与 Android 版 `(.*)((?:data|https?):[\s\S]+)$` 的差别：地址必须紧贴字符串结尾，
 * 且只接受 URL 允许的 ASCII 字符，不再吞掉地址之后的文字。原写法会把
 * 「第1章 https://a.com/1.jpg 完」截成「第1章」，并把「完」当成图片地址的一部分。
 * 相对路径需要带路径分隔符或以常见图片后缀结尾，避免把标题里的斜杠误判成图片地址。
 *
 * 用一次尾部扫描与单次锚定校验替代正则回溯，避免规则写宽返回长文本时出现 O(n²)。
 */
const CONTENT_TITLE_IMAGE_EXTENSIONS = ['png', 'jpeg', 'jpg', 'gif', 'webp', 'bmp', 'svg', 'avif'];

/** 图片地址允许的 ASCII 字符集（与旧正则 URL 字符类一致） */
function isContentTitleUrlCharCode(code: number): boolean {
  if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
    return true;
  }

  switch (code) {
    case 45: // -
    case 46: // .
    case 95: // _
    case 126: // ~
    case 58: // :
    case 47: // /
    case 63: // ?
    case 35: // #
    case 91: // [
    case 93: // ]
    case 64: // @
    case 33: // !
    case 36: // $
    case 38: // &
    case 39: // '
    case 40: // (
    case 41: // )
    case 42: // *
    case 43: // +
    case 44: // ,
    case 59: // ;
    case 61: // =
    case 37: // %
      return true;
    default:
      return false;
  }
}

/** [\w.+-] */
function isContentTitleDataCharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 46 ||
    code === 43 ||
    code === 45
  );
}

/** [A-Za-z0-9+/=] */
function isContentTitleBase64CharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 43 ||
    code === 47 ||
    code === 61
  );
}

/** [A-Za-z0-9._-] */
function isContentTitleRelativePrefixCharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 46 ||
    code === 95 ||
    code === 45
  );
}

/** 忽略大小写比较 ASCII 前缀，targetLower 必须是已转小写的字面量 */
function startsWithContentTextIgnoreCase(
  text: string,
  index: number,
  targetLower: string,
): boolean {
  if (index < 0 || index + targetLower.length > text.length) {
    return false;
  }

  for (let offset = 0; offset < targetLower.length; offset += 1) {
    const code = text.charCodeAt(index + offset);
    const lower = code >= 65 && code <= 90 ? code + 32 : code;

    if (lower !== targetLower.charCodeAt(offset)) {
      return false;
    }
  }

  return true;
}

/** data:<mime>;base64,<data> 分支：从结尾反向定位唯一起点 */
function findContentTitleDataStart(value: string, tailStart: number): number | null {
  const length = value.length;
  let index = length;

  while (index > tailStart && isContentTitleBase64CharCode(value.charCodeAt(index - 1))) {
    index -= 1;
  }

  if (index === length) {
    return null;
  }

  const commaIndex = index - 1;

  if (commaIndex < tailStart || value.charCodeAt(commaIndex) !== 44) {
    return null;
  }

  const semiBase64 = ';base64';
  const semiStart = commaIndex - semiBase64.length;

  if (semiStart < tailStart || !startsWithContentTextIgnoreCase(value, semiStart, semiBase64)) {
    return null;
  }

  // mime 类型：[\w.+-]+\/[\w.+-]+
  let cursor = semiStart - 1;
  const secondPartEnd = cursor;

  while (cursor >= tailStart && isContentTitleDataCharCode(value.charCodeAt(cursor))) {
    cursor -= 1;
  }

  if (cursor === secondPartEnd || cursor < tailStart || value.charCodeAt(cursor) !== 47) {
    return null;
  }

  cursor -= 1;
  const firstPartEnd = cursor;

  while (cursor >= tailStart && isContentTitleDataCharCode(value.charCodeAt(cursor))) {
    cursor -= 1;
  }

  if (cursor === firstPartEnd) {
    return null;
  }

  const prefixStart = cursor + 1 - 5;

  if (prefixStart < tailStart || !startsWithContentTextIgnoreCase(value, prefixStart, 'data:')) {
    return null;
  }

  return prefixStart;
}

/** https?:// 分支：取尾部 URL 区里最早的协议起点 */
function findContentTitleHttpStart(value: string, tailStart: number): number | null {
  let best: number | null = null;

  for (const scheme of ['http://', 'https://']) {
    for (let index = tailStart; index + scheme.length < value.length; index += 1) {
      const code = value.charCodeAt(index);

      if (code !== 104 && code !== 72) {
        continue;
      }

      if (!startsWithContentTextIgnoreCase(value, index, scheme)) {
        continue;
      }

      if (best === null || index < best) {
        best = index;
      }

      break;
    }
  }

  return best;
}

/** 相对路径分支：先找尾部图片后缀，再取其后缀之前最早的路径前缀起点 */
function findContentTitleRelativeStart(value: string, tailStart: number): number | null {
  const length = value.length;
  let extensionDot = -1;

  for (let dot = length - 1; dot >= tailStart; dot -= 1) {
    if (value.charCodeAt(dot) !== 46) {
      continue;
    }

    for (const extension of CONTENT_TITLE_IMAGE_EXTENSIONS) {
      const afterExtension = dot + 1 + extension.length;

      if (afterExtension > length) {
        continue;
      }

      if (!startsWithContentTextIgnoreCase(value, dot + 1, extension)) {
        continue;
      }

      if (afterExtension === length || value.charCodeAt(afterExtension) === 63) {
        extensionDot = dot;
        break;
      }
    }

    if (extensionDot >= 0) {
      break;
    }
  }

  if (extensionDot < 0) {
    return null;
  }

  let slashIndex = -1;

  for (let index = tailStart; index < extensionDot; index += 1) {
    if (value.charCodeAt(index) === 47) {
      slashIndex = index;
      break;
    }
  }

  if (slashIndex < 0) {
    return null;
  }

  let start = slashIndex;

  while (start > tailStart && isContentTitleRelativePrefixCharCode(value.charCodeAt(start - 1))) {
    start -= 1;
  }

  return start;
}

/** 拆分「标题 + 尾部图片地址」，无匹配时返回 null */
function splitContentTitleImage(raw: string): { title: string; imgUrl: string } | null {
  // URL 后面的图片动作不是标题的一部分，也不参与尾部 URL 字符匹配。
  const params = parseLegadoImageParams(raw);
  const value = params?.url ?? raw;
  const length = value.length;

  if (length === 0) {
    return null;
  }

  let tailStart = length;

  while (tailStart > 0 && isContentTitleUrlCharCode(value.charCodeAt(tailStart - 1))) {
    tailStart -= 1;
  }

  if (tailStart === length) {
    return null;
  }

  const dataStart = findContentTitleDataStart(value, tailStart);
  const httpStart = findContentTitleHttpStart(value, tailStart);
  const relativeStart = findContentTitleRelativeStart(value, tailStart);

  let start = -1;

  if (dataStart !== null) {
    start = dataStart;
  }

  if (httpStart !== null && (start < 0 || httpStart < start)) {
    start = httpStart;
  }

  if (relativeStart !== null && (start < 0 || relativeStart < start)) {
    start = relativeStart;
  }

  if (start < 0) {
    return null;
  }

  return { title: value.slice(0, start), imgUrl: raw.slice(start) };
}

/** 正文标题候选的长度上限：超过即视为规则抽到了正文，回退目录原标题 */
const CONTENT_TITLE_MAX_LENGTH = 120;

/**
 * 候选标题是否可信。
 *
 * 规则写宽时会把整段正文当成标题：换行是最直接的证据，
 * 长度上限用于兜住「单行但明显是正文」的超长结果。
 */
function isAcceptableContentTitle(title: string): boolean {
  return title.length > 0 && title.length <= CONTENT_TITLE_MAX_LENGTH && !/[\r\n]/.test(title);
}

function decodeMarkerPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

interface ParsedContentTitle {
  title: string | null;
  reviewImg?: string | null;
}

/**
 * 章节标题图标地址：只接受 http(s)、data:image/ 与相对路径，
 * 其余协议一律拒绝，与正文图片的协议白名单保持一致。
 */
function resolveTitleImageUrl(raw: string, baseUrl: string): string | null {
  const trimmed = raw.trim();

  if (!trimmed) {
    return null;
  }

  if (
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) &&
    !/^https?:\/\//i.test(trimmed) &&
    !/^data:image\//i.test(trimmed)
  ) {
    return null;
  }

  const url = resolveContentImageUrl(trimmed, baseUrl);
  const params = parseLegadoImageParams(trimmed);
  return url && params?.option ? `${url},${params.rawOption}` : url;
}

async function resolveContentTitle(
  content: string,
  rule: string,
  context: RuleEvaluationContext,
  baseUrl: string,
): Promise<ParsedContentTitle> {
  const trimmedRule = rule.trim();

  if (!trimmedRule) {
    return { title: null };
  }

  try {
    const extracted = await tracedExtractField(
      createPageItem(content),
      trimmedRule,
      'ruleContent.title',
      { ...context, baseUrl },
    );
    const value = extracted?.trim() ?? '';

    if (!value) {
      return { title: null };
    }

    const split = splitContentTitleImage(value);
    const candidate = (split ? split.title : value).trim();
    const reviewImg = split ? resolveTitleImageUrl(split.imgUrl, baseUrl) : null;
    // MD3 允许只返回图标，保留目录章名。错误或被截断的结果不能清除旧图标。
    const imageOnly = !candidate && Boolean(reviewImg);
    const accepted = imageOnly || (isAcceptableContentTitle(candidate) && (!split || !!reviewImg));
    context.trace?.({
      field: 'ruleContent.title',
      rule: trimmedRule,
      status: accepted ? 'success' : 'empty',
      output: `标题：${accepted && candidate ? candidate : '（保留原名）'}；段评图标：${reviewImg ? '有' : accepted ? '清除' : '保留'}`,
      note: accepted ? null : '标题过长、含换行或图标地址无效，保留原有标题和段评图标',
    });
    if (!accepted) return { title: null };

    // 后续 replaceRegex 等规则应立即看到本次标题和图标，持久化仍由正文写事务决定。
    const chapter = context.values?.chapter;
    if (chapter) {
      if (candidate) chapter.title = candidate;
      chapter.reviewImg = reviewImg;
    }
    return { title: candidate || null, reviewImg };
  } catch (error) {
    if (isScriptAbortError(error)) {
      throw error;
    }

    context.trace?.({
      field: 'ruleContent.title',
      rule: trimmedRule,
      status: 'error',
      error: error instanceof Error ? error.message : '正文标题规则执行失败',
    });
    return { title: null };
  }
}

/**
 * 解析 ruleContent.subContent。
 *
 * 规则结果为 http(s) 地址时二次请求响应文本，否则直接作为文本：
 * 文本/图片书源追加到正文；音频与视频书源由调用方在求值前跳过。
 */
async function resolveSubContentText(
  content: string,
  rule: string,
  config: LegadoSourceConfig,
  context: RuleEvaluationContext,
  baseUrl: string,
  options: ParseContentOptions,
  requestContent: SourceContentRequester,
): Promise<string | null> {
  const trimmedRule = rule.trim();

  if (!trimmedRule) {
    return null;
  }

  const extracted = await tracedExtractField(
    createPageItem(content),
    trimmedRule,
    'ruleContent.subContent',
    { ...context, baseUrl },
  );
  const value = extracted?.trim() ?? '';

  if (!value) {
    return null;
  }

  if (!/^https?:\/\//i.test(value)) {
    return value;
  }

  const headers = await resolveSourceHeaders(config.headerText, config.header, context.runner, {
    ...(context.values ?? {}),
    baseUrl: value,
  });
  const response = await requestContent(value, {
    headers,
    charset: config.charset ?? undefined,
    sourceUrl: config.sourceUrl || undefined,
    concurrentRate: config.concurrentRate,
    concurrencyLimit: config.concurrencyLimit,
    signal: options.signal,
    runScript: context.runner,
    scriptValues: { ...(context.values ?? {}), baseUrl: value },
  });

  return response.text.trim() || null;
}

/**
 * 构造传给图片解密脚本的字节输入：保持数组语义（下标 / length / slice）供
 * 按字节数组解密的脚本使用，并以不可枚举方法提供 read/available/close 模拟
 * InputStream，兼容 `while ((b = data.read()) != -1)` 写法。
 */
function createScriptByteInput(bytes: Uint8Array): number[] {
  const list = Array.from(bytes);
  let position = 0;
  const define = (name: string, value: () => unknown) => {
    Object.defineProperty(list, name, { value, enumerable: false, configurable: true });
  };

  define('read', () => (position < list.length ? list[position++] : -1));
  define('available', () => Math.max(0, list.length - position));
  define('close', () => undefined);
  return list;
}

function scriptOutputToImageBytes(value: unknown): Uint8Array | null {
  if (value === null || value === undefined || typeof value === 'string') {
    return null;
  }

  if (!Array.isArray(value) && !(value instanceof Uint8Array) && typeof value !== 'object') {
    return null;
  }

  const bytes = toByteList(value);
  return bytes.length > 0 ? Uint8Array.from(bytes) : null;
}

function detectImageMimeType(bytes: Uint8Array, contentType?: string | null): string {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }

  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  if (bytes.length >= 3 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp';
  }

  if (bytes.length >= 5 && bytes[0] === 0x3c) {
    let head = '';

    for (const byte of bytes.slice(0, Math.min(bytes.length, 64))) {
      head += String.fromCharCode(byte);
    }

    const lower = head.trimStart().toLowerCase();

    if (lower.startsWith('<svg') || (lower.startsWith('<?xml') && lower.includes('<svg'))) {
      return 'image/svg+xml';
    }
  }

  const declared = contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  return declared.startsWith('image/') ? declared : 'application/octet-stream';
}

export interface DecodeSourceCoverOptions {
  signal?: AbortSignal;
}

/**
 * 图片请求返回 401/403 时补充的排查提示。
 *
 * 图床常见地要求登录态或 Referer：这类失败在网络层只表现为状态码，
 * 这里明确指出可能是 Cookie 缺失，避免被误判成图片地址失效。
 */
function cookieHint(cookieFor: ((url: string) => string) | undefined, status: number): string {
  if (status !== 401 && status !== 403) {
    return '';
  }

  return cookieFor
    ? '，可能是 Cookie 缺失或已失效，请先登录该书源后重试'
    : '，当前请求未携带书源会话 Cookie，可能是 Cookie 缺失';
}

/**
 * 应用书源 coverDecodeJs：下载封面图片，交给脚本按字节数组解密。
 * 解密成功返回 data URL；未配置规则、请求失败或脚本未返回字节数组时回退原封面地址。
 */
export async function decodeSourceCover(
  src: string | null,
  config: Pick<
    LegadoSourceConfig,
    | 'coverDecodeJs'
    | 'headerText'
    | 'header'
    | 'charset'
    | 'sourceUrl'
    | 'concurrentRate'
    | 'concurrencyLimit'
  >,
  context: RuleEvaluationContext,
  options: DecodeSourceCoverOptions = {},
): Promise<string | null> {
  const trimmedRule = (config.coverDecodeJs ?? '').trim();

  if (!src || !trimmedRule) {
    return src;
  }

  if (!/^https?:\/\//i.test(src)) {
    return src;
  }

  const script = parseScriptRule(trimmedRule);
  const code = script?.code ?? trimmedRule;
  const recordTrace = (status: 'success' | 'error', output?: string, error?: string) => {
    context.trace?.({
      field: 'coverDecodeJs',
      rule: trimmedRule,
      status,
      ...(output !== undefined ? { output } : {}),
      ...(error !== undefined ? { error } : {}),
    });
  };

  try {
    const headers = withSessionCookies(
      await resolveSourceHeaders(config.headerText, config.header, context.runner, {
        ...(context.values ?? {}),
        baseUrl: src,
      }),
      context.cookieFor,
      src,
    );
    const response = await runSourceRequest(
      {
        sourceUrl: config.sourceUrl,
        concurrentRate: config.concurrentRate,
        concurrencyLimit: config.concurrencyLimit,
        signal: options.signal,
      },
      () =>
        requestBytes(src, {
          headers,
          throwOnHttpError: false,
          maxBytes: COVER_DOWNLOAD_MAX_BYTES,
          signal: options.signal,
        }),
    );

    if (response.status < 200 || response.status >= 300 || response.bytes.length === 0) {
      recordTrace(
        'error',
        undefined,
        `封面请求失败：HTTP ${response.status}${cookieHint(context.cookieFor, response.status)}`,
      );
      return src;
    }

    if (response.bytes.length > COVER_DECODE_MAX_BYTES) {
      recordTrace(
        'error',
        undefined,
        `封面图片超过解密上限 ${formatDecodeBytes(COVER_DECODE_MAX_BYTES)}，已保留原封面地址`,
      );
      return src;
    }

    const output = await context.runner(code, {
      ...(context.values ?? {}),
      baseUrl: src,
      result: createScriptByteInput(response.bytes),
      src,
    });
    const bytes = scriptOutputToImageBytes(output);

    if (!bytes) {
      recordTrace('error', undefined, '封面解密脚本没有返回字节数组');
      return src;
    }

    if (bytes.length > COVER_DECODE_MAX_BYTES) {
      recordTrace(
        'error',
        undefined,
        `封面解密结果过大（${bytes.length} 字节，超过上限 ${formatDecodeBytes(
          COVER_DECODE_MAX_BYTES,
        )}），已保留原封面地址`,
      );
      return src;
    }

    const mime = detectImageMimeType(bytes, response.contentType);

    // 无法识别图片类型时不生成 data URL：这种结果会在落盘阶段被丢弃，
    // 反而把原本可用的原封面地址换成 null，与「失败保留原封面地址」的约定冲突
    if (mime === 'application/octet-stream') {
      recordTrace('error', undefined, '封面解密结果不是可识别的图片，已保留原封面地址');
      return src;
    }

    recordTrace('success', `已解密封面（${bytes.length} 字节）`);
    return `data:${mime};base64,${base64EncodeBytes(bytes)}`;
  } catch (error) {
    if (isScriptAbortError(error)) {
      throw error;
    }

    if (options.signal?.aborted) {
      throw new AppError('CANCELLED', '已停止测试');
    }

    recordTrace('error', undefined, error instanceof Error ? error.message : '封面解密失败');
    return src;
  }
}

/**
 * 下载需要解密或随配色变化的正文图片，以 data URL 与正文一起原子缓存。
 * 无脚本时直接保留响应字节。失败或超过预算时保留原图地址。
 *
 * 图片下载按网络设置的并发数做受限并发，解密脚本仍逐张串行执行；
 * 单图与单章累计解密体积都有上限，超限的图片保留原图地址并记入 trace。
 */
async function cacheContentImages(
  text: string,
  rule: string,
  config: LegadoSourceConfig,
  context: RuleEvaluationContext,
  baseUrl: string,
  options: ParseContentOptions,
): Promise<string> {
  const trimmedRule = rule.trim();
  const themed = isThemeAware(config);

  if ((!trimmedRule && !themed) || options.decodeImages === false) {
    return text;
  }

  const script = parseScriptRule(trimmedRule);
  const code = script?.code ?? trimmedRule;
  const markerPattern = /\{\{IMG\|([^|]*)\|([^|]*)(?:\|([^}]*))?\}\}/g;
  const sources = new Set<string>();
  let match: RegExpExecArray | null;

  while ((match = markerPattern.exec(text)) !== null) {
    const src = decodeMarkerPart(match[1] ?? '');

    if (!/^(?:https?:)?\/\//i.test(src)) {
      continue;
    }

    const resolved = resolveContentImageUrl(src, baseUrl);

    if (resolved) {
      sources.add(resolved);
    }
  }

  if (sources.size === 0) {
    return text;
  }

  // 请求头解析：静态请求头与图片地址无关，整章只解析一次后复用；
  // header 脚本按每张图片地址求值（书源用它拼 Referer 或算签名），脚本执行保持串行。
  const scriptedHeaders = isScriptHeader(config.headerText);
  let staticHeaders: Record<string, string> | null = null;
  const scriptedHeaderMap = new Map<string, Record<string, string>>();

  if (scriptedHeaders) {
    for (const source of sources) {
      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      scriptedHeaderMap.set(
        source,
        await resolveSourceHeaders(config.headerText, config.header, context.runner, {
          ...(context.values ?? {}),
          baseUrl: source,
        }),
      );
    }
  } else {
    staticHeaders = await resolveSourceHeaders(
      config.headerText,
      config.header,
      context.runner,
      context.values ?? {},
    );
  }

  const headersFor = (source: string): Record<string, string> => {
    let headers = staticHeaders ?? scriptedHeaderMap.get(source) ?? config.header;
    // 普通配图原由 WebKit 直接加载。跨站时不把正文站点的静态凭据带到图床。
    if (!trimmedRule && getOrigin(source) !== getOrigin(config.sourceUrl || baseUrl)) {
      headers = Object.fromEntries(
        Object.entries(headers).filter(([key]) =>
          /^(user-agent|referer|accept|accept-language)$/i.test(key),
        ),
      );
    }
    const requestHeaders = withSessionCookies(headers, context.cookieFor, source);
    if (themed) {
      const key = Object.keys(requestHeaders).find(
        (name) => name.toLowerCase() === 'cache-control',
      );
      if (!key) requestHeaders['Cache-Control'] = 'no-cache';
      else if (!/\bno-(cache|store)\b/i.test(requestHeaders[key]))
        requestHeaders[key] += ', no-cache';
    }
    return requestHeaders;
  };

  /** 解密后的图片：data URL 与原始字节数，用于单章累计体积核算 */
  type DecodedImage = { dataUrl: string; bytes: number };

  const decoded = new Map<string, DecodedImage>();
  /** 已成功解码的原始字节合计：按唯一地址计，与写入阶段的字符核算互补 */
  let decodedBytes = 0;
  let failure: string | null = null;
  /** 单图超限被跳过的数量 */
  let skippedBySize = 0;
  /** 单章累计超限被跳过的数量 */
  let skippedByTotal = 0;

  const sourceList = Array.from(sources);
  const concurrency = Math.max(
    1,
    Math.min(
      CONTENT_IMAGE_DECODE_MAX_CONCURRENCY,
      Math.round(getNetworkSettings().searchConcurrency) || 1,
      sourceList.length,
    ),
  );
  let nextIndex = 0;

  /** 下载一张图片；解密脚本必须在主协程串行执行，因此这里只返回原始字节 */
  const downloadOne = async (
    source: string,
  ): Promise<{ source: string; bytes: Uint8Array; contentType: string | null } | null> => {
    if (options.signal?.aborted) {
      throw new AppError('CANCELLED', '已停止测试');
    }

    try {
      const headers = headersFor(source);
      const response = await runSourceRequest(
        {
          sourceUrl: config.sourceUrl,
          concurrentRate: config.concurrentRate,
          concurrencyLimit: config.concurrencyLimit,
          signal: options.signal,
        },
        () =>
          requestBytes(source, {
            headers,
            throwOnHttpError: false,
            maxBytes: CONTENT_IMAGE_DOWNLOAD_MAX_BYTES,
            signal: options.signal,
          }),
      );

      if (response.status < 200 || response.status >= 300 || response.bytes.length === 0) {
        failure ??= `图片请求失败：HTTP ${response.status}${cookieHint(
          context.cookieFor,
          response.status,
        )}`;
        return null;
      }

      return { source, bytes: response.bytes, contentType: response.contentType };
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }

      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      failure ??= error instanceof Error ? error.message : '图片解密失败';
      return null;
    }
  };

  /** 单图超限时直接跳过，避免为超大图片生成 base64 中间串 */
  const decodeOne = async (bytes: Uint8Array, contentType: string | null, source: string) => {
    if (options.signal?.aborted) {
      throw new AppError('CANCELLED', '已停止测试');
    }

    // 位图脚本先裁切长图，原图受下载上限约束，裁切输出仍按单图及单章预算检查。
    if (bytes.length > CONTENT_IMAGE_DECODE_MAX_BYTES && !/\bBitmapFactory\b/.test(code)) {
      skippedBySize += 1;
      return;
    }

    try {
      const result = trimmedRule
        ? scriptOutputToImageBytes(
            await context.runner(code, {
              ...(context.values ?? {}),
              baseUrl,
              result: createScriptByteInput(bytes),
              src: source,
            }),
          )
        : bytes;

      if (!result) {
        failure ??= '图片解密脚本没有返回字节数组';
        return;
      }

      if (result.length > CONTENT_IMAGE_DECODE_MAX_BYTES) {
        skippedBySize += 1;
        return;
      }

      const mime = detectImageMimeType(result, contentType);

      // 与封面解密对齐：无法识别图片类型时不写入 decoded，占位符保留原图地址。
      // 这种结果在 WebView 里渲染为空白，反而会让原本可显示的图片失效
      if (mime === 'application/octet-stream') {
        failure ??= '图片解密结果不是可识别的图片，已保留原图地址';
        return;
      }

      // 累计预算必须在生成 base64 之前判断：超限图片若先生成 data URL 再丢弃，
      // 内存峰值会随图片数量线性增长，图片书一章几十张图就有 OOM 风险
      if (decodedBytes + result.length > CONTENT_IMAGE_DECODE_TOTAL_MAX_BYTES) {
        skippedByTotal += 1;
        return;
      }

      decodedBytes += result.length;

      decoded.set(source, {
        dataUrl: `data:${mime};base64,${base64EncodeBytes(result)}`,
        bytes: result.length,
      });
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }

      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      failure ??= error instanceof Error ? error.message : '图片解密失败';
    }
  };

  // 解密脚本会改写全局宿主对象，必须严格串行：下载可并发，解密按下载完成的顺序排队
  let decodeQueue: Promise<void> = Promise.resolve();
  const decodeInOrder = (
    bytes: Uint8Array,
    contentType: string | null,
    source: string,
  ): Promise<void> => {
    const next = decodeQueue
      .catch(() => undefined)
      .then(() => decodeOne(bytes, contentType, source));

    decodeQueue = next.catch(() => undefined);
    return next;
  };

  // 下载完成即解密并释放字节，内存峰值控制在并发数份以内
  const worker = async (): Promise<void> => {
    while (nextIndex < sourceList.length && !options.signal?.aborted) {
      const index = nextIndex;
      nextIndex += 1;
      const source = sourceList[index];

      if (!source) {
        continue;
      }

      const downloaded = await downloadOne(source);

      if (!downloaded) {
        continue;
      }

      await decodeInOrder(downloaded.bytes, downloaded.contentType, downloaded.source);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, sourceList.length) }, () => worker()),
  );

  if (options.signal?.aborted) {
    throw new AppError('CANCELLED', '已停止测试');
  }

  if (decoded.size === 0 && skippedBySize === 0 && skippedByTotal === 0) {
    context.trace?.({
      field: 'ruleContent.imageDecode',
      rule: trimmedRule,
      status: 'error',
      error: failure ?? '没有图片解密成功',
    });
    return text;
  }

  markerPattern.lastIndex = 0;

  // 累计体积按唯一图片地址核算：同一张图重复出现时复用同一份 data URL，
  // 若按占位符出现次数重复扣减，会出现前面内联、后面保留外链，
  // 离线时同一张图时有时无，且原因不可见
  let writtenBytes = 0;
  /** 已扣过本章累计预算的图片地址 */
  const budgetedSources = new Set<string>();
  /** 因累计上限被整体拒绝的图片地址：同源后续出现统一保留外链，保证呈现一致 */
  const refusedSources = new Set<string>();
  let inlined = 0;
  /** 已内联的唯一图片地址数量，用于区分「张」与「处」 */
  const inlinedSources = new Set<string>();

  const replaced = text.replace(
    markerPattern,
    (whole: string, srcEncoded: string, altEncoded: string, style?: string) => {
      const src = decodeMarkerPart(srcEncoded);
      const resolved = resolveContentImageUrl(src, baseUrl);
      const hit = resolved ? decoded.get(resolved) : undefined;

      if (!hit || !resolved) {
        return whole;
      }

      if (refusedSources.has(resolved)) {
        return whole;
      }

      if (!budgetedSources.has(resolved)) {
        if (writtenBytes + hit.bytes > CONTENT_IMAGE_DECODE_TOTAL_MAX_BYTES) {
          refusedSources.add(resolved);
          skippedByTotal += 1;
          return whole;
        }

        budgetedSources.add(resolved);
        writtenBytes += hit.bytes;
      }

      inlined += 1;
      inlinedSources.add(resolved);

      const stylePart = style ? `|${style}` : '';
      // 带参数的图片额外保存原始地址，点击脚本应看到站点 URL，不应收到内联字节。
      const original = themed && style?.includes('|') ? `|${srcEncoded}` : '';
      return `{{IMG|${encodeURIComponent(hit.dataUrl)}|${altEncoded}${stylePart}${original}}}`;
    },
  );

  if (skippedBySize > 0 || skippedByTotal > 0) {
    const reasons: string[] = [];

    if (skippedBySize > 0) {
      reasons.push(
        `${skippedBySize} 张超过单图上限 ${formatDecodeBytes(CONTENT_IMAGE_DECODE_MAX_BYTES)}`,
      );
    }

    if (skippedByTotal > 0) {
      reasons.push(
        `${skippedByTotal} 张超出本章累计上限 ${formatDecodeBytes(CONTENT_IMAGE_DECODE_TOTAL_MAX_BYTES)}`,
      );
    }

    context.trace?.({
      field: 'ruleContent.imageDecode',
      rule: trimmedRule,
      status: 'error',
      error: `已内联 ${inlinedSources.size} 张图片（${inlined} 处），跳过 ${
        skippedBySize + skippedByTotal
      } 张（${reasons.join('；')}），超限图片保留原图地址`,
    });
  } else if (failure) {
    context.trace?.({
      field: 'ruleContent.imageDecode',
      rule: trimmedRule,
      status: 'error',
      error: `${inlinedSources.size} 张图片解密成功（${inlined} 处），部分失败：${failure}`,
    });
  } else {
    context.trace?.({
      field: 'ruleContent.imageDecode',
      rule: trimmedRule,
      status: 'success',
      output: `已解密 ${inlinedSources.size} 张图片（${inlined} 处）`,
    });
  }

  return replaced;
}

/** 批量直接回存和 mainJs 返回的正文没有经过分页解析，单独抽取需要缓存的图片。 */
export async function cacheDirectChapterImages(
  text: string,
  config: LegadoSourceConfig,
  baseUrl: string,
  context: RuleEvaluationContext,
  options: ParseContentOptions = {},
): Promise<string> {
  const kind = getLegadoBookKind(config.bookSourceType);
  if (
    !isThemeAware(config) ||
    options.decodeImages === false ||
    (kind !== 'image' && kind !== 'text')
  )
    return text;
  if (!/<img\b|\{\{IMG\|/i.test(text) && kind !== 'image') return text;
  const protection = createUseHtmlProtection();
  const style =
    normalizeContentImageStyle(config.ruleContent.imageStyle) ?? (kind === 'image' ? 'FULL' : null);
  const marked = extractContentImages(protectUseHtmlBlocks(text, protection), baseUrl, style);
  const images = kind === 'image' ? convertBareImageLines(marked, baseUrl, style) : marked;
  const cached = await cacheContentImages(
    images,
    config.ruleContent.imageDecode ?? '',
    config,
    context,
    baseUrl,
    options,
  );
  return finishUseHtmlBlocks(cached, protection).trim();
}

/**
 * 批量正文 java.cacheContent 和返回对象中直接附带的 content 后处理。
 *
 * 对齐 Legado BatchContentContext.applyContentReplace：配置 replaceRegex 时逐行 trim 后执行替换规则
 * （脚本替换经 runner 异步求值），再与单章正文一致地清理零宽字符、统一换行并丢弃空行。
 * 结果空白时返回 null，表示该章未成功回存，调用方按单章流程兜底。
 */
export async function finalizeBatchSourceContent(
  content: string,
  config: LegadoSourceConfig,
  baseUrl: string,
  context: RuleEvaluationContext,
  options: ParseContentOptions = {},
): Promise<ParsedSourceContent | null> {
  const replaceRule = (config.ruleContent.replaceRegex ?? '').trim();
  const bookKind = getLegadoBookKind(config.bookSourceType ?? 0);
  let text = content;

  if (bookKind === 'audio' || bookKind === 'video') {
    text = await resolveRuleMediaContent(content, baseUrl, context, config.charset);
  }

  const parsedTitle = await resolveContentTitle(
    content,
    config.ruleContent.title ?? '',
    context,
    baseUrl,
  );

  if (replaceRule) {
    text = text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .join('\n');

    try {
      text = await applySourceReplaceRegex(text, replaceRule, {
        ...context,
        baseUrl: context.baseUrl ?? baseUrl,
      });
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }

      // 与单章正文路径一致：替换脚本失败时保留原文
    }
  }

  const normalized = text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');

  if (!normalized) {
    return null;
  }

  const chapterContext = asPlainRecord(context.values?.chapter);
  const chapterImgUrl = resolveChapterContextImgUrl(chapterContext, baseUrl);

  return {
    content: await cacheDirectChapterImages(normalized, config, baseUrl, context, options),
    ...parsedTitle,
    imgUrl: chapterImgUrl,
    imageStyle: null,
    variables: serializeChapterVariables(chapterContext),
    lyric: readChapterContextText(chapterContext, 'lyric'),
    danmaku: readChapterContextText(chapterContext, 'danmaku'),
  };
}

export async function parseContentResult(
  content: string,
  config: LegadoSourceConfig,
  baseUrl: string,
  context: RuleEvaluationContext,
  options: ParseContentOptions = {},
): Promise<ParsedSourceContent> {
  const bookKind = getLegadoBookKind(config.bookSourceType);

  if (bookKind === 'file') {
    throw new AppError('RULE_UNSUPPORTED', '文件书源不支持正文解析，请使用详情里的下载链接');
  }

  const contextChapter = asPlainRecord(context.values?.chapter);
  const chapterUrl = typeof contextChapter?.url === 'string' ? contextChapter.url.trim() : '';
  const chapterTitle = typeof contextChapter?.title === 'string' ? contextChapter.title.trim() : '';
  const chapterIsVolume = contextChapter?.isVolume === true;
  const contextImgUrl = resolveChapterContextImgUrl(contextChapter, baseUrl);
  const rule = config.ruleContent.content ?? '';

  if (!rule.trim()) {
    // Legado：未配置正文规则时直接把章节地址当作正文返回
    const fallbackContent = chapterUrl || baseUrl;

    if (getLegadoBookKind(config.bookSourceType) === 'text') {
      context.trace?.({
        field: 'ruleContent.content',
        rule: '',
        status: 'empty',
        error: '未配置正文规则，按 Legado 语义返回章节地址',
        output: fallbackContent,
      });
    }

    return {
      content: fallbackContent,
      title: null,
      imgUrl: contextImgUrl,
      imageStyle: null,
      variables: null,
      lyric: null,
      danmaku: null,
    };
  }

  if (chapterIsVolume && chapterTitle && chapterUrl.startsWith(chapterTitle)) {
    // Legado：分卷章节正文直接返回 tag，不对应可请求的正文页面
    const tag = typeof contextChapter?.tag === 'string' ? contextChapter.tag : '';
    return {
      content: tag,
      title: null,
      imgUrl: contextImgUrl,
      imageStyle: null,
      variables: null,
      lyric: null,
      danmaku: null,
    };
  }

  const nextRule = config.ruleContent.nextContentUrl ?? '';
  const imageStyle = normalizeContentImageStyle(config.ruleContent.imageStyle);
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? DEFAULT_SOURCE_MAX_PAGES));
  const requestContent = options.requestContent ?? requestSourceContent;
  const fetchPage: ContentPageFetcher =
    options.fetchPage ??
    (async (url: string) => {
      const headers = await resolveSourceHeaders(config.headerText, config.header, context.runner, {
        ...(context.values ?? {}),
        baseUrl: url,
      });

      return requestContent(url, {
        headers,
        charset: config.charset ?? undefined,
        sourceUrl: config.sourceUrl || undefined,
        concurrentRate: config.concurrentRate,
        concurrencyLimit: config.concurrencyLimit,
        signal: options.signal,
        runScript: context.runner,
        scriptValues: { ...(context.values ?? {}), baseUrl: url },
        ...getContentWebViewOptions(config, false),
      });
    });
  const firstPageUrl = (options.firstPageUrl ?? baseUrl).trim();
  const stopRaw =
    typeof context.values?.nextChapterUrl === 'string' ? context.values.nextChapterUrl.trim() : '';
  // 停止地址统一解析一次并规范化，避免目录地址与分页地址在协议、尾斜杠、参数顺序上不同而误判
  const stopUrl = stopRaw ? normalizeStopUrl(resolveRuleUrl(firstPageUrl || baseUrl, stopRaw)) : '';
  const visited = new Set<string>();
  const queue: ContentPageTask[] = [
    { content, contentBaseUrl: baseUrl, pageUrl: firstPageUrl || baseUrl, followNext: true },
  ];

  if (firstPageUrl) {
    visited.add(firstPageUrl);
  }

  const pageTexts: string[] = [];
  // <usehtml> 片段在各页渲染时换成私有区占位符，全章归一化与图片解密之后再统一还原
  const useHtml = createUseHtmlProtection();
  let pageIndex = 0;

  while (queue.length > 0 && pageIndex < maxPages) {
    const page = queue.shift();

    if (!page) {
      break;
    }

    // 正文规则的 @text/默认 text 按块级标签保留段落换行，其余字段仍折叠空白
    const pageContext: RuleEvaluationContext = {
      ...context,
      baseUrl: page.contentBaseUrl,
      paragraphText: true,
    };
    let raw = '';

    try {
      raw = await tracedEvaluateContent(page.content, rule, 'ruleContent.content', pageContext);
    } catch (error) {
      // 取消请求不应被当成正文截断吞掉，与分页请求的取消处理保持一致
      if (isScriptAbortError(error)) {
        throw error;
      }

      // 首页没有可保留的正文，保持原有上抛语义
      if (pageIndex === 0) {
        throw error;
      }

      // tracedEvaluateContent 已记录 ruleContent.content 错误轨迹，续页失败时保留已收集正文
      context.trace?.({
        field: 'ruleContent.pagination',
        rule,
        status: 'error',
        error: `第 ${pageIndex + 1} 页正文规则执行失败，已保留已抓取正文：${
          error instanceof Error ? error.message : '未知错误'
        }`,
      });
      break;
    }

    if (!raw && pageIndex === 0) {
      throw new AppError('VALIDATION_FAILED', '没有解析到正文，请检查 ruleContent 配置');
    }

    if (raw) {
      pageTexts.push(
        await renderSourcePage(
          raw,
          page.contentBaseUrl,
          imageStyle,
          bookKind,
          context,
          config,
          useHtml,
        ),
      );
    }

    pageIndex += 1;

    if (!nextRule.trim() || page.followNext === false) {
      continue;
    }

    if (!stopRaw) {
      context.trace?.({
        field: 'ruleContent.pagination',
        rule: nextRule,
        status: 'empty',
        output: '未提供 nextChapterUrl，按已访问地址去重与页数上限继续分页',
      });
    }

    let nextValues: string[] = [];
    const nextContext: RuleEvaluationContext = {
      ...context,
      baseUrl: page.pageUrl || page.contentBaseUrl,
    };

    try {
      nextValues = await tracedEvaluateContentValues(
        page.content,
        nextRule,
        'ruleContent.nextContentUrl',
        nextContext,
      );
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }

      // tracedEvaluateContentValues 已记录错误，下一页规则失败时保留已取到的正文
      continue;
    }

    const baseForNext = page.pageUrl || page.contentBaseUrl;
    const candidates: string[] = [];

    for (const rawUrl of nextValues.flatMap((value) => parseNextPageUrls(value))) {
      const nextUrl = resolveRuleUrl(baseForNext, rawUrl);

      if (!nextUrl || visited.has(nextUrl) || isSameStopUrl(nextUrl, stopUrl)) {
        continue;
      }

      visited.add(nextUrl);
      candidates.push(nextUrl);
    }

    let truncated = false;
    const remainingSlots = Math.max(0, maxPages - (pageIndex + queue.length));
    const targets = candidates.slice(0, remainingSlots);

    if (targets.length < candidates.length) {
      truncated = true;
    }

    if (targets.length > 0) {
      // 单一下一页地址按链式继续；多个地址（如分页下拉框给出全部页）并发抓取，
      // 并发页不再继续解析各自的 nextContentUrl
      const followNext = targets.length === 1;
      const fetched = await runWithConcurrency(
        targets,
        SOURCE_PAGE_FETCH_CONCURRENCY,
        async (nextUrl) => {
          try {
            const response = await fetchPage(nextUrl);
            const pageUrl = (response.url || nextUrl).trim();

            if (pageUrl && pageUrl !== nextUrl) {
              if (visited.has(pageUrl)) {
                return null;
              }

              visited.add(pageUrl);
            }

            if (isSameStopUrl(pageUrl || nextUrl, stopUrl)) {
              return null;
            }

            return {
              content: response.text,
              contentBaseUrl: page.contentBaseUrl,
              pageUrl: pageUrl || nextUrl,
              followNext,
            };
          } catch (error) {
            // 配色重抓时不能把断网造成的残章标为新配色，覆盖已有的完整离线正文。
            if (
              isScriptAbortError(error) ||
              (isThemeAware(config) && error instanceof AppError && error.code === 'NETWORK_ERROR')
            ) {
              throw error;
            }

            context.trace?.({
              field: 'ruleContent.nextContentUrl',
              rule: nextRule,
              status: 'error',
              error: error instanceof Error ? error.message : '正文分页请求失败',
            });
            return null;
          }
        },
      );

      for (const task of fetched) {
        if (task) {
          queue.push(task);
        }
      }
    }

    if (truncated) {
      context.trace?.({
        field: 'ruleContent.pagination',
        rule: nextRule,
        status: 'error',
        error: `正文分页已达上限 ${maxPages} 页，后续内容未抓取`,
      });
    }
  }

  const subContentRule = (config.ruleContent.subContent ?? '').trim();
  let lyricFromSubContent: string | null = null;
  let danmakuFromSubContent: string | null = null;

  // 音频/视频书源的 subContent 分别是歌词与弹幕（Legado BookContent.putLyric / putDanmaku），
  // 不再拼进正文，随解析结果交给调用方持久化
  if (subContentRule) {
    try {
      const subContent = await resolveSubContentText(
        content,
        subContentRule,
        config,
        context,
        baseUrl,
        options,
        requestContent,
      );

      if (subContent) {
        if (bookKind === 'audio') {
          lyricFromSubContent = subContent;
        } else if (bookKind === 'video') {
          danmakuFromSubContent = subContent;
        } else {
          pageTexts.push(
            subContent.includes('<')
              ? await renderSourcePage(
                  subContent,
                  baseUrl,
                  imageStyle,
                  bookKind,
                  context,
                  config,
                  useHtml,
                )
              : subContent,
          );
        }
      }
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }

      if (options.signal?.aborted) {
        throw new AppError('CANCELLED', '已停止测试');
      }

      context.trace?.({
        field: 'ruleContent.subContent',
        rule: subContentRule,
        status: 'error',
        error: error instanceof Error ? error.message : '副文解析失败',
      });
    }
  }

  const parsedTitle = await resolveContentTitle(
    content,
    config.ruleContent.title ?? '',
    context,
    baseUrl,
  );

  const text = pageTexts.join('\n');
  const replaceRegexRule = config.ruleContent.replaceRegex ?? '';
  let replacedText = text;

  if (replaceRegexRule.trim()) {
    const startedAt = Date.now();

    try {
      replacedText = await applySourceReplaceRegex(text, replaceRegexRule, context);
      context.trace?.({
        field: 'ruleContent.replaceRegex',
        rule: replaceRegexRule,
        status: replacedText !== text ? 'success' : 'empty',
        output: replacedText,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }

      context.trace?.({
        field: 'ruleContent.replaceRegex',
        rule: replaceRegexRule,
        status: 'error',
        error: error instanceof Error ? error.message : '替换规则执行失败',
        elapsedMs: Date.now() - startedAt,
      });
      replacedText = text;
    }
  }

  // 纯文本与 HTML 两条路径都做同样的尾部清理：清理零宽字符、统一换行，
  // 逐行 trim 并丢弃空行；替换规则可能删掉整行或留下额外空白，这里一并收敛。
  // <usehtml> 片段此时仍是私有区占位符，逐行 trim 只作用于普通文本
  let normalized = replacedText
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');

  normalized = await cacheContentImages(
    normalized,
    config.ruleContent.imageDecode ?? '',
    config,
    context,
    baseUrl,
    options,
  );

  if (!normalized) {
    throw new AppError('VALIDATION_FAILED', '正文内容为空');
  }

  // 归一化与图片解密之后再还原 usehtml 片段：块内缩进与空行原样保留，块整体独立成行；
  // imageDecode 只处理正文图片占位符，块内 <img> 由阅读页按 HTML 块解析
  normalized = finishUseHtmlBlocks(normalized, useHtml);

  const finalChapter = asPlainRecord(context.values?.chapter);
  // 脚本插图与标题段评可同时存在，两者共用协议白名单。
  const chapterImgUrl = resolveChapterContextImgUrl(finalChapter, baseUrl);

  return {
    content: normalized,
    ...parsedTitle,
    imgUrl: chapterImgUrl,
    imageStyle,
    variables: serializeChapterVariables(finalChapter),
    lyric: lyricFromSubContent ?? readChapterContextText(finalChapter, 'lyric'),
    danmaku: danmakuFromSubContent ?? readChapterContextText(finalChapter, 'danmaku'),
  };
}

export async function parseContent(
  content: string,
  config: LegadoSourceConfig,
  baseUrl: string,
  context: RuleEvaluationContext,
  options: ParseContentOptions = {},
): Promise<string> {
  const result = await parseContentResult(content, config, baseUrl, context, options);
  return result.content;
}
