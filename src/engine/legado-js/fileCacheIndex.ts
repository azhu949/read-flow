/**
 * java.cacheFile 下载缓存索引的持久化（缺口 106）。
 *
 * 索引原先只放在进程内的 Map：冷启动后索引为空，同一地址会重新下载，留在
 * Paths.cache 的旧文件再也不会被删除，缓存目录只增不减。
 *
 * 现在索引落到文档目录下的小 JSON 文件（缓存目录可能被系统清理，索引不能放在
 * 那里），进程内首次访问时读取：
 *
 * 1. 逐条校验缓存文件仍然存在，文件已被系统清理的记录直接丢弃；
 * 2. 随后清理缓存根目录下不在索引里的 `<md5>.<ext>` 文件，只认这一种命名形态，
 *    其它文件与子目录不动。
 *
 * 记录值仍是 fileBridge 解析的缓存记录 JSON（`{ path, expireAt }`），过期语义由
 * fileBridge 按记录里的 expireAt 判断。保存时按插入顺序整体重写，维持「超过上限
 * 淘汰最早写入的记录并删除其文件」的语义。索引文件损坏时按空索引处理，此时不执行
 * 孤儿清理，避免把仍可用的缓存文件全部删除；索引与 java.downloadFile 产物共用同一索引，
 * 下载产物以独立键登记，写新缓存文件前先触发索引加载与清理。
 */

import { Directory, File, Paths } from 'expo-file-system';

import {
  cacheFileExists,
  deleteCacheFile,
  FILE_BRIDGE_DIRECTORY,
  readCacheRecordPath,
} from './fileBridge';

/** 索引条数上限，超出后按插入顺序淘汰最旧记录，避免索引文件与缓存目录无界增长 */
export const FILE_CACHE_RECORD_LIMIT = 512;

/** 索引文件所在位置：文档目录不会被系统清理，缓存目录可能被清理 */
const FILE_CACHE_INDEX_DIRECTORY = 'cache-index';
const FILE_CACHE_INDEX_FILE = 'file-cache-index.json';

/**
 * 文件桥生成的缓存文件命名形态：<md5Encode16>.<ext>（16 位十六进制 + 后缀），
 * 孤儿清理只处理这种文件
 */
const CACHE_FILE_NAME_PATTERN = /^[0-9a-f]{16}\.[a-zA-Z0-9]+$/;

/** 进程内索引（md5 键 → 缓存记录 JSON）；首次访问时从磁盘加载 */
let records: Map<string, string> | null = null;

function indexFile(temporary = false): File {
  const name = temporary ? `${FILE_CACHE_INDEX_FILE}.tmp` : FILE_CACHE_INDEX_FILE;
  return new File(Paths.document, FILE_CACHE_INDEX_DIRECTORY, name);
}

/** 只认文件桥写出的 /文件名 及对应的 cacheFile 或 downloadFile 键，不规范化任意路径。 */
function indexedFileName(key: string, value: string): string | null {
  const path = readCacheRecordPath(value);
  if (!path?.startsWith('/')) {
    return null;
  }

  const name = path.slice(1);
  return CACHE_FILE_NAME_PATTERN.test(name) && (key === name.slice(0, 16) || key === `file:${name}`)
    ? name
    : null;
}

function parseIndexEntries(text: string) {
  const entries: [string, string][] = [];
  let index: { version?: unknown; records?: unknown } | null;

  try {
    index = JSON.parse(text);
  } catch {
    return { entries, invalid: true };
  }

  if (index?.version !== 1 || !Array.isArray(index.records)) {
    return { entries, invalid: true };
  }

  for (const item of index.records) {
    if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string') {
      entries.push([item[0], item[1]]);
    }
  }

  return { entries, invalid: entries.length !== index.records.length };
}

/** 把索引整体写回磁盘：先写同目录临时文件，再原子替换，避免中断时留下空文件或半截 JSON */
function persistRecords(target: Map<string, string>): boolean {
  try {
    const temp = indexFile(true);

    temp.create({ overwrite: true, intermediates: true });
    temp.writeSync(JSON.stringify({ version: 1, records: [...target.entries()] }));
    temp.moveSync(indexFile(), { overwrite: true });
    return true;
  } catch {
    // 文档目录不可写或磁盘已满：索引停留在旧版本，下一次写入时再落盘
    return false;
  }
}

/** 删除缓存根目录下不在索引里的 <md5>.<ext> 文件；其它文件与子目录不动 */
function cleanupOrphanCacheFiles(indexed: Map<string, string>): void {
  const indexedNames = new Set<string>();

  indexed.forEach((value) => {
    const path = readCacheRecordPath(value);

    if (path) {
      indexedNames.add(path.slice(path.lastIndexOf('/') + 1));
    }
  });

  try {
    const root = Paths.cache;

    if (!root.exists) {
      return;
    }

    root.list().forEach((entry) => {
      if (
        !(entry instanceof File) ||
        indexedNames.has(entry.name) ||
        !CACHE_FILE_NAME_PATTERN.test(entry.name)
      ) {
        return;
      }

      try {
        entry.delete();
      } catch {
        // 文件被占用时跳过，下次冷启动继续清理
      }
    });
  } catch {
    // 缓存目录不可读时跳过清理，不影响索引使用
  }
}

/**
 * 存储管理只取快照，不走 ensureRecords（会清孤儿、写回索引）。落盘中断后，
 * 主索引、临时索引和内存可能各有独有记录；同一文件的两个桥接键只计一次。
 */
function readFileCacheSnapshot() {
  const indexes: File[] = [];
  const files = new Map<string, Map<string, string>>();
  let invalidIndex = false;
  let readFailures = 0;

  const collect = (value: string, key: string) => {
    const name = indexedFileName(key, value);
    if (!name) {
      invalidIndex = true;
      return;
    }

    const entries = files.get(name) ?? new Map<string, string>();
    entries.set(key, value);
    files.set(name, entries);
  };

  for (const temporary of [false, true]) {
    try {
      const file = indexFile(temporary);
      if (file.exists) {
        indexes.push(file);
        const { entries, invalid } = parseIndexEntries(file.textSync());
        invalidIndex ||= invalid;
        for (const [key, value] of entries) {
          collect(value, key);
        }
      }
    } catch {
      // I/O 失败不同于已确认损坏的 JSON：保留原索引，避免丢失暂时不可读的记录。
      readFailures += 1;
    }
  }

  records?.forEach(collect);
  return { indexes, files, invalidIndex, readFailures };
}

function fileBytes(file: File): number {
  const size = file.size;
  return Number.isFinite(size) && size > 0 ? size : 0;
}

/** 仅遍历文件桥专用目录，不枚举应用缓存根目录。 */
function measureExtractedFiles(root: Directory) {
  let bytes = 0;
  let count = 0;
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop();
    if (!directory?.exists) continue;
    for (const entry of directory.list()) {
      if (entry instanceof Directory) pending.push(entry);
      else {
        count += 1;
        bytes += fileBytes(entry);
      }
    }
  }
  return { count, bytes };
}

export function measureFileBridgeCache(): { count: number; bytes: number } {
  const { indexes, files } = readFileCacheSnapshot();
  let count = 0;
  let bytes = 0;

  for (const entry of [...indexes, ...files.keys()]) {
    try {
      const file = typeof entry === 'string' ? new File(Paths.cache, entry) : entry;
      if (file.exists) {
        count += 1;
        bytes += fileBytes(file);
      }
    } catch {
      // 单个文件不可读不影响其余统计。
    }
  }

  try {
    const extracted = measureExtractedFiles(new Directory(Paths.cache, FILE_BRIDGE_DIRECTORY));
    count += extracted.count;
    bytes += extracted.bytes;
  } catch {
    // 临时目录不可读时仍保留索引统计。
  }
  return { count, bytes };
}

/** 同步清理，不让文件桥在快照与更新内存之间写入新记录。 */
export function clearFileBridgeCache() {
  const { indexes, files, invalidIndex, readFailures } = readFileCacheSnapshot();
  const result = { removed: 0, bytes: 0, failed: readFailures, invalidIndex };
  if (readFailures > 0) {
    return result;
  }

  const remaining = new Map<string, string>();
  try {
    const directory = new Directory(Paths.cache, FILE_BRIDGE_DIRECTORY);
    if (directory.exists) {
      const extracted = measureExtractedFiles(directory);
      directory.delete();
      result.removed += extracted.count;
      result.bytes += extracted.bytes;
    }
  } catch {
    result.failed += 1;
  }
  const remove = (entry: File | string): boolean => {
    try {
      const file = typeof entry === 'string' ? new File(Paths.cache, entry) : entry;
      if (!file.exists) {
        return true;
      }

      const size = fileBytes(file);
      file.delete();
      if (!file.exists) {
        result.removed += 1;
        result.bytes += size;
        return true;
      }
    } catch {
      // 文件被占用或无法确认删除成功，不计入释放空间。
    }
    result.failed += 1;
    return false;
  };

  for (const [name, entries] of files) {
    if (!remove(name)) {
      entries.forEach((value, key) => remaining.set(key, value));
    }
  }
  records = remaining;

  if (remaining.size === 0) {
    indexes.forEach(remove);
  } else {
    // 仍被占用的文件保留索引以便重试；只计重写前后的净变化，不能把整个索引算作已释放。
    try {
      const before = indexes.reduce((sum, file) => sum + fileBytes(file), 0);
      const saved = persistRecords(remaining);
      const retained = [indexFile(), indexFile(true)].filter((file) => file.exists);
      const after = retained.reduce((sum, file) => sum + fileBytes(file), 0);
      const change = before - after;

      if (saved) {
        result.removed += Math.max(0, indexes.length - retained.length);
      } else {
        result.failed += 1;
      }
      // 写入失败时只扣除临时文件新增的占用，不把写到一半的索引缩小计作清理成功。
      result.bytes = Math.max(0, result.bytes + (saved ? change : Math.min(0, change)));
    } catch {
      result.failed += 1;
    }
  }

  return result;
}

function loadRecords(): Map<string, string> {
  const loaded = new Map<string, string>();
  let storedCount = 0;
  let indexReadable = false;

  try {
    const file = indexFile();

    if (file.exists) {
      const { entries, invalid } = parseIndexEntries(file.textSync());
      storedCount = entries.length;
      indexReadable = !invalid;

      for (const [key, value] of entries) {
        const name = indexedFileName(key, value);
        if (!name) {
          indexReadable = false;
          continue;
        }

        // 重复键只保留首次出现的位置；已被系统清理的文件不再保留。
        if (!loaded.has(key) && cacheFileExists(name)) {
          loaded.set(key, value);
        }
      }
    }
  } catch {
    // 索引损坏或不可读按空索引处理，但不执行孤儿清理，避免误删仍有效的缓存文件
    indexReadable = false;
  }

  // 只在索引成功读取时清理孤儿文件：索引缺失或损坏时无法判断哪些文件仍被使用
  if (indexReadable) {
    cleanupOrphanCacheFiles(loaded);
  }

  // 丢弃过记录时把校验后的索引写回，避免失效记录反复参与加载校验
  if (indexReadable && storedCount !== loaded.size) {
    persistRecords(loaded);
  }

  return loaded;
}

function ensureRecords(): Map<string, string> {
  if (!records) {
    records = loadRecords();
  }

  return records;
}

/** 提前加载索引并完成孤儿清理：写新缓存文件前调用，避免刚写出的文件被当成孤儿删除 */
export function ensureFileCacheLoaded(): void {
  ensureRecords();
}

/** 读取缓存记录；进程内首次访问触发索引加载与孤儿文件清理 */
export function getFileCacheRecord(key: string): string | undefined {
  return ensureRecords().get(key);
}

/**
 * 写入缓存记录并落盘。
 *
 * 重写已有记录只刷新插入顺序、不触发淘汰，避免把刚写入的缓存文件删掉；
 * 条数达到上限时淘汰最早写入的记录，并同步删除它指向的磁盘文件。
 */
export function setFileCacheRecord(key: string, value: string): void {
  const target = ensureRecords();

  if (target.has(key)) {
    target.delete(key);
    target.set(key, value);
    persistRecords(target);
    return;
  }

  if (target.size >= FILE_CACHE_RECORD_LIMIT) {
    const oldest = target.keys().next();

    if (!oldest.done && oldest.value !== key) {
      const evictedPath = readCacheRecordPath(target.get(oldest.value));

      target.delete(oldest.value);

      // 淘汰记录时同步删掉磁盘文件，否则缓存索引只清记录、缓存目录会一直膨胀
      if (evictedPath) {
        deleteCacheFile(evictedPath);
      }
    }
  }

  target.set(key, value);
  persistRecords(target);
}

/** 删除缓存记录并落盘；缓存文件本身由调用方按记录里的路径删除 */
export function deleteFileCacheRecord(key: string): void {
  const target = ensureRecords();

  if (target.delete(key)) {
    persistRecords(target);
  }
}
