/**
 * 弹幕解析与轨道分配（纯函数）。
 *
 * 支持的输入格式（按优先级识别）：
 *   1) B 站 XML：`<d p="time,type,size,color,...">text</d>`，字段顺序对齐 Legado BiliDanmukuParser.kt
 *      （0 出现时间秒 / 1 类型 / 2 字号 / 3 颜色十进制）；
 *   2) JSON 数组：元素为字符串，或 `{text|content|textContent|danmu|msg, time|timestamp|t|start, color?, fontSize?|size?}`；
 *   3) 带时间前缀的文本行：`[00:12]文本`、`[00:12.5,文本]`、`00:12.5,文本`、`00:12 文本`；
 *      时间前缀只接受 `mm:ss` 与 `mm:ss.xx`（两个冒号的 `[00:12:34]` 按普通文本处理，避免与 hh:mm:ss 歧义）；
 *   4) 纯文本行：无时间，按出现顺序展示（timed = false）。
 *
 * 轨道分配：按「轨道空闲时间」贪心分配。轨道在 `startTime + 弹幕穿过视口的秒数` 后才算空闲；
 * 所有轨道都忙时选最早空闲的轨道（允许少量重叠，不丢弹幕）。
 *
 * 限制：不解析 B 站高级/脚本弹幕（type 7/8）的坐标与旋转，不解析 base64 字幕，
 * 不区分顶部/底部固定弹幕（统一按滚动轨道处理）。
 */

export interface DanmakuItem {
  /** 出现时间（秒）；无时间轴时为 0 */
  time: number;
  text: string;
  /** 十六进制颜色（#RRGGBB），未指定为 undefined */
  color?: string;
  /** 字号（B 站 XML 里的相对字号），未指定为 undefined */
  fontSize?: number;
}

export type DanmakuFormat = 'empty' | 'xml' | 'json' | 'lines' | 'plain';

export interface ParsedDanmaku {
  /** 有时间轴时按时间升序（同时间保持原顺序）；纯文本保持原顺序 */
  items: DanmakuItem[];
  /** 是否存在时间轴（任何一条 time > 0） */
  timed: boolean;
  format: DanmakuFormat;
}

const TEXT_KEYS = ['text', 'content', 'textContent', 'danmu', 'msg', 'message'];
const TIME_KEYS = ['time', 'timestamp', 't', 'start'];
const COLOR_KEYS = ['color', 'colour'];
const SIZE_KEYS = ['fontSize', 'size'];

function codePointToString(value: number): string {
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff) {
    return '';
  }

  try {
    return String.fromCodePoint(value);
  } catch {
    return '';
  }
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => codePointToString(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => codePointToString(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 颜色归一化：支持十进制整数（B 站）、0x 十六进制与 #RGB / #RRGGBB */
export function normalizeDanmakuColor(value: unknown): string | undefined {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return undefined;
    }

    const int = Math.max(0, Math.min(0xffffff, Math.floor(value)));

    return `#${int.toString(16).padStart(6, '0').toUpperCase()}`;
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  const raw = value.trim();

  if (/^#[0-9a-fA-F]{6}$/.test(raw)) {
    return raw.toUpperCase();
  }

  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    const expanded = raw
      .slice(1)
      .split('')
      .map((char) => char + char)
      .join('');

    return `#${expanded.toUpperCase()}`;
  }

  if (/^0x[0-9a-fA-F]{1,6}$/.test(raw)) {
    return normalizeDanmakuColor(Number.parseInt(raw.slice(2), 16));
  }

  if (/^\d{1,8}$/.test(raw)) {
    return normalizeDanmakuColor(Number.parseInt(raw, 10));
  }

  return undefined;
}

/** 时间归一化：数字按秒；字符串支持纯秒数、`mm:ss(.xx)`、`hh:mm:ss(.xx)` */
export function parseDanmakuTime(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }

  if (typeof value !== 'string') {
    return null;
  }

  const raw = value.trim();

  if (!raw) {
    return null;
  }

  const parts = raw.split(':');

  if (parts.length === 1) {
    const seconds = Number(raw);

    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  }

  if (parts.length !== 2 && parts.length !== 3) {
    return null;
  }

  const numbers = parts.map((part) => Number(part.trim()));

  if (numbers.some((item) => !Number.isFinite(item) || item < 0)) {
    return null;
  }

  if (numbers.length === 2) {
    return (numbers[0] ?? 0) * 60 + (numbers[1] ?? 0);
  }

  return (numbers[0] ?? 0) * 3600 + (numbers[1] ?? 0) * 60 + (numbers[2] ?? 0);
}

function sortDanmakuItems(items: readonly DanmakuItem[]): DanmakuItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (a.item.time === b.item.time ? a.index - b.index : a.item.time - b.item.time))
    .map((entry) => entry.item);
}

function parseXmlDanmaku(source: string): DanmakuItem[] {
  const items: DanmakuItem[] = [];
  const pattern = /<d\b([^>]*)>([\s\S]*?)<\/d>/gi;
  let match = pattern.exec(source);

  while (match) {
    const attrs = match[1] ?? '';
    const pMatch = /\bp\s*=\s*"([^"]*)"/i.exec(attrs) ?? /\bp\s*=\s*'([^']*)'/i.exec(attrs);
    const text = decodeXmlEntities(match[2] ?? '').trim();

    if (pMatch && text) {
      const fields = (pMatch[1] ?? '').split(',');
      const time = Number.parseFloat(fields[0] ?? '');
      const size = Number.parseFloat(fields[2] ?? '');

      items.push({
        time: Number.isFinite(time) && time >= 0 ? time : 0,
        text,
        color: normalizeDanmakuColor(fields[3]),
        fontSize: Number.isFinite(size) && size > 0 ? size : undefined,
      });
    }

    match = pattern.exec(source);
  }

  return items;
}

function parseJsonDanmaku(source: string): DanmakuItem[] | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(source);
  } catch {
    return null;
  }

  const rows = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === 'object' &&
        Array.isArray((parsed as Record<string, unknown>).data)
      ? ((parsed as Record<string, unknown>).data as unknown[])
      : null;

  if (!rows) {
    return null;
  }

  const items: DanmakuItem[] = [];

  rows.forEach((row) => {
    if (typeof row === 'string' || typeof row === 'number') {
      const text = String(row).trim();

      if (text) {
        items.push({ time: 0, text });
      }

      return;
    }

    if (!row || typeof row !== 'object') {
      return;
    }

    const record = row as Record<string, unknown>;
    let text = '';
    let color: string | undefined;
    let fontSize: number | undefined;
    let time: number | null = null;

    TEXT_KEYS.forEach((key) => {
      if (!text && (typeof record[key] === 'string' || typeof record[key] === 'number')) {
        text = String(record[key]).trim();
      }
    });

    COLOR_KEYS.forEach((key) => {
      if (color === undefined) {
        color = normalizeDanmakuColor(record[key]);
      }
    });

    SIZE_KEYS.forEach((key) => {
      if (fontSize === undefined) {
        const value = Number(record[key]);

        if (Number.isFinite(value) && value > 0) {
          fontSize = value;
        }
      }
    });

    TIME_KEYS.forEach((key) => {
      if (time === null) {
        time = parseDanmakuTime(record[key]);
      }
    });

    if (!text) {
      return;
    }

    items.push({
      time: time ?? 0,
      text,
      color,
      fontSize,
    });
  });

  return items;
}

type TimedLineResult = DanmakuItem | 'empty' | null;

function parseTimedLine(row: string): TimedLineResult {
  const bracketComma = /^\[(\d{1,3}:\d{2}(?:\.\d{1,3})?)\s*[,，|]\s*([^\]]*)\]$/.exec(row);

  if (bracketComma) {
    const time = parseDanmakuTime(bracketComma[1]);
    const text = (bracketComma[2] ?? '').trim();

    if (time === null) {
      return null;
    }

    return text ? { time, text } : 'empty';
  }

  const bracket = /^\[(\d{1,3}:\d{2}(?:\.\d{1,3})?)\]\s*(.*)$/.exec(row);

  if (bracket) {
    const time = parseDanmakuTime(bracket[1]);
    const text = (bracket[2] ?? '').trim();

    if (time === null) {
      return null;
    }

    return text ? { time, text } : 'empty';
  }

  const bare = /^(\d{1,3}:\d{2}(?:\.\d{1,3})?)\s*(?:[,，|]\s*|\s+)(.*)$/.exec(row);

  if (bare) {
    const time = parseDanmakuTime(bare[1]);
    const text = (bare[2] ?? '').trim();

    if (time === null) {
      return null;
    }

    return text ? { time, text } : 'empty';
  }

  return null;
}

/** 解析弹幕文本：B 站 XML / JSON 数组 / 时间前缀行 / 纯文本行 */
export function parseDanmaku(raw: string | null | undefined): ParsedDanmaku {
  const source = (raw ?? '').trim();

  if (!source) {
    return { items: [], timed: false, format: 'empty' };
  }

  // B 站 XML（含没有有效 <d> 条目或完全不含 <d> 的空文档）直接返回 XML 解析结果，0 条即空态；
  // 不再回落到逐行解析，否则 <i><chatid> 等原始标记会被当成纯文本弹幕展示。
  if (/<d\b/i.test(source) || /^\s*(?:<\?xml\b|<i\b)/i.test(source)) {
    const items = parseXmlDanmaku(source);

    if (items.length === 0) {
      return { items: [], timed: false, format: 'empty' };
    }

    return { items: sortDanmakuItems(items), timed: true, format: 'xml' };
  }

  if (source.startsWith('[') || source.startsWith('{')) {
    const items = parseJsonDanmaku(source);

    if (items !== null) {
      const timed = items.some((item) => item.time > 0);

      if (items.length === 0) {
        return { items: [], timed: false, format: 'empty' };
      }

      return { items: timed ? sortDanmakuItems(items) : items, timed, format: 'json' };
    }
  }

  const rows = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const items: DanmakuItem[] = [];
  let anyTimed = false;

  rows.forEach((row) => {
    const parsed = parseTimedLine(row);

    if (parsed === 'empty') {
      return;
    }

    if (parsed) {
      anyTimed = true;
      items.push(parsed);
      return;
    }

    items.push({ time: 0, text: row });
  });

  if (items.length === 0) {
    return { items: [], timed: false, format: 'empty' };
  }

  if (!anyTimed) {
    return { items, timed: false, format: 'plain' };
  }

  return { items: sortDanmakuItems(items), timed: true, format: 'lines' };
}

/** 弹幕文本 → 逐条文本（兼容上一轮 splitDanmakuLines 的展示语义） */
export function splitDanmakuLines(danmaku: string | null | undefined): string[] {
  return parseDanmaku(danmaku).items.map((item) => item.text);
}

/** 关键词屏蔽：任一关键词命中（不区分大小写）即过滤掉 */
export function filterDanmakuItems(
  items: readonly DanmakuItem[],
  keywords: readonly string[],
): DanmakuItem[] {
  const normalized = keywords.map((keyword) => keyword.trim().toLowerCase()).filter(Boolean);

  if (normalized.length === 0) {
    return [...items];
  }

  return items.filter((item) => {
    const lower = item.text.toLowerCase();

    return !normalized.some((keyword) => lower.includes(keyword));
  });
}

/** 当前时间对应的时间轴弹幕下标：开始时间不晚于 currentTime 的最后一条；没有返回 -1 */
export function findActiveDanmakuIndex(items: readonly DanmakuItem[], currentTime: number): number {
  if (!Number.isFinite(currentTime)) {
    return -1;
  }

  let active = -1;

  for (let index = 0; index < items.length; index += 1) {
    const time = items[index]?.time ?? 0;

    if (time > currentTime) {
      break;
    }

    active = index;
  }

  return active;
}

/** 估算单行弹幕宽度：全角字符按 1 个字号，半角按 0.55 个字号 */
export function estimateDanmakuWidth(text: string, fontSize: number): number {
  let units = 0;

  for (const char of text) {
    units += (char.codePointAt(0) ?? 0) > 0x2e7f ? 1 : 0.55;
  }

  return Math.max(1, units) * Math.max(1, fontSize);
}

/** 弹幕从右侧完全移出左侧所需时长（毫秒）：(视口宽 + 文本宽) / 速度 */
export function danmakuTravelDuration(
  text: string,
  fontSize: number,
  speedPxPerSec: number,
  viewWidth: number,
): number {
  const width = Math.max(0, viewWidth) + estimateDanmakuWidth(text, fontSize);
  const speed = Math.max(10, speedPxPerSec);

  return Math.max(800, (width / speed) * 1000);
}

export interface DanmakuLaneAllocation {
  lane: number;
  /** 分配后的每条轨道空闲时间（秒），调用方保存并继续传入 */
  laneEnds: number[];
}

/**
 * 按空闲时间分配轨道：优先选空闲（laneEnds <= startTime）的第一条轨道；
 * 全部占用时选最早空出来的轨道。
 */
export function allocateDanmakuLane(
  laneEnds: readonly number[],
  startTime: number,
  durationSec: number,
  laneCount: number,
): DanmakuLaneAllocation {
  const count = Math.max(1, Math.floor(laneCount));
  const ends = Array.from({ length: count }, (_, index) => laneEnds[index] ?? 0);
  let lane = -1;

  for (let index = 0; index < count; index += 1) {
    if ((ends[index] ?? 0) <= startTime + 1e-3) {
      lane = index;
      break;
    }
  }

  if (lane < 0) {
    lane = 0;

    for (let index = 1; index < count; index += 1) {
      if ((ends[index] ?? 0) < (ends[lane] ?? 0)) {
        lane = index;
      }
    }
  }

  ends[lane] = startTime + Math.max(0.1, durationSec);

  return { lane, laneEnds: ends };
}
