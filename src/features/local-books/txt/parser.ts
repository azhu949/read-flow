/**
 * TXT 章节识别。
 *
 * 规则是启发式的：整行以「第 X 章 / 节 / 回 / 卷」或常见章节名开头，
 * 且长度有限、不以句读标点结尾，才视为章节标题。
 */

export interface ParsedChapter {
  title: string;
  content: string;
}

const CHAPTER_TITLE_PATTERN =
  /^(?:第\s*[0-9零一二三四五六七八九十百千万两]{1,12}\s*[章节回卷集部篇]|序章|楔子|引子|前言|尾声|后记|番外(?:篇)?)/;

const TRAILING_PUNCTUATION = /[。，、；：！？,.;:!?]$/;

const MAX_TITLE_LENGTH = 50;

function isChapterTitle(line: string): boolean {
  return (
    line.length > 0 &&
    line.length <= MAX_TITLE_LENGTH &&
    !TRAILING_PUNCTUATION.test(line) &&
    CHAPTER_TITLE_PATTERN.test(line)
  );
}

export function parseTxtChapters(text: string, fallbackTitle: string): ParsedChapter[] {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const matches: { lineIndex: number; title: string }[] = [];

  lines.forEach((line, lineIndex) => {
    const trimmed = line.trim();

    if (isChapterTitle(trimmed)) {
      matches.push({ lineIndex, title: trimmed });
    }
  });

  if (matches.length === 0) {
    const content = normalized.trim();
    return content.length > 0 ? [{ title: fallbackTitle, content }] : [];
  }

  const chapters: ParsedChapter[] = [];
  const firstMatch = matches[0];

  if (firstMatch && firstMatch.lineIndex > 0) {
    const preface = lines.slice(0, firstMatch.lineIndex).join('\n').trim();

    if (preface.length > 0) {
      chapters.push({ title: '前言', content: preface });
    }
  }

  matches.forEach((match, index) => {
    const nextMatch = matches[index + 1];
    const end = nextMatch ? nextMatch.lineIndex : lines.length;
    const content = lines.slice(match.lineIndex, end).join('\n').trim();

    if (content.length > 0) {
      chapters.push({ title: match.title, content });
    }
  });

  return chapters;
}
