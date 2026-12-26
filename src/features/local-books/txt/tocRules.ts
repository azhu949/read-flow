/**
 * TXT 目录规则。
 *
 * 与 Legado 的 TxtTocRule 对齐：`rule` 是逐行匹配的正则，
 * 命中后整行作为章节标题；正则带捕获组时取第一个捕获组的文本。
 * 长度上限与句读标点过滤对所有规则统一生效，
 * 避免把一整段正文误判成章节标题。
 */

export interface TxtTocRule {
  id: string;
  name: string;
  /** 逐行匹配的正则字符串 */
  rule: string;
  volumeRule?: string;
  /** 说明用的示例标题，不参与解析 */
  example: string;
  enabled: boolean;
  order: number;
}

/** 章节标题的最大长度，超过视为正文 */
export const TXT_TITLE_MAX_LENGTH = 50;

/**
 * 正文段落的收尾特征，用于挡掉被规则误命中的整段正文。
 * 只拦句号、逗号、顿号、分号与冒号：「？」「！」同样是常见章节标题
 * 结尾（如「第一章 你是谁？」），不能作为正文判据。
 */
const TRAILING_PUNCTUATION = /[。，、；：,.;:]$/;
const REGEX_CACHE_LIMIT = 200;

const regexCache = new Map<string, RegExp | null>();

/** 编译并缓存规则正则；非法写法返回 null */
export function getTxtTocRuleRegex(rule: string): RegExp | null {
  const raw = rule.trim();

  if (raw.length === 0) {
    return null;
  }

  const cached = regexCache.get(raw);

  if (cached !== undefined) {
    return cached;
  }

  // Legado 的目录规则允许用 ## 前缀表示按行匹配，这里剥离前缀复用同一套匹配逻辑
  const pattern = raw.startsWith('##') ? raw.slice(2).trim() : raw;
  let compiled: RegExp | null = null;

  if (pattern.length > 0) {
    try {
      // 不传 g 标志：逐行 exec 不应受 lastIndex 影响
      compiled = new RegExp(pattern);
    } catch {
      compiled = null;
    }
  }

  if (regexCache.size >= REGEX_CACHE_LIMIT) {
    regexCache.clear();
  }

  regexCache.set(raw, compiled);

  return compiled;
}

export function isValidTxtTocRulePattern(rule: string): boolean {
  return getTxtTocRuleRegex(rule) !== null;
}

/** 单行命中的章节标题；没有命中或不符合标题特征时返回 null */
export function matchTxtChapterTitle(line: string, rule: string): string | null {
  const text = line.trim();

  if (text.length === 0 || text.length > TXT_TITLE_MAX_LENGTH || TRAILING_PUNCTUATION.test(text)) {
    return null;
  }

  const regex = getTxtTocRuleRegex(rule);

  if (!regex) {
    return null;
  }

  const match = regex.exec(text);

  if (!match) {
    return null;
  }

  const captured = typeof match[1] === 'string' ? match[1].trim() : '';

  return captured.length > 0 ? captured : text;
}

export interface TxtTocMatch {
  /** 原文本中的行号，从 0 开始 */
  lineIndex: number;
  volumeRule?: string;
  title: string;
}

/**
 * 按规则顺序扫描全文，返回按行号升序的结果。
 * 同一行只被第一条命中的规则认领，规则顺序因此决定优先级。
 */
export function findTxtChapterTitleLines(
  lines: readonly string[],
  rules: readonly TxtTocRule[],
): TxtTocMatch[] {
  const active = rules
    .filter((rule) => rule.enabled && rule.rule.trim().length > 0)
    .sort((left, right) => left.order - right.order);

  if (active.length === 0) {
    return [];
  }

  const matches: TxtTocMatch[] = [];

  lines.forEach((line, lineIndex) => {
    const text = line.trim();

    if (text.length === 0) {
      return;
    }

    for (const rule of active) {
      const title = matchTxtChapterTitle(text, rule.rule);

      if (title !== null) {
        matches.push({ lineIndex, title, volumeRule: rule.volumeRule });
        return;
      }
    }
  });

  return matches;
}

/** 只返回识别到的标题，供管理页试运行展示 */
export function parseTxtChapterTitles(text: string, rules: readonly TxtTocRule[]): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');

  return findTxtChapterTitleLines(lines, rules).map((match) => match.title);
}

/**
 * 内置规则：与旧版写死的分章逻辑等价，首次使用时作为默认规则。
 * 关闭全部规则后，TXT 会整篇作为一章导入。
 */
export const DEFAULT_TXT_TOC_RULES: readonly TxtTocRule[] = [
  {
    id: 'txt-toc-builtin-chapter',
    name: '中文章节',
    rule: '^(?:第\\s*[0-9零一二三四五六七八九十百千万两]{1,12}\\s*[章节回卷集部篇])',
    example: '第一章 初见',
    enabled: true,
    order: 0,
  },
  {
    id: 'txt-toc-builtin-special',
    name: '卷首与尾声',
    rule: '^(?:序章|楔子|引子|前言|尾声|后记|番外(?:篇)?)',
    example: '番外篇 那年夏天',
    enabled: true,
    order: 1,
  },
];
