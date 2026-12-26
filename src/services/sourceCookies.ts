import { applyResponseCookies } from '@/engine/legado-js/interpreter';
import type { LegadoSessionState } from '@/engine/legado-js/types';
import { AppError } from '@/utils/errors';

import { loadSourceSession, updateSourceSession, type SourceSessionKey } from './sourceSession';

/**
 * 书源 Cookie 管理。
 *
 * Cookie 由脚本通过 java.ajax / CookieJar 写入会话状态的 cookies 字段，
 * 按域名保存为 "name=value; name2=value2"（app_settings 的 source.session.<书源 id>）。
 * 这里提供查看与清空全部 Cookie，只改动 cookies，不改登录信息、变量与 java.put 临时数据。
 */

export interface SourceCookieEntry {
  name: string;
  value: string;
}

export interface SourceCookieGroup {
  host: string;
  raw: string;
  cookies: SourceCookieEntry[];
}

function parseCookies(raw: string): SourceCookieEntry[] {
  return raw
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const index = part.indexOf('=');

      if (index < 0) {
        return { name: part, value: '' };
      }

      return {
        name: part.slice(0, index).trim(),
        value: part.slice(index + 1),
      };
    });
}

function toGroups(cookies: Record<string, string>): SourceCookieGroup[] {
  const groups: SourceCookieGroup[] = [];

  Object.keys(cookies)
    .sort()
    .forEach((host) => {
      const raw = cookies[host] ?? '';

      if (!raw.trim()) {
        return;
      }

      groups.push({
        host,
        raw,
        cookies: parseCookies(raw),
      });
    });

  return groups;
}

export async function loadSourceCookies(sourceId: string): Promise<SourceCookieGroup[]> {
  try {
    const state = await loadSourceSession(sourceId);

    return toGroups(state.cookies);
  } catch (error) {
    throw new AppError('DATABASE_QUERY_FAILED', '读取书源 Cookie 失败', error);
  }
}

export async function clearSourceCookies(sourceId: string): Promise<SourceCookieGroup[]> {
  try {
    const next: LegadoSessionState = await updateSourceSession(sourceId, (state) => ({
      ...state,
      cookies: {},
    }));

    return toGroups(next.cookies);
  } catch (error) {
    throw new AppError('DATABASE_QUERY_FAILED', '清除书源 Cookie 失败', error);
  }
}

/**
 * 把网页登录页 document.cookie 读到的 Cookie 写入书源会话 CookieJar。
 *
 * 只同步页面可见 Cookie（HttpOnly 取不到）；按页面最终地址归一到 eTLD+1 保存，
 * 与后续请求读取 CookieJar 的口径一致。
 */
export async function saveSourceCookiesFromPage(
  sourceId: SourceSessionKey,
  url: string,
  cookie: string,
): Promise<void> {
  const raw = cookie.trim();
  const targetUrl = url.trim();

  if (!raw || !/^https?:\/\//i.test(targetUrl)) {
    return;
  }

  const cookies = raw
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.includes('='));

  if (cookies.length === 0) {
    return;
  }

  try {
    await updateSourceSession(sourceId, (state) => {
      const next: LegadoSessionState = { ...state, cookies: { ...state.cookies } };
      applyResponseCookies(next, targetUrl, cookies);
      return next;
    });
  } catch (error) {
    throw new AppError('DATABASE_QUERY_FAILED', '保存网页登录 Cookie 失败', error);
  }
}
