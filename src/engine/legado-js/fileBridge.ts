/**
 * 书源脚本的文件、下载缓存与压缩包桥接。
 *
 * Legado 把下载与缓存文件放在私有 externalCache 目录，脚本传入的相对路径都
 * 相对该目录解析。ReadFlow 使用 expo-file-system 的 Paths.cache 作为缓存根，
 * 同步 API 直接完成读写；拒绝包含 `..` 或盘符的路径，避免越出缓存目录。
 */

import { Directory, File, Paths } from 'expo-file-system';

import { decodeBytesWithCharset, decodeResponseText } from '../network/charset';
import { readArchive, safeFilePath, type ArchiveReplay } from './archiveBridge';
import { md5Hex16 } from './crypto';
import { readOptionType, splitUrlOptions } from './urlOptions';

/**
 * 普通书源单个缓存文件的字节上限（缺口 109）。
 *
 * 脚本可以任意调用 java.downloadFile / java.cacheFile，缓存目录落在 Paths.cache，
 * 若不加限制，一本书的字体或图片资源就能把应用缓存撑到几十 MB 且用户无感知；
 * 超限按下载失败抛错，交给书源脚本自己的 try/catch 处理。
 */
export const FILE_BRIDGE_MAX_BYTES = 8 * 1024 * 1024;

/** 与其它应用缓存隔离，存储管理只清理此目录及已登记的下载文件。 */
export const FILE_BRIDGE_DIRECTORY = 'readflow-source-files';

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
  deleteCacheRecord?: (key: string) => void;
  archiveReplay?: ArchiveReplay;
  /** 重放时仅对本轮隐藏文件，成功后再删除。 */
  commitDelete?: (remove: () => void) => void;
  canWrite?: () => boolean;
  /** 单个文件的写入上限（字节），缺省 FILE_BRIDGE_MAX_BYTES；解释器按书源类型解析后传入 */
  maxBytes?: number;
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

function decodeFile(bytes: Uint8Array | null, charset?: unknown): string {
  if (!bytes) return '';
  if (charset == null) return decodeResponseText(bytes).text;
  const text = decodeBytesWithCharset(bytes, String(charset));
  if (text !== null) return text;
  const error = new Error(`不支持的字符集：${String(charset)}`);
  error.name = 'UnsupportedCharsetException';
  throw error;
}

/** 先校验长度再分配，避免大文件经过 number[] 中转。 */
function binaryBytes(hex: string, max: number): Uint8Array {
  if (hex.length > max * 2) throw new RangeError(`下载内容超过上限 ${describeByteLimit(max)}`);
  if (hex.length % 2 || /[^0-9a-f]/i.test(hex)) throw new TypeError('无效的十六进制数据');
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function createFileBridge(deps: FileBridgeDeps) {
  const maxBytes = deps.maxBytes ?? FILE_BRIDGE_MAX_BYTES;
  const replay = deps.archiveReplay ?? { decoded: [] };
  const removed = new Set<string>();
  const canWrite = () => deps.canWrite?.() !== false;
  const hidden = (path: string) => {
    for (const item of removed) if (path === item || path.startsWith(item + '/')) return true;
    return false;
  };

  // 缓存根还存有应用的音频、图片等。只允许访问文件桥登记的根文件和专用子目录。
  const physical = (path: string) => {
    if (
      /^[a-f0-9]{16}\.[a-zA-Z0-9]+$/.test(path) &&
      [downloadRecordKey(path), path.slice(0, 16)].some(
        (key) => readCacheRecordPath(deps.getCacheRecord(key)) === '/' + path,
      )
    )
      return path;
    return FILE_BRIDGE_DIRECTORY + '/' + path;
  };
  const info = (path: string) =>
    hidden(path)
      ? { exists: false, isDirectory: null }
      : Paths.info(Paths.join(Paths.cache, physical(path)));
  const readBytes = (path: string): Uint8Array | null => {
    const stat = info(path);
    if (!stat.exists) return null;
    if (stat.isDirectory) throw new Error('不能将目录作为文件读取');
    const file = resolveCacheFile(physical(path));
    if (file.size > maxBytes) throw new RangeError('文件内容超过上限');
    return file.bytesSync();
  };
  const pathOf = (value: unknown) => safeFilePath(String(value ?? '').trim());
  const list = (path: string) => {
    if (!info(path).isDirectory) return null;
    return new Directory(Paths.cache, physical(path))
      .list()
      .map((entry) => entry.name)
      .filter((name) => !hidden(path + '/' + name))
      .sort();
  };
  const remove = (path: string): boolean => {
    if (!canWrite()) return false;
    const stat = info(path);
    if (!stat.exists) return false;
    const target = physical(path);
    const commit = () => {
      if (!removed.has(path)) return;
      const entry = stat.isDirectory
        ? new Directory(Paths.cache, target)
        : resolveCacheFile(target);
      if (entry.exists) entry.delete();
      if (target === path) {
        deps.deleteCacheRecord?.(downloadRecordKey(path));
        if (readCacheRecordPath(deps.getCacheRecord(path.slice(0, 16))) === '/' + path) {
          deps.deleteCacheRecord?.(path.slice(0, 16));
        }
      }
    };
    removed.add(path);
    if (deps.commitDelete) deps.commitDelete(commit);
    else commit();
    return true;
  };
  const getFile = (value: unknown): Record<string, unknown> => {
    const path = pathOf(value);
    const name = path.slice(path.lastIndexOf('/') + 1);
    // 不向脚本泄露原生 File / Directory 或真实沙箱地址。
    return {
      name,
      path,
      getName: () => name,
      getPath: () => path,
      getAbsolutePath: () => '/' + path,
      toString: () => path,
      exists: () => info(path).exists,
      isFile: () => {
        const stat = info(path);
        return stat.exists && !stat.isDirectory;
      },
      isDirectory: () => info(path).isDirectory === true,
      length: () => (info(path).isDirectory === false ? resolveCacheFile(physical(path)).size : 0),
      list: () => list(path),
      listFiles: () => list(path)?.map((child) => getFile(path + '/' + child)) ?? null,
      delete: () => remove(path),
    };
  };
  const readTxtFile = (value: unknown, charset?: unknown) =>
    decodeFile(readBytes(pathOf(value)), charset);
  const readFile = (value: unknown) => {
    const bytes = readBytes(pathOf(value));
    return bytes ? Array.from(bytes) : null;
  };
  const getTxtInFolder = (value: unknown) => {
    if (!value || !canWrite()) return '';
    const path = pathOf(value);
    if (!info(path).isDirectory) return '';
    const texts: string[] = [];
    let remaining = maxBytes;
    const visit = (folder: string) => {
      for (const name of list(folder) ?? []) {
        const child = safeFilePath(folder + '/' + name);
        if (info(child).isDirectory) visit(child);
        else {
          const data = readBytes(child);
          if (!data) continue;
          remaining -= data.length;
          if (remaining < 0) throw new RangeError('目录内容超过上限');
          texts.push(decodeFile(data));
        }
      }
    };
    visit(path);
    remove(path);
    return texts.join('\n');
  };

  const unArchiveFile = (value: unknown): string => {
    if (!value || !canWrite()) return '';
    const path = pathOf(value);
    const bytes = readBytes(path);
    if (!bytes) {
      const error = new Error(`压缩文件不存在：${path}`);
      error.name = 'FileNotFoundException';
      throw error;
    }
    const entries = readArchive(bytes, maxBytes, replay);
    const folder = 'ArchiveTemp/' + md5Hex16(path.slice(path.lastIndexOf('/') + 1));
    const target = physical(folder);
    // 先写临时目录，条目冲突或写满时保留上次解包结果。
    const temp = new Directory(Paths.cache, target + '.tmp');
    if (temp.exists) temp.delete();
    temp.create({ intermediates: true });
    try {
      for (const [name, data] of entries) {
        if (data) writeCacheBytes(target + '.tmp/' + name, data, maxBytes);
        else new Directory(temp, name).create({ intermediates: true, idempotent: true });
      }
      const dir = new Directory(Paths.cache, target);
      if (dir.exists) dir.delete();
      temp.moveSync(dir);
    } catch (error) {
      if (temp.exists) temp.delete();
      throw error;
    }
    for (const item of removed)
      if (item === folder || item.startsWith(folder + '/')) removed.delete(item);
    return folder;
  };

  const archiveMember = (input: unknown, member: unknown) => {
    const source = String(input ?? '');
    const hex = /^https?:\/\//i.test(source) ? deps.requestBinary(source) : source;
    const path = safeFilePath(String(member ?? ''), true);
    return readArchive(binaryBytes(hex, maxBytes), maxBytes, replay, path).get(path) ?? null;
  };
  const archiveText = (input: unknown, member: unknown, charset?: unknown) =>
    decodeFile(archiveMember(input, member), charset);
  const archiveBytes = (input: unknown, member: unknown) => {
    const data = archiveMember(input, member);
    return data ? Array.from(data) : null;
  };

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
    const bytes = binaryBytes(deps.requestBinary(urlText), maxBytes);

    writeCacheBytes(`/${filename}`, bytes, maxBytes);
    removed.delete(filename);

    return filename;
  };

  const downloadFile = (url: unknown): string => {
    if (!canWrite()) return '';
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
    if (!canWrite()) return '';
    const urlText = String(url ?? '');
    const optionType = urlText ? readOptionType(splitUrlOptions(urlText).options) : null;

    if (!optionType || !/^[a-zA-Z0-9]+$/.test(optionType)) {
      return '';
    }

    const filename = `${md5Hex16(urlText)}.${optionType}`;
    const bytes = binaryBytes(String(content ?? ''), maxBytes);

    // 写新文件前先加载索引并完成孤儿清理，与 downloadFile 保持一致
    deps.ensureCacheLoaded();
    writeCacheBytes(`/${filename}`, bytes, maxBytes);
    removed.delete(filename);
    registerDownloadedFile(filename);

    return `/${filename}`;
  };

  const cacheFile = (urlStr: unknown, saveTime?: unknown): string => {
    if (!canWrite()) return '';
    const urlText = String(urlStr ?? '');

    if (!urlText.trim()) {
      return '';
    }

    const key = md5Hex16(urlText);
    const record = parseCacheRecord(deps.getCacheRecord(key));

    if (
      record &&
      !hidden(pathOf(record.path)) &&
      (record.expireAt <= 0 || hostDateNow() < record.expireAt)
    ) {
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

    return readCacheText(path);
  };

  const importScript = (path: unknown): string => {
    const target = String(path ?? '').trim();
    const content = target.startsWith('http') ? cacheFile(target) : readTxtFile(target);

    if (!content.trim()) {
      throw new Error(`${target} 内容获取失败或者为空`);
    }

    return content;
  };

  return {
    importScript,
    cacheFile,
    downloadFile,
    downloadFromContent,
    getFile,
    readFile,
    readTxtFile,
    getTxtInFolder,
    deleteFile: (path: unknown) => remove(pathOf(path)),
    unArchiveFile,
    unzipFile: unArchiveFile,
    unrarFile: unArchiveFile,
    un7zFile: unArchiveFile,
    getZipStringContent: archiveText,
    getRarStringContent: archiveText,
    get7zStringContent: archiveText,
    getZipByteArrayContent: archiveBytes,
    getRarByteArrayContent: archiveBytes,
    get7zByteArrayContent: archiveBytes,
  };
}

export type FileBridge = ReturnType<typeof createFileBridge>;
