import { createRepositories, getDatabase } from '@/database';
import { protectSpecialContent } from '@/engine/rule/specialContent';
import type { ChapterBlock, FormattedChapterText } from '@/features/reader/utils/formatChapter';
import { createId } from '@/utils/id';

/**
 * 正文替换净化规则。
 *
 * 规则以 JSON 存在 app_settings，不新增表：规则条数少，加载后在内存里过滤即可。
 * 替换只作用在渲染前的正文副本上，不写回 chapter_contents，
 * 所以改规则立即生效，也不会污染缓存正文与划线的段落结构。
 */

const RULES_KEY = 'replace.rules';
const DISABLED_KEY = 'replace.disabledBooks';
/** 规则条数上限，新建与导入都受它约束 */
export const REPLACE_RULE_LIMIT = 500;
const MAX_PATTERN_LENGTH = 2000;
const MAX_REPLACEMENT_LENGTH = 4000;
/** 每条规则最多保留的示例数量 */
const MAX_SAMPLES = 3;
const SAMPLE_TEXT_LIMIT = 60;
/** 正则缓存上限，超过后整体丢弃重建，避免编辑过程中无限增长 */
const REGEX_CACHE_LIMIT = 200;
/** 在线导入的响应文本上限，避免超大文件拖死界面 */
const MAX_IMPORT_CHARS = 2_000_000;

export interface ReplaceRule {
  id: string;
  /** 规则名，留空时界面回退显示查找内容 */
  name: string;
  pattern: string;
  replacement: string;
  isRegex: boolean;
  enabled: boolean;
  /** 执行顺序，升序 */
  order: number;
}

export interface ReplaceHitSample {
  /** 命中的原文片段 */
  before: string;
  /** 替换后的内容，空串表示删除 */
  after: string;
}

export interface ReplaceRuleHit {
  ruleId: string;
  ruleName: string;
  count: number;
  samples: ReplaceHitSample[];
}

export interface ReplaceResult {
  text: string;
  hits: ReplaceRuleHit[];
}

export interface AppliedReplaceResult {
  formatted: FormattedChapterText;
  hits: ReplaceRuleHit[];
  /** 本章命中总数 */
  totalHits: number;
}

/** 导入或新建时使用的规则草稿 */
export interface ReplaceRuleDraft {
  name: string;
  pattern: string;
  replacement: string;
  isRegex: boolean;
}

function truncate(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();

  return flat.length > SAMPLE_TEXT_LIMIT ? `${flat.slice(0, SAMPLE_TEXT_LIMIT)}…` : flat;
}

export function createEmptyReplaceRule(): ReplaceRule {
  return {
    id: createId('replace'),
    name: '',
    pattern: '',
    replacement: '',
    isRegex: false,
    enabled: true,
    order: 0,
  };
}

/** 校验正则写法，界面用它提示规则是否可用 */
export function isValidReplacePattern(pattern: string, isRegex: boolean): boolean {
  if (pattern.length === 0) {
    return false;
  }

  if (!isRegex) {
    return true;
  }

  try {
    new RegExp(pattern, 'g');
    return true;
  } catch {
    return false;
  }
}

const regexCache = new Map<string, RegExp | null>();

function getRegex(pattern: string): RegExp | null {
  const cached = regexCache.get(pattern);

  if (cached !== undefined) {
    return cached;
  }

  let compiled: RegExp | null = null;

  try {
    compiled = new RegExp(pattern, 'g');
  } catch {
    compiled = null;
  }

  if (regexCache.size >= REGEX_CACHE_LIMIT) {
    regexCache.clear();
  }

  regexCache.set(pattern, compiled);

  return compiled;
}

/** 单条规则在一段文本上的替换结果 */
function applyOne(
  text: string,
  rule: ReplaceRule,
): { text: string; count: number; samples: ReplaceHitSample[] } {
  if (rule.pattern.length === 0) {
    return { text, count: 0, samples: [] };
  }

  const samples: ReplaceHitSample[] = [];

  if (!rule.isRegex) {
    const parts = text.split(rule.pattern);
    const count = parts.length - 1;

    if (count === 0) {
      return { text, count: 0, samples: [] };
    }

    let cursor = 0;

    for (let index = 0; index < count && samples.length < MAX_SAMPLES; index += 1) {
      const found = text.indexOf(rule.pattern, cursor);

      if (found < 0) {
        break;
      }

      samples.push({ before: truncate(rule.pattern), after: truncate(rule.replacement) });
      cursor = found + rule.pattern.length;
    }

    return { text: parts.join(rule.replacement), count, samples };
  }

  const regex = getRegex(rule.pattern);

  if (!regex) {
    return { text, count: 0, samples: [] };
  }

  // 统计命中位置；零长度匹配要手动推进 lastIndex，否则会死循环
  regex.lastIndex = 0;
  let match = regex.exec(text);
  let count = 0;

  while (match) {
    count += 1;

    if (samples.length < MAX_SAMPLES) {
      samples.push({ before: truncate(match[0]), after: truncate(rule.replacement) });
    }

    if (match[0].length === 0) {
      regex.lastIndex += 1;
    }

    if (regex.lastIndex > text.length) {
      break;
    }

    match = regex.exec(text);
  }

  if (count === 0) {
    return { text, count: 0, samples: [] };
  }

  regex.lastIndex = 0;

  return { text: text.replace(regex, rule.replacement), count, samples };
}

/** 按顺序把规则应用到一段文本 */
export function applyReplaceRules(text: string, rules: readonly ReplaceRule[]): ReplaceResult {
  if (text.length === 0 || rules.length === 0) {
    return { text, hits: [] };
  }

  let current = text;
  const hits: ReplaceRuleHit[] = [];

  rules.forEach((rule) => {
    if (!rule.enabled) {
      return;
    }

    const outcome = applyOne(current, rule);

    if (outcome.count === 0) {
      return;
    }

    current = outcome.text;
    hits.push({
      ruleId: rule.id,
      ruleName: rule.name.length > 0 ? rule.name : rule.pattern,
      count: outcome.count,
      samples: outcome.samples,
    });
  });

  return { text: current, hits };
}

function mergeHits(target: ReplaceRuleHit[], incoming: readonly ReplaceRuleHit[]): void {
  incoming.forEach((hit) => {
    const existing = target.find((item) => item.ruleId === hit.ruleId);

    if (!existing) {
      target.push({ ...hit, samples: hit.samples.slice(0, MAX_SAMPLES) });
      return;
    }

    existing.count += hit.count;

    if (existing.samples.length < MAX_SAMPLES) {
      existing.samples = existing.samples
        .concat(hit.samples)
        .slice(0, MAX_SAMPLES)
        .map((sample) => ({ ...sample }));
    }
  });
}

/**
 * 把规则应用到整章：标题与正文块都替换，块的数量与下标不变，
 * 保证划线的 blockIndex 仍然对得上。
 */
export function applyReplaceRulesToFormatted(
  formatted: FormattedChapterText,
  rules: readonly ReplaceRule[],
  disabledRuleIds: readonly string[] = [],
): AppliedReplaceResult {
  const disabled = new Set(disabledRuleIds);
  const activeRules = rules.filter((rule) => rule.enabled && !disabled.has(rule.id));

  if (activeRules.length === 0) {
    return { formatted, hits: [], totalHits: 0 };
  }

  const hits: ReplaceRuleHit[] = [];

  const titleResult = applyReplaceRules(formatted.title, activeRules);
  mergeHits(hits, titleResult.hits);

  const blocks: ChapterBlock[] = formatted.blocks.map((block) => {
    if (block.text.length === 0) {
      return block;
    }

    // 图片、段评占位符与 [newpage] 不属于正文文字，执行规则前先保护起来
    const protectedBlock = protectSpecialContent(block.text);
    const result = applyReplaceRules(protectedBlock.text, activeRules);
    const restoredText = protectedBlock.restore(result.text);

    mergeHits(hits, result.hits);

    // 正文被改写后，原标签区间与行内样式区间不再对应，直接丢弃避免错位
    return restoredText === block.text
      ? block
      : { ...block, text: restoredText, tagMarks: undefined, inlineStyles: undefined };
  });

  const totalHits = hits.reduce((sum, hit) => sum + hit.count, 0);

  if (totalHits === 0) {
    return { formatted, hits: [], totalHits: 0 };
  }

  return {
    formatted: {
      title: titleResult.text,
      // body 当前不参与渲染（正文走 blocks），保持原文避免对整章重复扫描一遍规则
      body: formatted.body,
      blocks,
    },
    hits,
    totalHits,
  };
}

function normalizeRule(value: unknown, index: number): ReplaceRule | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  const pattern = typeof record.pattern === 'string' ? record.pattern : '';

  if (pattern.trim().length === 0) {
    return null;
  }

  return {
    id: typeof record.id === 'string' && record.id.length > 0 ? record.id : createId('replace'),
    name: typeof record.name === 'string' ? record.name.slice(0, 120) : '',
    pattern: pattern.slice(0, MAX_PATTERN_LENGTH),
    replacement:
      typeof record.replacement === 'string'
        ? record.replacement.slice(0, MAX_REPLACEMENT_LENGTH)
        : '',
    isRegex: record.isRegex === true,
    enabled: record.enabled !== false,
    order: typeof record.order === 'number' && Number.isFinite(record.order) ? record.order : index,
  };
}

/** 归一化规则列表：丢弃无效项、按 order 排序并重排为连续序号 */
export function normalizeReplaceRules(value: unknown): ReplaceRule[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .flatMap((item, index): ReplaceRule[] => {
      const rule = normalizeRule(item, index);
      return rule ? [rule] : [];
    })
    .sort((left, right) => left.order - right.order)
    .slice(0, REPLACE_RULE_LIMIT)
    .map((rule, index) => ({ ...rule, order: index }));
}

function normalizeDisabledMap(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const map: Record<string, string[]> = {};

  Object.entries(value as Record<string, unknown>).forEach(([bookId, ids]) => {
    if (!Array.isArray(ids)) {
      return;
    }

    const list = ids.filter((id): id is string => typeof id === 'string' && id.length > 0);

    if (list.length > 0) {
      map[bookId] = Array.from(new Set(list));
    }
  });

  return map;
}

export async function loadReplaceRules(): Promise<ReplaceRule[]> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const raw = await repositories.settings.get(RULES_KEY);

    return raw ? normalizeReplaceRules(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export async function saveReplaceRules(
  rules: readonly ReplaceRule[],
  options?: { throwOnError?: boolean },
): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);

    await repositories.settings.set(
      RULES_KEY,
      JSON.stringify(
        rules.map((rule) => ({
          id: rule.id,
          name: rule.name,
          pattern: rule.pattern,
          replacement: rule.replacement,
          isRegex: rule.isRegex,
          enabled: rule.enabled,
          order: rule.order,
        })),
      ),
    );
  } catch (error) {
    if (options?.throwOnError) {
      throw error;
    }
    // 规则保存失败不影响本次阅读，下次改动会再次尝试
  }
}

export async function loadDisabledRulesMap(): Promise<Record<string, string[]>> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const raw = await repositories.settings.get(DISABLED_KEY);

    return raw ? normalizeDisabledMap(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

export async function saveDisabledRulesMap(map: Record<string, string[]>): Promise<void> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    await repositories.settings.set(DISABLED_KEY, JSON.stringify(map));
  } catch {
    // 同上
  }
}

/** 解析导入的规则文本：兼容本应用数组格式与 Legado 的 rule / isEnabled 字段 */
export function parseImportedReplaceRules(raw: string): { rules: ReplaceRuleDraft[] } {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('返回内容不是有效的 JSON，请确认地址指向规则文件');
  }

  let list: unknown = parsed;

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    list = record.rules ?? record.replaceRules ?? null;
  }

  if (!Array.isArray(list)) {
    throw new Error('未找到规则数组');
  }

  const rules = list.flatMap((item): ReplaceRuleDraft[] => {
    if (!item || typeof item !== 'object') {
      return [];
    }

    const record = item as Record<string, unknown>;
    const pattern =
      typeof record.pattern === 'string'
        ? record.pattern
        : typeof record.rule === 'string'
          ? record.rule
          : '';

    if (pattern.trim().length === 0) {
      return [];
    }

    return [
      {
        name: typeof record.name === 'string' ? record.name.slice(0, 120) : '',
        pattern: pattern.slice(0, MAX_PATTERN_LENGTH),
        replacement:
          typeof record.replacement === 'string'
            ? record.replacement.slice(0, MAX_REPLACEMENT_LENGTH)
            : '',
        isRegex: record.isRegex === true,
      },
    ];
  });

  if (rules.length === 0) {
    throw new Error('导入内容里没有可用规则');
  }

  return { rules };
}

/** 从地址拉取规则文本；15 秒内没有响应就中断 */
export async function fetchReplaceRulesFromUrl(
  url: string,
): Promise<{ rules: ReplaceRuleDraft[] }> {
  const target = url.trim();

  if (!/^https?:\/\//i.test(target)) {
    throw new Error('请填写 http 或 https 地址');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(target, { signal: controller.signal });

    if (!response.ok) {
      throw new Error(`请求失败（HTTP ${response.status}）`);
    }

    const text = await response.text();

    if (text.length > MAX_IMPORT_CHARS) {
      throw new Error('返回内容过大，请改用更小的规则文件');
    }

    return parseImportedReplaceRules(text);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('请求超时，请检查网络或地址');
    }

    throw error;
  } finally {
    clearTimeout(timer);
  }
}
