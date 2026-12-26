import { readRar, sniffRar } from '@hy-sde-org/dsh-fs-archive/rar';
import { readSevenZip, sniffSevenZip } from '@hy-sde-org/dsh-fs-archive/sevenzip';
import { unzipSync } from 'fflate';

const MAX_ENTRIES = 2048;
const MAX_PATH = 1024;

type Entries = Map<string, Uint8Array | null>;

export class PendingArchive extends Error {}

export interface ArchiveReplay {
  decoded: { input: Uint8Array; entries?: Entries; error?: unknown }[];
  pending?: () => Promise<void>;
}

export function safeFilePath(path: string, member = false): string {
  const raw = path.replace(/\\/g, '/');
  const parts = raw.split('/').filter((part) => part && part !== '.');
  if (
    !parts.length ||
    raw.length > MAX_PATH ||
    parts.length > 32 ||
    (member && raw.startsWith('/')) ||
    raw.startsWith('//') ||
    parts.some((part) => part === '..' || /[:%?#\0]/.test(part) || !part.trim())
  ) {
    const error = new Error('非法路径');
    error.name = 'SecurityException';
    throw error;
  }
  return parts.join('/');
}

function validateSize(size: number, max: number) {
  if (!Number.isSafeInteger(size) || size < 0 || size > max) {
    throw new RangeError('压缩包解压内容超过上限');
  }
}

function readZip(bytes: Uint8Array, max: number, member?: string): Entries {
  const metadata = new Map<string, { path: string; size: number }>();
  const entries: Entries = new Map();
  let remaining = max;
  let count = 0;
  const files = unzipSync(bytes, {
    filter(file) {
      if (++count > MAX_ENTRIES) throw new RangeError('压缩包条目超过上限');
      if (member !== undefined && file.name !== member) return false;
      const path = safeFilePath(file.name, true);
      if (entries.has(path)) throw new Error('压缩包条目重名');
      if (((file.attrs >>> 16) & 0xf000) === 0xa000) throw new Error('不支持压缩包链接');
      entries.set(path, null);
      if (file.name.endsWith('/')) return false;
      validateSize(file.originalSize, remaining);
      if (file.compression === 0 && file.size !== file.originalSize) {
        throw new Error('ZIP 条目大小不符');
      }
      remaining -= file.originalSize;
      metadata.set(file.name, { path, size: file.originalSize });
      return true;
    },
  });
  for (const [name, { path, size }] of metadata) {
    const data = files[name];
    if (!(data instanceof Uint8Array) || data.length !== size) throw new Error('ZIP 条目大小不符');
    entries.set(path, data);
  }
  return entries;
}

/** 仅加载独立的内存解码器。不要引入依赖 Node 文件系统的包主入口。 */
async function decodeArchive(bytes: Uint8Array, max: number): Promise<Entries> {
  const reader = sniffSevenZip(bytes) ? readSevenZip : readRar;
  const index = await reader(
    {
      size: bytes.length,
      async read(start, end) {
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 0 ||
          end < start ||
          end > bytes.length
        )
          throw new Error('压缩包数据不完整');
        return bytes.subarray(start, end);
      },
    },
    {
      limits: {
        maxEntries: MAX_ENTRIES,
        maxMemberSize: max,
        maxInMemorySize: 4 * max,
        maxStreamSize: max,
        maxIndexSize: max,
        maxPathBytes: MAX_PATH,
        maxLinkDepth: 0,
      },
    },
  );
  const entries: Entries = new Map();
  let remaining = max;
  for (const item of index) {
    const path = safeFilePath(item.path, true);
    if (entries.has(path)) throw new Error('压缩包条目重名');
    if (item.isDirectory) {
      entries.set(path, null);
      continue;
    }
    if (item.storage?.type !== 'member') throw new Error('不支持压缩包链接');
    validateSize(item.size, remaining);
    remaining -= item.size;
    const data = await item.storage.source.read(item.size, path);
    if (data.length !== item.size) throw new Error('压缩包条目大小不符');
    entries.set(path, data);
  }
  return entries;
}

/** 脚本只能看到同步结果。异步解码在退出脚本作用域后执行，错误也在原调用点重放。 */
export function readArchive(
  bytes: Uint8Array,
  max: number,
  replay: ArchiveReplay,
  member?: string,
): Entries {
  validateSize(bytes.length, max);
  if (!sniffRar(bytes) && !sniffSevenZip(bytes)) return readZip(bytes, max, member);
  const hit = replay.decoded.find(
    ({ input }) => input.length === bytes.length && input.every((byte, i) => byte === bytes[i]),
  );
  if (hit) {
    if (hit.entries) return hit.entries;
    throw hit.error;
  }
  if (!replay.pending) {
    // 缓存必须保留到脚本结束才能稳定重放。限制同次运行持有的归档和解包字节总量。
    let remaining = max * 2 - bytes.length;
    for (const item of replay.decoded) {
      remaining -= item.input.length;
      item.entries?.forEach((data) => {
        remaining -= data?.length ?? 0;
      });
    }
    validateSize(remaining, max * 2);
    replay.pending = async () => {
      try {
        const entries = await decodeArchive(bytes, max);
        entries.forEach((data) => {
          remaining -= data?.length ?? 0;
        });
        validateSize(remaining, max * 2);
        replay.decoded.push({ input: bytes, entries });
      } catch (error) {
        replay.decoded.push({ input: bytes, error });
      }
    };
  }
  throw new PendingArchive();
}
