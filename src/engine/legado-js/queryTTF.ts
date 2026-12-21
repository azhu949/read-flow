/**
 * TrueType 字体轮廓查询，移植自 Legado 的 model/analyzeRule/QueryTTF.java。
 *
 * 只解析 TrueType 的 glyf 轮廓表，用于 java.replaceFont 按字形轮廓替换错字；
 * CFF/OTF 字体没有 glyf 表，映射为空。轮廓字符串是内部格式，只保证同一实现内
 * 查询与反查一致（简单字形为 `x,y|x,y`，复合字形为组件列表）。
 */

import { sha256Bytes } from './crypto';
import { base64DecodeToBytes, bytesToHex, hexToBytes, utf8Encode } from './encoding';

const BLANK_UNICODES = new Set([
  0x0009, 0x0020, 0x00a0, 0x2002, 0x2003, 0x2007, 0x200a, 0x200b, 0x200c, 0x200d, 0x202f, 0x205f,
]);

/** 缓存保留的字体份数上限：CJK 字体单份轮廓就有数 MB 字符串，份数过多会推高常驻内存 */
const TTF_CACHE_LIMIT = 2;

/** 缓存预算（按 UTF-16 码元折算）超出后淘汰最久未用的字体 */
const TTF_CACHE_CHAR_BUDGET = 4 * 1024 * 1024;

/** 单个 cmap 子表的处理预算（分段数 + 码位数）：BMP 只有 0x10000 个码位，预留分段与重叠余量 */
const CMAP_SUBTABLE_BUDGET = 0x20000;

/** 整份字体所有 cmap 子表累计处理预算，可覆盖多个平台/编码的重复子表 */
const CMAP_FONT_BUDGET = CMAP_SUBTABLE_BUDGET * 4;

interface CmapBudget {
  remaining: number;
}

/** 扣除 cmap 解析预算；超出上限说明字体异常或恶意，抛错后由 queryTTF 按解析失败返回 null */
function consumeCmapBudget(budget: CmapBudget, subtableUsed: number, count: number): number {
  if (count > CMAP_SUBTABLE_BUDGET - subtableUsed || count > budget.remaining) {
    throw new Error('cmap 码点处理量超出解析上限');
  }

  budget.remaining -= count;
  return subtableUsed + count;
}

interface TableRecord {
  offset: number;
  length: number;
}

interface GlyphReader {
  uint8(offset: number): number;
  int8(offset: number): number;
  uint16(offset: number): number;
  int16(offset: number): number;
  uint32(offset: number): number;
}

function createReader(data: Uint8Array): GlyphReader {
  return {
    uint8: (offset) => (offset >= 0 && offset < data.length ? (data[offset] ?? 0) : 0),
    int8: (offset) => {
      const value = offset >= 0 && offset < data.length ? (data[offset] ?? 0) : 0;
      return value & 0x80 ? value - 0x100 : value;
    },
    uint16: (offset) => {
      if (offset < 0 || offset + 2 > data.length) {
        return 0;
      }

      return ((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0);
    },
    int16: (offset) => {
      if (offset < 0 || offset + 2 > data.length) {
        return 0;
      }

      const value = ((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0);
      return value & 0x8000 ? value - 0x10000 : value;
    },
    uint32: (offset) => {
      if (offset < 0 || offset + 4 > data.length) {
        return 0;
      }

      return (
        ((data[offset] ?? 0) * 0x1000000 +
          ((data[offset + 1] ?? 0) << 16) +
          ((data[offset + 2] ?? 0) << 8) +
          (data[offset + 3] ?? 0)) >>>
        0
      );
    },
  };
}

export class QueryTTF {
  private readonly unicodeToGlyphId = new Map<number, number>();
  /** 反查表：轮廓字符串 → unicode，首次反查时按需建立 */
  private readonly glyphToUnicode = new Map<string, number>();
  /** 已解析的字形轮廓，key 为字形序号；未解析的字形不在表内 */
  private readonly glyphStrings = new Map<number, string | null>();
  /** 反查索引是否已建立，避免多 unicode 共享轮廓时反复全量解析 */
  private glyphUnicodeIndexReady = false;
  private readonly data: Uint8Array;
  private readonly reader: GlyphReader;
  private glyfStart = -1;
  private maxContours = 0;
  private numGlyphs = 0;
  private loca: Uint32Array | null = null;
  /** 已解析轮廓字符串的码元总量，用于缓存预算核算 */
  private resolvedChars = 0;

  constructor(data: Uint8Array) {
    this.data = data;
    this.reader = createReader(data);
    this.parse(data);
  }

  /**
   * 常驻成本的估算值：字体原始字节折算一半，加上已解析轮廓的码元量。
   *
   * 惰性解析下轮廓字符串会随访问增长，这里按当前实际占用计算；
   * 缺少 glyf/loca 表的字体也至少按原始字节计入，预算不会失效。
   */
  getCharCost(): number {
    return (this.data.byteLength >> 1) + this.resolvedChars;
  }

  getGlyfById(glyfId: number): string | null {
    return this.resolveGlyph(glyfId);
  }

  getGlyfIdByUnicode(unicode: number): number {
    return this.unicodeToGlyphId.get(unicode) ?? 0;
  }

  getGlyfByUnicode(unicode: number): string | null {
    const glyphId = this.unicodeToGlyphId.get(unicode);

    // 与 Legado 一致：cmap 未命中或映射到 .notdef（0 号字形）都视为没有轮廓
    if (glyphId === undefined) {
      return null;
    }

    return this.resolveGlyph(glyphId);
  }

  /**
   * 反查字形对应的 unicode，优先用 hint（原字符码位）做一次直接比对。
   *
   * replaceFont 的绝大多数情况是「正确字体里同一码位的轮廓就等于该轮廓」，
   * 命中 hint 就能避免为了反查而把整份字体的全部字形解析一遍。
   */
  findUnicodeByGlyf(glyf: string | null | undefined, hint?: number): number {
    if (glyf === null || glyf === undefined) {
      return 0;
    }

    if (hint !== undefined && hint > 0 && this.getGlyfByUnicode(hint) === glyf) {
      return hint;
    }

    return this.getUnicodeByGlyf(glyf);
  }

  getUnicodeByGlyf(glyf: string | null | undefined): number {
    if (glyf === null || glyf === undefined) {
      return 0;
    }

    const cached = this.glyphToUnicode.get(glyf);

    if (cached !== undefined) {
      return cached;
    }

    this.ensureGlyphUnicodeIndex();

    return this.glyphToUnicode.get(glyf) ?? 0;
  }

  isBlankUnicode(unicode: number): boolean {
    return BLANK_UNICODES.has(unicode);
  }

  /** 按需解析单个字形轮廓，结果缓存；未命中时返回 null */
  private resolveGlyph(glyphId: number): string | null {
    const cached = this.glyphStrings.get(glyphId);

    if (cached !== undefined) {
      return cached;
    }

    const glyph = this.parseGlyph(glyphId);
    this.glyphStrings.set(glyphId, glyph);

    if (glyph) {
      this.resolvedChars += glyph.length;
    }

    return glyph;
  }

  private parseGlyph(glyphId: number): string | null {
    const loca = this.loca;

    if (!loca || glyphId < 0 || glyphId >= this.numGlyphs) {
      return null;
    }

    const start = loca[glyphId];
    const end = loca[glyphId + 1];

    if (start === undefined || end === undefined || start === end) {
      return null;
    }

    const glyphStart = this.glyfStart + start;

    if (glyphStart < 0 || glyphStart + 10 > this.data.length) {
      return null;
    }

    const numberOfContours = this.reader.int16(glyphStart);

    if (numberOfContours > this.maxContours || numberOfContours === 0) {
      return null;
    }

    return numberOfContours > 0
      ? this.parseSimpleGlyph(this.data, this.reader, glyphStart, numberOfContours)
      : this.parseCompositeGlyph(this.data, this.reader, glyphStart);
  }

  /** 建立轮廓字符串到 unicode 的反查表；同一轮廓被多个 unicode 复用时后者覆盖前者 */
  private ensureGlyphUnicodeIndex(): void {
    if (this.glyphUnicodeIndexReady) {
      return;
    }

    this.glyphUnicodeIndexReady = true;
    this.unicodeToGlyphId.forEach((glyphId, unicode) => {
      const glyph = this.resolveGlyph(glyphId);

      if (glyph !== null) {
        this.glyphToUnicode.set(glyph, unicode);
      }
    });
  }

  private parse(data: Uint8Array): void {
    const reader = this.reader;
    const { int16, uint16, uint32 } = reader;
    const tableCount = uint16(4);
    const tables = new Map<string, TableRecord>();

    for (let index = 0; index < tableCount; index += 1) {
      const base = 12 + index * 16;

      if (base + 16 > data.length) {
        break;
      }

      let tag = '';

      for (let offset = 0; offset < 4; offset += 1) {
        tag += String.fromCharCode(data[base + offset] ?? 0);
      }

      const recordOffset = uint32(base + 8);
      const recordLength = uint32(base + 12);

      // 声明长度按文件实际可读字节截断，后续按表长度分配数组时不会采信恶意的大数值
      tables.set(tag, {
        offset: recordOffset,
        length: recordOffset < data.length ? Math.min(recordLength, data.length - recordOffset) : 0,
      });
    }

    this.parseCmap(data, reader, tables);

    const head = tables.get('head');
    const maxp = tables.get('maxp');
    const locaTable = tables.get('loca');
    const glyfTable = tables.get('glyf');

    if (!maxp || !locaTable || !glyfTable) {
      return;
    }

    // 关键表的偏移与最小长度必须落在字体数据内，损坏或恶意的声明直接按无法解析处理
    if (maxp.length < 10 || maxp.offset + 10 > data.length) {
      return;
    }

    if (locaTable.length === 0 || locaTable.offset + locaTable.length > data.length) {
      return;
    }

    if (glyfTable.length === 0 || glyfTable.offset >= data.length) {
      return;
    }

    let indexToLocFormat = 0;

    if (head) {
      if (head.length < 54 || head.offset + 54 > data.length) {
        return;
      }

      indexToLocFormat = int16(head.offset + 50);

      if (indexToLocFormat !== 0 && indexToLocFormat !== 1) {
        return;
      }
    }

    const declaredGlyphs = uint16(maxp.offset + 4);
    const entrySize = indexToLocFormat === 0 ? 2 : 4;
    // loca 只需 numGlyphs + 1 个条目（最多 65536 条），再按实际可读字节数截断，
    // 避免按字体声明的超大 length 分配 Uint32Array
    const maxEntries = Math.min(declaredGlyphs + 1, 0x10000);
    const availableEntries = Math.floor(locaTable.length / entrySize);
    const locaLength = Math.min(maxEntries, availableEntries);

    if (locaLength < 2) {
      return;
    }

    const loca = new Uint32Array(locaLength);

    for (let index = 0; index < locaLength; index += 1) {
      loca[index] =
        indexToLocFormat === 0
          ? uint16(locaTable.offset + index * 2) * 2
          : uint32(locaTable.offset + index * 4);
    }

    // loca 需要 numGlyphs + 1 个偏移才能取出最后一个字形的结束位置
    this.numGlyphs = Math.min(declaredGlyphs, locaLength - 1);
    this.maxContours = uint16(maxp.offset + 8);
    this.glyfStart = glyfTable.offset;
    this.loca = loca;
  }

  private parseCmap(data: Uint8Array, reader: GlyphReader, tables: Map<string, TableRecord>): void {
    const cmap = tables.get('cmap');

    if (!cmap || cmap.length < 4 || cmap.offset + 4 > data.length) {
      return;
    }

    const { uint16, uint32 } = reader;
    const cmapEnd = cmap.offset + cmap.length;
    const recordCount = uint16(cmap.offset + 2);
    const recordLimit = Math.min(recordCount, Math.floor((cmap.length - 4) / 8));
    const parsedOffsets = new Set<number>();
    const budget: CmapBudget = { remaining: CMAP_FONT_BUDGET };

    for (let index = 0; index < recordLimit; index += 1) {
      const record = cmap.offset + 4 + index * 8;
      const subtableOffset = cmap.offset + uint32(record + 4);

      if (parsedOffsets.has(subtableOffset) || subtableOffset + 4 > cmapEnd) {
        continue;
      }

      parsedOffsets.add(subtableOffset);
      const format = uint16(subtableOffset);

      if (format !== 0 && format !== 4 && format !== 6) {
        continue;
      }

      const length = uint16(subtableOffset + 2);

      if (length < 6 || subtableOffset + length > cmapEnd) {
        continue;
      }

      if (format === 0) {
        const arrayLength = Math.min(256, length - 6);

        consumeCmapBudget(budget, 0, arrayLength);

        for (let unicode = 0; unicode < arrayLength; unicode += 1) {
          const glyphId = data[subtableOffset + 6 + unicode] ?? 0;

          if (glyphId !== 0) {
            this.unicodeToGlyphId.set(unicode, glyphId);
          }
        }
      } else if (format === 4) {
        this.parseCmapFormat4(reader, subtableOffset, length, budget);
      } else {
        if (length < 10) {
          continue;
        }

        const firstCode = uint16(subtableOffset + 6);
        const entryCount = uint16(subtableOffset + 8);

        if (10 + entryCount * 2 > length || firstCode + entryCount > 0x10000) {
          continue;
        }

        consumeCmapBudget(budget, 0, entryCount);

        for (let entry = 0; entry < entryCount; entry += 1) {
          this.unicodeToGlyphId.set(firstCode + entry, uint16(subtableOffset + 10 + entry * 2));
        }
      }
    }
  }

  private parseCmapFormat4(
    reader: GlyphReader,
    subtableOffset: number,
    length: number,
    budget: CmapBudget,
  ): void {
    const { int16, uint16 } = reader;

    if (length < 16) {
      return;
    }

    const segCountX2 = uint16(subtableOffset + 6);

    if (segCountX2 === 0 || (segCountX2 & 1) !== 0) {
      return;
    }

    const segCount = segCountX2 / 2;
    const requiredLength = 16 + segCount * 8;

    // 子表声明长度必须能容纳四个段数组与 glyphIdArray，避免按超大 segCount 外推读取
    if (length < requiredLength) {
      return;
    }

    const endCodeStart = subtableOffset + 14;
    const startCodeStart = endCodeStart + segCount * 2 + 2;
    const idDeltaStart = startCodeStart + segCount * 2;
    const rangeOffsetStart = idDeltaStart + segCount * 2;
    const glyphIdArrayStart = rangeOffsetStart + segCount * 2;
    const glyphIdArrayLength = Math.floor((length - requiredLength) / 2);
    let subtableUsed = 0;

    for (let segment = 0; segment < segCount; segment += 1) {
      const endCode = uint16(endCodeStart + segment * 2);
      const startCode = uint16(startCodeStart + segment * 2);
      const idDelta = int16(idDeltaStart + segment * 2);
      const idRangeOffset = uint16(rangeOffsetStart + segment * 2);
      const codeCount = startCode <= endCode ? endCode - startCode + 1 : 1;

      // 无论该段是否产生有效映射，都计入分段与码位预算，避免大量空段或重叠段拖死主线程
      subtableUsed = consumeCmapBudget(budget, subtableUsed, codeCount);

      if (startCode > endCode) {
        continue;
      }

      for (let unicode = startCode; unicode <= endCode && unicode <= 0xffff; unicode += 1) {
        let glyphId: number;

        if (idRangeOffset === 0) {
          glyphId = (unicode + idDelta) & 0xffff;
        } else {
          const glyphIndex = idRangeOffset / 2 + (unicode - startCode) + segment - segCount;

          if (glyphIndex < 0 || glyphIndex >= glyphIdArrayLength) {
            continue;
          }

          glyphId = (uint16(glyphIdArrayStart + glyphIndex * 2) + idDelta) & 0xffff;
        }

        if (glyphId === 0) {
          continue;
        }

        this.unicodeToGlyphId.set(unicode, glyphId);
      }
    }
  }

  private parseSimpleGlyph(
    data: Uint8Array,
    reader: GlyphReader,
    glyphStart: number,
    numberOfContours: number,
  ): string | null {
    const { int16, uint8, uint16 } = reader;
    let position = glyphStart + 10;
    const endPoints: number[] = [];

    for (let index = 0; index < numberOfContours; index += 1) {
      endPoints.push(uint16(position));
      position += 2;
    }

    const instructionLength = uint16(position);
    position += 2 + instructionLength;

    if (position > data.length) {
      return null;
    }

    const lastEndPoint = endPoints[endPoints.length - 1];

    if (lastEndPoint === undefined) {
      return null;
    }

    const pointCount = lastEndPoint + 1;

    if (pointCount <= 0) {
      return null;
    }

    const flags = new Uint8Array(pointCount);
    let cursor = 0;

    while (cursor < pointCount && position < data.length) {
      const flag = uint8(position);
      position += 1;
      flags[cursor] = flag;
      cursor += 1;

      if ((flag & 0x08) !== 0) {
        const repeat = uint8(position);
        position += 1;

        for (let count = 0; count < repeat && cursor < pointCount; count += 1) {
          flags[cursor] = flag;
          cursor += 1;
        }
      }
    }

    const xs = new Int32Array(pointCount);
    let x = 0;

    for (let index = 0; index < pointCount; index += 1) {
      const mode = (flags[index] ?? 0) & 0x12;

      if (mode === 0x02) {
        x -= uint8(position);
        position += 1;
      } else if (mode === 0x12) {
        x += uint8(position);
        position += 1;
      } else if (mode !== 0x10) {
        x += int16(position);
        position += 2;
      }

      xs[index] = x;
    }

    const ys = new Int32Array(pointCount);
    let y = 0;

    for (let index = 0; index < pointCount; index += 1) {
      const mode = (flags[index] ?? 0) & 0x24;

      if (mode === 0x04) {
        y -= uint8(position);
        position += 1;
      } else if (mode === 0x24) {
        y += uint8(position);
        position += 1;
      } else if (mode !== 0x20) {
        y += int16(position);
        position += 2;
      }

      ys[index] = y;
    }

    const points: string[] = [];

    for (let index = 0; index < pointCount; index += 1) {
      points.push(`${xs[index] ?? 0},${ys[index] ?? 0}`);
    }

    return points.join('|');
  }

  private parseCompositeGlyph(data: Uint8Array, reader: GlyphReader, glyphStart: number): string {
    const { int16, int8, uint8, uint16 } = reader;
    let position = glyphStart + 10;
    const components: string[] = [];
    let guard = 0;

    for (;;) {
      if (guard > 256 || position + 4 > data.length) {
        break;
      }

      guard += 1;
      const flags = uint16(position);
      const glyphIndex = uint16(position + 2);
      position += 4;
      let arg1 = 0;
      let arg2 = 0;
      const argMode = flags & 0x0003;

      if (argMode === 0) {
        arg1 = uint8(position);
        arg2 = uint8(position + 1);
        position += 2;
      } else if (argMode === 2) {
        arg1 = int8(position);
        arg2 = int8(position + 1);
        position += 2;
      } else if (argMode === 1) {
        arg1 = uint16(position);
        arg2 = uint16(position + 2);
        position += 4;
      } else {
        arg1 = int16(position);
        arg2 = int16(position + 2);
        position += 4;
      }

      let xScale = 0;
      let scale01 = 0;
      let scale10 = 0;
      let yScale = 0;
      const scaleMode = flags & 0x00c8;

      if (scaleMode === 0x0008) {
        xScale = uint16(position) / 16384;
        yScale = xScale;
        position += 2;
      } else if (scaleMode === 0x0040) {
        xScale = uint16(position) / 16384;
        yScale = uint16(position + 2) / 16384;
        position += 4;
      } else if (scaleMode === 0x0080) {
        xScale = uint16(position) / 16384;
        scale01 = uint16(position + 2) / 16384;
        scale10 = uint16(position + 4) / 16384;
        yScale = uint16(position + 6) / 16384;
        position += 8;
      }

      components.push(
        `{flags:${flags},glyphIndex:${glyphIndex},arg1:${arg1},arg2:${arg2},xScale:${xScale},scale01:${scale01},scale10:${scale10},yScale:${yScale}}`,
      );

      if ((flags & 0x0020) === 0) {
        break;
      }
    }

    return `[${components.join(',')}]`;
  }
}

const ttfCache = new Map<string, QueryTTF>();
/** 当前缓存条目的常驻成本合计，命中时按实际占用重算 */
let ttfCacheCharCost = 0;

/** 重新汇总缓存总成本：惰性解析会让单份字体的成本随访问增长 */
function recountTtfCache(): void {
  ttfCacheCharCost = 0;
  ttfCache.forEach((value) => {
    ttfCacheCharCost += value.getCharCost();
  });
}

/**
 * 按份数与预算淘汰最久未用的字体，keepKey 所在条目始终保留。
 *
 * 缓存命中同样需要回收：惰性解析会让单份字体的成本随访问持续增长，
 * 只在写入时收敛会让长会话常驻内存停在预算之上。
 */
function trimTtfCache(keepKey: string): void {
  let cost = ttfCacheCharCost;

  while (ttfCache.size > 1 && (ttfCache.size > TTF_CACHE_LIMIT || cost > TTF_CACHE_CHAR_BUDGET)) {
    const oldest = ttfCache.keys().next();

    // keepKey 正常位于末尾；万一取到 keepKey 必须停下，避免淘汰刚使用的字体
    if (oldest.done || oldest.value === keepKey) {
      break;
    }

    const evicted = ttfCache.get(oldest.value);
    ttfCache.delete(oldest.value);
    cost -= evicted?.getCharCost() ?? 0;
  }

  ttfCacheCharCost = Math.max(0, cost);
}

function rememberTtf(key: string, value: QueryTTF): void {
  ttfCache.delete(key);
  ttfCache.set(key, value);
  recountTtfCache();

  // 至少保留刚写入的一份：单份字体本身超出预算时不去反复淘汰与重解析
  trimTtfCache(key);
}

function recallTtf(key: string): QueryTTF | null {
  const hit = ttfCache.get(key);

  if (!hit) {
    return null;
  }

  // 命中后重新插入，保持 Map 的插入序即最近使用序，并顺带按预算回收其它条目
  ttfCache.delete(key);
  ttfCache.set(key, hit);
  recountTtfCache();
  trimTtfCache(key);
  return hit;
}

export interface QueryTtfDeps {
  /** 以二进制方式请求地址，返回响应字节的十六进制字符串 */
  fetchBinaryHex: (url: string) => string;
  log?: (message: string) => void;
  /** 是否属于必须继续上抛的引擎控制流错误（挂起请求、取消等），其余失败返回 null */
  shouldRethrow: (error: unknown) => boolean;
}

/**
 * 解析字体：支持 http(s) 地址、base64 字符串与字节数组（数组/Uint8Array）。
 * 与 Legado 一致，字符串以原始文本的 SHA-256 作为缓存键，字节数组以字节的 SHA-256 为键；
 * 缓存最多保留 2 个解析结果，并按常驻成本（字体字节与已解析轮廓）限制内存。
 */
export function queryTTF(data: unknown, useCache: boolean, deps: QueryTtfDeps): QueryTTF | null {
  try {
    let key: string | null = null;
    let font: Uint8Array | null = null;

    if (typeof data === 'string') {
      if (useCache) {
        key = bytesToHex(sha256Bytes(utf8Encode(data)));
        const cached = recallTtf(key);

        if (cached) {
          return cached;
        }
      }

      const trimmed = data.trim();

      if (/^https?:\/\//i.test(trimmed)) {
        font = hexToBytes(deps.fetchBinaryHex(trimmed));
      } else if (trimmed) {
        font = base64DecodeToBytes(data);
      } else {
        return null;
      }
    } else if (Array.isArray(data) || data instanceof Uint8Array) {
      font = Array.isArray(data) ? Uint8Array.from(data.map((item) => Number(item) & 0xff)) : data;

      if (useCache) {
        key = bytesToHex(sha256Bytes(font));
        const cached = recallTtf(key);

        if (cached) {
          return cached;
        }
      }
    } else {
      return null;
    }

    if (!font) {
      return null;
    }

    const result = new QueryTTF(font);

    if (key !== null) {
      rememberTtf(key, result);
    }

    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.log?.(`[queryTTF] 获取字体处理类出错：${message}`);

    if (deps.shouldRethrow(error)) {
      throw error;
    }

    return null;
  }
}

/**
 * 按字形轮廓把 text 中属于 errorQueryTTF 的字符替换为 correctQueryTTF 的字符。
 * filter 为 true 时删除 errorQueryTTF 中找不到轮廓的字符。
 */
export function replaceFont(
  text: unknown,
  errorQueryTTF: QueryTTF | null | undefined,
  correctQueryTTF: QueryTTF | null | undefined,
  filter = false,
): string {
  const source = String(text ?? '');

  if (!errorQueryTTF || !correctQueryTTF) {
    return source;
  }

  const chars = Array.from(source);

  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index] ?? '';
    const oldCode = char.codePointAt(0) ?? 0;

    if (errorQueryTTF.isBlankUnicode(oldCode)) {
      continue;
    }

    let glyph = errorQueryTTF.getGlyfByUnicode(oldCode);

    if (errorQueryTTF.getGlyfIdByUnicode(oldCode) === 0) {
      glyph = null;
    }

    if (filter && glyph === null) {
      chars[index] = '';
      continue;
    }

    const code = correctQueryTTF.findUnicodeByGlyf(glyph, oldCode);

    if (code !== 0) {
      chars[index] = String.fromCodePoint(code);
    }
  }

  return chars.join('');
}
