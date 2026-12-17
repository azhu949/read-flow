/**
 * 微软 Edge 在线语音的中文音色列表。
 *
 * Edge 朗读服务提供的中文神经音色很多，这里只保留常用的 5 个，
 * 与参考实现一致：默认晓晓，失败时可直接换音色重读当前段。
 */

export interface EdgeVoice {
  id: string;
  name: string;
}

export const EDGE_VOICES: readonly EdgeVoice[] = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓（普通话女声）' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊（普通话女声）' },
  { id: 'zh-CN-YunxiNeural', name: '云希（普通话男声）' },
  { id: 'zh-CN-YunjianNeural', name: '云健（普通话男声）' },
  { id: 'zh-CN-YunyangNeural', name: '云扬（普通话男声）' },
];

export const DEFAULT_EDGE_VOICE_ID = EDGE_VOICES[0].id;

const EDGE_VOICE_IDS = new Set(EDGE_VOICES.map((voice) => voice.id));

export function isValidEdgeVoiceId(value: unknown): value is string {
  return typeof value === 'string' && EDGE_VOICE_IDS.has(value);
}

/** 读取持久化音色；不认识的值回到默认晓晓 */
export function normalizeEdgeVoiceId(value: unknown): string {
  return isValidEdgeVoiceId(value) ? value : DEFAULT_EDGE_VOICE_ID;
}
