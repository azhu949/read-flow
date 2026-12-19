import { AppError } from '@/utils/errors';

import type { LegadoScriptValues } from '@/engine/legado-js/types';
import { resolveUrl } from '../network/url';
import { parseScriptRule, scriptValueToText } from '../rule/script';
import { readLegadoSourceConfig } from './legadoConfig';

/**
 * 发现页配置。
 *
 * exploreUrl 通常是一段脚本，返回由标题、地址与按钮组成的数组；
 * 每个条目的书籍列表由 ruleExplore 解析。
 */

export interface LegadoExploreConfig {
  exploreUrl: string;
  header: Record<string, string>;
  charset: string | null;
  rules: Record<string, string>;
}

export interface ExploreEntry {
  title: string;
  url: string | null;
  action: string | null;
  type: string | null;
}

export function readLegadoExploreConfig(rawConfig: string): LegadoExploreConfig {
  const config = readLegadoSourceConfig(rawConfig);

  return {
    exploreUrl: config.exploreUrl,
    header: config.header,
    charset: config.charset,
    rules: config.ruleExplore,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return '';
}

/** 把脚本返回值解析成发现页条目 */
export function parseExploreEntries(value: unknown): ExploreEntry[] {
  let parsed: unknown = value;

  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  const entries: ExploreEntry[] = [];

  parsed.forEach((item) => {
    if (!isRecord(item)) {
      return;
    }

    const title = readText(item.title ?? item.name).trim();

    if (!title) {
      return;
    }

    const url = readText(item.url).trim();
    const action = readText(item.action).trim();
    const type = readText(item.type).trim();

    entries.push({
      title,
      url: url || null,
      action: action || null,
      type: type || null,
    });
  });

  return entries;
}

export async function resolveExploreUrl(
  exploreUrl: string,
  sourceUrl: string,
  runner: (code: string, values: LegadoScriptValues) => Promise<unknown>,
): Promise<ExploreEntry[]> {
  const raw = exploreUrl.trim();

  if (!raw) {
    return [];
  }

  const script = parseScriptRule(raw);

  if (!script) {
    throw new AppError('RULE_UNSUPPORTED', '发现页地址不是可执行的脚本');
  }

  const result = await runner(script.code, { page: 1 });
  const entries = parseExploreEntries(scriptValueToText(result));

  return entries
    .filter((entry) => entry.url || entry.action)
    .map((entry) => ({
      ...entry,
      url: entry.url ? resolveUrl(sourceUrl, entry.url) : null,
    }));
}
