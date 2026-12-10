/**
 * 根据书籍 ID 生成稳定的封面占位配色索引。
 * 同一本书在重新排序后颜色保持不变。
 */
export function coverToneIndex(seed: string, total: number): number {
  if (total <= 0) {
    return 0;
  }

  let hash = 0;

  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) | 0;
  }

  return Math.abs(hash) % total;
}
