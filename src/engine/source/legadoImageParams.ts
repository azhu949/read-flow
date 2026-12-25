/**
 * 正文图片参数解析（Legado 图片 src 后的 `,{...}` / 七猫 `,【...】`）。
 *
 * 对齐参考实现 parseImgSrc / normalizeImageOptionText / normalizeActionCode：
 * - 只在 `,` 后面紧跟 `{` 或 `【` 时切分地址与参数；
 * - 七猫方括号写法先转成花括号对象文本；
 * - 引号外全角标点归一（，→, ：→: ＂/＇→引号），引号内中文保持原样；
 * - 参数走现有宽松 JSON（支持单引号、裸键、尾逗号）；
 * - click / js 的 action 代码只归一字符串外的全角括号与分隔符；
 * - 参数解析失败时保留地址，click/js/style/width/option 全为 null。
 */

import { parseLooseJson } from '../legado-js/urlOptions';

/** 图片地址与参数的切分点：`,` 后可跟可选空白与 `{` 或 `【` */
const IMAGE_PARAM_SEPARATOR = /\s*,\s*(?=\s*(?:\{|【))/;

export interface LegadoImageParams {
  /** 去掉参数后的图片地址（原样，不做绝对化） */
  url: string;
  /** click 参数：source 级脚本代码，已做 action code 归一 */
  click: string | null;
  /** js 参数：规则级脚本代码，已做 action code 归一 */
  js: string | null;
  /** style 参数原文（如 FULL / text / left），未做大小写转换 */
  style: string | null;
  /** width 参数原文（如 60% / 300px） */
  width: string | null;
  /** 切分点之后的原始参数文本（七猫写法保留方括号，外层空白已去掉） */
  rawOption: string;
  /** 宽松 JSON 解析后的对象；解析失败或不是普通对象时为 null */
  option: Record<string, unknown> | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 只切分图片地址与参数文本，不解析 JSON。
 * 提取正文图片时用它保留原始参数，即使参数 JSON 非法也不会破坏地址。
 * 没有参数分隔符时 rawOption 为 null。
 */
export function splitLegadoImageSrc(src: string): { url: string; rawOption: string | null } {
  const text = String(src ?? '');
  const match = IMAGE_PARAM_SEPARATOR.exec(text);

  if (!match) {
    return { url: text.trim(), rawOption: null };
  }

  const url = text.slice(0, match.index).trim();
  const rawOption = text.slice(match.index + match[0].length).trim();

  return { url, rawOption: rawOption.length > 0 ? rawOption : null };
}

/**
 * 直接把 JSON.stringify(options) 拼进双引号 src 时，HTML 属性会在第一个
 * JSON 引号处提前结束。只转义完整、紧贴属性结束引号的对象，避免吞掉相邻属性。
 */
export function protectImageOptionQuotes(html: string): string {
  const attr =
    /<img\b[^<>]*?\s(?:src|data-src|data-original|data-lazy-src|data-actualsrc)\s*=\s*(["'])[^"'<>]*?,\s*(?=\{)/gi;
  let match: RegExpExecArray | null;
  let output = '';
  let cursor = 0;
  while ((match = attr.exec(html))) {
    const start = attr.lastIndex;
    let depth = 0;
    let quote = '';
    for (let i = start; i < html.length; i++) {
      const ch = html[i];
      if (quote) {
        if (ch === '\\') i++;
        else if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '<' || ch === '>') {
        break;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}' && --depth === 0) {
        if (html[i + 1] !== match[1]) break;
        output +=
          html.slice(cursor, start) +
          html
            .slice(start, i + 1)
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        cursor = attr.lastIndex = i + 1;
        break;
      }
    }
  }
  return cursor ? output + html.slice(cursor) : html;
}

/**
 * 归一图片参数里的全角结构标点。
 * 只处理引号外的字符；引号内的中文标点必须原样保留，否则会改写脚本参数内容。
 */
export function normalizeImageOptionText(text: string): string {
  const source = String(text ?? '');
  let output = '';
  let quote: '"' | "'" | '' = '';
  let escaped = false;

  for (const char of source) {
    if (quote) {
      if (escaped) {
        output += char;
        escaped = false;
        continue;
      }

      if (char === '\\') {
        output += char;
        escaped = true;
        continue;
      }

      if (
        (quote === '"' && (char === '"' || char === '＂')) ||
        (quote === "'" && (char === "'" || char === '＇'))
      ) {
        output += quote;
        quote = '';
        continue;
      }

      output += char;
      continue;
    }

    if (char === '"' || char === '＂') {
      quote = '"';
      output += '"';
      continue;
    }

    if (char === "'" || char === '＇') {
      quote = "'";
      output += "'";
      continue;
    }

    if (char === '，') {
      output += ',';
      continue;
    }

    if (char === '：') {
      output += ':';
      continue;
    }

    output += char;
  }

  return output;
}

type ActionCodeFrame =
  | { kind: 'code'; expression: boolean; braceDepth: number }
  | { kind: 'template' }
  | { kind: 'string'; quote: '"' | "'" };

/**
 * 只归一 action 代码中字符串与模板文本外的全角括号与分隔符。
 * 引号、反引号模板文本内的中文与标点属于脚本运行内容，保持原样；
 * 模板表达式 ${...} 内部按普通代码继续归一，支持嵌套模板与花括号。
 */
export function normalizeActionCode(code: string): string {
  const source = String(code ?? '');
  let output = '';
  const stack: ActionCodeFrame[] = [{ kind: 'code', expression: false, braceDepth: 0 }];
  let escaped = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const top = stack[stack.length - 1];

    if (top.kind === 'string') {
      output += char;

      if (escaped) {
        escaped = false;
        continue;
      }

      if (char === '\\') {
        escaped = true;
        continue;
      }

      if (char === top.quote) {
        stack.pop();
      }

      continue;
    }

    if (top.kind === 'template') {
      output += char;

      if (escaped) {
        escaped = false;
        continue;
      }

      if (char === '\\') {
        escaped = true;
        continue;
      }

      if (char === '`') {
        stack.pop();
        continue;
      }

      if (char === '$' && source[index + 1] === '{') {
        output += '{';
        index += 1;
        stack.push({ kind: 'code', expression: true, braceDepth: 0 });
      }

      continue;
    }

    if (char === '"' || char === "'") {
      output += char;
      stack.push({ kind: 'string', quote: char });
      continue;
    }

    if (char === '`') {
      output += char;
      stack.push({ kind: 'template' });
      continue;
    }

    if (char === '{') {
      output += char;
      top.braceDepth += 1;
      continue;
    }

    if (char === '}') {
      if (top.expression && top.braceDepth === 0) {
        output += char;
        stack.pop();
        continue;
      }

      if (top.braceDepth > 0) {
        top.braceDepth -= 1;
      }

      output += char;
      continue;
    }

    if (char === '（') {
      output += '(';
      continue;
    }

    if (char === '）') {
      output += ')';
      continue;
    }

    if (char === '，') {
      output += ',';
      continue;
    }

    if (char === '：') {
      output += ':';
      continue;
    }

    output += char;
  }

  return output;
}

function readOptionText(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  const text = String(value).trim();
  return text.length > 0 ? text : null;
}

function readOptionAction(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  return normalizeActionCode(String(value));
}

/**
 * 解析图片 src 的地址与参数。
 * 与参考 parseImgSrc 一致：没有参数分隔符时返回 null（不是可点击图片）；
 * 参数存在但解析失败时返回地址与全 null 参数，不破坏图片地址。
 */
export function parseLegadoImageParams(src: string): LegadoImageParams | null {
  const text = String(src ?? '');
  const match = IMAGE_PARAM_SEPARATOR.exec(text);

  if (!match) {
    return null;
  }

  const url = text.slice(0, match.index).trim();
  const rawOption = text.slice(match.index + match[0].length).trim();
  const bracketOption =
    rawOption.startsWith('【') && rawOption.endsWith('】')
      ? `{${rawOption.slice(1, -1)}}`
      : rawOption;
  const optionText = normalizeImageOptionText(bracketOption);
  const parsed = parseLooseJson(optionText);

  if (!isRecord(parsed)) {
    return {
      url,
      click: null,
      js: null,
      style: null,
      width: null,
      rawOption,
      option: null,
    };
  }

  return {
    url,
    click: readOptionAction(parsed.click),
    js: readOptionAction(parsed.js),
    style: readOptionText(parsed.style),
    width: readOptionText(parsed.width),
    rawOption,
    option: parsed,
  };
}
