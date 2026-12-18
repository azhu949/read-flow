/**
 * 替换规则执行期间保护不属于正文文字的特殊标记。
 *
 * 正文里的段评、本章说、图片占位符与 [newpage] 分页标记会被全局替换规则
 * 或书源级 replaceRegex 当作普通文本改写，例如 `\d+` 会改坏占位符内容。
 * 这里在规则执行前换成正文不会出现的私用区字符，执行完再原样还原。
 */

const SPECIAL_CONTENT = /\{\{(?:IMG|DP|MS)\|[^}]*\}\}|\[newpage\]/g;

/** 私用区起点：避开高亮标签标记使用的 U+E000 ~ U+E002 */
const TOKEN_BASE = 0xe100;
const TOKEN_LIMIT = 0xf900;

export interface ProtectedContent {
  text: string;
  restore(value: string): string;
}

export function protectSpecialContent(input: string): ProtectedContent {
  const originals: string[] = [];
  const text = input.replace(SPECIAL_CONTENT, (match) => {
    originals.push(match);
    const code = TOKEN_BASE + originals.length - 1;

    return code < TOKEN_LIMIT ? String.fromCharCode(code) : match;
  });

  if (originals.length === 0) {
    return { text: input, restore: (value) => value };
  }

  return {
    text,
    restore(value: string): string {
      let restored = value;

      originals.forEach((original, index) => {
        const code = TOKEN_BASE + index;

        if (code < TOKEN_LIMIT) {
          restored = restored.split(String.fromCharCode(code)).join(original);
        }
      });

      return restored;
    },
  };
}
