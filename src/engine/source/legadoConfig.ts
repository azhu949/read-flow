import { AppError } from '@/utils/errors';

/**
 * Legado 书源规则配置读取。
 *
 * 原始 JSON 完整保存在 book_sources.raw_config 中，
 * 这里只抽取当前引擎支持的规则集合，其余字段保持原样不动。
 */

/** Legado bookSourceType：0 文本 / 1 音频 / 2 图片 / 3 文件 / 4 视频 */
export type LegadoBookSourceType = 0 | 1 | 2 | 3 | 4;

/** 规范化后的书源类型名 */
export type LegadoBookKind = 'text' | 'audio' | 'image' | 'file' | 'video';

export interface LegadoSourceConfig {
  /** 书源类型 bookSourceType：0 文本 / 1 音频 / 2 图片 / 3 文件 / 4 视频 */
  bookSourceType: LegadoBookSourceType;
  /** 封面解密脚本 coverDecodeJs（对封面图片字节执行 JS 解密） */
  coverDecodeJs: string;
  /** 书源原始配置里的 bookSourceUrl，作为书源级限速的共享键 */
  sourceUrl: string;
  /** 书源级并发限速（concurrentRate 原文），空串表示不限制 */
  concurrentRate: string;
  header: Record<string, string>;
  /** 书源 header 原文，可能是 JSON 字符串或 @js: / <js> 脚本 */
  headerText: string;
  charset: string | null;
  searchUrl: string;
  /** 书籍详情页地址匹配规则 */
  bookUrlPattern: string;
  ruleSearch: Record<string, string>;
  ruleExplore: Record<string, string>;
  ruleBookInfo: Record<string, string>;
  ruleToc: Record<string, string>;
  ruleContent: Record<string, string>;
  /** 段评/本章说评论规则，字段与 Legado 的 ruleReview 对齐 */
  ruleReview: Record<string, string>;
  /** 书源公共函数库，脚本规则会先加载它 */
  jsLib: string;
  /** 登录 JS 或登录说明，存在时说明书源支持登录 */
  loginUrl: string;
  /** 登录界面定义，JSON 字符串或数组 */
  loginUi: string;
  /** 登录状态检查脚本 */
  loginCheckJs: string;
  /** 发现页地址，可能同样包含脚本 */
  exploreUrl: string;
  /** 是否启用书源自己的 Cookie 管理 */
  enabledCookieJar: boolean;
}

export function getLegadoBookKind(type: LegadoBookSourceType): LegadoBookKind {
  switch (type) {
    case 1:
      return 'audio';
    case 2:
      return 'image';
    case 3:
      return 'file';
    case 4:
      return 'video';
    default:
      return 'text';
  }
}

function readBookSourceType(value: unknown): LegadoBookSourceType {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;

  return parsed === 1 || parsed === 2 || parsed === 3 || parsed === 4 ? parsed : 0;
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

/** 书籍地址规则是否完整匹配地址：按 ^(?:pattern)$ 锚定；空串与 NONE 视为不匹配 */
export function matchesBookUrlPattern(pattern: string, url: string): boolean {
  const trimmed = pattern.trim();

  if (!trimmed || trimmed.toUpperCase() === 'NONE') {
    return false;
  }

  try {
    return new RegExp(`^(?:${trimmed})$`).test(url);
  } catch {
    return false;
  }
}

function readHeaderText(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }

  if (isRecord(value)) {
    return JSON.stringify(value);
  }

  return '';
}

function readRuleSet(value: unknown): Record<string, string> {
  if (!isRecord(value)) {
    return {};
  }

  const rules: Record<string, string> = {};

  Object.entries(value).forEach(([key, item]) => {
    if (typeof item === 'string' && item.trim().length > 0) {
      rules[key] = item;
    } else if (typeof item === 'boolean') {
      // Legado 导出中 ruleBookInfo.canReName 等开关字段可能是布尔值，按文本保留
      rules[key] = String(item);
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
    bookSourceType: readBookSourceType(parsed.bookSourceType),
    coverDecodeJs: typeof parsed.coverDecodeJs === 'string' ? parsed.coverDecodeJs : '',
    sourceUrl: typeof parsed.bookSourceUrl === 'string' ? parsed.bookSourceUrl.trim() : '',
    concurrentRate: readConcurrentRate(parsed.concurrentRate),
    header: parseSourceHeaders(parsed.header),
    headerText: readHeaderText(parsed.header),
    charset:
      typeof parsed.charset === 'string' && parsed.charset.trim().length > 0
        ? parsed.charset.trim()
        : null,
    searchUrl: typeof parsed.searchUrl === 'string' ? parsed.searchUrl : '',
    bookUrlPattern: typeof parsed.bookUrlPattern === 'string' ? parsed.bookUrlPattern.trim() : '',
    ruleSearch: readRuleSet(parsed.ruleSearch),
    ruleExplore: readRuleSet(parsed.ruleExplore),
    ruleBookInfo: readRuleSet(parsed.ruleBookInfo),
    ruleToc: readRuleSet(parsed.ruleToc),
    ruleContent: readRuleSet(parsed.ruleContent),
    ruleReview: readRuleSet(parsed.ruleReview),
    jsLib: typeof parsed.jsLib === 'string' ? parsed.jsLib : '',
    loginUrl: typeof parsed.loginUrl === 'string' ? parsed.loginUrl : '',
    loginUi: readLoginUi(parsed.loginUi),
    loginCheckJs: typeof parsed.loginCheckJs === 'string' ? parsed.loginCheckJs : '',
    exploreUrl: typeof parsed.exploreUrl === 'string' ? parsed.exploreUrl : '',
    enabledCookieJar: parsed.enabledCookieJar !== false,
  };
}

/** concurrentRate 在导出里可能是字符串或数字，统一保留去空白后的原文字符串 */
function readConcurrentRate(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  return '';
}

/** loginUi 在不同导出里可能是数组、JSON 字符串或空字符串，统一保留原文 */
function readLoginUi(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }

  if (Array.isArray(value) || isRecord(value)) {
    return JSON.stringify(value);
  }

  return '';
}
