/**
 * Legado HtmlFormatter 移植。
 *
 * 对齐 io.legado.app.utils.HtmlFormatter：
 * - format / formatIntro 把 HTML 转为段落缩进的纯文本；
 * - formatKeepImg 保留 <img> 标签，并把图片地址按页面地址补全为绝对地址。
 */

import { resolveUrl } from '../network/url';

const nbspRegex = /(&nbsp;)+/g;
const espRegex = /(&ensp;|&emsp;)/g;
const noPrintRegex = /(&thinsp;|&zwnj;|&zwj;|\u2009|\u200C|\u200D)/g;
const wrapHtmlRegex = /<\/?(?:div|p|br|hr|h\d|article|dd|dl)[^>]*>/g;
const commentRegex = /<!--[^>]*-->/g;
const notImgHtmlRegex = /<\/?(?!img)[a-zA-Z]+(?=[ >])[^<>]*>/g;
const otherHtmlRegex = /<\/?[a-zA-Z]+(?=[ >])[^<>]*>/g;
const formatImagePattern = /<img\b[^>]*>/gi;
const indent1Regex = /\s*\n+\s*/g;
const indent2Regex = /^[\n\s]+/;
const lastRegex = /[\n\s]+$/;
const paramPattern = /\s*,\s*(?=\s*(?:\{|【))/;

/** 把正文里字面出现的 \r\n、\n、\r 转成真实换行（Android 方法特有的预处理） */
function normalizeEscapedLineBreaks(text: string): string {
  return text
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n');
}

function formatText(
  html: string | null | undefined,
  otherRegex: RegExp,
  paragraphIndent: string,
): string {
  if (html === null || html === undefined) {
    return '';
  }

  return normalizeEscapedLineBreaks(String(html))
    .replace(nbspRegex, ' ')
    .replace(espRegex, ' ')
    .replace(noPrintRegex, '')
    .replace(wrapHtmlRegex, '\n')
    .replace(commentRegex, '')
    .replace(otherRegex, '')
    .replace(indent1Regex, `\n${paragraphIndent}`)
    .replace(indent2Regex, paragraphIndent)
    .replace(lastRegex, '');
}

export function format(html: string | null | undefined, otherRegex = otherHtmlRegex): string {
  return formatText(html, otherRegex, '　　');
}

export function formatIntro(html: string | null | undefined): string {
  return formatText(html, otherHtmlRegex, '');
}

/** 读取指定属性名的引号值；属性名按空白边界精确匹配，避免 src 命中 data-src */
function readImageAttribute(tag: string, name: string): string | null {
  const attribute = new RegExp(`(?:^|[\\s])${name}\\s*=\\s*(['"])`, 'i').exec(tag);

  if (!attribute) {
    return null;
  }

  const quote = attribute[1] ?? '';
  const start = attribute.index + attribute[0].length;
  const rest = tag.slice(start);
  const end = findAttributeValueEnd(rest, quote);

  return rest.slice(0, end);
}

/**
 * 找到属性值的闭合引号：参数里的 `{...}` / `【...】` 可能包含引号，
 * 这些位置按括号深度跳过，避免参数扫描越过当前属性。
 */
function findAttributeValueEnd(rest: string, quote: string): number {
  let braceDepth = 0;
  let bracketDepth = 0;
  let innerQuote = '';
  let escaped = false;

  for (let index = 0; index < rest.length; index += 1) {
    const char = rest[index] ?? '';

    if (innerQuote) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === innerQuote) {
        innerQuote = '';
      }

      continue;
    }

    if (braceDepth > 0 || bracketDepth > 0) {
      if (char === '"' || char === "'") {
        innerQuote = char;
        continue;
      }

      if (char === '{') {
        braceDepth += 1;
      } else if (char === '}' && braceDepth > 0) {
        braceDepth -= 1;
      } else if (char === '【') {
        bracketDepth += 1;
      } else if (char === '】' && bracketDepth > 0) {
        bracketDepth -= 1;
      }

      continue;
    }

    if (char === quote) {
      return index;
    }

    if (char === '{') {
      braceDepth += 1;
    } else if (char === '【') {
      bracketDepth += 1;
    }
  }

  return rest.length;
}

/**
 * 取 <img> 标签里的图片地址，并把图片参数（`,{...}` 或 `,【...】`）保留下来。
 *
 * 对齐 Android 的四分支匹配：src 内含参数时优先保留，其余情况优先 data-src /
 * data-original / data-srcset，避免占位 src 盖住懒加载真实地址；找不到属性时返回 null。
 */
function getImageAttribute(tag: string): string | null {
  const src = readImageAttribute(tag, 'src');

  if (src !== null && /,\s*(?:\{|【)/.test(src)) {
    return src;
  }

  const lazy =
    readImageAttribute(tag, 'data-src') ??
    readImageAttribute(tag, 'data-original') ??
    readImageAttribute(tag, 'data-srcset');

  if (lazy !== null) {
    return lazy;
  }

  return src;
}

/**
 * 对齐 NetworkUtils.getAbsoluteURL(baseUrl, relativePath)：
 * - base 为空或不是合法 URL 时返回相对地址（去空白）；
 * - 相对地址已是 http(s) 或 data: 时原样返回；
 * - javascript 开头的地址返回空串；
 * - 其它带协议的地址原样保留，剩余情况按 base 解析。
 */
export function getAbsoluteUrl(baseUrl: string | null | undefined, relativePath: string): string {
  const relativeTrim = relativePath.trim();
  const baseText = baseUrl?.trim() ?? '';

  if (!baseText) {
    return relativeTrim;
  }

  const base = baseText.split(',')[0]?.trim() ?? '';

  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(base)) {
    return relativeTrim;
  }

  // 对齐 Legado AnalyzeUrl.paramPattern：先切出 `,{...}` / 七猫 `,【...】` 选项，
  // 只绝对化地址部分，避免把选项里的双引号等字符交给 URL 规范化后变成 %22。
  const optionMatch = paramPattern.exec(relativeTrim);
  const urlPart = optionMatch ? relativeTrim.slice(0, optionMatch.index) : relativeTrim;
  const optionPart = optionMatch ? relativeTrim.slice(optionMatch.index) : '';

  if (/^https?:\/\//i.test(urlPart)) {
    return relativeTrim;
  }

  if (/^data:/i.test(urlPart)) {
    return relativeTrim;
  }

  if (urlPart.startsWith('javascript')) {
    return '';
  }

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(urlPart)) {
    return relativeTrim;
  }

  return resolveUrl(base, urlPart) + optionPart;
}

/**
 * 保留 <img> 的正文格式化：其余标签剥离为纯文本，图片标签统一改写为
 * `<img src="绝对地址 + 参数">`，地址按 redirectUrl 补全。
 */
export function formatKeepImg(
  html: string | null | undefined,
  redirectUrl: string | null | undefined = null,
): string {
  if (html === null || html === undefined) {
    return '';
  }

  const keepImgHtml = format(html, notImgHtmlRegex);
  const output: string[] = [];
  let appendPosition = 0;

  formatImagePattern.lastIndex = 0;

  for (;;) {
    const match = formatImagePattern.exec(keepImgHtml);

    if (!match) {
      break;
    }

    const rawWithParam = getImageAttribute(match[0]);
    output.push(keepImgHtml.slice(appendPosition, match.index));

    if (rawWithParam === null) {
      output.push(match[0]);
      appendPosition = match.index + match[0].length;
      continue;
    }

    const paramMatch = paramPattern.exec(rawWithParam);
    const raw = paramMatch ? rawWithParam.slice(0, paramMatch.index) : rawWithParam;
    const param = paramMatch
      ? `,${rawWithParam.slice(paramMatch.index + paramMatch[0].length)}`
      : '';

    output.push(`<img src="${getAbsoluteUrl(redirectUrl, raw)}${param}">`);
    appendPosition = match.index + match[0].length;
  }

  if (appendPosition < keepImgHtml.length) {
    output.push(keepImgHtml.slice(appendPosition));
  }

  return output.join('');
}
