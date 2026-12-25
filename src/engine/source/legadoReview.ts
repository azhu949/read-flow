import { AppError, getErrorMessage, isScriptAbortError } from '@/utils/errors';

import { findUrlOptionsSeparator, parseLooseJson } from '../legado-js/urlOptions';
import type { LegadoScriptValues } from '../legado-js/types';
import { resolveRuleUrl } from '../network/url';
import { outerHtmlOf } from '../rule/html';
import { queryJsonPath } from '../rule/jsonpath';
import {
  extractFieldAsync,
  extractFieldValuesAsync,
  selectItemsAsync,
  type RuleEvaluationContext,
  type RuleScriptRunner,
} from '../rule/script';
import type { RuleFieldOptions, RuleItem } from '../rule';
import { createPageItem } from './legadoBook';

/**
 * 段评/本章说规则解析，对齐 LegadoTeam 的 ReviewRule 与 ReviewRuleParser。
 *
 * 同时兼容旧版自造的 8 个 ruleReview 字段：
 * 新版 detail/reply 字段缺失时回落旧字段（reviewList / nextReviewUrl / idRule / authorRule）。
 * 写操作字段（voteUpUrl / voteDownUrl / postReviewUrl / postQuoteUrl / deleteUrl）只解析保留，
 * 本模块不发起任何写请求。
 */

/** ruleReview 全部字段（标准 ReviewRule + 旧版 8 字段 + LegadoTeam summary/detail/reply） */
export interface LegadoReviewRule {
  /** 新版段评总开关；与参考 ReviewRule.enabled 一致，必须显式 true（true/1）才启用新版协议 */
  enabled: boolean;
  /** 标准 ReviewRule 字段 */
  reviewUrl: string;
  avatarRule: string;
  contentRule: string;
  postTimeRule: string;
  /** 获取段评回复的地址（可带 {{reviewId}} 等模板变量） */
  reviewQuoteUrl: string;
  /** 写操作字段：只解析保留，当前节点不执行 */
  voteUpUrl: string;
  voteDownUrl: string;
  postReviewUrl: string;
  postQuoteUrl: string;
  deleteUrl: string;
  /** 旧版自造字段 */
  reviewList: string;
  nextReviewUrl: string;
  idRule: string;
  authorRule: string;
  /** LegadoTeam 新版 summary 段落统计协议 */
  reviewSummaryUrl: string;
  summaryListRule: string;
  summaryParagraphIndexRule: string;
  summaryParagraphDataRule: string;
  summaryCountRule: string;
  /** LegadoTeam 新版 detail 列表与分页协议 */
  reviewDetailUrl: string;
  reviewDetailNextPageUrl: string;
  detailListRule: string;
  detailIdRule: string;
  detailAvatarRule: string;
  detailNameRule: string;
  detailBadgeRule: string;
  detailContentRule: string;
  /** LegadoTeam 新版 reply 列表协议 */
  replyListRule: string;
  replyIdRule: string;
  replyAvatarRule: string;
  replyNameRule: string;
  replyBadgeRule: string;
  replyContentRule: string;
}

function readRuleText(rules: Record<string, string>, key: string): string {
  const value = rules[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** 读取 ruleReview：标准字段与新版字段原样保留，旧字段缺失时由 effective* 辅助函数回落 */
export function readLegadoReviewRule(rules: Record<string, string>): LegadoReviewRule {
  const rawEnabled = readRuleText(rules, 'enabled').toLowerCase();

  return {
    // 对齐参考 ReviewRule.enabled 缺省 false：只有显式 true/1 才启用新版协议
    // （旧 8 字段路径不依赖 enabled，仍按 reviewList / nextReviewUrl / idRule / authorRule 回落）
    enabled: rawEnabled === 'true' || rawEnabled === '1',
    reviewUrl: readRuleText(rules, 'reviewUrl'),
    avatarRule: readRuleText(rules, 'avatarRule'),
    contentRule: readRuleText(rules, 'contentRule'),
    postTimeRule: readRuleText(rules, 'postTimeRule'),
    reviewQuoteUrl: readRuleText(rules, 'reviewQuoteUrl'),
    voteUpUrl: readRuleText(rules, 'voteUpUrl'),
    voteDownUrl: readRuleText(rules, 'voteDownUrl'),
    postReviewUrl: readRuleText(rules, 'postReviewUrl'),
    postQuoteUrl: readRuleText(rules, 'postQuoteUrl'),
    deleteUrl: readRuleText(rules, 'deleteUrl'),
    reviewList: readRuleText(rules, 'reviewList'),
    nextReviewUrl: readRuleText(rules, 'nextReviewUrl'),
    idRule: readRuleText(rules, 'idRule'),
    authorRule: readRuleText(rules, 'authorRule'),
    reviewSummaryUrl: readRuleText(rules, 'reviewSummaryUrl'),
    summaryListRule: readRuleText(rules, 'summaryListRule'),
    summaryParagraphIndexRule: readRuleText(rules, 'summaryParagraphIndexRule'),
    summaryParagraphDataRule: readRuleText(rules, 'summaryParagraphDataRule'),
    summaryCountRule: readRuleText(rules, 'summaryCountRule'),
    reviewDetailUrl: readRuleText(rules, 'reviewDetailUrl'),
    reviewDetailNextPageUrl: readRuleText(rules, 'reviewDetailNextPageUrl'),
    detailListRule: readRuleText(rules, 'detailListRule'),
    detailIdRule: readRuleText(rules, 'detailIdRule'),
    detailAvatarRule: readRuleText(rules, 'detailAvatarRule'),
    detailNameRule: readRuleText(rules, 'detailNameRule'),
    detailBadgeRule: readRuleText(rules, 'detailBadgeRule'),
    detailContentRule: readRuleText(rules, 'detailContentRule'),
    replyListRule: readRuleText(rules, 'replyListRule'),
    replyIdRule: readRuleText(rules, 'replyIdRule'),
    replyAvatarRule: readRuleText(rules, 'replyAvatarRule'),
    replyNameRule: readRuleText(rules, 'replyNameRule'),
    replyBadgeRule: readRuleText(rules, 'replyBadgeRule'),
    replyContentRule: readRuleText(rules, 'replyContentRule'),
  };
}

/** 详情/旧单页列表规则：新版 detailListRule 优先，缺失回落旧 reviewList */
export function effectiveReviewListRule(rule: LegadoReviewRule): string {
  return (rule.enabled ? rule.detailListRule : '') || rule.reviewList;
}

/** 条目 ID：新版 detailIdRule 优先，缺失回落旧 idRule */
export function effectiveReviewIdRule(rule: LegadoReviewRule): string {
  return (rule.enabled ? rule.detailIdRule : '') || rule.idRule;
}

/** 作者/昵称：新版 detailNameRule 优先，缺失回落旧 authorRule */
export function effectiveReviewAuthorRule(rule: LegadoReviewRule): string {
  return (rule.enabled ? rule.detailNameRule : '') || rule.authorRule;
}

/** 头像：新版 detailAvatarRule 优先，缺失回落标准/旧 avatarRule */
export function effectiveReviewAvatarRule(rule: LegadoReviewRule): string {
  return (rule.enabled ? rule.detailAvatarRule : '') || rule.avatarRule;
}

/** 旧单页 reviewUrl 流程的正文规则：标准 contentRule 优先，缺失回落 detailContentRule */
export function effectiveReviewGenericContentRule(rule: LegadoReviewRule): string {
  return rule.contentRule || (rule.enabled ? rule.detailContentRule : '');
}

/** 新版 detail 流程的正文规则：detailContentRule 优先，缺失回落标准/旧 contentRule */
export function effectiveReviewDetailContentRule(rule: LegadoReviewRule): string {
  return (rule.enabled ? rule.detailContentRule : '') || rule.contentRule;
}

/** 分页规则：新版 reviewDetailNextPageUrl 优先，缺失回落旧 nextReviewUrl */
export function effectiveReviewNextPageRule(rule: LegadoReviewRule): string {
  return (rule.enabled ? rule.reviewDetailNextPageUrl : '') || rule.nextReviewUrl;
}

/** 新版 summary 协议是否可用（对齐 ReviewRule.configuredSummaryUrl 与 ReviewController.getSummary） */
export function hasReviewSummaryRule(rule: LegadoReviewRule): boolean {
  return (
    rule.enabled &&
    Boolean(rule.reviewSummaryUrl) &&
    Boolean(rule.summaryListRule) &&
    Boolean(rule.summaryParagraphIndexRule) &&
    Boolean(rule.summaryCountRule)
  );
}

/** 新版 detail 协议是否可用：详情地址 + 列表规则 + 内容规则（均可回落旧字段） */
export function hasReviewDetailRule(rule: LegadoReviewRule): boolean {
  return Boolean(
    rule.enabled &&
    rule.reviewDetailUrl &&
    effectiveReviewListRule(rule) &&
    effectiveReviewDetailContentRule(rule),
  );
}

/** 新版 reply 协议是否可用（对齐 ReviewController.getReplies 的前置检查） */
export function hasReviewReplyRule(rule: LegadoReviewRule): boolean {
  return Boolean(
    rule.enabled && rule.reviewQuoteUrl && rule.replyListRule && rule.replyContentRule,
  );
}

/**
 * 旧协议是否可加载回复：配置了回复地址与旧正文规则即可，不要求新版 enabled/replyListRule。
 * 旧协议回复页沿用评论列表的旧字段解析（reviewList/contentRule/idRule/authorRule 等）。
 */
export function hasLegacyReviewReplyRule(rule: LegadoReviewRule): boolean {
  return Boolean(rule.reviewQuoteUrl && effectiveReviewGenericContentRule(rule));
}

/** 新版详情/回复规则求值时注入脚本的局部变量 */
export interface ReviewParseOptions {
  rule: LegadoReviewRule;
  runner: RuleScriptRunner;
  values?: LegadoScriptValues;
  /** 当前响应地址（相对地址绝对化基准） */
  baseUrl: string;
  paraIndex?: string;
  paraData?: string;
  page?: string;
}

/** 把 paraIndex / paraData / page 合并进脚本 values，供规则脚本读取局部绑定 */
function buildEvaluationContext(options: ReviewParseOptions): RuleEvaluationContext {
  const values: LegadoScriptValues = { ...(options.values ?? {}) };

  if (options.paraIndex !== undefined) {
    values.paraIndex = options.paraIndex;
  }

  if (options.paraData !== undefined) {
    values.paraData = options.paraData;
  }

  if (options.page !== undefined) {
    const pageNumber = parseReviewInt(options.page);

    if (pageNumber !== null) {
      values.page = pageNumber;
    }
  }

  return {
    runner: options.runner,
    values,
    baseUrl: options.baseUrl,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 与 Legado ReviewRuleParser.parseInt 一致：数字取整，文本先按整数解析，再按浮点数截断 */
export function parseReviewInt(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : null;
  }

  const text = String(value).trim();

  if (!text) {
    return null;
  }

  if (/^[+-]?\d+$/.test(text)) {
    const parsed = Number.parseInt(text, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  const parsed = Number(text);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

/**
 * 把 rules 里的地址绝对化；带 `,{...}` URL 选项时只绝对化地址部分并保留选项原文。
 *
 * Legado 参考实现在检测到 options 时直接返回原值不做绝对化（ReviewRuleParser.kt:146-150），
 * 这里按缺口要求修正为「绝对化时保留 URL 选项」。
 */
export function absolutizeReviewUrl(baseUrl: string, raw: string): string {
  const trimmed = raw.trim();

  if (!trimmed) {
    return '';
  }

  if (/^data:/i.test(trimmed)) {
    return trimmed;
  }

  const separator = findUrlOptionsSeparator(trimmed);

  if (separator >= 0) {
    const urlPart = trimmed.slice(0, separator).trim();
    const optionPart = trimmed.slice(separator);

    if (!urlPart) {
      return trimmed;
    }

    return `${resolveRuleUrl(baseUrl, urlPart)}${optionPart}`;
  }

  return resolveRuleUrl(baseUrl, trimmed);
}

/** 拆出地址部分与选项原文，供同源校验只比较地址部分 */
export function splitReviewUrlOptions(raw: string): { url: string; suffix: string } {
  const trimmed = raw.trim();
  const separator = findUrlOptionsSeparator(trimmed);

  if (separator < 0) {
    return { url: trimmed, suffix: '' };
  }

  return {
    url: trimmed.slice(0, separator).trim(),
    suffix: trimmed.slice(separator),
  };
}

async function safeExtractString(
  item: RuleItem,
  rule: string,
  context: RuleEvaluationContext,
  fieldOptions?: RuleFieldOptions,
): Promise<string | null> {
  const trimmed = rule.trim();

  if (!trimmed) {
    return null;
  }

  try {
    const value = await extractFieldAsync(item, trimmed, context, fieldOptions);
    const text = value?.trim() ?? '';
    return text || null;
  } catch (error) {
    if (isScriptAbortError(error)) {
      throw error;
    }

    // 对齐 safeRuleString：单条字段规则失败按空值处理，不中断整页解析
    return null;
  }
}

async function safeExtractList(
  item: RuleItem,
  rule: string,
  context: RuleEvaluationContext,
): Promise<string[]> {
  const trimmed = rule.trim();

  if (!trimmed) {
    return [];
  }

  try {
    return await extractFieldValuesAsync(item, trimmed, context);
  } catch (error) {
    if (isScriptAbortError(error)) {
      throw error;
    }

    // 对齐 safeRuleList：PathNotFound 与规则错误都按空列表处理
    return [];
  }
}

async function selectItemsFromJsonValue(
  value: unknown,
  rule: string,
  text: string,
  context: RuleEvaluationContext,
): Promise<RuleItem[]> {
  const simplePath = /^\$(?:\.[\w-]+)*(?:\[\*\])?$/.test(rule);

  if (simplePath) {
    const values = queryJsonPath(value, rule);

    if (rule.endsWith('[*]')) {
      return values.map((item) => ({ kind: 'json' as const, value: item }));
    }

    const first = values[0];

    if (values.length === 1 && Array.isArray(first)) {
      return first.map((item) => ({ kind: 'json' as const, value: item }));
    }

    throw new AppError('VALIDATION_FAILED', '评论列表与书源规则不匹配，未返回数组');
  }

  return selectItemsAsync(text, `@json:${rule}`, context);
}

/** 从整页内容按列表规则选出条目；对齐旧版 chapterComments.selectReviewRows 的 JSONPath 快捷路径 */
export async function selectReviewItems(
  text: string,
  ruleText: string,
  context: RuleEvaluationContext,
): Promise<RuleItem[]> {
  const rule = ruleText.trim();

  if (!rule) {
    return [];
  }

  const pageItem = createPageItem(text);

  if (pageItem.kind === 'json' && rule.startsWith('$')) {
    return selectItemsFromJsonValue(pageItem.value, rule, text, context);
  }

  return selectItemsAsync(text, rule, context);
}

async function selectItemsFromItem(
  item: RuleItem,
  ruleText: string,
  context: RuleEvaluationContext,
): Promise<RuleItem[]> {
  const rule = ruleText.trim();

  if (!rule) {
    return [];
  }

  if (item.kind === 'json') {
    if (rule.startsWith('$')) {
      return selectItemsFromJsonValue(
        item.value,
        rule,
        JSON.stringify(item.value ?? null),
        context,
      );
    }

    return selectReviewItems(JSON.stringify(item.value ?? null), rule, context);
  }

  if (item.kind === 'html') {
    return selectReviewItems(outerHtmlOf(item.node), rule, context);
  }

  return selectReviewItems(item.groups[0] ?? '', rule, context);
}

/** 详情/summary/内嵌回复的列表规则失败按空列表处理（对齐 getElementList） */
async function collectItems(
  text: string,
  rule: string,
  context: RuleEvaluationContext,
): Promise<RuleItem[]> {
  try {
    return await selectReviewItems(text, rule, context);
  } catch (error) {
    if (isScriptAbortError(error)) {
      throw error;
    }

    return [];
  }
}

async function collectItemsFromItem(
  item: RuleItem,
  rule: string,
  context: RuleEvaluationContext,
): Promise<RuleItem[]> {
  try {
    return await selectItemsFromItem(item, rule, context);
  } catch (error) {
    if (isScriptAbortError(error)) {
      throw error;
    }

    return [];
  }
}

/** 段落统计结果：counts 为段落序号到评论数，keys 为段落序号到段落标识数据 */
export interface ReviewSummaryResult {
  counts: Record<number, number>;
  keys: Record<number, string>;
}

/**
 * 解析段评段落统计（对齐 ReviewRuleParser.parseSummary）。
 *
 * body 为空或缺少列表/段落序号规则时返回 null；列表为空返回空映射。
 * 只收录 paragraphIndex 非 0 且 count > 0 的段落；键优先取 dataRule 结果，其次段落序号原文，最后序号字符串。
 */
export async function parseReviewSummary(
  body: string,
  options: ReviewParseOptions,
): Promise<ReviewSummaryResult | null> {
  if (!body.trim()) {
    return null;
  }

  const indexRule = options.rule.summaryParagraphIndexRule.trim();
  const listRule = options.rule.summaryListRule.trim();

  if (!listRule || !indexRule) {
    return null;
  }

  const context = buildEvaluationContext(options);
  const items = await collectItems(body, listRule, context);

  if (items.length === 0) {
    return { counts: {}, keys: {} };
  }

  const counts: Record<number, number> = {};
  const keys: Record<number, string> = {};
  const countRule = options.rule.summaryCountRule.trim();
  const dataRule = options.rule.summaryParagraphDataRule.trim();

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const indexValue = await safeExtractString(item, indexRule, context);
    const paragraphIndex = parseReviewInt(indexValue) ?? index + 1;
    const count = countRule
      ? (parseReviewInt(await safeExtractString(item, countRule, context)) ?? 0)
      : 0;

    if (paragraphIndex !== 0 && count > 0) {
      counts[paragraphIndex] = count;
      const dataValue = dataRule ? await safeExtractString(item, dataRule, context) : null;
      keys[paragraphIndex] = dataValue ?? indexValue ?? String(paragraphIndex);
    }
  }

  return { counts, keys };
}

/** ContentProtocol：段评内容规则返回 JSON 对象时的结构化字段 */
export interface ReviewContentProtocol {
  text: string | null;
  replyToName: string | null;
  imageUrl: string | null;
  audioUrl: string | null;
  time: string | null;
  likeCount: number | null;
  replyCount: number | null;
}

function readProtocolString(content: Record<string, unknown>, key: string): string | null {
  const value = content[key];

  if (value === null || value === undefined) {
    return null;
  }

  const text = String(value).trim();
  return text || null;
}

/** 解析内容 JSON 协议（对齐 ReviewRuleParser.parseContentProtocol）；不是协议对象时返回 null */
export function parseReviewContentProtocol(
  raw: string | null | undefined,
  baseUrl: string,
): ReviewContentProtocol | null {
  const value = raw?.trim() ?? '';

  if (!value.startsWith('{') || !value.endsWith('}')) {
    return null;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = parseLooseJson(value);
  }

  if (!isRecord(parsed)) {
    return null;
  }

  const text = readProtocolString(parsed, 'text');
  const replyToName = readProtocolString(parsed, 'replyToName');
  const image = readProtocolString(parsed, 'img');
  const audio = readProtocolString(parsed, 'audio');
  const time = readProtocolString(parsed, 'time');
  const likeCount = parseReviewInt(parsed.likeCount);
  const replyCount = parseReviewInt(parsed.replyCount);

  if (
    text === null &&
    replyToName === null &&
    image === null &&
    audio === null &&
    time === null &&
    likeCount === null &&
    replyCount === null
  ) {
    return null;
  }

  return {
    text,
    replyToName,
    imageUrl: image ? absolutizeReviewUrl(baseUrl, image) : null,
    audioUrl: audio ? absolutizeReviewUrl(baseUrl, audio) : null,
    time,
    likeCount,
    replyCount,
  };
}

/** Legado 的 String.isDataUrl 语义：base64 data URI */
const DATA_URI_PATTERN = /^data:.*?;base64,[\s\S]*$/i;

function shouldSplitByComma(value: string): boolean {
  if (value.startsWith('data:')) {
    return false;
  }

  if (!value.includes('://')) {
    return true;
  }

  return value.includes(',http://') || value.includes(',https://');
}

/**
 * 拆分徽章/称号字段（对齐 ReviewRuleParser.splitBadgeValue）：
 * JSON 数组、换行、`|`、逗号（地址串除外）依次判断，data URI 视为单个值。
 */
export function splitBadgeValue(value: string | null | undefined): string[] {
  const raw = value?.trim() ?? '';

  if (!raw) {
    return [];
  }

  if (DATA_URI_PATTERN.test(raw)) {
    return [raw];
  }

  if (raw.startsWith('[') && raw.endsWith(']')) {
    try {
      const parsed: unknown = JSON.parse(raw);

      if (Array.isArray(parsed)) {
        const list = parsed
          .map((item) => (item === null || item === undefined ? '' : String(item).trim()))
          .filter((item) => item.length > 0);

        if (list.length > 0) {
          return list;
        }
      }
    } catch {
      // 非合法 JSON 数组时继续按分隔符拆分
    }
  }

  if (raw.includes('\n')) {
    return raw
      .split('\n')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }

  if (raw.includes('|')) {
    return raw
      .split('|')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }

  if (raw.includes(',') && shouldSplitByComma(raw)) {
    return raw
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }

  return [raw];
}

async function safeExtractBadges(
  item: RuleItem,
  rule: string,
  context: RuleEvaluationContext,
): Promise<string[]> {
  const values = await safeExtractList(item, rule, context);

  if (values.length > 0) {
    return Array.from(new Set(values.flatMap((value) => splitBadgeValue(value))));
  }

  const single = await safeExtractString(item, rule, context);
  return Array.from(new Set(splitBadgeValue(single)));
}

/** 段评详情/回复条目（对齐 ReviewRuleParser.DetailItem） */
export interface LegadoReviewDetailItem {
  id: string | null;
  avatar: string | null;
  name: string | null;
  replyToName: string | null;
  badges: string[];
  content: string | null;
  imageUrl: string | null;
  audioUrl: string | null;
  time: string | null;
  likeCount: number | null;
  replyCount: number | null;
  replies: LegadoReviewDetailItem[];
}

export interface ReviewDetailPageResult {
  items: LegadoReviewDetailItem[];
  nextPageUrl: string | null;
}

async function parseDetailItem(
  item: RuleItem,
  rule: LegadoReviewRule,
  baseUrl: string,
  isReply: boolean,
  context: RuleEvaluationContext,
): Promise<LegadoReviewDetailItem | null> {
  const idRule = isReply ? rule.replyIdRule : effectiveReviewIdRule(rule);
  const avatarRule = isReply ? rule.replyAvatarRule : effectiveReviewAvatarRule(rule);
  const nameRule = isReply ? rule.replyNameRule : effectiveReviewAuthorRule(rule);
  const badgeRule = isReply ? rule.replyBadgeRule : rule.detailBadgeRule;
  const contentRule = isReply ? rule.replyContentRule : effectiveReviewDetailContentRule(rule);

  // 标识与地址字段按取首值，其余字段默认多值合并
  const id = await safeExtractString(item, idRule, context, { mergeHtmlValues: false });
  const avatarRaw = await safeExtractString(item, avatarRule, context, { mergeHtmlValues: false });
  const avatar = avatarRaw ? absolutizeReviewUrl(baseUrl, avatarRaw) : null;
  const name = await safeExtractString(item, nameRule, context);
  const badges = await safeExtractBadges(item, badgeRule, context);
  const rawContent = await safeExtractString(item, contentRule, context);
  const protocol = parseReviewContentProtocol(rawContent, baseUrl);
  const content = protocol ? (protocol.text ?? '') : rawContent;

  let replies: LegadoReviewDetailItem[] = [];

  // 对齐参考：未配置独立回复地址、但配置了回复列表规则时，回复与详情在同一响应内解析
  if (!isReply && !rule.reviewQuoteUrl && rule.replyListRule) {
    const replyItems = await collectItemsFromItem(item, rule.replyListRule, context);

    for (const replyItem of replyItems) {
      const reply = await parseDetailItem(replyItem, rule, baseUrl, true, context);

      if (reply) {
        replies.push(reply);
      }
    }
  }

  if (!name && !content && !protocol?.imageUrl && !protocol?.audioUrl) {
    return null;
  }

  return {
    id,
    avatar,
    name,
    replyToName: protocol?.replyToName ?? null,
    badges,
    content,
    imageUrl: protocol?.imageUrl ?? null,
    audioUrl: protocol?.audioUrl ?? null,
    time: protocol?.time ?? null,
    likeCount: protocol?.likeCount ?? null,
    replyCount: isReply ? null : (protocol?.replyCount ?? null),
    replies,
  };
}

/**
 * 解析段评详情页（对齐 ReviewRuleParser.parseDetailPage）。
 *
 * 列表规则为空返回空页；列表规则失败按空列表处理；nextPageUrl 为绝对化后的地址并保留 URL 选项。
 */
export async function parseReviewDetailPage(
  body: string,
  options: ReviewParseOptions,
): Promise<ReviewDetailPageResult> {
  const listRule = effectiveReviewListRule(options.rule).trim();

  if (!listRule) {
    return { items: [], nextPageUrl: null };
  }

  const context = buildEvaluationContext(options);
  const items = await collectItems(body, listRule, context);
  let nextPageUrl: string | null = null;
  const nextRule = effectiveReviewNextPageRule(options.rule).trim();

  if (nextRule) {
    const pageItem = createPageItem(body);
    const raw = await safeExtractString(pageItem, nextRule, context, { mergeHtmlValues: false });

    if (raw) {
      const absolute = absolutizeReviewUrl(options.baseUrl, raw).trim();
      nextPageUrl = absolute || null;
    }
  }

  const parsed: LegadoReviewDetailItem[] = [];

  for (const item of items) {
    const detail = await parseDetailItem(item, options.rule, options.baseUrl, false, context);

    if (detail) {
      parsed.push(detail);
    }
  }

  return { items: parsed, nextPageUrl };
}

/**
 * 解析段评回复页（对齐 ReviewRuleParser.parseReplyPage 与 ReviewController.getReplies）。
 *
 * body 为空抛「段评回复内容为空」；列表规则为空返回空列表；
 * 列表规则有命中但解析不出任何回复时抛「段评回复解析为空」。
 */
export async function parseReviewReplyPage(
  body: string,
  options: ReviewParseOptions,
): Promise<LegadoReviewDetailItem[]> {
  if (!body.trim()) {
    throw new AppError('VALIDATION_FAILED', '段评回复内容为空');
  }

  const listRule = options.rule.replyListRule.trim();

  if (!listRule) {
    return [];
  }

  const context = buildEvaluationContext(options);
  let items: RuleItem[];

  try {
    items = await selectReviewItems(body, listRule, context);
  } catch (error) {
    if (isScriptAbortError(error)) {
      throw error;
    }

    throw new AppError(
      'VALIDATION_FAILED',
      `段评回复列表规则执行出错：${getErrorMessage(error)}`,
      error,
    );
  }

  const replies: LegadoReviewDetailItem[] = [];

  for (const item of items) {
    const reply = await parseDetailItem(item, options.rule, options.baseUrl, true, context);

    if (reply) {
      replies.push(reply);
    }
  }

  if (items.length > 0 && replies.length === 0) {
    throw new AppError('VALIDATION_FAILED', '段评回复解析为空');
  }

  return replies;
}

/** 映射后的评论记录，字段与 ChapterCommentItem 对齐（含新版协议的可选附加字段） */
export interface ReviewCommentRecord {
  id: string;
  content: string;
  author: string | null;
  avatarUrl: string | null;
  postedAt: string | null;
  replyToName: string | null;
  badges: string[];
  imageUrl: string | null;
  audioUrl: string | null;
  likeCount: number | null;
  replyCount: number | null;
  replies: ReviewCommentRecord[];
}

export interface MapReviewCommentOptions {
  /** 当前页地址，用于无 id 条目生成稳定的回退 id */
  baseUrl?: string;
  index: number;
  /** 当前页码，分页场景下避免无 id 条目的回退 id 跨页重复 */
  page?: number;
  /** 回复所属父评论 id，用于回复无 id 时生成回退 id */
  parentId?: string;
}

/** 把解析出的段评条目映射为评论 UI 数据结构 */
export function mapReviewItemToComment(
  item: LegadoReviewDetailItem,
  options: MapReviewCommentOptions,
): ReviewCommentRecord {
  const cleanId = item.id?.trim() ?? '';
  const pageSuffix = options.page !== undefined ? `:p${options.page}` : '';
  const id = cleanId
    ? `source:${cleanId}`
    : options.parentId
      ? `reply:${options.parentId}${pageSuffix}:${options.index}`
      : `row:${options.baseUrl ?? ''}${pageSuffix}:${options.index}`;

  return {
    id,
    content: item.content ?? '',
    author: item.name ?? null,
    avatarUrl: item.avatar ?? null,
    postedAt: item.time ?? null,
    replyToName: item.replyToName ?? null,
    badges: item.badges,
    imageUrl: item.imageUrl ?? null,
    audioUrl: item.audioUrl ?? null,
    likeCount: item.likeCount ?? null,
    replyCount: item.replyCount ?? null,
    replies: item.replies.map((reply, index) =>
      mapReviewItemToComment(reply, {
        baseUrl: options.baseUrl,
        index,
        page: options.page,
        parentId: id,
      }),
    ),
  };
}
