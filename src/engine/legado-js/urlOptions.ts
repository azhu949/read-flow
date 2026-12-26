/**
 * Legado URL 选项（`,{...}`）解析工具。
 *
 * 选项 JSON 不能用严格 JSON.parse：真实书源里大量出现单引号字符串、注释、
 * 未加引号键名与尾逗号（Gson 宽松解析能读，JSON.parse 不能）。损坏的选项
 * 含请求头时阻止请求，其余按旧规则丢弃选项，始终把选项文本与地址分开。
 */

import { escapeEncode } from '../network/charset';
import { AppError, InvalidRequestHeaderError } from '@/utils/errors';

export { InvalidRequestHeaderError };

const HEADER_OPTION_KEYS = ['headerMap', 'headers', 'header'];
const KEY_DELIMITER = /[\s:,{}[\]/"']/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 找到 `{{...}}` 对应的结束 `}}`，跳过对象字面量与字符串里的单括号 */
export function findTemplateEnd(template: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;

  for (let index = open + 2; index < template.length; index += 1) {
    const ch = template[index] ?? '';

    if (escaped) {
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }

    if (ch === '{') {
      depth += 1;
      continue;
    }

    if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        continue;
      }

      if (template[index + 1] === '}') {
        return index;
      }
    }
  }

  return -1;
}

/** 复刻 Gson lenient JsonReader：注释、单引号串、裸键、裸值、尾逗号 */
class LenientJsonParser {
  private readonly source: string;
  private cursor = 0;

  constructor(source: string) {
    this.source = source;
  }

  /** 仅在解析失败后扫描顶层键，跳过注释、脚本字符串与 body 内嵌对象。 */
  hasTopLevelKey(keys: readonly string[]): boolean {
    let depth = 0;
    let expectingKey = false;

    try {
      while (this.cursor < this.source.length) {
        this.skipWhitespace();
        const ch = this.source[this.cursor];

        if (!ch) {
          break;
        }

        if (ch === '"' || ch === "'" || (depth === 1 && !KEY_DELIMITER.test(ch))) {
          const token = this.readKey();
          this.skipWhitespace();
          // 漏写前一个逗号时，键后的冒号仍能确认它是顶层选项。
          if (
            depth === 1 &&
            keys.includes(token) &&
            (expectingKey || this.source[this.cursor] === ':')
          ) {
            return true;
          }
          expectingKey = false;
          continue;
        }

        this.cursor += 1;
        expectingKey = ch === '{' || ch === ',';
        if (ch === '{' || ch === '[') {
          depth += 1;
        } else if (ch === '}' || ch === ']') {
          depth -= 1;
        }
      }
    } catch {
      // 未闭合字符串之后无法可靠识别更多键。
      return false;
    }

    return false;
  }

  parse(): unknown {
    this.skipWhitespace();

    const value = this.readValue();

    this.skipWhitespace();

    if (this.cursor < this.source.length) {
      throw new Error('trailing data');
    }

    return value;
  }

  private skipWhitespace(): void {
    while (this.cursor < this.source.length) {
      const ch = this.source[this.cursor];
      const next = this.source[this.cursor + 1];

      if (ch === undefined) {
        return;
      }

      if (/\s/.test(ch)) {
        this.cursor += 1;
        continue;
      }

      if (ch === '/' && next === '/') {
        const newline = this.source.indexOf('\n', this.cursor + 2);

        this.cursor = newline < 0 ? this.source.length : newline;
        continue;
      }

      if (ch === '/' && next === '*') {
        const end = this.source.indexOf('*/', this.cursor + 2);

        this.cursor = end < 0 ? this.source.length : end + 2;
        continue;
      }

      return;
    }
  }

  private readValue(): unknown {
    this.skipWhitespace();

    const ch = this.source[this.cursor];

    if (ch === undefined) {
      return null;
    }

    if (ch === '{') {
      return this.readObject();
    }

    if (ch === '[') {
      return this.readArray();
    }

    if (ch === '"' || ch === "'") {
      return this.readString();
    }

    const start = this.cursor;

    while (this.cursor < this.source.length && !/[,\]}:]/.test(this.source[this.cursor] ?? '')) {
      this.cursor += 1;
    }

    const raw = this.source.slice(start, this.cursor).trim();

    if (raw === '') {
      throw new Error('empty value');
    }

    if (raw === 'true') {
      return true;
    }

    if (raw === 'false') {
      return false;
    }

    if (raw === 'null') {
      return null;
    }

    if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(raw)) {
      return Number(raw);
    }

    return raw;
  }

  private readString(): string {
    const quote = this.source[this.cursor];
    this.cursor += 1;

    let output = '';

    while (this.cursor < this.source.length) {
      const ch = this.source[this.cursor];

      if (ch === '\\') {
        const next = this.source[this.cursor + 1];
        this.cursor += 2;

        if (next === undefined) {
          break;
        }

        if (next === 'n') {
          output += '\n';
        } else if (next === 't') {
          output += '\t';
        } else if (next === 'r') {
          output += '\r';
        } else if (next === 'b') {
          output += '\b';
        } else if (next === 'f') {
          output += '\f';
        } else if (next === 'u') {
          output += String.fromCharCode(
            Number.parseInt(this.source.slice(this.cursor, this.cursor + 4), 16),
          );
          this.cursor += 4;
        } else {
          output += next;
        }

        continue;
      }

      if (ch === quote) {
        this.cursor += 1;
        return output;
      }

      output += ch ?? '';
      this.cursor += 1;
    }

    throw new Error('unterminated string');
  }

  private readKey(): string {
    this.skipWhitespace();

    const ch = this.source[this.cursor];

    if (ch === '"' || ch === "'") {
      return this.readString();
    }

    const start = this.cursor;

    while (
      this.cursor < this.source.length &&
      !KEY_DELIMITER.test(this.source[this.cursor] ?? '')
    ) {
      this.cursor += 1;
    }

    const raw = this.source.slice(start, this.cursor);

    if (raw === '') {
      throw new Error('empty key');
    }

    return raw;
  }

  private readObject(): Record<string, unknown> {
    this.cursor += 1;
    const result: Record<string, unknown> = {};

    this.skipWhitespace();

    if (this.source[this.cursor] === '}') {
      this.cursor += 1;
      return result;
    }

    for (;;) {
      this.skipWhitespace();

      if (this.source[this.cursor] === '}') {
        this.cursor += 1;
        return result;
      }

      const key = this.readKey();

      this.skipWhitespace();

      if (this.source[this.cursor] !== ':') {
        throw new Error('expect :');
      }

      this.cursor += 1;
      result[key] = this.readValue();
      this.skipWhitespace();

      const ch = this.source[this.cursor];

      if (ch === ',') {
        this.cursor += 1;
        continue;
      }

      if (ch === '}') {
        this.cursor += 1;
        return result;
      }

      throw new Error('expect , or }');
    }
  }

  private readArray(): unknown[] {
    this.cursor += 1;
    const result: unknown[] = [];

    this.skipWhitespace();

    if (this.source[this.cursor] === ']') {
      this.cursor += 1;
      return result;
    }

    for (;;) {
      this.skipWhitespace();

      if (this.source[this.cursor] === ']') {
        this.cursor += 1;
        return result;
      }

      result.push(this.readValue());
      this.skipWhitespace();

      const ch = this.source[this.cursor];

      if (ch === ',') {
        this.cursor += 1;
        continue;
      }

      if (ch === ']') {
        this.cursor += 1;
        return result;
      }

      throw new Error('expect , or ]');
    }
  }
}

/** 宽松解析 JSON：严格 JSON 优先，失败后按 Gson lenient 语义解析，解析失败返回 undefined */
export function parseLooseJson(text: string): unknown {
  const source = text.trim();

  if (!source) {
    return undefined;
  }

  try {
    return JSON.parse(source);
  } catch {
    // 落到宽松解析
  }

  try {
    return new LenientJsonParser(source).parse();
  } catch {
    return undefined;
  }
}

/**
 * 找到地址与选项 JSON 的分隔 `,{`（允许 `, {`）。
 *
 * 只有逗号位于顶层（不在括号、模板表达式以及括号内部的引号串里）且后随选项对象时才算
 * 分隔符：POST body 或查询串里的 `[{...},{...}]` 不会被误判成选项。顶层地址部分的引号
 * 不参与状态扫描（查询串可能出现 `?q=it's` 这类未配对引号）。
 */
export function findUrlOptionsSeparator(raw: string, skipTemplates = true): number {
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;

  for (let index = 0; index < raw.length; index += 1) {
    const ch = raw[index] ?? '';

    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }

      if (ch === '\\') {
        escaped = true;
        continue;
      }

      if (ch === quote) {
        quote = null;
      }

      continue;
    }

    if (skipTemplates && ch === '{' && raw[index + 1] === '{') {
      const close = findTemplateEnd(raw, index);

      if (close > index) {
        index = close + 1;
        continue;
      }
    }

    if (depth === 0 && ch === ',') {
      let lookahead = index + 1;

      while (lookahead < raw.length && /\s/.test(raw[lookahead] ?? '')) {
        lookahead += 1;
      }

      // 顶层 `,{` 即选项分隔符，不能把选项文本留在地址里发出请求。
      if (raw[lookahead] === '{' && raw[lookahead + 1] !== '{') {
        return index;
      }

      continue;
    }

    // 引号只在括号/选项段内部生效：顶层地址部分可能出现未配对的查询引号（如 ?q=it's）
    if (depth > 0 && (ch === '"' || ch === "'" || ch === '`')) {
      quote = ch;
      escaped = false;
      continue;
    }

    if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1;
    } else if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
    }
  }

  return -1;
}

export interface SplitUrlOptionsResult {
  url: string;
  options: Record<string, unknown>;
}

/**
 * 拆分 Legado 的「地址 + 选项 JSON」。
 *
 * 如果损坏的选项声明了请求头，继续使用裸地址会丢掉认证信息，必须先报错。
 */
export function splitUrlOptions(
  raw: string,
  options: { skipTemplates?: boolean; onWarning?: (message: string) => void } = {},
): SplitUrlOptionsResult {
  const trimmed = raw.trim();
  const index = findUrlOptionsSeparator(trimmed, options.skipTemplates ?? true);

  if (index < 0) {
    return { url: trimmed, options: {} };
  }

  const url = trimmed.slice(0, index).trim();
  const optionText = trimmed.slice(index + 1).trim();
  const parsed = parseLooseJson(optionText);

  if (!isRecord(parsed) && new LenientJsonParser(optionText).hasTopLevelKey(HEADER_OPTION_KEYS)) {
    invalidHeaders('含请求头的 URL 选项解析失败', options.onWarning);
  }

  return { url, options: isRecord(parsed) ? parsed : {} };
}

function pickOption(options: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(options, key)) {
      return options[key];
    }
  }

  return undefined;
}

function readOptionString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return null;
}

/** 读取选项里的脚本代码：空白视为未配置，保留原始代码 */
function readOptionCode(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  return value.trim() ? value : null;
}

/** method 选项，未配置时返回 null */
export function readOptionMethod(options: Record<string, unknown>): 'GET' | 'POST' | 'HEAD' | null {
  const value = readOptionString(options.method);

  if (!value) {
    return null;
  }

  const upper = value.toUpperCase();

  if (upper === 'POST') {
    return 'POST';
  }

  if (upper === 'HEAD') {
    return 'HEAD';
  }

  return 'GET';
}

/** charset 选项（别名 encoding），保留 escape 供请求参数编码使用 */
export function readOptionCharset(options: Record<string, unknown>): string | null {
  return readOptionString(pickOption(options, ['charset', 'encoding']));
}

function invalidHeaders(reason: string, onWarning?: (message: string) => void): never {
  // 引擎解析异常可能回显认证信息，诊断只使用固定原因。
  onWarning?.(`请求头 JSON 无效：${reason}`);
  throw new InvalidRequestHeaderError(reason);
}

/** 脚本直传和 URL 选项共用：空白串视为未配置，非空串必须能解析为对象。 */
export function parseRequestHeaders(
  value: unknown,
  onWarning?: (message: string) => void,
): Record<string, string> {
  if (value === undefined || (typeof value === 'string' && !value.trim())) {
    return {};
  }

  const parsed = typeof value === 'string' ? parseLooseJson(value) : value;
  if (!isRecord(parsed)) {
    invalidHeaders(parsed === undefined ? 'JSON 解析失败' : '请求头必须是 JSON 对象', onWarning);
  }

  const headers: Record<string, string> = {};
  Object.entries(parsed).forEach(([name, item]) => {
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      headers[name] = String(item);
    }
  });

  return headers;
}

export function readOptionHeaders(
  options: Record<string, unknown>,
  onWarning?: (message: string) => void,
): Record<string, string> {
  return parseRequestHeaders(pickOption(options, HEADER_OPTION_KEYS), onWarning);
}

export function readOptionBody(options: Record<string, unknown>): string | null {
  const value = options.body;

  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();

    if (!trimmed) {
      return null;
    }

    if (isJsonLike(trimmed)) {
      try {
        return JSON.stringify(JSON.parse(trimmed));
      } catch {
        return value;
      }
    }

    return value;
  }

  if (typeof value === 'object') {
    return JSON.stringify(value);
  }

  return String(value);
}

/** URL 选项 retry 上限：避免书源声明超大重试次数导致长时间挂起 */
export const MAX_OPTION_RETRY = 3;

/** 未配置 retry 时的默认重试次数（对齐 Rust url_analyzer 的 retry=2） */
export const DEFAULT_OPTION_RETRY = 2;

/** 未配置 retry 时按方法取默认值：GET/HEAD 保持 2；非 GET/HEAD 默认不重试，避免有副作用的 POST 被重复发送 */
export function defaultOptionRetry(method: 'GET' | 'POST' | 'HEAD' = 'GET'): number {
  return method === 'GET' || method === 'HEAD' ? DEFAULT_OPTION_RETRY : 0;
}

/** retry 选项是否显式配置（非 null/undefined/空串） */
export function hasOptionRetry(options: Record<string, unknown>): boolean {
  const value = options.retry;
  return !(value === null || value === undefined || value === '');
}

export function readOptionRetry(
  options: Record<string, unknown>,
  method: 'GET' | 'POST' | 'HEAD' = 'GET',
): number {
  const value = options.retry;

  if (value === null || value === undefined || value === '') {
    return defaultOptionRetry(method);
  }

  const parsed = Number.parseInt(String(value), 10);

  if (!Number.isFinite(parsed)) {
    return 0;
  }

  return Math.min(MAX_OPTION_RETRY, Math.max(0, Math.floor(parsed)));
}

export function readOptionType(options: Record<string, unknown>): string | null {
  return readOptionString(options.type);
}

/** followRedirects 选项：对齐 Legado parseBooleanOption，未配置或无法识别时返回 null */
export function readOptionFollowRedirects(options: Record<string, unknown>): boolean | null {
  const value = options.followRedirects;

  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    if (value === 0) {
      return false;
    }

    if (value === 1) {
      return true;
    }

    return null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();

    if (trimmed === 'true' || trimmed === '1') {
      return true;
    }

    if (trimmed === 'false' || trimmed === '0') {
      return false;
    }
  }

  return null;
}

/** URL 选项 timeout 上限，对齐 Legado parseRequestTimeoutMillis 的 Int.MAX_VALUE */
export const MAX_OPTION_TIMEOUT_MS = 2_147_483_647;

/**
 * 读取 URL 选项 timeout（毫秒）。
 *
 * 对齐 Legado parseRequestTimeoutMillis：整数数值、整除的浮点数或整数字符串，
 * 结果必须落在 1..Int.MAX_VALUE，否则视为未配置（返回 null）。
 */
export function readOptionTimeout(options: Record<string, unknown>): number | null {
  const value = options.timeout;

  if (value === null || value === undefined) {
    return null;
  }

  let timeout: number;

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      return null;
    }

    timeout = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();

    if (!/^[+-]?\d+$/.test(trimmed)) {
      return null;
    }

    timeout = Number(trimmed);
  } else {
    return null;
  }

  return Number.isInteger(timeout) && timeout >= 1 && timeout <= MAX_OPTION_TIMEOUT_MS
    ? timeout
    : null;
}

/** URL 选项 dnsIp（别名 resolveIp）：空白返回 null，可逗号分隔多个 IP 字面量，逐项校验交给 parseDnsIpAddresses */
export function readOptionDnsIp(options: Record<string, unknown>): string | null {
  return readOptionString(pickOption(options, ['dnsIp', 'resolveIp']));
}

/** 派生调用超时下限，对齐 Legado AnalyzeUrlNetworkOptions.MIN_DERIVED_CALL_TIMEOUT_MILLIS */
export const MIN_DERIVED_CALL_TIMEOUT_MS = 60_000;

/**
 * 从单次读取超时派生整体调用超时。
 *
 * 对齐 Legado derivedCallTimeoutMillis：取 max(60000, 2 × readTimeout)，
 * 乘 2 溢出 Int.MAX_VALUE 时按 MAX_OPTION_TIMEOUT_MS 截断。
 */
export function derivedCallTimeoutMillis(readTimeoutMillis: number): number {
  const doubled =
    readTimeoutMillis > Math.floor(MAX_OPTION_TIMEOUT_MS / 2)
      ? MAX_OPTION_TIMEOUT_MS
      : readTimeoutMillis * 2;
  return Math.max(MIN_DERIVED_CALL_TIMEOUT_MS, doubled);
}

/** 读取 URL 选项 timeout 并派生整体调用超时；未配置或非法 timeout 返回 null */
export function readDerivedCallTimeout(options: Record<string, unknown>): number | null {
  const timeout = readOptionTimeout(options);
  return timeout === null ? null : derivedCallTimeoutMillis(timeout);
}

/** URL 选项 serverID：按 Java parseInt 语义取整数，空白或非法值返回 null */
export function readOptionServerId(options: Record<string, unknown>): number | null {
  const value = options.serverID;

  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string' && value.trim() === '') {
    return null;
  }

  const parsed = Number.parseInt(String(value), 10);

  return Number.isFinite(parsed) ? parsed : null;
}

/** URL 选项 origin：非空字符串，否则返回 null */
export function readOptionOrigin(options: Record<string, unknown>): string | null {
  return readOptionString(options.origin);
}

/** URL 选项里的连接代理，优先于各层请求头中的代理。 */
export function readOptionProxy(options: Record<string, unknown>): string | null {
  return readOptionString(options.proxy);
}

/** 与请求头合并规则一致，忽略头名两侧空白和大小写，后出现的非空值优先。 */
export function readProxyHeader(headers?: Record<string, string>): string | undefined {
  if (!headers) {
    return undefined;
  }

  for (const name of Object.keys(headers).reverse()) {
    if (name.trim().toLowerCase() !== 'proxy') {
      continue;
    }

    const value = String(headers[name] ?? '').trim();

    if (value.length > 0) {
      return value;
    }
  }

  return undefined;
}

/** 传给原生组件或 fetch 的头只保留字符串键，并排除 Legado 的连接配置。 */
export function withoutProxyHeader(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => name.trim().toLowerCase() !== 'proxy'),
  );
}

export interface UrlNetworkOptions {
  dnsIp?: string;
  proxy?: string;
  serverID?: number;
  origin?: string;
}

/** 搜索、评论等入口提前拆掉 URL 选项时，连接参数必须与普通规则请求一同保留。 */
export function readUrlNetworkOptions(
  options: Record<string, unknown>,
  optionHeaders: Record<string, string>,
): UrlNetworkOptions {
  return {
    dnsIp: readOptionDnsIp(options) ?? undefined,
    proxy: readOptionProxy(options) ?? readProxyHeader(optionHeaders),
    serverID: readOptionServerId(options) ?? undefined,
    origin: readOptionOrigin(options) ?? undefined,
  };
}

/** IPv4 点分四段数字（对齐 Legado parseIpLiteral：每段纯数字且在 0..255） */
function isIpv4Literal(value: string): boolean {
  const parts = value.split('.');

  if (parts.length !== 4) {
    return false;
  }

  return parts.every((part) => /^\d+$/.test(part) && Number(part) <= 255);
}

function countIpv6Groups(part: string, allowIpv4Tail: boolean): number | null {
  if (!part) {
    return 0;
  }

  const groups = part.split(':');
  let count = 0;

  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index] ?? '';

    if (!group) {
      return null;
    }

    if (allowIpv4Tail && index === groups.length - 1 && group.includes('.')) {
      if (!isIpv4Literal(group)) {
        return null;
      }

      count += 2;
      continue;
    }

    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) {
      return null;
    }

    count += 1;
  }

  return count;
}

/** IPv6 字面量（支持 :: 压缩与末尾 IPv4 映射写法，不支持 zone id） */
function isValidIpv6Literal(value: string): boolean {
  if (!value.includes(':')) {
    return false;
  }

  const doubleColon = value.indexOf('::');

  if (doubleColon !== -1) {
    if (value.indexOf('::', doubleColon + 2) !== -1) {
      return false;
    }

    const leftCount = countIpv6Groups(value.slice(0, doubleColon), false);
    const rightCount = countIpv6Groups(value.slice(doubleColon + 2), true);

    if (leftCount === null || rightCount === null) {
      return false;
    }

    return leftCount + rightCount <= 7;
  }

  return countIpv6Groups(value, true) === 8;
}

function invalidDnsIpError(): AppError {
  return new AppError('VALIDATION_FAILED', 'dnsIp 只能包含 IPv4 或 IPv6 地址');
}

/** 去掉 IPv6 的 [..] 包裹并校验字面量；非法返回 null */
function unwrapDnsIpLiteral(value: string): string | null {
  let unwrapped = value;

  if (value.startsWith('[') || value.endsWith(']')) {
    if (!(value.startsWith('[') && value.endsWith(']')) || value.length <= 2) {
      return null;
    }

    unwrapped = value.slice(1, -1);
  }

  if (!unwrapped || /[\s%]/.test(unwrapped)) {
    return null;
  }

  if (unwrapped.includes(':')) {
    return isValidIpv6Literal(unwrapped) ? unwrapped : null;
  }

  return isIpv4Literal(unwrapped) ? unwrapped : null;
}

/**
 * 校验 dnsIp 选项并拆成 IP 列表。
 *
 * 对齐 Legado AnalyzeUrlNetworkOptions.parseDnsIpAddresses / parseIpLiteral：
 * 逗号分隔并逐项 trim，只接受 IPv4 点分四段数字与 IPv6 字面量（可带 [..] 包裹，
 * 不支持 %zone）。Legado 在请求前对非法条目直接抛 IllegalArgumentException，
 * 这里转为 AppError('VALIDATION_FAILED')，避免依赖自定义 DNS 的书源静默拿到错误结果。
 */
export function parseDnsIpAddresses(value: string): string[] {
  const entries = value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (entries.length === 0) {
    throw invalidDnsIpError();
  }

  return entries.map((entry) => {
    const literal = unwrapDnsIpLiteral(entry);

    if (literal === null) {
      throw invalidDnsIpError();
    }

    return literal;
  });
}

/**
 * 对齐 Legado AnalyzeUrlNetworkOptions.validateDnsIpProxyCompatibility：
 * dnsIp（含 resolveIp）与 proxy 不能同时生效，两者同时出现时抛 VALIDATION_FAILED。
 */
export function validateDnsIpProxyCompatibility(
  proxy: string | null | undefined,
  dnsIp: string | null | undefined,
): void {
  if (proxy && proxy.trim() && dnsIp && dnsIp.trim()) {
    throw new AppError('VALIDATION_FAILED', 'dnsIp 与 proxy 不能同时使用');
  }
}

export function readOptionJs(options: Record<string, unknown>): string | null {
  return readOptionCode(options.js);
}

export function readOptionBodyJs(options: Record<string, unknown>): string | null {
  return readOptionCode(options.bodyJs);
}

export function isEscapeCharset(charset: string | null | undefined): boolean {
  return typeof charset === 'string' && charset.trim().toLowerCase() === 'escape';
}

export function isJsonLike(value: string): boolean {
  const trimmed = value.trim();
  return (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  );
}

export function isXmlLike(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith('<') && trimmed.endsWith('>');
}

function encodeEscapePair(part: string): string {
  const equal = part.indexOf('=');

  if (equal < 0) {
    return escapeEncode(part);
  }

  return `${escapeEncode(part.slice(0, equal))}=${escapeEncode(part.slice(equal + 1))}`;
}

/** charset=escape 时按 `%XX` / `%uXXXX` 编码 URL 查询串的每个键值 */
export function encodeEscapeQuery(url: string): string {
  const queryIndex = url.indexOf('?');

  if (queryIndex < 0) {
    return url;
  }

  const hashIndex = url.indexOf('#', queryIndex);
  const base = url.slice(0, queryIndex);
  const query = url.slice(queryIndex + 1, hashIndex < 0 ? undefined : hashIndex);
  const hash = hashIndex < 0 ? '' : url.slice(hashIndex);

  if (!query) {
    return url;
  }

  return `${base}?${query.split('&').map(encodeEscapePair).join('&')}${hash}`;
}

/** charset=escape 时按 escape 编码表单正文的每个键值 */
export function encodeEscapeForm(body: string): string {
  return body.split('&').map(encodeEscapePair).join('&');
}

/**
 * 判断 js 选项的返回值是否「像一个地址」。
 *
 * Legado 只要求非 null 就替换，但脚本里的 `try { cookie.removeCookie(u) } catch(e) {}`
 * 语句块完成值是 true，会把地址改成非地址文本导致请求失败，因此只接受带协议、
 * 协议相对、站内绝对路径、相对路径或查询串形式的结果。
 */
const NON_URL_LITERALS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);

export function looksLikeUrl(value: string): boolean {
  const trimmed = value.trim();

  if (!trimmed || /\s/.test(trimmed) || NON_URL_LITERALS.has(trimmed)) {
    return false;
  }

  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    return false;
  }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return false;
  }

  if (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.startsWith('?')
  ) {
    return true;
  }

  const colon = trimmed.indexOf(':');

  if (colon > 0) {
    const scheme = trimmed.slice(0, colon);

    if (/^[A-Za-z][A-Za-z0-9+.-]*$/.test(scheme)) {
      const rest = trimmed.slice(colon + 1);

      return rest.length === 0 || !rest.startsWith(' ');
    }
  }

  // 不带前导符号的普通相对路径：search.php?q=1、chapter/123.html 等
  return /[./?]/.test(trimmed);
}
