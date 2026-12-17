/**
 * 中文排版优化：中文语境下的标点规范化。
 *
 * 只处理标点形态，不改写文字内容；书源段评/本章说占位符与标签高亮标记
 * 原样保留，避免破坏段评插入、高亮区间和朗读定位。
 */

const PROTECTED_SEGMENT =
  /(\{\{(?:DP|MS)\|[^}]*\}\}|\uE000[^\uE002]{0,120}\uE002|\uE001)/g;

const HALF_TO_FULL: Record<string, string> = {
  ',': '，',
  ';': '；',
  ':': '：',
  '!': '！',
  '?': '？',
};

function normalizePlainSegment(segment: string): string {
  if (!segment) {
    return segment;
  }

  let text = segment;

  // 省略号：单个省略号、三个及以上句点、三个中文句号或连续省略号统一为两个省略号字符
  text = text.replace(/(?:…+|\.{3,}|。{3,})+/g, '……');

  // 破折号：连续连字符或多个破折号统一为中文双破折号
  text = text.replace(/-{2,}/g, '——');
  text = text.replace(/—+/g, '——');

  // 中文后的半角逗号、分号、冒号、叹号、问号转为全角
  text = text.replace(
    /([\u4e00-\u9fff])[ \t]*([,;:!?])[ \t]*/g,
    (_match, char: string, punct: string) => `${char}${HALF_TO_FULL[punct] ?? punct}`,
  );

  // 中文后的半角句点转全角句号；小数点和英文缩写不受影响
  text = text.replace(/([\u4e00-\u9fff])[ \t]*\.(?=[ \t]*[\u4e00-\u9fff]|$)/gm, '$1。');

  // 包含中文的半角括号转为全角括号
  text = text.replace(
    /\(([^()\n]*[\u4e00-\u9fff][^()\n]*)\)/g,
    (_match, inner: string) => `（${inner.trim()}）`,
  );

  return text;
}

/** 规范化中文标点；段评占位符与标签标记原样保留 */
export function normalizeChinesePunctuation(input: string): string {
  if (!input) {
    return input;
  }

  return input
    .split(PROTECTED_SEGMENT)
    .map((part, index) => (index % 2 === 0 ? normalizePlainSegment(part) : part))
    .join('');
}
