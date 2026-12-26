import type { ExploreEntry } from '@/engine/source/legadoExplore';

export type ExploreModuleLayout = 'grid' | 'ranking' | 'card' | 'banner' | 'waterfall';

export interface ExploreLayoutConfig {
  columns: number;
  rows: number | null;
  aspectRatio: number;
  gap: number | null;
}

const DEFAULT_ASPECT_RATIO = 5 / 7;

function readNumber(value: unknown, minimum: number, maximum: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }

  return Math.min(maximum, Math.max(minimum, value));
}

function readConfigObject(raw: string | undefined): Record<string, unknown> | null {
  if (!raw?.trim()) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function moduleType(entry: ExploreEntry | null | undefined): string {
  return entry?.homepage?.type?.trim().toLowerCase() ?? '';
}

/**
 * 把 MD3 layoutConfig 收敛成阅读书城可以安全使用的有限布局参数。
 * 未识别或非法 JSON 只回退默认值，不把书源对象直接当作 React Native style。
 */
export function resolveExploreLayout(entry: ExploreEntry | null | undefined): ExploreLayoutConfig {
  const type = moduleType(entry);
  const config = readConfigObject(entry?.homepage?.layoutConfig);
  const configuredColumns =
    readNumber(config?.columns ?? config?.gridColumns, 1, 6) ??
    (type === 'gridranking' || type === 'waterfall'
      ? 2
      : type === 'card' || type === 'ranking'
        ? 1
        : 3);
  const configuredRows = readNumber(config?.rows ?? config?.maxRows, 1, 20);
  const configuredAspectRatio = readNumber(
    config?.aspectRatio ?? config?.coverAspectRatio,
    0.35,
    2.5,
  );
  const configuredGap = readNumber(config?.gap ?? config?.spacing, 0, 32);

  return {
    columns: Math.round(configuredColumns),
    rows: configuredRows === null ? null : Math.round(configuredRows),
    aspectRatio: configuredAspectRatio ?? DEFAULT_ASPECT_RATIO,
    gap: configuredGap === null ? null : Math.round(configuredGap),
  };
}

/** 将模块类型映射为 iOS 发现页的有限原生布局。 */
export function classifyExploreModuleLayout(
  entry: ExploreEntry | null | undefined,
): ExploreModuleLayout {
  switch (moduleType(entry)) {
    case 'banner':
      return 'banner';
    case 'card':
      return 'card';
    case 'ranking':
    case 'gridranking':
      return 'ranking';
    case 'waterfall':
      return 'waterfall';
    default:
      return 'grid';
  }
}

/** 只在有明确行数时截断展示，网络结果仍完整保留给下一次加载和调试。 */
export function limitExploreBooks<T>(books: readonly T[], layout: ExploreLayoutConfig): T[] {
  if (layout.rows === null) {
    return [...books];
  }

  return [...books].slice(0, layout.rows * layout.columns);
}
