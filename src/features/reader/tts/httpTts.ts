import { Directory, File, Paths } from 'expo-file-system';

import { DEFAULT_HTTP_TTS_BODY, type PersistedHttpTtsMethod } from '@/services/preferences';

/**
 * HTTP TTS 引擎。
 *
 * 把正文套进用户填写的 URL / 请求体模板，请求接口拿到音频字节，
 * 写入缓存目录后交给音频播放器逐段播放。
 *
 * 模板占位符：
 * - {text}    URL 编码后的正文，适合 query 与表单
 * - {rawText} 正文原文
 * - {jsonText} JSON 字符串转义后的正文（不含外层引号）
 * - {speed}   语速倍数，两位小数
 */

export type HttpTtsMethod = PersistedHttpTtsMethod;

export interface HttpTtsRequestConfig {
  url: string;
  method: HttpTtsMethod;
  headers: string;
  body: string;
}

const AUDIO_CACHE_DIRECTORY = 'readflow-tts';
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;
const URL_LENGTH_LIMIT = 8000;

export const HTTP_TTS_PLACEHOLDER_HINT =
  '可用占位符：{text} URL 编码正文、{rawText} 正文原文、{jsonText} JSON 转义正文、{speed} 语速倍数。';

export function renderHttpTtsTemplate(template: string, text: string, speed: number): string {
  const jsonText = JSON.stringify(text).slice(1, -1);

  return template.replace(/\{(text|rawText|jsonText|speed)\}/g, (match, key: string) => {
    switch (key) {
      case 'text':
        return encodeURIComponent(text);
      case 'rawText':
        return text;
      case 'jsonText':
        return jsonText;
      case 'speed':
        return speed.toFixed(2);
      default:
        return match;
    }
  });
}

function parseHeaders(raw: string): Record<string, string> {
  const trimmed = raw.trim();

  if (!trimmed) {
    return {};
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('请求头需要是 JSON 对象，例如 {"Authorization":"Bearer ..."}');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('请求头需要是 JSON 对象，例如 {"Authorization":"Bearer ..."}');
  }

  const headers: Record<string, string> = {};

  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === 'string' || typeof value === 'number') {
      headers[key] = String(value);
    }
  }

  return headers;
}

function resolveAudioExtension(contentType: string): string {
  if (contentType.includes('wav')) {
    return 'wav';
  }

  if (contentType.includes('ogg') || contentType.includes('opus')) {
    return 'ogg';
  }

  if (contentType.includes('mp4') || contentType.includes('aac') || contentType.includes('m4a')) {
    return 'm4a';
  }

  return 'mp3';
}

/** 写入 TTS 音频缓存文件，返回本地地址；HTTP 与 Edge 引擎共用同一缓存目录 */
export async function storeTtsAudioBytes(bytes: Uint8Array, extension: string): Promise<string> {
  const directory = new Directory(Paths.cache, AUDIO_CACHE_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });

  const file = new File(
    directory,
    `tts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`,
  );

  file.create({ overwrite: true });
  await file.write(bytes);

  return file.uri;
}

async function storeAudioFile(bytes: Uint8Array, contentType: string): Promise<string> {
  return storeTtsAudioBytes(bytes, resolveAudioExtension(contentType));
}

/** 开始新的朗读会话前清掉上一轮音频缓存，避免缓存目录无限增长 */
export function cleanupHttpTtsCache(): void {
  try {
    const directory = new Directory(Paths.cache, AUDIO_CACHE_DIRECTORY);

    if (!directory.exists) {
      return;
    }

    for (const entry of directory.list()) {
      try {
        entry.delete();
      } catch {
        // 单个文件删不掉不影响朗读
      }
    }
  } catch {
    // 缓存目录异常时忽略，下次写入会自动重建
  }
}

export async function requestHttpTtsAudio(
  config: HttpTtsRequestConfig,
  text: string,
  speed: number,
): Promise<string> {
  const url = renderHttpTtsTemplate(config.url, text, speed).trim();

  if (!url) {
    throw new Error('请先在朗读面板填写 HTTP TTS 接口地址。');
  }

  if (url.length > URL_LENGTH_LIMIT) {
    throw new Error('接口地址过长，请改用 POST 请求体传递正文。');
  }

  const headers = parseHeaders(config.headers);
  let body: string | undefined;

  if (config.method === 'POST') {
    body = renderHttpTtsTemplate(config.body.trim() || DEFAULT_HTTP_TTS_BODY, text, speed);

    if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;

  try {
    response = await fetch(url, {
      method: config.method,
      headers,
      body,
      signal: controller.signal,
    });
  } catch {
    if (controller.signal.aborted) {
      throw new Error('HTTP TTS 接口请求超时，请检查接口地址与网络。');
    }

    throw new Error('HTTP TTS 接口请求失败，请检查接口地址与网络。');
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new Error(`HTTP TTS 接口返回 ${response.status}。`);
  }

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  const looksLikeAudio =
    contentType.length === 0 || /audio|octet-stream|mpeg|mp3|wav|ogg|aac|mp4/.test(contentType);

  if (!looksLikeAudio) {
    const preview = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 80);

    throw new Error(`HTTP TTS 接口没有返回音频${preview ? `：${preview}` : '。'}`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());

  if (bytes.byteLength === 0) {
    throw new Error('HTTP TTS 接口返回了空音频。');
  }

  if (bytes.byteLength > MAX_AUDIO_BYTES) {
    throw new Error('单段音频超过 8MB，请缩短正文或降低音频码率。');
  }

  return storeAudioFile(bytes, contentType);
}
