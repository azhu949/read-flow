/**
 * 本地 ID 生成器。
 * 优先使用 crypto.randomUUID（Hermes 在支持时可用），否则退化为时间戳 + 随机串。
 */

export function createId(prefix?: string): string {
  const globalCrypto = globalThis.crypto;

  if (typeof globalCrypto?.randomUUID === 'function') {
    const uuid = globalCrypto.randomUUID();
    return prefix ? `${prefix}_${uuid}` : uuid;
  }

  const time = Date.now().toString(36);
  const random = Math.random().toString(36).slice(2, 10);
  return prefix ? `${prefix}_${time}${random}` : `${time}${random}`;
}
