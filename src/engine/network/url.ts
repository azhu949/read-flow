/**
 * URL 工具。
 *
 * Hermes 的 URL 实现并不完整，这里用字符串处理书源规则中常见的几种形式：
 * 绝对地址、协议相对地址、站点根路径与相对路径。
 */

export function getOrigin(url: string): string {
  const match = /^(https?:\/\/[^/?#]+)/i.exec(url);
  return match?.[1] ?? '';
}

function normalizePath(path: string): string {
  const parts: string[] = [];

  path.split('/').forEach((segment) => {
    if (segment.length === 0 || segment === '.') {
      return;
    }

    if (segment === '..') {
      parts.pop();
      return;
    }

    parts.push(segment);
  });

  return `/${parts.join('/')}`;
}

export function resolveUrl(baseUrl: string, href: string): string {
  const value = href.trim();

  if (!value) {
    return '';
  }

  if (/^https?:\/\//i.test(value)) {
    return value;
  }

  if (value.startsWith('//')) {
    const protocol = /^https?/i.exec(baseUrl)?.[0] ?? 'https';
    return `${protocol}:${value}`;
  }

  const origin = getOrigin(baseUrl);

  if (!origin) {
    return value;
  }

  if (value.startsWith('/')) {
    return `${origin}${value}`;
  }

  const path = baseUrl.slice(origin.length).split(/[?#]/)[0] ?? '/';
  const directory = path.slice(0, path.lastIndexOf('/') + 1) || '/';

  return `${origin}${normalizePath(`${directory}${value}`)}`;
}
