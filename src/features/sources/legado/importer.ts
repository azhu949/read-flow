import { AppError } from '@/utils/errors';
import { normalizeLastUpdateTimeMs, normalizeRespondTime } from '@/utils/timestamp';

import { migrateLegadoSourceConfig } from '@/engine/source/legadoLegacy';

import type { LegadoSourceDTO } from './dto';

/**
 * Legado 书源导入适配器。
 *
 * 把 Legado 原始 JSON 转换为应用内部书源草稿：
 * - 支持书源数组、单个书源对象、{ bookSources: [...] } 三种常见导出结构
 * - 分组取 bookSourceGroup 的第一个名称，其余分组信息随原始配置保留
 * - rawConfig 保存原始对象文本，导出或后续解析时不丢字段
 */

export interface BookSourceDraft {
  name: string;
  url: string;
  /** 主分组名称，取 bookSourceGroup 的第一个；null 表示未分组 */
  groupName: string | null;
  /** 原始声明的全部分组，供后续扩展与排错 */
  groups: string[];
  enabled: boolean;
  enabledSearch: boolean;
  enabledExplore: boolean;
  weight: number;
  /** 书源 JSON 的 lastUpdateTime，缺失或非法为 null */
  lastUpdateTime: number | null;
  /** 书源 JSON 的 respondTime，缺失、占位或非法为 null */
  respondTime: number | null;
  /** 书源 JSON 的 bookSourceComment 原文，缺失或空白为 null */
  bookSourceComment: string | null;
  /** 原始书源 JSON 文本 */
  rawConfig: string;
}

export interface LegadoImportParseResult {
  drafts: BookSourceDraft[];
  /** 结构不合法或缺少书源地址而被跳过的条目数 */
  skipped: number;
}

const GROUP_SEPARATOR = /[,，]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  return null;
}

function readGroups(value: unknown): string[] {
  const text = readText(value);

  if (!text) {
    return [];
  }

  const unique = new Set<string>();

  text.split(GROUP_SEPARATOR).forEach((item) => {
    const name = item.trim();

    if (name.length > 0) {
      unique.add(name);
    }
  });

  return [...unique];
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    return value !== 0;
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();

    if (normalized === 'false' || normalized === '0') {
      return false;
    }

    if (normalized === 'true' || normalized === '1') {
      return true;
    }
  }

  return fallback;
}

function readInteger(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);

    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed);
    }
  }

  return 0;
}

/** 读取可空数字（书源元数据字段），非法值返回 null */
function readOptionalNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);

    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed);
    }
  }

  return null;
}

/** 读取书源注释原文：保留原文空白，空白串按无值处理 */
function readOptionalComment(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.trim().length > 0 ? value : null;
  }

  return readText(value);
}

/** 从书源地址中提取主机名，作为缺少名称时的回退 */
function hostOf(url: string): string | null {
  const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(url);
  return match?.[1] ?? null;
}

/**
 * 判断文本是否为 JS 单文件书源（mainJs 脚本）。
 * JSON 书源（数组/对象）返回 false；非 JSON 且存在顶层 config/source 对象赋值时返回 true。
 */
export function isJsSourceText(text: string): boolean {
  const normalized = text.replace(/^\uFEFF/, '').trim();

  if (!normalized) {
    return false;
  }

  if (normalized.startsWith('{') || normalized.startsWith('[')) {
    return false;
  }

  return /(?:^|[\r\n;])\s*(?:(?:var|let|const)\s+)?(?:config|source)\s*=(?![=>])\s*\{/.test(
    normalized,
  );
}

function toDraft(value: unknown): BookSourceDraft | null {
  if (!isRecord(value)) {
    return null;
  }

  // 旧版字段名、旧 URL 语法与 Gson 宽松类型在导入时迁移，落库的 rawConfig 直接是新格式
  const migrated = migrateLegadoSourceConfig(value);
  const dto = migrated as LegadoSourceDTO;
  const url = readText(dto.bookSourceUrl);

  if (!url) {
    return null;
  }

  const groups = readGroups(dto.bookSourceGroup);
  // JS 单文件书源：mainJs 随 rawConfig 保留，配置字段由运行层/JS 源导入服务归一
  const sourceRecord: Record<string, unknown> = { ...migrated };

  if (typeof dto.mainJs === 'string' && dto.mainJs.trim()) {
    sourceRecord.mainJs = dto.mainJs;
  }

  return {
    name: readText(dto.bookSourceName) ?? hostOf(url) ?? '未命名书源',
    url,
    groupName: groups[0] ?? null,
    groups,
    enabled: readBoolean(dto.enabled, true),
    enabledSearch: readBoolean(dto.enabledSearch, true),
    enabledExplore: readBoolean(dto.enabledExplore, true),
    weight: readInteger(dto.customOrder ?? dto.weight),
    lastUpdateTime: normalizeLastUpdateTimeMs(readOptionalNumber(dto.lastUpdateTime)),
    respondTime: normalizeRespondTime(readOptionalNumber(dto.respondTime)),
    bookSourceComment: readOptionalComment(dto.bookSourceComment),
    rawConfig: JSON.stringify(sourceRecord),
  };
}

function extractItems(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) {
    return parsed;
  }

  if (isRecord(parsed) && Array.isArray(parsed.bookSources)) {
    return parsed.bookSources;
  }

  return [parsed];
}

export function parseLegadoSources(text: string): LegadoImportParseResult {
  const normalized = text.replace(/^\uFEFF/, '').trim();

  if (normalized.length === 0) {
    throw new AppError('VALIDATION_FAILED', '文件内容为空，无法导入书源');
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(normalized);
  } catch {
    if (isJsSourceText(normalized)) {
      throw new AppError('VALIDATION_FAILED', '这是 JS 单文件书源，请通过书源导入入口按 JS 源处理');
    }

    throw new AppError('VALIDATION_FAILED', 'JSON 格式不正确，请确认是 Legado 书源文件');
  }

  const drafts: BookSourceDraft[] = [];
  let skipped = 0;

  extractItems(parsed).forEach((item) => {
    const draft = toDraft(item);

    if (draft) {
      drafts.push(draft);
    } else {
      skipped += 1;
    }
  });

  return { drafts, skipped };
}
