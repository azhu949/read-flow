/**
 * 视频书源播放源解析（Legado VideoPlay 语义）。
 *
 * 章节正文文本就是资源地址：
 *   - 空文本：没有可播放内容，界面给空态提示；
 *   - MPD 清单文本：由调用方写入缓存目录后按 file:// 播放；
 *   - 其余：按 HTTP 地址处理，先拆掉 Legado 的 `,{...}` URL 选项（选项里的 header 会合并进请求头）。
 */

import { md5Hex } from '@/engine/legado-js/crypto';
import {
  InvalidRequestHeaderError,
  readOptionHeaders,
  splitUrlOptions,
} from '@/engine/legado-js/urlOptions';
import {
  isMediaManifestText,
  isMediaPlaceholder,
  resolveMediaAddress,
  splitMediaUrlLine,
} from '@/engine/source/legadoMediaSource';

export type VideoPlaySource =
  | { kind: 'empty' }
  | { kind: 'error'; message: string }
  | { kind: 'url'; uri: string; headers: Record<string, string> }
  | { kind: 'mpd'; text: string; md5: string };

export const PLAYBACK_HEADER_ERROR = '无法播放，请检查书源的请求头配置。';

export interface ParsedPlayUrlSource {
  /** 拆掉 `,{...}` 选项后的纯地址 */
  uri: string;
  /** 选项里的请求头（headerMap / headers / header） */
  headers: Record<string, string>;
}

/** 多行资源按书源顺序选择首个可播放地址，保留该行独有的请求选项。 */
export function playbackUrlLine(...candidates: (string | null | undefined)[]): string | null {
  for (const candidate of candidates) {
    const text = candidate?.trim();
    if (!text || isMediaManifestText(text)) {
      continue;
    }

    for (const line of text.split(/[\r\n]+/)) {
      const address = line.trim();
      if (
        /^(?:https?|file):\/\//i.test(address) &&
        !isMediaPlaceholder(splitMediaUrlLine(address).head.trim())
      ) {
        return address;
      }
    }
  }

  return null;
}

/** 目录中的 resourceUrl 可为相对路径，按章节页解析并保留每行的请求选项。 */
export function chapterPlaybackFallback(chapter: {
  url?: string | null;
  resourceUrl?: string | null;
}): string | null {
  const page = playbackUrlLine(chapter.url);
  // 仅取基准地址，选中播放行之后再由 parsePlayUrlSource 统一校验请求头。
  const baseUrl = page ? splitMediaUrlLine(page).head.trim() : '';
  const resources = chapter.resourceUrl
    ?.split(/[\r\n]+/)
    .map((line) => resolveMediaAddress(line.trim(), baseUrl));
  return playbackUrlLine(resources?.join('\n'), page);
}

/**
 * 播放地址文本 → 纯地址与选项请求头（音视频共用）。
 *
 * Legado 的资源地址可能带 `,{...}` 选项：地址本身不能带着选项文本交给原生播放器，
 * 选项里的 header 需要合并进播放请求头。
 */
export function parsePlayUrlSource(
  rawText: string | null | undefined,
): ParsedPlayUrlSource | { uri: null; error: string } | null {
  const raw = (rawText ?? '').trim();
  const text = /[\r\n]/.test(raw) ? playbackUrlLine(raw) : raw;

  if (!text) {
    return null;
  }

  try {
    const { url, options } = splitUrlOptions(text);
    const headers = readOptionHeaders(options);
    return url ? { uri: url, headers } : null;
  } catch (error) {
    if (!(error instanceof InvalidRequestHeaderError)) {
      throw error;
    }

    // 渲染期间返回明确的错误状态，避免播放器用裸地址或备用地址继续请求。
    return { uri: null, error: PLAYBACK_HEADER_ERROR };
  }
}

/** 合并播放请求头：同名（不区分大小写）以后一组为准，与视频播放器的合并语义一致 */
export function mergePlaybackHeaders(
  base: Record<string, string>,
  extra: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = { ...base };

  Object.entries(extra).forEach(([name, value]) => {
    const existing = Object.keys(merged).find((key) => key.toLowerCase() === name.toLowerCase());

    if (existing) {
      delete merged[existing];
    }

    merged[name] = value;
  });

  return merged;
}

/** 章节正文文本 → 播放源 */
export function parseVideoPlaySource(rawText: string | null | undefined): VideoPlaySource {
  const text = (rawText ?? '').trim();

  if (!text) {
    return { kind: 'empty' };
  }

  if (isMediaManifestText(text)) {
    return { kind: 'mpd', text, md5: md5Hex(text) };
  }

  const parsed = parsePlayUrlSource(playbackUrlLine(text));

  if (!parsed) {
    return { kind: 'empty' };
  }

  return parsed.uri === null
    ? { kind: 'error', message: parsed.error }
    : { kind: 'url', uri: parsed.uri, headers: parsed.headers };
}

/** 是否可直接交给浏览器 / 原生播放器的 HTTP(S) 地址 */
export function isHttpVideoUrl(value: string | null | undefined): boolean {
  return /^https?:\/\//i.test((value ?? '').trim());
}

/** mpd 缓存文件名：对齐 Legado 的 `MD5Utils.md5Encode(content) + ".mpd"` */
export function videoMpdFileName(md5: string): string {
  return `${md5}.mpd`;
}

/** 秒数 → mm:ss，超过一小时显示 h:mm:ss；非法值与负值按 00:00 */
export function formatVideoTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (value: number): string => String(value).padStart(2, '0');

  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
}

/** 播放倍速档位 */
export const VIDEO_PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2] as const;

/** 倍速文案：0.75x / 1x / 1.25x */
export function formatPlaybackRate(rate: number): string {
  return `${rate}x`;
}

/** 下一个倍速档位（到末尾回到第一档） */
export function nextPlaybackRate(rate: number): number {
  const index = (VIDEO_PLAYBACK_RATES as readonly number[]).indexOf(rate);
  const nextIndex = index < 0 ? 0 : (index + 1) % VIDEO_PLAYBACK_RATES.length;

  return VIDEO_PLAYBACK_RATES[nextIndex] ?? 1;
}
