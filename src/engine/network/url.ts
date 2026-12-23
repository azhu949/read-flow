/**
 * URL 工具。
 *
 * Hermes 的 URL 实现并不完整，这里用字符串处理书源规则中常见的几种形式：
 * 绝对地址、协议相对地址、站点根路径与相对路径。
 */

import { isPublicSuffixHost, matchPublicSuffix } from './publicSuffix';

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

function hostnameFromAuthority(authority: string): string {
  let hostPort = authority.trim();
  const at = hostPort.lastIndexOf('@');

  if (at >= 0) {
    hostPort = hostPort.slice(at + 1);
  }

  if (hostPort.startsWith('[')) {
    const end = hostPort.indexOf(']');

    return (end > 0 ? hostPort.slice(0, end + 1) : hostPort).toLowerCase();
  }

  const colon = hostPort.indexOf(':');

  if (colon >= 0) {
    hostPort = hostPort.slice(0, colon);
  }

  return hostPort.toLowerCase();
}

function isIpHost(host: string): boolean {
  if (host.startsWith('[') && host.endsWith(']')) {
    return true;
  }

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);

  return Boolean(ipv4 && ipv4.slice(1).every((part) => Number(part) <= 255));
}

/**
 * 对齐 Legado NetworkUtils.getSubDomain：按 eTLD+1 归一，供 Cookie 存取与同站判断。
 *
 * 输入可以是完整 URL，也可以是裸主机名；无法识别为主机时原样返回（例如书源 key 字面量）。
 * IP 地址原样返回；公共后缀以 Public Suffix List 完整快照为准（含通配与例外规则），
 * 例如 a.notion.site 与 b.notion.site 各自成为注册域，不再共用一个 Cookie 桶。
 * 后缀完全未收录时返回完整主机名（安全优先）；主机本身是公共后缀时仍返回自身，
 * 由 Cookie 层拒绝在公共后缀上存取。
 */
export { isPublicSuffixHost };

/** 从 URL 或裸主机名提取小写主机名（去掉用户信息与端口）；无法识别时返回空串 */
export function hostNameOf(input: string): string {
  const trimmed = input.trim();

  if (!trimmed) {
    return '';
  }

  const schemeMatch = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(trimmed);

  if (schemeMatch) {
    return hostnameFromAuthority(schemeMatch[1] ?? '');
  }

  if (!/[\/\s?#]/.test(trimmed)) {
    return hostnameFromAuthority(trimmed);
  }

  return '';
}

export function getSubDomain(input: string): string {
  const trimmed = input.trim();

  if (!trimmed) {
    return '';
  }

  const host = hostNameOf(trimmed);

  if (!host) {
    return trimmed;
  }

  if (isIpHost(host)) {
    return host;
  }

  const suffix = matchPublicSuffix(host);

  if (!suffix) {
    // 后缀未收录（内部域名、无效 TLD 等）：按完整主机名隔离，不再合并最后两段
    return host;
  }

  const labels = host.split('.').filter(Boolean);
  const suffixLength = suffix.split('.').length;

  if (labels.length <= suffixLength) {
    return host;
  }

  return labels.slice(-(suffixLength + 1)).join('.');
}

/** 只对 http(s) 地址取二级域名；空值或非 http(s) 地址返回空串（无法判定域名） */
function httpSubDomainOf(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim();

  if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
    return '';
  }

  if (!hostNameOf(trimmed)) {
    return '';
  }

  return getSubDomain(trimmed);
}

/**
 * 判断登录头（token / Authorization 等认证信息）是否允许发送给目标地址。
 *
 * 对齐 Legado AnalyzeUrl.isLoginHeaderSite：登录头只发给与书源同二级域名的请求，
 * 相对地址按 baseUrl 判定；无法判定域名时保持原行为（仍附带登录头）。
 * 只能以初始 URL 判定，@js 改写后的跨域跳转不在保护范围内，需要跨域携带认证头时
 * 由 URL 选项 headers 显式指定。
 */
export function isLoginHeaderSite(
  sourceUrl: string | null | undefined,
  targetUrl?: string | null,
  baseUrl?: string | null,
): boolean {
  const sourceDomain = httpSubDomainOf(sourceUrl);

  if (!sourceDomain) {
    return true;
  }

  const target = (targetUrl ?? '').trim();
  const effectiveTarget = /^https?:\/\//i.test(target) ? target : (baseUrl ?? '').trim();
  const targetDomain = httpSubDomainOf(effectiveTarget);

  if (!targetDomain) {
    return true;
  }

  return targetDomain.toLowerCase() === sourceDomain.toLowerCase();
}

/**
 * 校验 Set-Cookie 的 Domain 属性是否允许由 host 下发。
 *
 * 只接受与响应主机同站（同一可注册域）且不是公共后缀的域；跨注册域、
 * IP 或单段主机上的越权声明一律拒绝。没有 Domain 属性的 Cookie 不调用本函数。
 */
export function matchesCookieDomain(host: string, domain: string): boolean {
  const normalizedHost = hostNameOf(host);
  const rawDomain = domain.trim().toLowerCase().replace(/\.$/, '');
  const normalizedDomain = rawDomain.startsWith('.') ? rawDomain.slice(1) : rawDomain;

  if (!normalizedHost || !normalizedDomain) {
    return false;
  }

  if (/[/:?#@\s]/.test(normalizedDomain)) {
    return false;
  }

  // IP 与单段主机（localhost 等）只允许声明自身
  if (isIpHost(normalizedHost) || !normalizedHost.includes('.')) {
    return normalizedHost === normalizedDomain;
  }

  if (!normalizedDomain.includes('.')) {
    return false;
  }

  // RFC 6265：Domain 必须是响应主机的同域或父域
  if (normalizedHost !== normalizedDomain && !normalizedHost.endsWith(`.${normalizedDomain}`)) {
    return false;
  }

  if (isPublicSuffixHost(normalizedDomain)) {
    return false;
  }

  const registrableDomain = getSubDomain(normalizedHost);

  if (!registrableDomain) {
    return false;
  }

  // 跨注册域直接丢弃，避免 a.github.io 接受 b.github.io 的 Cookie
  return (
    normalizedDomain === registrableDomain || normalizedDomain.endsWith(`.${registrableDomain}`)
  );
}

/**
 * 处理规则产出的地址。
 *
 * 书源脚本会返回 data: 伪地址（内容直接内嵌），
 * 这类地址带有协议头，不能被当作相对路径拼接。
 */
export function resolveRuleUrl(baseUrl: string, value: string): string {
  const trimmed = value.trim();

  if (!trimmed) {
    return '';
  }

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return trimmed;
  }

  return resolveUrl(baseUrl, trimmed);
}
