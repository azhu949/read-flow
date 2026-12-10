/**
 * 章节正文展示格式化。
 *
 * 解析阶段把章节标题行保留在正文首行，这里去掉重复标题，
 * 并把每一段统一缩进两个全角空格。正文按单段字符串拼接，
 * 渲染时只用一个文本节点，避免长章节产生大量视图。
 */

export interface FormattedChapterText {
  title: string;
  body: string;
}

const PARAGRAPH_INDENT = '　　';

export function formatChapterContent(title: string, rawContent: string): FormattedChapterText {
  const normalized = rawContent.replace(/\r\n?/g, '\n').trim();
  const lines = normalized.split('\n');
  const firstLine = lines[0]?.trim() ?? '';
  const content = firstLine === title.trim() ? lines.slice(1).join('\n') : normalized;

  const body = content
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => `${PARAGRAPH_INDENT}${line}`)
    .join('\n');

  return { title, body };
}
