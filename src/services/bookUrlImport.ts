import { loadSources } from '@/services/bookSources';
import { addOnlineBook } from '@/services/onlineBook';
import { loadSourceCatalog } from '@/services/sourcePreview';
import { AppError, getErrorMessage } from '@/utils/errors';

/**
 * 通过书籍地址添加在线书籍。
 *
 * 对齐 Legado 的书籍链接导入：解析「书籍详情页地址」后，按以下顺序匹配书源：
 * 1. 地址后附带 `, {"origin": "..."}` 时，优先使用其中指定的书源；
 * 2. 已启用书源中地址与书籍地址同协议、域名、端口的书源；
 * 3. 已启用书源中 `bookUrlPattern` 能完整匹配书籍地址的书源。
 *
 * 依次用候选书源解析详情与目录，第一个能解析出书名的书源会被加入书架。
 */

export interface ParsedBookUrl {
  url: string;
  origin: string | null;
}

export function parseBookUrlInput(raw: string): ParsedBookUrl {
  const value = raw.trim();

  if (!value) {
    throw new AppError('VALIDATION_FAILED', '请填写书籍地址');
  }

  // Legado 分享文本形如：https://example.com/book/1, {"origin":"https://example.com"}
  const optionMatch = /,\s*(?=\{)/.exec(value);

  if (optionMatch) {
    const url = value.slice(0, optionMatch.index).trim();
    const optionText = value.slice(optionMatch.index + optionMatch[0].length).trim();

    try {
      const option: unknown = JSON.parse(optionText);

      if (option && typeof option === 'object' && !Array.isArray(option)) {
        const record = option as Record<string, unknown>;
        const originRaw = record.origin ?? record.bookSourceUrl;
        const origin = typeof originRaw === 'string' ? originRaw.trim() : '';

        return { url, origin: origin || null };
      }
    } catch {
      // 不是 Legado 分享的 JSON 选项，整段按地址校验
    }
  }

  return { url: value, origin: null };
}

/** 取地址的协议、主机与端口（省略默认端口）；不是 http(s) 完整地址时返回 null */
function resolveBaseUrl(url: string): string | null {
  const match = /^(https?):\/\/([^/?#\s]+)/i.exec(url.trim());

  if (!match?.[1] || !match[2]) {
    return null;
  }

  const protocol = match[1].toLowerCase();
  let authority = match[2];
  const atIndex = authority.lastIndexOf('@');

  if (atIndex >= 0) {
    authority = authority.slice(atIndex + 1);
  }

  let host = '';
  let port = '';

  if (authority.startsWith('[')) {
    const closeIndex = authority.indexOf(']');

    if (closeIndex < 0) {
      return null;
    }

    const rest = authority.slice(closeIndex + 1);

    if (rest && !rest.startsWith(':')) {
      return null;
    }

    host = authority.slice(0, closeIndex + 1).toLowerCase();
    port = rest.slice(1);
  } else {
    const colonIndex = authority.lastIndexOf(':');

    if (colonIndex >= 0) {
      if (authority.indexOf(':') !== colonIndex) {
        return null;
      }

      host = authority.slice(0, colonIndex).toLowerCase();
      port = authority.slice(colonIndex + 1);
    } else {
      host = authority.toLowerCase();
    }
  }

  if (!host) {
    return null;
  }

  const defaultPort = protocol === 'https' ? '443' : '80';

  if (port) {
    if (!/^\d+$/.test(port)) {
      return null;
    }

    const normalizedPort = String(Number(port));

    if (normalizedPort !== defaultPort) {
      return `${protocol}://${host}:${normalizedPort}`;
    }
  }

  return `${protocol}://${host}`;
}

function normalizeSourceBase(url: string): string {
  return resolveBaseUrl(url) ?? url.trim().replace(/\/+$/, '').toLowerCase();
}

function readBookUrlPattern(rawConfig: string): string {
  try {
    const parsed: unknown = JSON.parse(rawConfig);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const pattern = (parsed as Record<string, unknown>).bookUrlPattern;

      return typeof pattern === 'string' ? pattern.trim() : '';
    }
  } catch {
    // 原始配置异常时按没有书籍地址规则处理
  }

  return '';
}

function matchesBookUrlPattern(pattern: string, url: string): boolean {
  if (!pattern || pattern.toUpperCase() === 'NONE') {
    return false;
  }

  try {
    const match = new RegExp(pattern).exec(url);

    return Boolean(match && match.index === 0 && match[0] === url);
  } catch {
    return false;
  }
}

export interface UrlBookImportResult {
  bookId: string;
  sourceId: string;
  sourceName: string;
  title: string;
  author: string | null;
  chapterCount: number;
  existed: boolean;
}

/**
 * 按书籍地址解析并加入书架。
 *
 * 候选书源逐个尝试：解析失败或没有书名的继续尝试下一个，
 * 全部失败时返回最后一个失败原因，避免用户无从排查。
 */
export async function importBookFromUrl(rawInput: string): Promise<UrlBookImportResult> {
  const parsed = parseBookUrlInput(rawInput);
  const baseUrl = resolveBaseUrl(parsed.url);

  if (!baseUrl) {
    throw new AppError(
      'VALIDATION_FAILED',
      '书籍地址格式不对，请填写 http 或 https 开头的完整地址',
    );
  }

  const data = await loadSources({ limit: 10000 });
  const sources = data.sources;
  const candidates: typeof sources = [];
  const seen = new Set<string>();

  const addCandidate = (source: (typeof sources)[number] | undefined) => {
    if (!source || seen.has(source.id)) {
      return;
    }

    seen.add(source.id);
    candidates.push(source);
  };

  if (parsed.origin) {
    const originKey = normalizeSourceBase(parsed.origin);

    addCandidate(sources.find((source) => normalizeSourceBase(source.url) === originKey));
  }

  const enabled = sources.filter((source) => source.enabled);

  enabled.forEach((source) => {
    if (normalizeSourceBase(source.url) === baseUrl) {
      addCandidate(source);
    }
  });

  enabled.forEach((source) => {
    if (matchesBookUrlPattern(readBookUrlPattern(source.rawConfig), parsed.url)) {
      addCandidate(source);
    }
  });

  if (candidates.length === 0) {
    throw new AppError(
      'NOT_FOUND',
      '未找到匹配的书源，请先导入对应书源并启用，或检查书籍地址是否正确',
    );
  }

  let lastError: string | null = null;

  for (const source of candidates) {
    try {
      const catalog = await loadSourceCatalog(source.id, parsed.url);
      const title = catalog.detail.name?.trim() ?? '';

      if (!title) {
        lastError = `${source.name}：未能解析出书名`;
        continue;
      }

      const added = await addOnlineBook({
        sourceId: source.id,
        bookUrl: parsed.url,
        title,
        catalog,
      });

      return {
        bookId: added.bookId,
        sourceId: source.id,
        sourceName: source.name,
        title,
        author: catalog.detail.author,
        chapterCount: added.chapterCount,
        existed: added.existed,
      };
    } catch (error) {
      lastError = `${source.name}：${getErrorMessage(error)}`;
    }
  }

  throw new AppError(
    'RULE_UNSUPPORTED',
    `匹配的书源未能解析书籍详情${lastError ? `（${lastError}）` : ''}`,
  );
}
