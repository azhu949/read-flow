/**
 * 弹幕偏好（纯数据与归一化）。
 *
 * 持久化写入 app_settings 的 `preferences.danmaku` 键（JSON），与阅读设置共用同一张表，
 * 不新增数据库表或字段；具体读写见 src/services/danmakuPreferences.ts。
 */

export interface DanmakuSettings {
  /** 视频弹幕叠加总开关 */
  enabled: boolean;
  /** 基准字号（弹幕覆盖层按此字号换算轨道高度与移动时长） */
  fontSize: number;
  /** 不透明度 0.2 ~ 1 */
  opacity: number;
  /** 滚动速度（像素 / 秒） */
  speed: number;
  /** 关键词屏蔽（不区分大小写，命中任一即过滤） */
  blockedKeywords: string[];
}

export const DANMAKU_FONT_SIZE_RANGE = { min: 12, max: 32, step: 2 } as const;
export const DANMAKU_OPACITY_RANGE = { min: 0.2, max: 1, step: 0.1 } as const;
export const DANMAKU_SPEED_RANGE = { min: 60, max: 240, step: 20 } as const;
export const DANMAKU_KEYWORD_LIMIT = 30;

export const DEFAULT_DANMAKU_SETTINGS: DanmakuSettings = {
  enabled: true,
  fontSize: 18,
  opacity: 0.9,
  speed: 120,
  blockedKeywords: [],
};

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function normalizeKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set<string>();
  const result: string[] = [];

  value.forEach((item) => {
    if (typeof item !== 'string') {
      return;
    }

    const keyword = item.trim();

    if (!keyword || seen.has(keyword.toLowerCase())) {
      return;
    }

    seen.add(keyword.toLowerCase());
    result.push(keyword);
  });

  return result.slice(0, DANMAKU_KEYWORD_LIMIT);
}

/** 任意反序列化输入 → 合法弹幕偏好（缺省或非法字段回落默认值） */
export function normalizeDanmakuSettings(value: unknown): DanmakuSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_DANMAKU_SETTINGS, blockedKeywords: [] };
  }

  const record = value as Record<string, unknown>;
  const opacity = clampNumber(
    record.opacity,
    DANMAKU_OPACITY_RANGE.min,
    DANMAKU_OPACITY_RANGE.max,
    DEFAULT_DANMAKU_SETTINGS.opacity,
  );

  return {
    enabled:
      typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_DANMAKU_SETTINGS.enabled,
    fontSize: Math.round(
      clampNumber(
        record.fontSize,
        DANMAKU_FONT_SIZE_RANGE.min,
        DANMAKU_FONT_SIZE_RANGE.max,
        DEFAULT_DANMAKU_SETTINGS.fontSize,
      ),
    ),
    opacity: Math.round(opacity * 100) / 100,
    speed: Math.round(
      clampNumber(
        record.speed,
        DANMAKU_SPEED_RANGE.min,
        DANMAKU_SPEED_RANGE.max,
        DEFAULT_DANMAKU_SETTINGS.speed,
      ),
    ),
    blockedKeywords: normalizeKeywords(record.blockedKeywords),
  };
}

/** 关键词文本（逗号 / 顿号 / 空白分隔）→ 关键词数组 */
export function parseDanmakuKeywords(text: string): string[] {
  return normalizeKeywords(text.split(/[,，、;；\s]+/));
}

/** 关键词数组 → 编辑框文本 */
export function formatDanmakuKeywords(keywords: readonly string[]): string {
  return keywords.join('，');
}
