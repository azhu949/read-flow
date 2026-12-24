/**
 * 歌词解析（LRC，纯函数）。
 *
 * 支持：
 *   - `[mm:ss.xx]` / `[mm:ss:xx]` / `[mm:ss]` 时间标签，小数部分 1~3 位按小数解释；
 *   - 同一行多个时间标签（`[00:12.00][01:02.50]歌词`），展开成多条同文本歌词行；
 *   - `[offset:]` 元数据（毫秒，正数表示歌词提前：生效时间 = 标签时间 - offset / 1000）；
 *   - 其它元数据标签（ti / ar / al / by / re / ve / length 等）忽略；
 *   - 完全没有时间标签时按纯文本逐行回退，timed = false，视图退化为静态文本块。
 *
 * 限制：不支持增强型 LRC 的逐字时间（`<00:12.34>`）、双语对照对齐；
 * 同时存在时间行与无时间行时，无时间行不进入时间轴结果。
 */

export interface LyricLine {
  /** 行开始时间（秒）；纯文本回退行为 null */
  time: number | null;
  text: string;
}

export interface ParsedLyric {
  /** 时间轴歌词按时间升序（纯文本回退保持原顺序） */
  lines: LyricLine[];
  /** `[offset:]` 原始值（毫秒，可为负） */
  offset: number;
  /** 是否存在时间标签；false 时不能按播放时间高亮 */
  timed: boolean;
}

const TIME_TAG_PATTERN = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const META_TAG_PATTERN = /^\[([a-zA-Z]+)\s*:([^\]]*)\]$/;

function fractionToSeconds(fraction: string | undefined): number {
  if (!fraction) {
    return 0;
  }

  const value = Number(`0.${fraction}`);

  return Number.isFinite(value) ? value : 0;
}

/** 解析 LRC 文本：时间标签、多时间标签、offset 元数据与纯文本回退 */
export function parseLrc(raw: string | null | undefined): ParsedLyric {
  const source = (raw ?? '').replace(/\r\n?/g, '\n');

  if (!source.trim()) {
    return { lines: [], offset: 0, timed: false };
  }

  let offset = 0;
  let order = 0;
  const timedLines: { time: number; order: number; text: string }[] = [];
  const plainLines: string[] = [];

  source.split('\n').forEach((row) => {
    const trimmed = row.trim();

    if (!trimmed) {
      return;
    }

    const meta = META_TAG_PATTERN.exec(trimmed);

    if (meta) {
      if ((meta[1] ?? '').toLowerCase() === 'offset') {
        const parsed = Number.parseInt((meta[2] ?? '').trim(), 10);

        if (Number.isFinite(parsed)) {
          offset = parsed;
        }
      }

      return;
    }

    // 只接受紧贴在行首的连续时间标签，正文里出现的方括号时间按普通文本处理
    const times: number[] = [];
    let consumed = 0;
    TIME_TAG_PATTERN.lastIndex = 0;
    let match = TIME_TAG_PATTERN.exec(trimmed);

    while (match) {
      if (match.index !== consumed) {
        break;
      }

      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const value = minutes * 60 + seconds + fractionToSeconds(match[3]);

      if (Number.isFinite(value)) {
        times.push(value);
      }

      consumed = match.index + match[0].length;
      match = TIME_TAG_PATTERN.exec(trimmed);
    }

    const body = trimmed.slice(consumed).trim();

    if (times.length > 0) {
      if (!body) {
        return;
      }

      times.forEach((time) => {
        timedLines.push({ time, order, text: body });
        order += 1;
      });

      return;
    }

    plainLines.push(trimmed);
  });

  if (timedLines.length === 0) {
    return {
      lines: plainLines.map((line) => ({ time: null, text: line })),
      offset,
      timed: false,
    };
  }

  const shift = offset / 1000;
  const lines = timedLines
    .map((item) => ({ time: Math.max(0, item.time - shift), order: item.order, text: item.text }))
    .sort((a, b) => (a.time === b.time ? a.order - b.order : a.time - b.time))
    .map((item) => ({ time: item.time, text: item.text }));

  return { lines, offset, timed: true };
}

/**
 * 当前时间对应的歌词行下标。
 *
 * 取开始时间不晚于 currentTime 的最后一行；尚未到第一行、纯文本歌词或非法时间返回 -1。
 */
export function findActiveLyricIndex(lines: readonly LyricLine[], currentTime: number): number {
  if (!Number.isFinite(currentTime)) {
    return -1;
  }

  let active = -1;

  for (let index = 0; index < lines.length; index += 1) {
    const time = lines[index]?.time ?? null;

    if (time === null) {
      return -1;
    }

    if (time > currentTime) {
      break;
    }

    active = index;
  }

  return active;
}
