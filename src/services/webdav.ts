import { Directory, File, Paths, UploadType, type UploadResult } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { createRepositories, getDatabase } from '@/database';
import { base64Encode } from '@/engine/legado-js/encoding';
import { sanitizeFileName } from '@/features/local-books/sourceFile';
import { MAX_BACKUP_ZIP_BYTES } from '@/services/backup';

/**
 * WebDAV 备份。
 *
 * 只依赖标准 HTTP 方法（MKCOL / PROPFIND / PUT / GET），
 * 兼容坚果云、Nextcloud、群晖等常见服务；不做目录递归同步，
 * 只负责把一个备份 zip 上传、列出远程备份并从远程取回。
 *
 * 服务器地址、用户名与远程目录存 app_settings 的 webdav.config，
 * 密码单独保存在系统安全存储（Keychain / Keystore），都不会写进备份包。
 */

const CONFIG_KEY = 'webdav.config';
const SECRET_KEY = 'readflow.webdav.secret';
export const WEBDAV_DEFAULT_DIRECTORY = 'readflow';
const REQUEST_TIMEOUT_MS = 20_000;
const UPLOAD_BASE_TIMEOUT_MS = 60_000;
const UPLOAD_MAX_TIMEOUT_MS = 10 * 60_000;
const UPLOAD_MIN_BYTES_PER_SECOND = 128 * 1024;
/** 下载到本机缓存的临时文件名前缀 */
const CACHE_FILE_PREFIX = 'webdav-';

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:displayname/>
    <d:getcontentlength/>
    <d:getlastmodified/>
  </d:prop>
</d:propfind>`;

export interface WebDavConfig {
  /** 服务器地址，例如 https://dav.jianguoyun.com/dav */
  url: string;
  username: string;
  secret: string;
  /** 备份目录，相对服务器地址 */
  directory: string;
}

export interface WebDavBackupEntry {
  fileName: string;
  size: number | null;
  modifiedAt: string | null;
}

export function createEmptyWebDavConfig(): WebDavConfig {
  return { url: '', username: '', secret: '', directory: WEBDAV_DEFAULT_DIRECTORY };
}

function splitDirectorySegments(value: string): string[] {
  return value
    .trim()
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function hasUnsafeDirectorySegment(value: string): boolean {
  return value
    .trim()
    .split('/')
    .some((segment) => segment === '.' || segment === '..');
}

function normalizeDirectory(value: unknown): string {
  if (typeof value !== 'string') {
    return WEBDAV_DEFAULT_DIRECTORY;
  }

  return splitDirectorySegments(value).join('/').slice(0, 200);
}

async function loadWebDavSecret(): Promise<string> {
  // Web 仅用于界面布局预览，没有可用的安全存储
  if (Platform.OS === 'web') {
    return '';
  }

  return (await SecureStore.getItemAsync(SECRET_KEY)) ?? '';
}

async function saveWebDavSecret(secret: string): Promise<void> {
  if (Platform.OS === 'web') {
    return;
  }

  if (secret) {
    await SecureStore.setItemAsync(SECRET_KEY, secret);
    return;
  }

  await SecureStore.deleteItemAsync(SECRET_KEY);
}

export async function loadWebDavConfig(): Promise<WebDavConfig> {
  const db = await getDatabase();
  const repositories = createRepositories(db);
  const raw = await repositories.settings.get(CONFIG_KEY);

  if (!raw) {
    return createEmptyWebDavConfig();
  }

  let record: Record<string, unknown>;

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return createEmptyWebDavConfig();
    }

    record = parsed as Record<string, unknown>;
  } catch {
    return createEmptyWebDavConfig();
  }

  return {
    url: typeof record.url === 'string' ? record.url : '',
    username: typeof record.username === 'string' ? record.username : '',
    secret: await loadWebDavSecret(),
    directory: normalizeDirectory(record.directory),
  };
}

export async function saveWebDavConfig(config: WebDavConfig): Promise<void> {
  const db = await getDatabase();
  const repositories = createRepositories(db);
  const url = config.url.trim();

  if (url) {
    assertSecureWebDavUrl(url);
  }

  if (typeof config.directory === 'string' && hasUnsafeDirectorySegment(config.directory)) {
    throw new Error('远程目录不能包含 . 或 .. 路径段');
  }

  await saveWebDavSecret(config.secret);
  await repositories.settings.set(
    CONFIG_KEY,
    JSON.stringify({
      url,
      username: config.username.trim(),
      directory: normalizeDirectory(config.directory),
    }),
  );
}

/** 是否是通过明文 http 访问的非本机地址 */
function isInsecureRemoteUrl(url: string): boolean {
  const match = /^(https?):\/\/([^/?#]+)/i.exec(url.trim());

  if (!match) {
    return false;
  }

  if (match[1]?.toLowerCase() === 'https') {
    return false;
  }

  const authority = match[2] ?? '';
  const hostPort = authority.slice(authority.lastIndexOf('@') + 1);
  const host = hostPort.replace(/:\d+$/, '').toLowerCase();

  return !(
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host === '::1'
  );
}

function assertSecureWebDavUrl(url: string): void {
  if (isInsecureRemoteUrl(url)) {
    throw new Error('WebDAV 服务器地址必须使用 https://，仅本机地址允许使用 http://');
  }
}

export function isWebDavConfigured(config: WebDavConfig): boolean {
  const url = config.url.trim();

  return /^https?:\/\/\S+/i.test(url) && !isInsecureRemoteUrl(url);
}

function assertConfigured(config: WebDavConfig): void {
  const url = config.url.trim();

  if (!/^https?:\/\/\S+/i.test(url)) {
    throw new Error('请先填写 WebDAV 服务器地址');
  }

  assertSecureWebDavUrl(url);
}

function buildBaseUrl(config: WebDavConfig): string {
  const base = config.url.trim().replace(/\/+$/, '');
  const directory = normalizeDirectory(config.directory);
  const path = splitDirectorySegments(directory)
    .map((segment) => encodeURIComponent(segment))
    .join('/');

  return path ? `${base}/${path}` : base;
}

function buildFileUrl(config: WebDavConfig, fileName: string): string {
  return `${buildBaseUrl(config)}/${encodeURIComponent(fileName)}`;
}

function buildHeaders(
  config: WebDavConfig,
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = { ...extra };

  if (config.username || config.secret) {
    headers.Authorization = `Basic ${base64Encode(`${config.username}:${config.secret}`)}`;
  }

  return headers;
}

interface RequestOptions {
  timeoutMs?: number;
  timeoutForResponse?: (response: Response) => number;
  timeoutMessage?: string;
}

async function request<T = Response>(
  url: string,
  init: RequestInit,
  consume?: (response: Response) => Promise<T>,
  options: RequestOptions = {},
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const armTimer = (timeoutMs: number) => {
    if (timer !== null) {
      clearTimeout(timer);
    }

    timer = setTimeout(() => controller.abort(), timeoutMs);
  };

  armTimer(options.timeoutMs ?? REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, { ...init, signal: controller.signal });

    if (options.timeoutForResponse) {
      armTimer(options.timeoutForResponse(response));
    }

    // 超时定时器要覆盖正文读取，不能只覆盖响应头
    return consume ? await consume(response) : (response as unknown as T);
  } catch (error) {
    const errorName =
      error && typeof error === 'object' && 'name' in error
        ? (error as { name?: unknown }).name
        : undefined;

    if (errorName === 'AbortError') {
      throw new Error(options.timeoutMessage ?? '请求超时，请检查服务器地址与网络');
    }

    throw error;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function assertStatus(status: number, action: string): void {
  if (status === 401 || status === 403) {
    throw new Error(`${action}失败：用户名或密码不正确`);
  }

  if (status === 404) {
    throw new Error(`${action}失败：远程目录或文件不存在`);
  }

  if (status < 200 || status >= 300) {
    throw new Error(`${action}失败（HTTP ${status}）`);
  }
}

function assertResponse(response: Response, action: string): void {
  assertStatus(response.status, action);
}

/** 读取响应体并强制 64MB 上限，避免超大远程备份占满内存 */
async function readResponseBytesWithLimit(response: Response): Promise<ArrayBuffer> {
  const declaredLength = Number(response.headers.get('content-length'));

  if (Number.isFinite(declaredLength) && declaredLength > MAX_BACKUP_ZIP_BYTES) {
    throw new Error('远程备份文件过大，无法下载');
  }

  const body = response.body;

  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          break;
        }

        if (!value) {
          continue;
        }

        total += value.byteLength;

        if (total > MAX_BACKUP_ZIP_BYTES) {
          try {
            await reader.cancel();
          } catch {
            // 取消失败时忽略，仍按超限报错
          }
          throw new Error('远程备份文件过大，无法下载');
        }

        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const merged = new Uint8Array(total);
    let offset = 0;

    chunks.forEach((chunk) => {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    });

    return merged.buffer;
  }

  const buffer = await response.arrayBuffer();

  if (buffer.byteLength > MAX_BACKUP_ZIP_BYTES) {
    throw new Error('远程备份文件过大，无法下载');
  }

  return buffer;
}

export interface WebDavTestResult {
  /** 远程目录是否已存在；不存在时上传会自动创建 */
  directoryExists: boolean;
}

function propfindDepthZero(url: string, config: WebDavConfig): Promise<Response> {
  return request(url, {
    method: 'PROPFIND',
    headers: buildHeaders(config, {
      Depth: '0',
      'Content-Type': 'application/xml; charset=utf-8',
    }),
    body: PROPFIND_BODY,
  });
}

/** 测试连接：先确认配置的根地址可达，再检查目标目录是否存在；可传入未保存的草稿配置 */
export async function testWebDavConnection(
  configOverride?: WebDavConfig,
): Promise<WebDavTestResult> {
  const config = configOverride ?? (await loadWebDavConfig());
  assertConfigured(config);

  if (typeof config.directory === 'string' && hasUnsafeDirectorySegment(config.directory)) {
    throw new Error('远程目录不能包含 . 或 .. 路径段');
  }

  const rootUrl = config.url.trim().replace(/\/+$/, '');
  const targetUrl = buildBaseUrl(config);
  const targetResponse = await propfindDepthZero(targetUrl, config);

  if (targetResponse.status !== 404) {
    assertResponse(targetResponse, '连接');
    return { directoryExists: true };
  }

  if (targetUrl === rootUrl) {
    throw new Error('连接失败：服务器地址不正确或路径不存在');
  }

  const rootResponse = await propfindDepthZero(rootUrl, config);

  if (rootResponse.status === 404) {
    throw new Error('连接失败：服务器地址不正确或路径不存在');
  }

  assertResponse(rootResponse, '连接');

  // 根地址可达而目标目录 404，表示目录尚未创建，上传时会自动创建
  return { directoryExists: false };
}

/** 逐级创建远程目录：配置成 readflow/backup 这类多级路径时不会因为父目录缺失失败 */
async function ensureRemoteDirectory(config: WebDavConfig): Promise<void> {
  const base = config.url.trim().replace(/\/+$/, '');
  const segments = splitDirectorySegments(normalizeDirectory(config.directory));
  let current = base;

  for (const segment of segments) {
    current = `${current}/${encodeURIComponent(segment)}`;

    const response = await request(current, {
      method: 'MKCOL',
      headers: buildHeaders(config),
    });

    // 已存在时服务端通常返回 405；部分服务会返回 301 或 200
    if (response.ok || response.status === 301 || response.status === 405) {
      continue;
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error('认证失败，请检查用户名与密码');
    }

    if (response.status === 409) {
      throw new Error('远程目录的上级目录不存在，请检查服务器地址是否正确');
    }

    throw new Error(`创建远程目录失败（HTTP ${response.status}）`);
  }
}

function uploadTimeoutForSize(size: number): number {
  const safeSize = Number.isFinite(size) && size > 0 ? size : 0;

  return Math.min(
    UPLOAD_MAX_TIMEOUT_MS,
    UPLOAD_BASE_TIMEOUT_MS + Math.ceil(safeSize / UPLOAD_MIN_BYTES_PER_SECOND) * 1000,
  );
}

async function removeRemoteFile(url: string, config: WebDavConfig): Promise<void> {
  try {
    await request(url, { method: 'DELETE', headers: buildHeaders(config) });
  } catch {
    // 清理失败不覆盖原始上传错误
  }
}

export async function uploadBackupToWebDav(file: { uri: string; fileName: string }): Promise<void> {
  const config = await loadWebDavConfig();
  assertConfigured(config);
  await ensureRemoteDirectory(config);

  const source = new File(file.uri);

  if (!source.exists) {
    throw new Error('找不到要上传的备份文件');
  }

  if (Number.isFinite(source.size) && source.size > MAX_BACKUP_ZIP_BYTES) {
    throw new Error('备份文件过大，无法上传到 WebDAV');
  }

  const fileUrl = buildFileUrl(config, file.fileName);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), uploadTimeoutForSize(source.size));
  let result: UploadResult;

  try {
    result = await source.upload(fileUrl, {
      httpMethod: 'PUT',
      uploadType: UploadType.BINARY_CONTENT,
      headers: buildHeaders(config, { 'Content-Type': 'application/zip' }),
      mimeType: 'application/zip',
      signal: controller.signal,
    });
  } catch (error) {
    await removeRemoteFile(fileUrl, config);
    const errorName =
      error && typeof error === 'object' && 'name' in error
        ? (error as { name?: unknown }).name
        : undefined;

    if (errorName === 'AbortError' || controller.signal.aborted) {
      throw new Error('上传超时，请检查网络后重试');
    }

    throw error;
  } finally {
    clearTimeout(timer);
  }

  if (result.status < 200 || result.status >= 300) {
    await removeRemoteFile(fileUrl, config);
    assertStatus(result.status, '上传备份');
  }
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function firstTag(block: string, tag: string): string | null {
  const pattern = new RegExp(
    `<(?:[a-z0-9]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[a-z0-9]+:)?${tag}>`,
    'i',
  );
  const match = pattern.exec(block);

  return match ? decodeXml(match[1]?.trim() ?? '') : null;
}

function decodeHrefName(href: string): string {
  const withoutTrailingSlash = href.replace(/\/+$/, '');

  try {
    return decodeURIComponent(withoutTrailingSlash);
  } catch {
    return withoutTrailingSlash;
  }
}

/** 列出远程目录里的 zip 备份，按文件名倒序（时间戳命名） */
export async function listWebDavBackups(): Promise<WebDavBackupEntry[]> {
  const config = await loadWebDavConfig();
  assertConfigured(config);

  const xml = await request(
    buildBaseUrl(config),
    {
      method: 'PROPFIND',
      headers: buildHeaders(config, {
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
      }),
      body: PROPFIND_BODY,
    },
    async (response) => {
      // 目录还不存在时视为没有备份，而不是让用户看到一条报错
      if (response.status === 404) {
        return null;
      }

      assertResponse(response, '读取备份列表');

      return response.text();
    },
  );

  if (xml === null) {
    return [];
  }
  const blocks = xml.match(/<(?:[a-z0-9]+:)?response\b[\s\S]*?<\/(?:[a-z0-9]+:)?response>/gi) ?? [];
  const seen = new Set<string>();
  const entries: WebDavBackupEntry[] = [];

  blocks.forEach((block) => {
    const href = firstTag(block, 'href');

    if (!href) {
      return;
    }

    const fileName = decodeHrefName(href).split('/').pop() ?? '';

    if (!/\.zip$/i.test(fileName) || seen.has(fileName)) {
      return;
    }

    seen.add(fileName);
    const sizeText = firstTag(block, 'getcontentlength');
    const size = sizeText ? Number(sizeText) : NaN;

    entries.push({
      fileName,
      size: Number.isFinite(size) ? size : null,
      modifiedAt: firstTag(block, 'getlastmodified'),
    });
  });

  return entries.sort((left, right) => right.fileName.localeCompare(left.fileName));
}

/** 清理上一次下载的临时备份，缓存目录只保留最近一份 */
function cleanupCachedDownloads(): void {
  try {
    const directory = new Directory(Paths.cache);

    if (!directory.exists) {
      return;
    }

    for (const entry of directory.list()) {
      const name = entry.uri.split('/').pop() ?? '';

      if (!name.startsWith(CACHE_FILE_PREFIX)) {
        continue;
      }

      try {
        entry.delete();
      } catch {
        // 单个文件删不掉不影响本次下载
      }
    }
  } catch {
    // 缓存目录异常时忽略，写入新文件不受影响
  }
}

/** 下载远程备份到本地缓存目录，返回可直接读取的 file:// 地址 */
export async function downloadWebDavBackup(fileName: string): Promise<string> {
  const config = await loadWebDavConfig();
  assertConfigured(config);

  const buffer = await request(
    buildFileUrl(config, fileName),
    {
      method: 'GET',
      headers: buildHeaders(config),
    },
    async (response) => {
      assertResponse(response, '下载备份');

      return readResponseBytesWithLimit(response);
    },
    {
      timeoutForResponse: (response) => {
        const declaredLength = Number(response.headers.get('content-length'));

        return Number.isFinite(declaredLength) && declaredLength > 0
          ? uploadTimeoutForSize(declaredLength)
          : UPLOAD_MAX_TIMEOUT_MS;
      },
      timeoutMessage: '下载超时，请检查网络后重试',
    },
  );

  const bytes = new Uint8Array(buffer);

  cleanupCachedDownloads();

  const target = new File(
    Paths.cache,
    `${CACHE_FILE_PREFIX}${Date.now()}-${sanitizeFileName(fileName)}`,
  );

  target.create({ overwrite: true });
  await target.write(bytes);

  return target.uri;
}
