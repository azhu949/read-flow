import { AppError } from '@/utils/errors';

/**
 * Legado 书源规则配置读取。
 *
 * 原始 JSON 完整保存在 book_sources.raw_config 中，
 * 这里只抽取当前引擎支持的规则集合，其余字段保持原样不动。
 */

export interface LegadoSourceConfig {
  header: Record<string, string>;
  charset: string | null;
  searchUrl: string;
  ruleSearch: Record<string, string>;
  ruleBookInfo: Record<string, string>;
  ruleToc: Record<string, string>;
  ruleContent: Record<string, string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringRecord(value: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};

  Object.entries(value).forEach(([key, item]) => {
    if (typeof item === 'string') {
      result[key] = item;
    } else if (typeof item === 'number' || typeof item === 'boolean') {
      result[key] = String(item);
    }
  });

  return result;
}

export function parseSourceHeaders(value: unknown): Record<string, string> {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? toStringRecord(parsed) : {};
    } catch {
      return {};
    }
  }

  return isRecord(value) ? toStringRecord(value) : {};
}

function readRuleSet(value: unknown): Record<string, string> {
  if (!isRecord(value)) {
    return {};
  }

  const rules: Record<string, string> = {};

  Object.entries(value).forEach(([key, item]) => {
    if (typeof item === 'string' && item.trim().length > 0) {
      rules[key] = item;
    }
  });

  return rules;
}

export function readLegadoSourceConfig(rawConfig: string): LegadoSourceConfig {
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawConfig);
  } catch {
    throw new AppError('VALIDATION_FAILED', '书源原始配置不是合法 JSON');
  }

  if (!isRecord(parsed)) {
    throw new AppError('VALIDATION_FAILED', '书源原始配置格式不正确');
  }

  return {
    header: parseSourceHeaders(parsed.header),
    charset:
      typeof parsed.charset === 'string' && parsed.charset.trim().length > 0
        ? parsed.charset.trim()
        : null,
    searchUrl: typeof parsed.searchUrl === 'string' ? parsed.searchUrl : '',
    ruleSearch: readRuleSet(parsed.ruleSearch),
    ruleBookInfo: readRuleSet(parsed.ruleBookInfo),
    ruleToc: readRuleSet(parsed.ruleToc),
    ruleContent: readRuleSet(parsed.ruleContent),
  };
}
