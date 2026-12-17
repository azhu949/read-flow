import { storeTtsAudioBytes } from './httpTts';
import { DEFAULT_EDGE_VOICE_ID } from './edgeVoices';

/**
 * 微软 Edge 在线语音合成。
 *
 * 协议参考 legado-ios 的 EdgeSpeechSynthesizer：
 * - 建立 WebSocket 连接微软 Edge 朗读服务，请求头带 Origin / UA / Cookie；
 * - 文本按 3200 字节切段，每条消息用 SSML 的 <prosody rate> 控制语速；
 * - 接收带 2 字节头长的二进制音频帧，Path 为 audio 时取出 mp3 数据；
 * - 收到 Path 为 turn.end 的文本消息即结束，拼接音频写入缓存供播放器播放。
 *
 * Sec-MS-GEC 票据由本地的 SHA-256 与 CS64 校验和计算，不依赖原生模块。
 */

const EDGE_ENDPOINT = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
const EDGE_CLIENT_VERSION = '143.0.3650.75';
const EDGE_CLIENT_ID = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold';
const EDGE_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
const EDGE_OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';

const EDGE_REQUEST_TIMEOUT_MS = 20_000;
/** 单段 SSML 文本上限，留出消息头与 SSML 自身的空间 */
const EDGE_PART_LIMIT = 3_200;
const EDGE_TICKET_BUCKET_SECONDS = 300;
const EDGE_TICKET_EPOCH_OFFSET = 11_644_473_600;

/** 语速倍数（0.5~2.0）转 Edge 的百分比，限制在 -50% ~ +150% */
export function edgeRatePercent(rate: number): number {
  if (!Number.isFinite(rate)) {
    return 0;
  }

  return Math.min(Math.max(Math.round((rate - 1) * 100), -50), 150);
}

/* ------------------------------------------------------------------ */
/* Sec-MS-GEC v2：版权声明 + v1 输入的 SHA-256 与 CS64 校验和            */
/* 算法与 legado-ios 的 MsEdgeTTS-SecMsGec.js 保持一致                  */
/* ------------------------------------------------------------------ */

const EDGE_COPYRIGHT = 'Copyright (C) Microsoft Corporation. All rights reserved.';

const SWAP_FIRST_WORD = {
  swappedWord: 0xef0569fb,
  swappedSum: 0x76f50f34,
  swappedProduct: 0xc3efea97,
};
const SWAP_SECOND_WORD = {
  swappedWord: 0xc31713db,
  swappedSum: 0x1881ce3c,
  swappedProduct: 0x35bd1ec9,
};
const MIX_FIRST_WORD = [0xcf98b111, 0x87085b9f, 0x12ceb96d, 0x257e1d83];
const MIX_SECOND_WORD = [0xa27416f5, 0xd38396ff, 0x7c932b89, 0xbfa49f69];

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function utf8Encode(text: string): Uint8Array {
  const bytes: number[] = [];

  for (let index = 0; index < text.length; index += 1) {
    let code = text.charCodeAt(index);

    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);

      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        index += 1;
      }
    }

    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }

  return new Uint8Array(bytes);
}

function sha256(message: Uint8Array): Uint8Array {
  const bitLength = message.length * 8;
  const paddedLength = (((message.length + 9 + 63) >> 6) << 6) | 0;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);

  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const words = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4, false);
    }

    for (let index = 16; index < 64; index += 1) {
      const w15 = words[index - 15];
      const s0 = rotateRight(w15, 7) ^ rotateRight(w15, 18) ^ (w15 >>> 3);
      const w2 = words[index - 2];
      const s1 = rotateRight(w2, 17) ^ rotateRight(w2, 19) ^ (w2 >>> 10);
      words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
    }

    let a = hash[0];
    let b = hash[1];
    let c = hash[2];
    let d = hash[3];
    let e = hash[4];
    let f = hash[5];
    let g = hash[6];
    let h = hash[7];

    for (let index = 0; index < 64; index += 1) {
      const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + sum1 + choice + SHA256_K[index] + words[index]) >>> 0;
      const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sum0 + majority) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }

  const output = new Uint8Array(32);
  const outputView = new DataView(output.buffer);

  for (let index = 0; index < 8; index += 1) {
    outputView.setUint32(index * 4, hash[index], false);
  }

  return output;
}

function swapHalves(value: number): number {
  return ((value << 16) | (value >>> 16)) >>> 0;
}

function swapTerm(
  word: number,
  key: number,
  multipliers: { swappedWord: number; swappedSum: number; swappedProduct: number },
): number {
  const sum = Math.imul(word, key) + Math.imul(swapHalves(word), multipliers.swappedWord);
  const product = Math.imul(swapHalves(sum), multipliers.swappedSum) >>> 0;
  return (Math.imul(swapHalves(product), multipliers.swappedProduct) + product) >>> 0;
}

function swapAndMultiply(value: number, multipliers: readonly number[]): number {
  let next = value;

  for (const multiplier of multipliers) {
    next = Math.imul(swapHalves(next), multiplier) >>> 0;
  }

  return next;
}

function toUpperHex(bytes: Uint8Array): string {
  let text = '';

  for (const byte of bytes) {
    text += byte.toString(16).padStart(2, '0');
  }

  return text.toUpperCase();
}

function cs64(message: Uint8Array, digest: Uint8Array): Uint8Array {
  const digestView = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const firstKey = (digestView.getUint32(0, true) | 1) >>> 0;
  const secondKey = (digestView.getUint32(4, true) | 1) >>> 0;

  const padded = new Uint8Array(Math.ceil(message.length / 8) * 8);
  padded.set(message);
  const words = new DataView(padded.buffer);

  let swapSum = 0;
  let lastSwap = 0;
  let mix = 0;
  let mixSum = 0;

  for (let offset = 0; offset < padded.length; offset += 8) {
    const firstWord = words.getUint32(offset, true);
    const secondWord = words.getUint32(offset + 4, true);
    const firstSwap = swapTerm(firstWord, firstKey, SWAP_FIRST_WORD);
    lastSwap = swapTerm(secondWord, secondKey, SWAP_SECOND_WORD);
    swapSum = (swapSum + firstSwap + lastSwap) >>> 0;
    mix = swapAndMultiply(Math.imul(mix + firstWord, firstKey), MIX_FIRST_WORD);
    mixSum = (mixSum + mix) >>> 0;
    mix = swapAndMultiply(Math.imul(mix + secondWord, secondKey), MIX_SECOND_WORD);
    mixSum = (mixSum + mix) >>> 0;
  }

  const checksum = new Uint8Array(8);
  const checksumView = new DataView(checksum.buffer);
  checksumView.setUint32(0, lastSwap ^ mix, true);
  checksumView.setUint32(4, swapSum ^ mixSum, true);
  return checksum;
}

function hashSecMsGecV2(ticksAndToken: string): string {
  const message = utf8Encode(EDGE_COPYRIGHT + ticksAndToken);
  const digest = sha256(message);
  return `${toUpperHex(cs64(message, digest))}-${toUpperHex(digest)}`;
}

let cachedTicket: { bucket: number; value: string } | null = null;

function connectionTicket(): string {
  const unix = Math.floor(Date.now() / 1000);
  const bucket =
    Math.floor((unix + EDGE_TICKET_EPOCH_OFFSET) / EDGE_TICKET_BUCKET_SECONDS) *
    EDGE_TICKET_BUCKET_SECONDS;

  if (cachedTicket && cachedTicket.bucket === bucket) {
    return cachedTicket.value;
  }

  // bucket * 1e7 超过 Number 精确范围，用 BigInt 拼字符串
  const ticksAndToken = `${(BigInt(bucket) * 10000000n).toString()}${EDGE_CLIENT_ID}`;
  const value = hashSecMsGecV2(ticksAndToken);
  cachedTicket = { bucket, value };
  return value;
}

/* ------------------------------------------------------------------ */
/* 文本切段与 SSML 拼装                                                 */
/* ------------------------------------------------------------------ */

function utf8LengthAt(text: string, index: number): { length: number; bytes: number } {
  const code = text.codePointAt(index) ?? 0;
  const length = code > 0xffff ? 2 : 1;
  const bytes = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  return { length, bytes };
}

function splitEdgeParts(text: string): string[] {
  const trimmed = text.trim();

  if (!trimmed) {
    return [];
  }

  const parts: string[] = [];
  let start = 0;

  while (start < trimmed.length) {
    let end = start;
    let bytes = 0;

    while (end < trimmed.length) {
      const { length, bytes: charBytes } = utf8LengthAt(trimmed, end);

      if (bytes + charBytes > EDGE_PART_LIMIT) {
        break;
      }

      bytes += charBytes;
      end += length;
    }

    if (end === start) {
      const { length } = utf8LengthAt(trimmed, start);
      end = start + length;
    }

    if (end < trimmed.length) {
      let cut = -1;

      for (let index = end - 1; index >= start; index -= 1) {
        if ('。！？；!?\n'.includes(trimmed[index])) {
          cut = index + 1;
          break;
        }
      }

      if (cut > start) {
        end = cut;
      } else {
        const slice = trimmed.slice(start, end);
        const amp = slice.lastIndexOf('&');

        if (amp >= 0 && !slice.slice(amp).includes(';')) {
          const adjusted = start + amp;

          if (adjusted > start) {
            end = adjusted;
          }
        }
      }
    }

    parts.push(trimmed.slice(start, end));
    start = end;
  }

  return parts;
}

function escapeEdgeText(text: string): string {
  let filtered = '';

  for (const char of text) {
    const code = char.charCodeAt(0);

    if (code >= 0x20 || code === 9 || code === 10 || code === 13) {
      filtered += char;
    }
  }

  return filtered.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function edgeTimestamp(date = new Date()): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const pad = (value: number) => String(value).padStart(2, '0');

  return `${days[date.getUTCDay()]} ${months[date.getUTCMonth()]} ${pad(date.getUTCDate())} ${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} GMT+0000 (Coordinated Universal Time)`;
}

/* ------------------------------------------------------------------ */
/* WebSocket 合成                                                      */
/* ------------------------------------------------------------------ */

function randomHex(byteCount: number): string {
  let out = '';

  for (let index = 0; index < byteCount; index += 1) {
    out += Math.floor(Math.random() * 256)
      .toString(16)
      .padStart(2, '0');
  }

  return out;
}

function asciiDecode(bytes: Uint8Array): string {
  let out = '';

  for (let index = 0; index < bytes.length; index += 1) {
    out += String.fromCharCode(bytes[index]);
  }

  return out;
}

function pathInHeader(header: string): string | null {
  const lines = header.split(/\r?\n/);

  for (const line of lines) {
    const colon = line.indexOf(':');

    if (colon > 0 && line.slice(0, colon).trim().toLowerCase() === 'path') {
      return line
        .slice(colon + 1)
        .trim()
        .toLowerCase();
    }
  }

  return null;
}

async function toArrayBuffer(data: unknown): Promise<ArrayBuffer | null> {
  if (data instanceof ArrayBuffer) {
    return data;
  }

  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
  }

  if (typeof data === 'object' && data !== null) {
    const candidate = data as { arrayBuffer?: () => Promise<ArrayBuffer> };

    if (typeof candidate.arrayBuffer === 'function') {
      return candidate.arrayBuffer();
    }
  }

  return null;
}

function concatBytes(chunks: Uint8Array[], total: number): Uint8Array {
  const output = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }

  return output;
}

type WebSocketConstructor = new (
  url: string,
  protocols?: string | string[],
  options?: { headers?: Record<string, string> },
) => WebSocket;

function synthesizeEdgePart(
  escapedText: string,
  voiceId: string,
  percent: number,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const ticket = connectionTicket();
    const connectionId = randomHex(16);
    const url =
      `${EDGE_ENDPOINT}?TrustedClientToken=${EDGE_CLIENT_ID}` +
      `&ConnectionId=${connectionId}` +
      `&Sec-MS-GEC=${ticket}` +
      `&Sec-MS-GEC-Version=2-${EDGE_CLIENT_VERSION}`;
    const headers: Record<string, string> = {
      Origin: EDGE_ORIGIN,
      'Cache-Control': 'no-cache',
      Pragma: 'no-cache',
      'Accept-Language': 'en-US,en;q=0.9',
      Cookie: 'muid=' + randomHex(16).toUpperCase() + ';',
      'User-Agent': EDGE_USER_AGENT,
    };

    let socket: WebSocket;

    try {
      const Socket = WebSocket as unknown as WebSocketConstructor;
      socket = new Socket(url, [], { headers });
    } catch {
      reject(new Error('无法建立微软 Edge 语音连接。'));
      return;
    }

    socket.binaryType = 'arraybuffer';

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let settled = false;
    let queue = Promise.resolve();

    const cleanup = () => {
      clearTimeout(timer);

      try {
        socket.close();
      } catch {
        // 连接可能已关闭
      }
    };

    const fail = (message: string) => {
      if (settled) {
        return;
      }

      settled = true;
      cleanup();
      reject(new Error(message));
    };

    const succeed = () => {
      if (settled) {
        return;
      }

      settled = true;
      cleanup();

      if (totalBytes === 0) {
        reject(new Error('微软 Edge 未返回音频，请稍后重试。'));
        return;
      }

      resolve(concatBytes(chunks, totalBytes));
    };

    const timer = setTimeout(() => {
      fail('微软 Edge 语音连接超时，请检查网络后重试。');
    }, EDGE_REQUEST_TIMEOUT_MS);

    const handleMessage = async (data: unknown) => {
      if (typeof data === 'string') {
        const header = data.split('\r\n\r\n')[0] ?? '';

        if (pathInHeader(header) === 'turn.end') {
          succeed();
        }

        return;
      }

      const buffer = await toArrayBuffer(data);

      if (!buffer || buffer.byteLength < 2) {
        return;
      }

      const bytes = new Uint8Array(buffer);
      const headerLength = bytes[0] * 256 + bytes[1];
      const end = 2 + headerLength;

      if (end > bytes.length) {
        return;
      }

      const header = asciiDecode(bytes.subarray(2, end));

      if (pathInHeader(header) !== 'audio') {
        return;
      }

      const payload = bytes.subarray(end);

      if (payload.length > 0) {
        chunks.push(payload.slice());
        totalBytes += payload.length;
      }
    };

    socket.onopen = () => {
      try {
        const timestamp = edgeTimestamp();
        const configuration =
          `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},` +
          `"outputFormat":"${EDGE_OUTPUT_FORMAT}"}}}}`;
        socket.send(
          `X-Timestamp:${timestamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${configuration}\r\n`,
        );

        const speed = percent >= 0 ? `+${percent}%` : `${percent}%`;
        const ssml =
          `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>` +
          `<voice name='${voiceId}'><prosody pitch='+0Hz' rate='${speed}' volume='+0%'>${escapedText}</prosody></voice></speak>`;
        socket.send(
          `X-RequestId:${randomHex(16)}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${timestamp}Z\r\nPath:ssml\r\n\r\n${ssml}`,
        );
      } catch {
        fail('微软 Edge 语音请求发送失败。');
      }
    };

    socket.onmessage = (event: { data: unknown }) => {
      // 逐条串行处理，避免二进制消息的异步转换打乱音频分片顺序
      queue = queue.then(() => handleMessage(event.data)).catch(() => undefined);
    };

    socket.onerror = () => {
      fail('无法建立微软 Edge 语音连接，请检查网络后重试。');
    };

    socket.onclose = () => {
      if (settled) {
        return;
      }

      queue
        .then(() => {
          if (!settled) {
            if (totalBytes > 0) {
              succeed();
            } else {
              fail('微软 Edge 语音连接已断开，请稍后重试。');
            }
          }
        })
        .catch(() => undefined);
    };
  });
}

/** 合成整段音频，返回 mp3 字节；网络失败或空音频时重试一次 */
export async function synthesizeEdgeAudio(
  text: string,
  voiceId: string,
  rate: number,
): Promise<Uint8Array> {
  const trimmed = text.trim();

  if (!trimmed) {
    throw new Error('朗读文本为空。');
  }

  const percent = edgeRatePercent(rate);
  const parts = splitEdgeParts(trimmed);
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  for (const part of parts) {
    const escaped = escapeEdgeText(part);

    if (!escaped) {
      continue;
    }

    let audio: Uint8Array;

    try {
      audio = await synthesizeEdgePart(escaped, voiceId, percent);
    } catch (error) {
      if (error instanceof Error && error.message.includes('无法建立')) {
        throw error;
      }

      // 连接断开、超时或空音频时重试一次
      audio = await synthesizeEdgePart(escaped, voiceId, percent);
    }

    if (audio.length === 0) {
      throw new Error('微软 Edge 语音未返回音频。');
    }

    chunks.push(audio);
    totalBytes += audio.length;
  }

  if (totalBytes === 0) {
    throw new Error('微软 Edge 语音未返回音频。');
  }

  return concatBytes(chunks, totalBytes);
}

/** 合成并写入缓存文件，返回本地音频地址；音色为空时使用默认晓晓 */
export async function requestEdgeTtsAudio(
  voiceId: string,
  text: string,
  rate: number,
): Promise<string> {
  const bytes = await synthesizeEdgeAudio(text, voiceId || DEFAULT_EDGE_VOICE_ID, rate);
  return storeTtsAudioBytes(bytes, 'mp3');
}
