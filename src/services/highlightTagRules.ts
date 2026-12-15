import { createRepositories, getDatabase } from '@/database';
import { isValidMarkColor } from '@/features/reader/utils/tagMarks';
import { createId } from '@/utils/id';

/**
 * 高亮标签规则。
 *
 * 在线书源正文里的 `<i>`、`<em>`、`<span class="x">` 等内联标签在缓存时
 * 会留下不可见区间，阅读页按这里的规则给对应内容着色。
 * 与其它规则一致存 app_settings 的 JSON，不新增表。
 */

const RULES_KEY = 'reader.highlightTagRules';
export const HIGHLIGHT_TAG_RULE_LIMIT = 50;
const MAX_NAME_LENGTH = 60;
const MAX_TAG_LENGTH = 80;
const MAX_IMPORT_CHARS = 2_000_000;

/** 规则默认颜色：预览与管理页色板共用 */
export const HIGHLIGHT_TAG_COLORS: readonly { label: string; value: string }[] = [
  { label: '橙', value: '#F0A030' },
  { label: '黄', value: '#E8C547' },
  { label: '绿', value: '#5FBF7F' },
  { label: '青', value: '#45BFB5' },
  { label: '蓝', value: '#5A9BE8' },
  { label: '紫', value: '#9B7BE8' },
  { label: '红', value: '#E0605A' },
  { label: '灰', value: '#8C8C8C' },
];

export const DEFAULT_HIGHLIGHT_TAG_COLOR = HIGHLIGHT_TAG_COLORS[0]?.value ?? '#F0A030';

export interface HighlightTagRule {
  id: string;
  name: string;
  /** `i` 或 `span.em` 形式的标签标识 */
  tag: string;
  /** #RGB / #RRGGBB / rgb() / rgba() */
  color: string;
  enabled: boolean;
  order: number;
}

export interface HighlightTagRuleDraft {
  name: string;
  tag: string;
  color: string;
  /** 不填表示启用 */
  enabled?: boolean;
}

export function createEmptyHighlightTagRule(): HighlightTagRule {
  return {
    id: createId('htag'),
    name: '',
    tag: '',
    color: DEFAULT_HIGHLIGHT_TAG_COLOR,
    enabled: true,
    order: 0,
  };
}

/** 标签标识：标签名，可带一个 class（span.em） */
export function isValidTagSelector(tag: string): boolean {
  return /^[a-z][a-z0-9-]*(\.[A-Za-z0-9_-]+)?$/i.test(tag.trim());
}

/** 归一化规则列表：丢弃非法标签、按 order 排序并重排为连续序号 */
export function normalizeHighlightTagRules(value: unknown): HighlightTagRule[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .flatMap((item, index): HighlightTagRule[] => {
      if (!item || typeof item !== 'object') {
        return [];
      }

      const record = item as Record<string, unknown>;
      const tag = typeof record.tag === 'string' ? record.tag.trim().slice(0, MAX_TAG_LENGTH) : '';

      if (!isValidTagSelector(tag)) {
        return [];
      }

      const color = typeof record.color === 'string' ? record.color.trim() : '';

      return [
        {
          id: typeof record.id === 'string' && record.id.length > 0 ? record.id : createId('htag'),
          name: typeof record.name === 'string' ? record.name.slice(0, MAX_NAME_LENGTH) : '',
          tag,
          color: isValidMarkColor(color) ? color : DEFAULT_HIGHLIGHT_TAG_COLOR,
          enabled: record.enabled !== false,
          order:
            typeof record.order === 'number' && Number.isFinite(record.order)
              ? record.order
              : index,
        },
      ];
    })
    .sort((left, right) => left.order - right.order)
    .slice(0, HIGHLIGHT_TAG_RULE_LIMIT)
    .map((rule, index) => ({ ...rule, order: index }));
}

export async function loadHighlightTagRules(): Promise<HighlightTagRule[]> {
  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const raw = await repositories.settings.get(RULES_KEY);

    if (raw === null) {
      return [];
    }

    const parsed: unknown = JSON.parse(raw);

    return Array.isArray(parsed) ? normalizeHighlightTagRules(parsed) : [];
  } catch {
    return [];
  }
}

export async function saveHighlightTagRules(
  rules: readonly HighlightTagRule[],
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
          tag: rule.tag,
          color: rule.color,
          enabled: rule.enabled,
          order: rule.order,
        })),
      ),
    );
  } catch (error) {
    if (options?.throwOnError) {
      throw error;
    }
    // 保存失败不影响本次渲染，下次修改会再次尝试
  }
}

/**
 * 解析导入的规则文本：
 * 兼容本应用数组格式与 Legado 的 `{ color, tags: [] }` 写法。
 */
export function parseImportedHighlightTagRules(raw: string): { rules: HighlightTagRuleDraft[] } {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('内容不是有效的 JSON，请检查规则地址或粘贴的规则内容');
  }

  let list: unknown = parsed;

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    list = record.rules ?? record.highlightTagRules ?? null;
  }

  if (!Array.isArray(list)) {
    throw new Error('未找到规则数组');
  }

  const rules = list.flatMap((item): HighlightTagRuleDraft[] => {
    if (!item || typeof item !== 'object') {
      return [];
    }

    const record = item as Record<string, unknown>;
    const color =
      typeof record.color === 'string' && isValidMarkColor(record.color)
        ? record.color.trim()
        : DEFAULT_HIGHLIGHT_TAG_COLOR;
    const name = typeof record.name === 'string' ? record.name.slice(0, MAX_NAME_LENGTH) : '';
    const tags = Array.isArray(record.tags)
      ? record.tags.filter((tag): tag is string => typeof tag === 'string')
      : typeof record.tag === 'string'
        ? [record.tag]
        : [];

    return tags
      .map((tag) => tag.trim().slice(0, MAX_TAG_LENGTH))
      .filter((tag) => isValidTagSelector(tag))
      .map((tag) => ({
        name,
        tag,
        color,
        enabled: record.enabled !== false && record.enable !== false,
      }));
  });

  if (rules.length === 0) {
    throw new Error('导入内容里没有可用的规则');
  }

  return { rules };
}

/** 从地址拉取规则文本；15 秒内没有响应就中断 */
export async function fetchHighlightTagRulesFromUrl(
  url: string,
): Promise<{ rules: HighlightTagRuleDraft[] }> {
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

    return parseImportedHighlightTagRules(text);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('请求超时，请检查网络或地址');
    }

    throw error;
  } finally {
    clearTimeout(timer);
  }
}
