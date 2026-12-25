/**
 * 书源脚本的文件桥接（java.importScript / java.cacheFile / java.downloadFile）。
 *
 * Legado 把下载与缓存文件放在私有 externalCache 目录，脚本传入的相对路径都
 * 相对该目录解析。ReadFlow 使用 expo-file-system 的 Paths.cache 作为缓存根，
 * 同步 API 直接完成读写；拒绝包含 `..` 或盘符的路径，避免越出缓存目录。
 */

import { File, Paths } from 'expo-file-system';

import { decodeResponseText } from '../network/charset';
import { md5Hex16 } from './crypto';
import { hexToBytes } from './encoding';
import { readOptionType, splitUrlOptions } from './urlOptions';

/**
 * 普通书源单个缓存文件的字节上限（缺口 109）。
 *
 * 脚本可以任意调用 java.downloadFile / java.cacheFile，缓存目录落在 Paths.cache，
 * 若不加限制，一本书的字体或图片资源就能把应用缓存撑到几十 MB 且用户无感知；
 * 超限按下载失败抛错，交给书源脚本自己的 try/catch 处理。
 */
export const FILE_BRIDGE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * 文件书源（bookSourceType 为 3）的文件桥上限。
 *
 * 文件书源下载的是 zip / txt 等正文文件，8MB 会直接失败；参考实现下载无上限，
 * 这里放宽到 32MB，由解释器按书源类型经 deps.maxBytes 传入，其它类型保持 8MB。
 */
export const FILE_BRIDGE_FILE_SOURCE_MAX_BYTES = 32 * 1024 * 1024;

/** 字节上限写成 MB，供错误信息展示实际上限 */
function describeByteLimit(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))}MB`;
}

/**
 * 宿主真实时钟（缺口 62）：脚本执行窗口内 globalThis.Date 会被冻结为确定性版本，
 * 文件缓存的过期判断必须继续使用宿主真实时间。
 */
const hostDateNow = Date.now.bind(Date);

export interface FileBridgeDeps {
  /** 以二进制方式请求地址，返回响应字节的十六进制字符串 */
  requestBinary: (url: string) => string;
  log?: (message: string) => void;
  getCacheRecord: (key: string) => unknown;
  setCacheRecord: (key: string, value: string) => void;
  /** 触发缓存索引加载（含孤儿清理），必须在写出新缓存文件之前调用 */
  ensureCacheLoaded: () => void;
  /** 单个文件的写入上限（字节），缺省 FILE_BRIDGE_MAX_BYTES；解释器按书源类型解析后传入 */
  maxBytes?: number;
}

export interface FileBridge {
  importScript: (path: unknown) => string;
  cacheFile: (urlStr: unknown, saveTime?: unknown) => string;
  downloadFile: (url: unknown) => string;
  downloadFromContent: (content: unknown, url: unknown) => string;
}

interface CacheRecord {
  path: string;
  expireAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 对齐 UrlUtil.getSuffix：取最后一个 / 后、去掉 ? 与 #、最后一个 . 后的后缀；非法回退 ext */
function getSuffix(rawUrl: string): string {
  const { url } = splitUrlOptions(rawUrl);
  const filePart = url.slice(url.lastIndexOf('/') + 1);
  const withoutQuery = filePart.split('?')[0]?.split('#')[0] ?? '';
  const dot = withoutQuery.lastIndexOf('.');
  const suffix = dot >= 0 ? withoutQuery.slice(dot + 1) : '';

  return suffix.length > 0 && suffix.length <= 5 && /^[a-zA-Z0-9]+$/.test(suffix) ? suffix : 'ext';
}

/** 缓存根目录下的相对路径转 File；越界路径按 Legado 抛「非法路径」 */
function resolveCacheFile(relativePath: string): File {
  const raw = String(relativePath ?? '').trim();

  if (!raw || /^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('\\\\') || raw.includes('\0')) {
    throw new Error('非法路径');
  }

  const normalized = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalized.split('/').filter((segment) => segment.length > 0 && segment !== '.');

  if (segments.length === 0 || segments.some((segment) => segment === '..')) {
    throw new Error('非法路径');
  }

  return new File(Paths.cache, ...segments);
}

function rememberFile(file: File): void {
  file.create({ overwrite: true, intermediates: true });
}

/** 删除缓存根目录下的文件；不存在或不可删除时忽略（expo-file-system 的 delete 会抛错） */
export function deleteCacheFile(relativePath: string): void {
  const raw = String(relativePath ?? '').trim();

  if (!raw) {
    return;
  }

  try {
    const file = resolveCacheFile(raw);

    if (file.exists) {
      file.delete();
    }
  } catch {
    // 路径非法、文件已被系统清理或占用：都按已失效处理
  }
}

/** 缓存文件是否仍然存在；缓存目录可能被系统清理，命中索引前必须重新校验 */
export function cacheFileExists(relativePath: string): boolean {
  try {
    return resolveCacheFile(relativePath).exists;
  } catch {
    return false;
  }
}

/** 从缓存记录 JSON 中取出文件相对路径，供淘汰时同步删除磁盘文件 */
export function readCacheRecordPath(value: unknown): string | null {
  const record = parseCacheRecord(value);

  return record ? record.path : null;
}

function writeCacheBytes(relativePath: string, bytes: Uint8Array, maxBytes: number): void {
  if (bytes.length > maxBytes) {
    throw new Error(`下载内容超过上限 ${describeByteLimit(maxBytes)}，已放弃缓存`);
  }

  const file = resolveCacheFile(relativePath);

  try {
    if (file.exists) {
      file.delete();
    }
  } catch {
    // 删除旧文件失败时交给 create(overwrite) 覆盖
  }

  rememberFile(file);

  if (bytes.length > 0) {
    file.writeSync(bytes);
  }
}

function readCacheBytes(relativePath: string): Uint8Array | null {
  try {
    const file = resolveCacheFile(relativePath);

    if (!file.exists) {
      return null;
    }

    return file.bytesSync();
  } catch {
    return null;
  }
}

function readCacheText(relativePath: string, charsetName?: string): string {
  const bytes = readCacheBytes(relativePath);

  if (!bytes) {
    return '';
  }

  return decodeResponseText(bytes, charsetName ? { charset: charsetName } : {}).text;
}

function parseCacheRecord(value: unknown): CacheRecord | null {
  if (typeof value !== 'string' || !value) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(value);

    if (isRecord(parsed) && typeof parsed.path === 'string') {
      return {
        path: parsed.path,
        expireAt: typeof parsed.expireAt === 'number' ? parsed.expireAt : 0,
      };
    }
  } catch {
    // 非 JSON 记录忽略，重新下载
  }

  return null;
}

/** java.downloadFile 产物的索引键：与 cacheFile 的 md5 键区分，避免影响 cacheFile 的过期判断 */
function downloadRecordKey(filename: string): string {
  return `file:${filename}`;
}

export function createFileBridge(deps: FileBridgeDeps): FileBridge {
  const maxBytes = deps.maxBytes ?? FILE_BRIDGE_MAX_BYTES;
  const cacheText = (path: unknown): string => readCacheText(String(path ?? ''));

  /** 登记 downloadFile 产物，供孤儿清理识别；键与 cacheFile 的 md5 键区分，不影响其过期语义 */
  const registerDownloadedFile = (filename: string): void => {
    deps.setCacheRecord(
      downloadRecordKey(filename),
      JSON.stringify({ path: `/${filename}`, expireAt: 0 }),
    );
  };

  /** 请求并写入缓存文件，返回文件名；不读写索引，调用方负责在写前加载索引 */
  const writeUrlFile = (urlText: string): string => {
    const { options } = splitUrlOptions(urlText);
    const optionType = readOptionType(options);
    const type = optionType && /^[a-zA-Z0-9]+$/.test(optionType) ? optionType : getSuffix(urlText);
    const filename = `${md5Hex16(urlText)}.${type}`;
    const bytes = hexToBytes(deps.requestBinary(urlText));

    writeCacheBytes(`/${filename}`, bytes, maxBytes);

    return filename;
  };

  const downloadFile = (url: unknown): string => {
    const urlText = String(url ?? '');

    if (!urlText.trim()) {
      return '';
    }

    // 写新文件前先加载索引并完成孤儿清理，否则写出后登记时触发的清理会误删刚写出的文件
    deps.ensureCacheLoaded();
    const filename = writeUrlFile(urlText);
    registerDownloadedFile(filename);

    return `/${filename}`;
  };

  /** 已废弃的 downloadFile(contentHex, url) 重载：仅 URL 选项带 type 时写入十六进制内容 */
  const downloadFromContent = (content: unknown, url: unknown): string => {
    const urlText = String(url ?? '');
    const optionType = urlText ? readOptionType(splitUrlOptions(urlText).options) : null;

    if (!optionType || !/^[a-zA-Z0-9]+$/.test(optionType)) {
      return '';
    }

    const filename = `${md5Hex16(urlText)}.${optionType}`;
    const bytes = hexToBytes(String(content ?? ''));

    // 写新文件前先加载索引并完成孤儿清理，与 downloadFile 保持一致
    deps.ensureCacheLoaded();
    writeCacheBytes(`/${filename}`, bytes, maxBytes);
    registerDownloadedFile(filename);

    return `/${filename}`;
  };

  const cacheFile = (urlStr: unknown, saveTime?: unknown): string => {
    const urlText = String(urlStr ?? '');

    if (!urlText.trim()) {
      return '';
    }

    const key = md5Hex16(urlText);
    const record = parseCacheRecord(deps.getCacheRecord(key));

    if (record && (record.expireAt <= 0 || hostDateNow() < record.expireAt)) {
      const bytes = readCacheBytes(record.path);

      if (bytes) {
        return decodeResponseText(bytes).text;
      }
    }

    // 上方 getCacheRecord 已触发索引加载与孤儿清理，这里直接写文件再登记 cacheFile 记录
    const path = `/${writeUrlFile(urlText)}`;

    deps.log?.(`首次下载 ${urlText} >> ${path}`);

    const seconds = Number(saveTime);
    const expireAt = Number.isFinite(seconds) && seconds > 0 ? hostDateNow() + seconds * 1000 : 0;

    deps.setCacheRecord(key, JSON.stringify({ path, expireAt }));

    return cacheText(path);
  };

  const importScript = (path: unknown): string => {
    const target = String(path ?? '').trim();
    const content = target.startsWith('http') ? cacheFile(target) : cacheText(target);

    if (!content.trim()) {
      throw new Error(`${target} 内容获取失败或者为空`);
    }

    return content;
  };

  return { importScript, cacheFile, downloadFile, downloadFromContent };
}
