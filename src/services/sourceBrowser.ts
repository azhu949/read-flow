import type {
  LegadoBrowserPageOptions,
  LegadoBrowserRequest,
  LegadoBrowserResult,
} from '@/engine/legado-js/types';

/**
 * 全局书源网页弹层。
 *
 * 书源脚本的 startBrowser / startBrowserAwait 可能从任意入口触发（搜索、
 * 发现、详情、目录、正文、评论、批量测源等）。这里用一个模块级注册表，
 * 由根布局挂载的弹层宿主订阅，所有入口都无需各自维护 SourceWebPage。
 *
 * 并发请求按队列顺序逐个展示，避免后一次覆盖前一次导致旧 Promise 悬挂；
 * 请求可携带取消信号，宿主卸载时也会结算未完成的请求。
 */

export interface SourceBrowserPage {
  requestId: number;
  url: string;
  title: string;
  /** startBrowser 传入的初始 HTML */
  html?: string;
  /** showBrowser 传入的页面初始化脚本 */
  preloadJs?: string;
  /** 打开网页时显示书源的最后一条提示，避免原生提示框盖住网页。 */
  notice?: string;
  /** showBrowser 传入的弹层配置 JSON */
  config?: string;
  /** 是否需要把页面结果回传给调用方（startBrowserAwait） */
  capture: boolean;
  resolve?: (result: LegadoBrowserResult) => void;
}

export interface SourceVerificationRequest {
  imageUrl: string;
  resolve: (code: string) => void;
}

type PageListener = (page: SourceBrowserPage | null) => void;
type VerificationListener = (request: SourceVerificationRequest | null) => void;

let pageListener: PageListener | null = null;
let verificationListener: VerificationListener | null = null;

interface PendingPage {
  page: Omit<SourceBrowserPage, 'resolve' | 'requestId'>;
  signal?: AbortSignal;
  resolve: (result: LegadoBrowserResult) => void;
  cleanupAbort: () => void;
  settled: boolean;
}

interface PendingVerification {
  imageUrl: string;
  resolve: (code: string) => void;
  cleanupAbort: () => void;
  settled: boolean;
}

let pageSequence = 0;
let pageQueue: PendingPage[] = [];
let activePage: PendingPage | null = null;
let verificationQueue: PendingVerification[] = [];
let activeVerification: PendingVerification | null = null;

function registerAbort(signal: AbortSignal | undefined, onAbort: () => void): () => void {
  if (!signal) {
    return () => undefined;
  }

  if (signal.aborted) {
    onAbort();
    return () => undefined;
  }

  signal.addEventListener('abort', onAbort, { once: true });

  return () => signal.removeEventListener('abort', onAbort);
}

function settlePage(entry: PendingPage, result: LegadoBrowserResult): void {
  if (entry.settled) {
    return;
  }

  entry.settled = true;
  entry.cleanupAbort();

  if (activePage === entry) {
    activePage = null;
  }

  const queuedIndex = pageQueue.indexOf(entry);

  if (queuedIndex >= 0) {
    pageQueue.splice(queuedIndex, 1);
  }

  entry.resolve(result);
}

function dispatchNextPage(): void {
  if (activePage) {
    return;
  }

  while (pageQueue.length > 0) {
    const next = pageQueue.shift();

    if (!next || next.settled) {
      continue;
    }

    // 同一脚本排了多张页面时，首个 abort 回调可能先触发队列推进。
    if (!pageListener || next.signal?.aborted) {
      settlePage(next, { html: '' });
      continue;
    }

    activePage = next;
    pageListener({
      ...next.page,
      requestId: ++pageSequence,
      resolve: (result) => finishPage(next, result),
    });
    return;
  }
}

function finishPage(entry: PendingPage, result: LegadoBrowserResult): void {
  if (entry.settled) {
    return;
  }

  const wasActive = activePage === entry;
  settlePage(entry, result);

  if (wasActive) {
    dispatchNextPage();
  }
}

function cancelPage(entry: PendingPage): void {
  if (entry.settled) {
    return;
  }

  const wasActive = activePage === entry;

  if (wasActive && pageListener) {
    pageListener(null);
  }

  settlePage(entry, { html: '' });

  if (wasActive) {
    dispatchNextPage();
  }
}

function enqueuePage(
  page: Omit<SourceBrowserPage, 'resolve' | 'requestId'>,
  resolve: (result: LegadoBrowserResult) => void,
  signal?: AbortSignal,
): void {
  const entry: PendingPage = {
    page,
    signal,
    resolve,
    cleanupAbort: () => undefined,
    settled: false,
  };

  entry.cleanupAbort = registerAbort(signal, () => cancelPage(entry));

  if (entry.settled) {
    return;
  }

  pageQueue.push(entry);
  dispatchNextPage();
}

export function setSourceBrowserPageListener(next: PageListener | null): void {
  pageListener = next;

  if (next) {
    dispatchNextPage();
    return;
  }

  const active = activePage;
  activePage = null;

  if (active) {
    settlePage(active, { html: '' });
  }

  const queued = pageQueue.splice(0);
  queued.forEach((entry) => settlePage(entry, { html: '' }));
}

export function setSourceVerificationListener(next: VerificationListener | null): void {
  verificationListener = next;

  if (next) {
    dispatchNextVerification();
    return;
  }

  const active = activeVerification;
  activeVerification = null;

  if (active) {
    settleVerification(active, '');
  }

  const queued = verificationQueue.splice(0);
  queued.forEach((entry) => settleVerification(entry, ''));
}

function settleVerification(entry: PendingVerification, code: string): void {
  if (entry.settled) {
    return;
  }

  entry.settled = true;
  entry.cleanupAbort();

  if (activeVerification === entry) {
    activeVerification = null;
  }

  const queuedIndex = verificationQueue.indexOf(entry);

  if (queuedIndex >= 0) {
    verificationQueue.splice(queuedIndex, 1);
  }

  entry.resolve(code);
}

function dispatchNextVerification(): void {
  if (activeVerification) {
    return;
  }

  while (verificationQueue.length > 0) {
    const next = verificationQueue.shift();

    if (!next || next.settled) {
      continue;
    }

    if (!verificationListener) {
      settleVerification(next, '');
      continue;
    }

    activeVerification = next;
    verificationListener({
      imageUrl: next.imageUrl,
      resolve: (code) => finishVerification(next, code),
    });
    return;
  }
}

function finishVerification(entry: PendingVerification, code: string): void {
  if (entry.settled) {
    return;
  }

  const wasActive = activeVerification === entry;
  settleVerification(entry, code);

  if (wasActive) {
    dispatchNextVerification();
  }
}

function cancelVerification(entry: PendingVerification): void {
  if (entry.settled) {
    return;
  }

  const wasActive = activeVerification === entry;

  if (wasActive && verificationListener) {
    verificationListener(null);
  }

  settleVerification(entry, '');

  if (wasActive) {
    dispatchNextVerification();
  }
}

function enqueueVerification(
  imageUrl: string,
  resolve: (code: string) => void,
  signal?: AbortSignal,
): void {
  const entry: PendingVerification = {
    imageUrl,
    resolve,
    cleanupAbort: () => undefined,
    settled: false,
  };

  entry.cleanupAbort = registerAbort(signal, () => cancelVerification(entry));

  if (entry.settled) {
    return;
  }

  verificationQueue.push(entry);
  dispatchNextVerification();
}

export function openSourceBrowserAwait(
  request: LegadoBrowserRequest,
  signal?: AbortSignal,
): Promise<LegadoBrowserResult> {
  return new Promise((resolve) => {
    enqueuePage(
      {
        url: request.url,
        title: request.title || '书源页面',
        html: request.html,
        capture: true,
      },
      resolve,
      signal,
    );
  });
}

export function openSourceBrowserPage(
  url: string,
  title?: string,
  html?: string,
  options?: LegadoBrowserPageOptions & { notice?: string },
  signal?: AbortSignal,
): void {
  enqueuePage(
    {
      url,
      title: title || '书源页面',
      html,
      preloadJs: options?.preloadJs,
      notice: options?.notice,
      config: options?.config,
      capture: false,
    },
    () => undefined,
    signal,
  );
}

export function requestSourceVerification(imageUrl: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve) => {
    enqueueVerification(imageUrl, resolve, signal);
  });
}

export function cancelPendingSourceBrowserRequests(): void {
  const activePageEntry = activePage;
  activePage = null;

  if (activePageEntry) {
    pageListener?.(null);
    settlePage(activePageEntry, { html: '' });
  }

  const queuedPages = pageQueue.splice(0);
  queuedPages.forEach((entry) => settlePage(entry, { html: '' }));

  const activeVerificationEntry = activeVerification;
  activeVerification = null;

  if (activeVerificationEntry) {
    verificationListener?.(null);
    settleVerification(activeVerificationEntry, '');
  }

  const queuedVerifications = verificationQueue.splice(0);
  queuedVerifications.forEach((entry) => settleVerification(entry, ''));
}
