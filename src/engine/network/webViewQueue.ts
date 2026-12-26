import { AppError } from '@/utils/errors';

import { withoutProxyHeader } from '../legado-js/urlOptions';
import type { SourceWebViewExecutor, SourceWebViewRequest, SourceWebViewResult } from './webView';
import { createWebViewCapture } from './webViewCapture';

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_SETTLE_MS = 750;
const RESULT_TYPE = 'rf-webview-result';
const ERROR_TYPE = 'rf-webview-error';

/** 在页面里执行 JS 表达式并把结果连同 cookie、地址一起回传 */
function buildResultScript(code: string, request: SourceWebViewRequest): string {
  const prelude: string[] = [];

  if (request.result !== undefined) {
    prelude.push(`window.result=${request.result};`);
  }

  if (request.isRule) {
    const sourceStub = request.sourceUrl
      ? `{getKey:function(){return ${JSON.stringify(request.sourceUrl)};}}`
      : '{}';
    prelude.push(
      `try{var cache=window.cache||{},source=window.source||${sourceStub},java=window.java||{};}catch(e){}`,
    );
  }

  const scriptBody = prelude.length > 0 ? `${prelude.join('')}\n${code}` : code;

  return (
    '(function(){try{' +
    `var __v=eval(${JSON.stringify(scriptBody)});` +
    "var __t=__v==null?'':(typeof __v==='string'?__v:String(__v));" +
    'var __p={type:"' +
    RESULT_TYPE +
    '",value:__t,url:location.href};' +
    // 纯 HTML 位图页面可能没有可读 Cookie 的源，仍需返回画布执行结果。
    'try{__p["cookie"]=document.cookie;}catch(_){}' +
    'window.ReactNativeWebView.postMessage(JSON.stringify(__p));' +
    '}catch(e){window.ReactNativeWebView.postMessage(JSON.stringify({type:"' +
    ERROR_TYPE +
    '",message:String(e)}));}})(); true;'
  );
}

export interface SourceWebViewSession {
  id: number;
  source: { uri?: string; html?: string; baseUrl?: string; headers?: Record<string, string> };
  startScript?: string;
  shouldStart: (url: string, isTopFrame?: boolean) => boolean;
  loaded: (inject: (script: string) => void) => void;
  message: (raw: string) => void;
  failed: () => void;
}

interface WebViewJob {
  start: () => void;
  reject: (error: Error) => void;
}

/** 一个任务对应一次挂载。排队期间也监听取消，所有原生回调只操作自己所属的任务。 */
export function createSourceWebViewQueue(display: (page: SourceWebViewSession | null) => void) {
  const pending: WebViewJob[] = [];
  let active: WebViewJob | undefined;
  let closed = false;
  let sequence = 0;

  function next() {
    if (closed || active) return;
    active = pending.shift();
    if (active) active.start();
    else display(null);
  }

  const execute: SourceWebViewExecutor = (request) =>
    new Promise((resolve, reject) => {
      const { signal } = request;
      const timeoutMs = Math.min(
        Math.max(request.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1),
        MAX_TIMEOUT_MS,
      );
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let settleTimer: ReturnType<typeof setTimeout> | undefined;
      let capture: ReturnType<typeof createWebViewCapture> | undefined;
      let done = false;

      function finish(outcome: SourceWebViewResult | Error) {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        clearTimeout(settleTimer);
        signal?.removeEventListener('abort', cancel);
        if (outcome instanceof Error) reject(outcome);
        else resolve(outcome);
        if (active === job) {
          active = undefined;
          next();
        } else {
          const index = pending.indexOf(job);
          if (index >= 0) pending.splice(index, 1);
        }
      }

      function cancel() {
        finish(new AppError('CANCELLED', '已停止测试'));
      }

      function start() {
        if (done) return;
        try {
          capture = createWebViewCapture(request, finish, finish);
        } catch (error) {
          finish(new AppError('VALIDATION_FAILED', 'WebView 捕获正则无效', error));
          return;
        }
        display({
          id: ++sequence,
          source: request.html?.trim()
            ? { html: request.html, baseUrl: request.url || 'about:blank' }
            : {
                uri: request.url || 'about:blank',
                headers: request.headers && withoutProxyHeader(request.headers),
              },
          startScript: capture?.script,
          shouldStart(url, isTopFrame) {
            if (done) return false;
            if (isTopFrame !== false) clearTimeout(settleTimer);
            return capture?.shouldStart(url, isTopFrame) ?? true;
          },
          loaded(inject) {
            if (done || capture) return;
            clearTimeout(settleTimer);
            settleTimer = setTimeout(() => {
              if (done) return;
              const code = request.js?.trim() ? request.js : 'document.documentElement.outerHTML';
              inject(buildResultScript(code, request));
            }, request.delayMs || DEFAULT_SETTLE_MS);
          },
          failed() {
            finish(new AppError('NETWORK_ERROR', 'WebView 加载失败'));
          },
          message(raw) {
            if (done) return;
            let data: Record<string, unknown>;
            try {
              data = JSON.parse(raw);
            } catch {
              return;
            }
            if (!data || typeof data !== 'object') return;
            if (capture) {
              capture.message(data);
            } else if (data.type === ERROR_TYPE) {
              finish(new Error(String(data.message || 'WebView 脚本执行失败')));
            } else if (data.type === RESULT_TYPE) {
              finish({
                url: typeof data.url === 'string' ? data.url : (request.url ?? ''),
                body: typeof data.value === 'string' ? data.value : '',
                cookie: typeof data.cookie === 'string' ? data.cookie : undefined,
              });
            }
          },
        });
      }

      const job = { start, reject: finish };
      if (closed) return finish(new Error('WebView 宿主已卸载'));
      if (signal?.aborted) return cancel();
      signal?.addEventListener('abort', cancel, { once: true });
      // 排队期间同样计时，避免靠后的任务等待时间远超调用方传入的 timeoutMs。
      timeout = setTimeout(() => {
        finish(
          new AppError(
            'NETWORK_ERROR',
            capture ? 'WebView 捕获超时，未匹配到地址' : 'WebView 加载超时',
          ),
        );
      }, timeoutMs);
      pending.push(job);
      next();
    });

  return {
    execute,
    dispose() {
      closed = true;
      const error = new Error('WebView 宿主已卸载');
      active?.reject(error);
      pending.splice(0).forEach((job) => job.reject(error));
    },
  };
}
