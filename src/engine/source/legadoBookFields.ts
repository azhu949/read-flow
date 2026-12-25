/**
 * 详情与搜索字段的文本格式化，对齐 Legado 的 BookHelp / StringUtils。
 */

/** BookHelp.formatBookName：去掉书名里的「作者：xxx」与「xxx 著」后缀 */
export function formatBookName(value: string | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }

  return String(value)
    .replace(/\s+作\s*者.*|\s+\S+\s+著/g, '')
    .trim();
}

/** BookHelp.formatBookAuthor：去掉作者开头的「作者：」与结尾的「著」 */
export function formatBookAuthor(value: string | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }

  return String(value)
    .replace(/^\s*作\s*者[:：\s]+|\s+著/g, '')
    .trim();
}

/** StringUtils.isNumeric：仅由符号与 ASCII 数字组成的整数文本 */
function isNumeric(value: string): boolean {
  return /^-?[0-9]+$/.test(value);
}

/** 与 JS 参考 oneDecimal 一致：四舍五入保留一位小数，整数不带小数位 */
function oneDecimal(value: number): string {
  const rounded = Math.round(value * 10) / 10;

  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * StringUtils.wordCountFormat：
 * 纯数字且大于 0 时补「字」或按万折算为一位小数「万字」，非数字原样返回。
 */
export function wordCountFormat(value: string | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }

  const text = String(value);

  if (!isNumeric(text)) {
    return text;
  }

  const words = parseInt(text, 10);

  if (words <= 0) {
    return '';
  }

  if (words > 10000) {
    return `${oneDecimal(words / 10000)}万字`;
  }

  return `${words}字`;
}

/** 详情与列表的 kind 由 getStringList 多个值用逗号拼接，空值返回 null */
export function joinBookKind(values: string[]): string | null {
  const joined = values
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .join(',');

  return joined || null;
}

/** 把详情解析的 kind（逗号或换行拼接）拆成去空白、去重后的标签列表（供宿主展示与书源回调） */
export function splitBookKind(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }

  const seen = new Set<string>();
  const labels: string[] = [];

  for (const part of String(value).split(/[,\n]/)) {
    const label = part.trim();

    if (!label || seen.has(label)) {
      continue;
    }

    seen.add(label);
    labels.push(label);
  }

  return labels;
}
