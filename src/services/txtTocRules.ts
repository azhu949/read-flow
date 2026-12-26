import { createRepositories, getDatabase } from '@/database';
import {
  DEFAULT_TXT_TOC_RULES,
  isValidTxtTocRulePattern,
  type TxtTocRule,
} from '@/features/local-books/txt/tocRules';
import { createId } from '@/utils/id';

/**
 * TXT 目录规则的持久层。
 *
 * 与替换净化一样存 app_settings 的 JSON，不新增表。
 * 没有记录时使用内置规则；用户把规则删空并保存后，
 * TXT 会整篇作为一章导入，这是明确的用户选择。
 */

const RULES_KEY = 'txt.tocRules';
/** 规则条数上限，新建与导入都受它约束 */
export const TXT_TOC_RULE_LIMIT = 200;
/** 单条规则正则的最大长度，管理页保存与导入都按它校验、截断 */
export const MAX_TXT_TOC_RULE_LENGTH = 500;
const MAX_RULE_LENGTH = MAX_TXT_TOC_RULE_LENGTH;
const MAX_NAME_LENGTH = 120;
const MAX_EXAMPLE_LENGTH = 200;
/** 在线导入的响应文本上限，避免超大文件拖死界面 */
const MAX_IMPORT_CHARS = 2_000_000;

export interface TxtTocRuleDraft {
  name: string;
  rule: string;
  volumeRule?: string;
  example: string;
  /** 不填表示启用 */
  enabled?: boolean;
}

function defaultRules(): TxtTocRule[] {
  return DEFAULT_TXT_TOC_RULES.map((rule) => ({ ...rule }));
}

export function createEmptyTxtTocRule(): TxtTocRule {
  return {
    id: createId('txttoc'),
    name: '',
    rule: '',
    example: '',
    enabled: true,
    order: 0,
  };
}

/** 归一化规则列表：丢弃无效正则、按 order 排序并重排为连续序号 */
export function normalizeTxtTocRules(value: unknown): TxtTocRule[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .flatMap((item, index): TxtTocRule[] => {
      if (!item || typeof item !== 'object') {
        return [];
      }

      const record = item as Record<string, unknown>;
      const rule =
        typeof record.rule === 'string' ? record.rule.trim().slice(0, MAX_RULE_LENGTH) : '';

      if (!isValidTxtTocRulePattern(rule)) {
        return [];
      }

      return [
        {
          id:
            typeof record.id === 'string' && record.id.length > 0 ? record.id : createId('txttoc'),
          name: typeof record.name === 'string' ? record.name.slice(0, MAX_NAME_LENGTH) : '',
          rule,
          volumeRule:
            typeof record.volumeRule === 'string'
              ? record.volumeRule.trim().slice(0, MAX_RULE_LENGTH)
              : undefined,
          example:
            typeof record.example === 'string' ? record.example.slice(0, MAX_EXAMPLE_LENGTH) : '',
          enabled: record.enabled !== false,
          order:
            typeof record.order === 'number' && Number.isFinite(record.order)
              ? record.order
              : index,
        },
      ];
    })
    .sort((left, right) => left.order - right.order)
    .slice(0, TXT_TOC_RULE_LIMIT)
    .map((rule, index) => ({ ...rule, order: index }));
}

export async function loadTxtTocRules(): Promise<TxtTocRule[]> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const raw = await repositories.settings.get(RULES_KEY);

    if (raw === null) {
      return defaultRules();
    }

    const parsed: unknown = JSON.parse(raw);

    // 只有明确的空数组才表示「用户删光了规则、整篇作为一章」，
    // 存成其它非数组内容按数据损坏处理，回退内置规则
    return Array.isArray(parsed) ? normalizeTxtTocRules(parsed) : defaultRules();
  } catch {
    return defaultRules();
  }
}

export async function saveTxtTocRules(
  rules: readonly TxtTocRule[],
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
          rule: rule.rule,
          volumeRule: rule.volumeRule,
          example: rule.example,
          enabled: rule.enabled,
          order: rule.order,
        })),
      ),
    );
  } catch (error) {
    if (options?.throwOnError) {
      throw error;
    }
    // 保存失败不影响本次导入，下次修改会再次尝试
  }
}

/**
 * 解析导入的规则文本：
 * 兼容本应用数组格式与 Legado 的 TxtTocRule（rule / example / enable）。
 */
export function parseImportedTxtTocRules(raw: string): { rules: TxtTocRuleDraft[] } {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('内容不是有效的 JSON，请检查规则地址或粘贴的规则内容');
  }

  let list: unknown = parsed;

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    list = record.rules ?? record.txtTocRules ?? null;
  }

  if (!Array.isArray(list)) {
    throw new Error('未找到规则数组');
  }

  const rules = list.flatMap((item): TxtTocRuleDraft[] => {
    if (!item || typeof item !== 'object') {
      return [];
    }

    const record = item as Record<string, unknown>;
    const rawRule =
      typeof record.rule === 'string'
        ? record.rule
        : typeof record.chapterRule === 'string'
          ? record.chapterRule
          : typeof record.pattern === 'string'
            ? record.pattern
            : '';
    // 先截断再校验，避免超长规则被截成非法正则
    const rule = rawRule.trim().slice(0, MAX_RULE_LENGTH);

    if (!isValidTxtTocRulePattern(rule)) {
      return [];
    }

    return [
      {
        name: typeof record.name === 'string' ? record.name.slice(0, MAX_NAME_LENGTH) : '',
        rule,
        volumeRule:
          typeof record.volumeRule === 'string'
            ? record.volumeRule.trim().slice(0, MAX_RULE_LENGTH)
            : undefined,
        example:
          typeof record.example === 'string' ? record.example.slice(0, MAX_EXAMPLE_LENGTH) : '',
        enabled: record.enabled !== false && record.enable !== false,
      },
    ];
  });

  if (rules.length === 0) {
    throw new Error('导入内容里没有可用的规则');
  }

  return { rules };
}

/** 从地址拉取规则文本；15 秒内没有响应就中断 */
export async function fetchTxtTocRulesFromUrl(url: string): Promise<{ rules: TxtTocRuleDraft[] }> {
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

    return parseImportedTxtTocRules(text);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('请求超时，请检查网络或地址');
    }

    throw error;
  } finally {
    clearTimeout(timer);
  }
}
