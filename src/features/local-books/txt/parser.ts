/**
 * TXT 章节识别。
 *
 * 默认使用内置目录规则（「第 X 章 / 节 / 回 / 卷」等），
 * 也可以传入用户维护的规则：规则是逐行匹配的正则，
 * 命中后整行作为标题，带捕获组时取第一个捕获组。
 */

import {
  DEFAULT_TXT_TOC_RULES,
  findTxtChapterTitleLines,
  getTxtTocRuleRegex,
  type TxtTocRule,
} from '@/features/local-books/txt/tocRules';

export interface ParsedChapter {
  title: string;
  content: string;
  tocLevel: number;
}

export function parseTxtChapters(
  text: string,
  fallbackTitle: string,
  rules: readonly TxtTocRule[] = DEFAULT_TXT_TOC_RULES,
): ParsedChapter[] {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const matches = findTxtChapterTitleLines(lines, rules);

  if (matches.length === 0) {
    const content = normalized.trim();
    return content.length > 0 ? [{ title: fallbackTitle, content, tocLevel: 0 }] : [];
  }

  const chapters: ParsedChapter[] = [];
  const firstMatch = matches[0];

  if (firstMatch && firstMatch.lineIndex > 0) {
    const preface = lines.slice(0, firstMatch.lineIndex).join('\n').trim();

    if (preface.length > 0) {
      chapters.push({ title: '前言', content: preface, tocLevel: 0 });
    }
  }

  let inVolume = false;
  matches.forEach((match, index) => {
    const nextMatch = matches[index + 1];
    const end = nextMatch ? nextMatch.lineIndex : lines.length;
    const contentLines = lines.slice(match.lineIndex, end);
    const firstLine = contentLines[0]?.trim() ?? '';

    // 规则带捕获组时标题只是整行的一部分，正文首行仍是完整标题行，
    // 阅读页按「首行等于标题」剥离会失效，这里统一成标题避免重复显示
    if (contentLines.length > 0 && firstLine !== match.title && firstLine.includes(match.title)) {
      contentLines[0] = match.title;
    }

    const content = contentLines.join('\n').trim();

    if (content.length > 0) {
      const volumePattern = match.volumeRule && getTxtTocRuleRegex(match.volumeRule);
      // 单独分卷规则优先。否则识别常用卷名与后面紧接下一标题的空章。
      const volume = volumePattern
        ? volumePattern.test(match.title)
        : /^第\s*[0-9零〇一二三四五六七八九十百千万两]+\s*[卷部]/.test(match.title) ||
          (Boolean(nextMatch) && content === match.title);
      chapters.push({ title: match.title, content, tocLevel: volume || !inVolume ? 0 : 1 });
      if (volume) inVolume = true;
    }
  });

  return chapters;
}
