import { base64DecodeToBytes } from '../legado-js/encoding';
import { parseDnsIpAddresses } from '../legado-js/urlOptions';
import type { SourceRequestOptions } from './client';

interface NativeNetworkPayload {
  url: string;
  status: number;
  headers?: Record<string, string>;
  headerEntries?: unknown;
  setCookie?: unknown;
  contentType?: unknown;
  bodyBase64?: unknown;
}

interface ReadFlowNetworkModule {
  request(payload: Record<string, unknown>): Promise<NativeNetworkPayload>;
  cancel?(requestId: string): Promise<void>;
}

let nativeModulePromise: Promise<ReadFlowNetworkModule | null> | null = null;
let nextRequestId = 0;

async function loadNativeModule(): Promise<ReadFlowNetworkModule | null> {
  nativeModulePromise ??= import('expo-modules-core')
    .then(({ requireOptionalNativeModule }) =>
      requireOptionalNativeModule<ReadFlowNetworkModule>('ReadFlowNetwork'),
    )
    .catch(() => null);

  return nativeModulePromise;
}

export interface NativeSourceResponse {
  url: string;
  status: number;
  bytes: Uint8Array;
  contentType: string | null;
  setCookie: string[];
  headers: Record<string, string>;
  headerEntries: [string, string][];
}

function readHeaderEntries(value: unknown): [string, string][] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry) => {
    if (!Array.isArray(entry) || entry.length < 2) {
      return [];
    }

    const [name, text] = entry;

    return typeof name === 'string' && typeof text === 'string'
      ? [[name.toLowerCase(), text] as [string, string]]
      : [];
  });
}

function readCookies(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

async function cancelNativeRequest(module: ReadFlowNetworkModule, requestId: string) {
  try {
    await module.cancel?.(requestId);
  } catch {
    // 旧客户端或正在销毁的模块可能无法接收取消，仍向调用方返回原取消或超时错误。
  }
}

function sendNativeRequest(
  module: ReadFlowNetworkModule,
  payload: Record<string, unknown>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<NativeNetworkPayload> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('请求已取消'));
      return;
    }

    const requestId = `${Date.now()}-${++nextRequestId}`;
    const promise = module.request({ ...payload, requestId });
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      callback();
    };

    const cancel = (message: string) =>
      finish(() => {
        void cancelNativeRequest(module, requestId);
        reject(new Error(message));
      });
    const onAbort = () => cancel('请求已取消');
    const timer = setTimeout(
      () => cancel(`请求超时（整体超过 ${Math.round(timeoutMs / 1000)} 秒）`),
      Math.max(timeoutMs, 1),
    );

    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
    if (signal?.aborted) onAbort();
  });
}

export async function requestNativeSource(
  url: string,
  options: SourceRequestOptions,
): Promise<NativeSourceResponse | null> {
  const nativeModule = await loadNativeModule();

  if (!nativeModule) {
    return null;
  }

  const timeoutMs = options.timeoutMs ?? 30_000;
  const callTimeoutMs = options.callTimeoutMs ?? timeoutMs;
  const payload: Record<string, unknown> = {
    url,
    method: options.method ?? 'GET',
    headers: options.headers ?? {},
    timeoutMs,
    callTimeoutMs,
    followRedirects: options.followRedirects !== false,
  };

  if (options.body !== undefined && options.body !== null && options.method === 'POST') {
    payload.body = options.body;
  }
  if (options.maxBytes !== undefined) {
    payload.maxBytes = options.maxBytes;
  }
  if (options.dnsIp?.trim()) {
    payload.dnsIp = parseDnsIpAddresses(options.dnsIp).join(',');
  }
  if (options.proxy?.trim()) {
    payload.proxy = options.proxy;
  }

  const raw = await sendNativeRequest(nativeModule, payload, options.signal, callTimeoutMs);
  const bodyBase64 = typeof raw.bodyBase64 === 'string' ? raw.bodyBase64 : '';
  const headerEntries = readHeaderEntries(raw.headerEntries);
  const headers =
    raw.headers && typeof raw.headers === 'object'
      ? Object.fromEntries(
          Object.entries(raw.headers).flatMap(([name, value]) =>
            typeof value === 'string' ? [[name.toLowerCase(), value]] : [],
          ),
        )
      : Object.fromEntries(headerEntries);

  return {
    url: typeof raw.url === 'string' && raw.url ? raw.url : url,
    status: typeof raw.status === 'number' ? raw.status : 0,
    bytes: base64DecodeToBytes(bodyBase64),
    contentType: typeof raw.contentType === 'string' ? raw.contentType : null,
    setCookie: readCookies(raw.setCookie),
    headers,
    headerEntries,
  };
}
