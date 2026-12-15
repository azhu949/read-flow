import { createRepositories, getDatabase } from '@/database';
import { createId } from '@/utils/id';

/**
 * 词典规则。
 *
 * 规则只描述「如何用关键词打开一个查询页」：`urlRule` 里的 `%s`
 * 会被替换成编码后的关键词，阅读页长按选词后在内置 WebView 打开。
 * 与其它规则一致存 app_settings 的 JSON，不新增表。
 */

const RULES_KEY = 'dict.rules';
export const DICT_RULE_LIMIT = 50;
const MAX_NAME_LENGTH = 60;
const MAX_URL_LENGTH = 2000;
const MAX_IMPORT_CHARS = 2_000_000;

export interface DictRule {
  id: string;
  name: string;
  /** 查询地址，%s 会被替换为编码后的关键词 */
  urlRule: string;
  enabled: boolean;
  order: number;
}

export interface DictRuleDraft {
  name: string;
  urlRule: string;
  /** 不填表示启用 */
  enabled?: boolean;
}

export function createEmptyDictRule(): DictRule {
  return {
    id: createId('dict'),
    name: '',
    urlRule: '',
    enabled: true,
    order: 0,
  };
}

/** 查询地址必须是 http(s) 且带 %s 占位符 */
export function isValidDictUrlRule(urlRule: string): boolean {
  const value = urlRule.trim();

  return /^https?:\/\//i.test(value) && value.includes('%s');
}

/** 用关键词生成查询地址；关键词会做 URL 编码 */
export function buildDictQueryUrl(urlRule: string, keyword: string): string {
  const target = urlRule.trim();
  const term = keyword.trim();

  if (!target || !term) {
    return '';
  }

  return target.split('%s').join(encodeURIComponent(term));
}

export function normalizeDictRules(value: unknown): DictRule[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .flatMap((item, index): DictRule[] => {
      if (!item || typeof item !== 'object') {
        return [];
      }

      const record = item as Record<string, unknown>;
      const urlRule =
        typeof record.urlRule === 'string' ? record.urlRule.trim().slice(0, MAX_URL_LENGTH) : '';

      if (!isValidDictUrlRule(urlRule)) {
        return [];
      }

      return [
        {
          id: typeof record.id === 'string' && record.id.length > 0 ? record.id : createId('dict'),
          name: typeof record.name === 'string' ? record.name.slice(0, MAX_NAME_LENGTH) : '',
          urlRule,
          enabled: record.enabled !== false,
          order:
            typeof record.order === 'number' && Number.isFinite(record.order)
              ? record.order
              : index,
        },
      ];
    })
    .sort((left, right) => left.order - right.order)
    .slice(0, DICT_RULE_LIMIT)
    .map((rule, index) => ({ ...rule, order: index }));
}

export async function loadDictRules(): Promise<DictRule[]> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const raw = await repositories.settings.get(RULES_KEY);

    if (raw === null) {
      return [];
    }

    const parsed: unknown = JSON.parse(raw);

    return Array.isArray(parsed) ? normalizeDictRules(parsed) : [];
  } catch {
    return [];
  }
}

export async function saveDictRules(
  rules: readonly DictRule[],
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
          urlRule: rule.urlRule,
          enabled: rule.enabled,
          order: rule.order,
        })),
      ),
    );
  } catch (error) {
    if (options?.throwOnError) {
      throw error;
    }
    // 保存失败不影响本次查询，下次修改会再次尝试
  }
}

/**
 * 解析导入的词典规则：
 * 兼容本应用数组格式与 Legado 的 `{ name, urlRule, showRule, charset }`。
 * `showRule` 当前不参与查询，保留字段只是为了能直接导入 Legado 的规则文件。
 */
export function parseImportedDictRules(raw: string): { rules: DictRuleDraft[] } {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('内容不是有效的 JSON，请检查规则地址或粘贴的规则内容');
  }

  let list: unknown = parsed;

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    list = record.rules ?? record.dictRules ?? null;
  }

  if (!Array.isArray(list)) {
    throw new Error('未找到规则数组');
  }

  const rules = list.flatMap((item): DictRuleDraft[] => {
    if (!item || typeof item !== 'object') {
      return [];
    }

    const record = item as Record<string, unknown>;
    const urlRule =
      typeof record.urlRule === 'string'
        ? record.urlRule
        : typeof record.url === 'string'
          ? record.url
          : '';
    const value = urlRule.trim().slice(0, MAX_URL_LENGTH);

    if (!isValidDictUrlRule(value)) {
      return [];
    }

    return [
      {
        name: typeof record.name === 'string' ? record.name.slice(0, MAX_NAME_LENGTH) : '',
        urlRule: value,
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
export async function fetchDictRulesFromUrl(url: string): Promise<{ rules: DictRuleDraft[] }> {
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

    return parseImportedDictRules(text);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('请求超时，请检查网络或地址');
    }

    throw error;
  } finally {
    clearTimeout(timer);
  }
}
