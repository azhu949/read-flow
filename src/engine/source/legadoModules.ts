import { parseLooseJson } from '../legado-js/urlOptions';
import type { ExploreEntry } from './legadoExplore';

export interface SourceModule {
  key: string;
  title: string;
  url: string;
  type: string;
  args?: string;
  /** MD3 首页模块的 JSON 布局配置，先保留原文，渲染层再按类型解释。 */
  layoutConfig?: string;
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 只解析配置，不在枚举模块时求值地址。关联书籍在请求时才有 book 上下文。 */
export function parseSourceModules(
  raw: string,
  kind: 'homepageModules' | 'relatedBooks',
  report: (message: string) => void,
): SourceModule[] {
  if (!raw.trim()) return [];
  const items = parseLooseJson(raw);
  if (!Array.isArray(items)) {
    report(`${kind} 应为 JSON 数组`);
    return [];
  }
  return items.flatMap((item, index) => {
    const label = `${kind}[${index + 1}]`;
    if (!isObject(item)) {
      report(`${label} 应为模块对象`);
      return [];
    }
    const url = stringValue(item.url).trim();
    if (!url && kind === 'relatedBooks') {
      report(`${label} 缺少 url`);
      return [];
    }
    const title = stringValue(item.title);
    const args = typeof item.args === 'string' ? item.args : JSON.stringify(item.args ?? null);
    const layoutConfig =
      typeof item.layoutConfig === 'string'
        ? item.layoutConfig
        : item.layoutConfig != null
          ? JSON.stringify(item.layoutConfig)
          : undefined;
    return [
      {
        title,
        key: typeof item.key === 'string' ? item.key : title,
        type: stringValue(item.type),
        url,
        args: item.args != null && args.trim() ? args : undefined,
        layoutConfig: layoutConfig?.trim() ? layoutConfig : undefined,
      },
    ];
  });
}

/** iOS 使用发现页现有的分类条。按钮组移动已有入口，保留原筛选和动作，不重复展示。 */
export function mergeHomepageEntries(
  entries: ExploreEntry[],
  modules: SourceModule[],
  exploreUrl: string,
): ExploreEntry[] {
  if (!modules.length) return entries;
  const result: ExploreEntry[] = [];
  const moved = new Set<ExploreEntry>();
  const fallback = exploreUrl.trim();
  for (const [index, item] of modules.entries()) {
    const args = item.args && parseLooseJson(item.args);
    if (item.type === 'buttonGroup') {
      const buttons =
        Array.isArray(args) && args.length
          ? args.map((name) => entries.find((entry) => entry.title === name))
          : entries.slice(0, 5);
      for (const button of buttons) {
        if (button && !moved.has(button)) {
          result.push(button);
          moved.add(button);
        }
      }
      continue;
    }
    const add = (url: string, title: string, key: string, temporary?: string) => {
      if (!url) return;
      result.push({
        title: title || item.key || `推荐 ${index + 1}`,
        url,
        type: 'url',
        homepage: {
          key,
          type: item.type,
          args: temporary,
          layoutConfig: item.layoutConfig,
        },
        chars: [],
        action: null,
        default: null,
        style: null,
        viewName: null,
      });
    };
    if (
      (item.type === 'ranking' || item.type === 'gridRanking') &&
      isObject(args) &&
      args.isHomepageRankingGroup === true &&
      Array.isArray(args.kindTitles) &&
      args.kindTitles.length > 1
    ) {
      for (const title of args.kindTitles) {
        const entry = entries.find((entry) => entry.title === title);
        if (entry?.url) add(entry.url, entry.title, JSON.stringify([item.key, title]));
      }
      continue;
    }
    // 缺省地址只允许回退到单一请求地址，分类 JSON 或“标题::地址”不能直接发送。
    const url = item.url || (fallback.startsWith('[') || fallback.includes('::') ? '' : fallback);
    add(url, item.title, item.key, item.args);
  }
  return result.concat(entries.filter((entry) => !moved.has(entry)));
}
