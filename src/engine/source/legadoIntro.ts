/** openBook 的站内数字 ID 会被部分规则直接插入 JS 数字表达式。 */
export function isNumericBookId(id: string): boolean {
  return /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id));
}

/** 七猫的详情规则在 JS 数字位置嵌入 {{$.id}}，列表与简介点击必须生成相同的请求。 */
export function bindBookUrlId(rule: string, item: unknown): string {
  if (!/^\s*(?:@js:|<js>)/i.test(rule) || !/\{\{\s*\$\.id\s*\}\}/.test(rule)) return rule;
  if (!item || typeof item !== 'object' || !('id' in item)) return '';
  if (typeof item.id !== 'string' && typeof item.id !== 'number') return '';
  const id = String(item.id);
  return isNumericBookId(id) ? rule.replace(/\{\{\s*\$\.id\s*\}\}/g, id) : '';
}

/**
 * 简介是站点返回的内容。只读取完整的单次调用和字面量参数，
 * 不执行事件属性，也不把书名拼入任何规则或脚本。
 */
export function parseIntroBookAction(handler: string): { id: string; name: string } | null {
  if (handler.length > 1024) return null;
  const match =
    /^\s*java\.openBook\s*\(\s*(['"]?)(\d+)\1\s*,\s*(?:'((?:[^'\\\r\n]|\\['"\\])*)'|"((?:[^"\\\r\n]|\\['"\\])*)")\s*\)\s*;?\s*$/.exec(
      handler,
    );
  const id = match?.[2] ?? '';
  const name = (match?.[3] ?? match?.[4] ?? '').replace(/\\(['"\\])/g, '$1').trim();
  if (!isNumericBookId(id) || !name || name.length > 256) return null;
  return { id, name };
}
