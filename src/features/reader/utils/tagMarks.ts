/**
 * 正文内联标签区间。
 *
 * 在线书源的正文在解析阶段由 HTML 转成纯文本。为了按「高亮标签规则」
 * 给 `<i>`、`<em>`、`<span class="x">` 这类内容着色，转换前把标签换成
 * 不可见定界符随正文一起缓存，渲染前再剥离成「段内字符区间」。
 *
 * 标记只存在于缓存字符串里，不会进入渲染文本，也不改变划线坐标。
 */

/** 标记定界符：Unicode 私用区，正常正文不会出现 */
export const TAG_MARK_START = '\uE000';
export const TAG_MARK_END = '\uE001';
export const TAG_MARK_SEP = '\uE002';

/**
 * 参与着色的内联标签白名单。
 * 块级标签（p/div/br…）没有字符区间，不在这里处理。
 */
const HIGHLIGHTABLE_TAGS = new Set([
  'i',
  'em',
  'b',
  'strong',
  'u',
  's',
  'del',
  'ins',
  'mark',
  'font',
  'span',
]);

const TAG_BLOCK = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
const CLASS_ATTR = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

export interface TagMark {
  /** 段内起始偏移，左闭 */
  start: number;
  /** 段内结束偏移，右开 */
  end: number;
  /** `i` 或 `span.class` 形式的标签标识 */
  tag: string;
}

export interface ParsedTagText {
  /** 剥离标记后的纯文本 */
  text: string;
  /** 按出现顺序排列的字符区间，允许重叠（嵌套标签） */
  marks: TagMark[];
}

/** 把 HTML 里的内联标签替换成不可见标记；其它标签原样保留给 htmlToText 处理 */
export function markInlineTags(html: string): string {
  if (!html.includes('<')) {
    return html;
  }

  return html.replace(TAG_BLOCK, (match: string, closing: string, name: string, attrs: string) => {
    const tag = name.toLowerCase();

    if (!HIGHLIGHTABLE_TAGS.has(tag)) {
      return match;
    }

    if (closing) {
      return TAG_MARK_END;
    }

    const classMatch = CLASS_ATTR.exec(attrs);
    const classNames = (classMatch?.[1] ?? classMatch?.[2] ?? classMatch?.[3] ?? '').trim();
    const label = classNames.length > 0 ? `${tag}.${classNames.split(/\s+/)[0]}` : tag;

    return `${TAG_MARK_START}${label}${TAG_MARK_SEP}`;
  });
}

/**
 * 解析标记：返回剥离后的文本与字符区间。
 * 嵌套标签用栈配对，未闭合的标签在文本末尾自然丢弃。
 */
export function splitTagMarks(input: string): ParsedTagText {
  if (!input.includes(TAG_MARK_START) && !input.includes(TAG_MARK_END)) {
    return { text: input, marks: [] };
  }

  const marks: TagMark[] = [];
  const stack: { tag: string; start: number }[] = [];
  let text = '';
  let index = 0;

  while (index < input.length) {
    const char = input[index];

    if (char === TAG_MARK_START) {
      const separator = input.indexOf(TAG_MARK_SEP, index + 1);

      if (separator < 0) {
        // 标记损坏时按普通字符继续，避免丢掉后面的正文
        text += char;
        index += 1;
        continue;
      }

      stack.push({ tag: input.slice(index + 1, separator), start: text.length });
      index = separator + 1;
      continue;
    }

    if (char === TAG_MARK_END) {
      const opened = stack.pop();

      if (opened && text.length > opened.start) {
        marks.push({ start: opened.start, end: text.length, tag: opened.tag });
      }

      index += 1;
      continue;
    }

    text += char;
    index += 1;
  }

  marks.sort((left, right) => left.start - right.start || right.end - left.end);

  return { text, marks };
}

// 标签标识有长度上限；限定跨度可避免损坏的起始标记把后面大段正文一起吃掉
const TAG_MARK_PATTERN = /\uE000[^\uE002]{0,120}\uE002|\uE001/g;

/** 只剥离标记，保留其余文本（全书搜索等只需要纯文本的场景） */
export function stripTagMarks(input: string): string {
  return input.includes(TAG_MARK_START) || input.includes(TAG_MARK_END)
    ? input.replace(TAG_MARK_PATTERN, '')
    : input;
}

/**
 * 规则标签与正文标签是否匹配。
 * 规则写 `span` 时匹配所有 span；写 `span.em` 时只匹配带 em 类的 span。
 */
export function matchTagRule(tag: string, ruleTag: string): boolean {
  const target = ruleTag.trim().toLowerCase();

  if (target.length === 0) {
    return false;
  }

  const current = tag.toLowerCase();

  if (current === target) {
    return true;
  }

  const dot = current.indexOf('.');

  return dot > 0 && current.slice(0, dot) === target;
}

/** 把 #RGB / #RRGGBB 转成带透明度的 rgba，其它写法原样返回 */
export function toMarkColor(color: string, alpha = 0.26): string {
  const value = color.trim();
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);

  if (!match) {
    return value;
  }

  let hex = match[1] ?? '';

  if (hex.length === 3) {
    hex = hex
      .split('')
      .map((char) => `${char}${char}`)
      .join('');
  }

  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);

  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

/** 颜色输入是否合法：#RGB / #RRGGBB / rgb() / rgba() */
export function isValidMarkColor(color: string): boolean {
  const value = color.trim();

  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) || /^rgba?\([\d\s,.%]+\)$/i.test(value);
}
