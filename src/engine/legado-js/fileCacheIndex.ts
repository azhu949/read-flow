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

import { File, Paths } from 'expo-file-system';

import { cacheFileExists, deleteCacheFile, readCacheRecordPath } from './fileBridge';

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

function indexFile(): File {
  return new File(Paths.document, FILE_CACHE_INDEX_DIRECTORY, FILE_CACHE_INDEX_FILE);
}

function parseIndexEntries(value: unknown): [string, string][] {
  if (typeof value !== 'object' || value === null) {
    return [];
  }

  const list = (value as { records?: unknown }).records;

  if (!Array.isArray(list)) {
    return [];
  }

  const entries: [string, string][] = [];

  list.forEach((item) => {
    if (
      Array.isArray(item) &&
      typeof item[0] === 'string' &&
      item[0] &&
      typeof item[1] === 'string' &&
      item[1]
    ) {
      entries.push([item[0], item[1]]);
    }
  });

  return entries;
}

/** 把索引整体写回磁盘：先写同目录临时文件，再原子替换，避免中断时留下空文件或半截 JSON */
function persistRecords(target: Map<string, string>): void {
  try {
    const temp = new File(
      Paths.document,
      FILE_CACHE_INDEX_DIRECTORY,
      `${FILE_CACHE_INDEX_FILE}.tmp`,
    );

    temp.create({ overwrite: true, intermediates: true });
    temp.writeSync(JSON.stringify({ version: 1, records: [...target.entries()] }));
    temp.moveSync(indexFile(), { overwrite: true });
  } catch {
    // 文档目录不可写或磁盘已满：索引停留在旧版本，下一次写入时再落盘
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

function loadRecords(): Map<string, string> {
  const loaded = new Map<string, string>();
  let storedCount = 0;
  let indexReadable = false;

  try {
    const file = indexFile();

    if (file.exists) {
      const parsed: unknown = JSON.parse(file.textSync());
      const recordsField =
        typeof parsed === 'object' && parsed !== null
          ? (parsed as { records?: unknown }).records
          : undefined;

      // 必须是带 records 数组的对象才视为可读索引；结构异常不能按空索引触发清理
      if (Array.isArray(recordsField)) {
        const entries = parseIndexEntries(parsed);

        storedCount = entries.length;
        indexReadable = true;

        entries.forEach(([key, value]) => {
          // 重复键只保留首次出现的位置，与 Map 的写入顺序一致
          if (loaded.has(key)) {
            return;
          }

          const path = readCacheRecordPath(value);

          // 缓存目录可能被系统清理：文件已不存在的记录视为失效，不再保留
          if (path && cacheFileExists(path)) {
            loaded.set(key, value);
          }
        });
      }
    }
  } catch {
    // 索引损坏或不可读按空索引处理，但不执行孤儿清理，避免误删仍有效的缓存文件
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
